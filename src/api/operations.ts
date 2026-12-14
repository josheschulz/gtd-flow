import { z, ZodRawShape } from "zod";
import { projectNotes } from "../selectors";
import { inFolder } from "../perspectives";
import { ApiContext } from "./context";
import { Availability, toProjectSummary, toTaskDto } from "./dto";
import { groupItems, queryTasks, resolveProject, TaskQuery } from "./query";
import { groupSchema, isoDate, projectSummarySchema, taskSchema } from "./schemas";

// The GTD Flow API: one entry per operation. The bridge turns every entry into
// an MCP tool and a REST route, and the OpenAPI document is generated from the
// same table, so the transports cannot drift apart.

export interface ApiError {
  code: 400 | 404 | 409;
  message: string;
  candidates?: { name: string; path: string }[];
}

export type OpResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export interface Operation<I extends ZodRawShape = ZodRawShape, O extends ZodRawShape = ZodRawShape> {
  name: string; // MCP tool name
  route: string; // REST path (GET)
  title: string;
  description: string;
  input: I;
  output: O;
  run(ctx: ApiContext, args: z.infer<z.ZodObject<I>>): OpResult<z.infer<z.ZodObject<O>>>;
}

// keeps each entry's input/output types tied to its run() while the table
// itself stays uniformly typed
function op<I extends ZodRawShape, O extends ZodRawShape>(o: Operation<I, O>): Operation {
  return o as unknown as Operation;
}

const ok = <T>(data: T): OpResult<T> => ({ ok: true, data });
type Failure = { ok: false; error: ApiError };
const fail = (code: ApiError["code"], message: string, candidates?: ApiError["candidates"]): Failure => ({
  ok: false,
  error: candidates ? { code, message, candidates } : { code, message },
});

function resolveOrFail(ctx: ApiContext, ref: string) {
  const r = resolveProject(ctx, ref);
  if (r.ok) return r;
  const list = r.candidates.map((c) => `${c.name} (${c.path})`).join(", ");
  return r.error === "ambiguous"
    ? fail(409, `"${ref}" matches several projects; pass a path instead: ${list}`, r.candidates)
    : fail(404, `No project "${ref}".${list ? ` Did you mean: ${list}?` : ""}`, r.candidates);
}

const today = z.object({ today: isoDate }).shape;

// --- A1 ---------------------------------------------------------------------

const listProjects = op({
  name: "gtd_list_projects",
  route: "/gtd/projects/",
  title: "List GTD projects",
  description:
    "List GTD Flow projects (notes with `type: project`), active ones by default. Each project includes its flow " +
    "(sequential/parallel), open/available/overdue task counts, its next action (the first task gtd-flow considers " +
    "available), whether it is stalled and why, and its review state. Inbox notes are not projects; use gtd_inbox for them.",
  input: {
    status: z
      .enum(["active", "on-hold", "someday", "completed", "dropped", "all"])
      .optional()
      .describe("project status to list; default active"),
    folder: z.string().optional().describe("only projects under this folder (path prefix or any folder segment)"),
  },
  output: { ...today, count: z.number().int(), projects: z.array(projectSummarySchema) },
  run(ctx, args) {
    const status = args.status ?? "active";
    const avail = new Availability(ctx.today);
    const projects = projectNotes(ctx.snapshot)
      .filter((p) => status === "all" || p.status === status)
      .filter((p) => !args.folder || inFolder(p.path, args.folder))
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
      .map((p) => toProjectSummary(p, ctx, avail));
    return ok({ today: ctx.today, count: projects.length, projects });
  },
});

// --- A2 ---------------------------------------------------------------------

const getProject = op({
  name: "gtd_get_project",
  route: "/gtd/project/",
  title: "Get a GTD project and its tasks",
  description:
    "Get one GTD Flow project with all of its tasks in note order, including tasks in member notes that link to it. " +
    "Each task says whether it is available now (gtd-flow rules: sequential order, defer dates, action groups); the " +
    "project summary names the next action. Open tasks only unless includeDone is true. `project` may be the project " +
    "note's path, a member note's path, or the exact project name.",
  input: {
    project: z.string().min(1).describe("project note path, member note path, or exact project name (case-insensitive)"),
    includeDone: z.boolean().optional().describe("also return done and dropped tasks; default false"),
  },
  output: { ...today, project: projectSummarySchema, tasks: z.array(taskSchema) },
  run(ctx, args) {
    const r = resolveOrFail(ctx, args.project);
    if (!r.ok) return r;
    const avail = new Availability(ctx.today);
    const p = r.project;
    const tasks = p.tasks.filter((t) => args.includeDone || !t.done).map((t) => toTaskDto(t, p, ctx, avail));
    return ok({ today: ctx.today, project: toProjectSummary(p, ctx, avail), tasks });
  },
});

// --- A3 ---------------------------------------------------------------------

const queryTasksOp = op({
  name: "gtd_query_tasks",
  route: "/gtd/tasks/",
  title: "Query GTD tasks",
  description:
    "Find GTD Flow tasks across projects and inbox notes, using gtd-flow's own rules. By default: open tasks in " +
    "active projects and inbox notes, someday-parked tasks excluded. Common questions:\n" +
    "- \"What's due in the next N days?\" → {dueWithin: N}. Following GTD convention this INCLUDES overdue tasks " +
    "(same as the Due soon perspective). Use {dueFrom, dueTo} only when the user explicitly wants to exclude overdue " +
    "work or asks about a specific date range.\n" +
    "- \"What's overdue?\" → {overdue: true} (matches gtd-flow's overdue badge; action-group headers that still have " +
    "open subtasks are not counted).\n" +
    "- \"What can I do now?\" → {availableOnly: true} (gtd-flow availability: sequential order, defer dates, action groups).\n" +
    "- Tasks of one project → {project}. Contexts → {tag: \"home\"} also matches home/… sub-contexts.\n" +
    "- Completed work → {state: \"done\"}; date filters then apply to the completion date.\n" +
    "Results are sorted by date when a date filter is set, otherwise by project. groupBy adds groups of task ids.",
  input: {
    state: z.enum(["open", "done"]).optional().describe("default open"),
    project: z.string().optional().describe("project path, member note path, or exact project name"),
    folder: z.string().optional().describe("only containers under this folder"),
    tag: z.string().optional().describe("context tag without #; matches sub-contexts"),
    flagged: z.boolean().optional(),
    important: z.boolean().optional(),
    availableOnly: z.boolean().optional().describe("only tasks gtd-flow considers available now"),
    someday: z.enum(["exclude", "include", "only"]).optional().describe("someday-parked tasks; default exclude"),
    dueWithin: z.number().int().min(1).max(3650).optional().describe("due on or before today+N days, overdue included (GTD default)"),
    dueFrom: isoDate.optional().describe("due on or after this date (inclusive)"),
    dueTo: isoDate.optional().describe("due on or before this date (inclusive)"),
    overdue: z.boolean().optional().describe("only tasks due before today"),
    hasDue: z.boolean().optional().describe("only tasks with (true) or without (false) a due date"),
    sort: z.enum(["due", "project", "note"]).optional(),
    groupBy: z.enum(["project", "tag", "due"]).optional(),
    limit: z.number().int().min(1).max(5000).optional().describe("default 500"),
  },
  output: {
    ...today,
    count: z.number().int().describe("matches before the limit"),
    truncated: z.boolean(),
    tasks: z.array(taskSchema),
    groups: z.array(groupSchema).optional(),
  },
  run(ctx, args) {
    if (args.overdue && args.state === "done") return fail(400, "overdue applies to open tasks only");
    if (args.dueFrom && args.dueTo && args.dueFrom > args.dueTo) return fail(400, "dueFrom is after dueTo");
    const { project: ref, groupBy, ...rest } = args;
    const q: TaskQuery = { ...rest };
    if (ref) {
      const r = resolveOrFail(ctx, ref);
      if (!r.ok) return r;
      q.project = r.project;
    }
    const avail = new Availability(ctx.today);
    const res = queryTasks(ctx, q, avail);
    const tasks = res.items.map((it) => toTaskDto(it.task, it.project, ctx, avail));
    const data: { today: string; count: number; truncated: boolean; tasks: typeof tasks; groups?: { key: string; ids: string[] }[] } = {
      today: ctx.today,
      count: res.count,
      truncated: res.truncated,
      tasks,
    };
    if (groupBy) {
      const idOf = new Map(res.items.map((it, i) => [it, tasks[i].id]));
      data.groups = groupItems(res.items, groupBy, ctx).map((g) => ({ key: g.key, ids: g.items.map((it) => idOf.get(it)!) }));
    }
    return ok(data);
  },
});

export const OPERATIONS: Operation[] = [listProjects, getProject, queryTasksOp];
