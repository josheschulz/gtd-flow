import { z, ZodRawShape } from "zod";
import { inboxGroups, projectNotes, taskContainers } from "../selectors";
import { addInterval, availableTasks, forecast, isDueForReview } from "../engine";
import { daysSinceProgress, isStale, stalledState } from "../stalled";
import { applySavedOrder } from "../ordering";
import { inFolder } from "../perspectives";
import { ApiContext } from "./context";
import { Availability, toProjectSummary, toTaskDto } from "./dto";
import { groupItems, perspectiveToQuery, queryTasks, resolveProject, TaskQuery } from "./query";
import { somedayModeOf } from "../perspectives";
import { collectDone, DoneQuery, groupDone, rangeLabel, resolveRange } from "../doneQuery";
import { containerRefSchema, groupSchema, isoDate, projectSummarySchema, taskSchema } from "./schemas";

// The GTD Flow API: one entry per operation. The bridge turns every entry into
// an MCP tool and a REST route, and the OpenAPI document is generated from the
// same table, so the transports cannot drift apart.

export interface ApiError {
  code: 400 | 404 | 409;
  message: string;
  candidates?: { name: string; path?: string }[];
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

// --- V1 ---------------------------------------------------------------------

const brokenLinkSchema = z.object({ path: z.string(), name: z.string(), link: z.string(), reason: z.string() });

const nextActions = op({
  name: "gtd_next_actions",
  route: "/gtd/next-actions/",
  title: "GTD next actions",
  description:
    "gtd-flow's Next Actions view: what can be done right now. Returns the inbox (untriaged open tasks grouped by " +
    "note), flagged available tasks, every active project that has available tasks with those tasks (in the user's " +
    "project order), stalled projects with the reason, and member notes whose project link is broken. Use this for " +
    "\"what should I work on?\"; use gtd_query_tasks for date questions.",
  input: {},
  output: {
    ...today,
    inbox: z.array(z.object({ note: containerRefSchema, tasks: z.array(taskSchema) })),
    flagged: z.array(taskSchema),
    projects: z.array(z.object({ project: projectSummarySchema, tasks: z.array(taskSchema) })),
    stalled: z.array(projectSummarySchema),
    brokenLinks: z.array(brokenLinkSchema),
  },
  run(ctx) {
    const s = ctx.settings;
    const avail = new Availability(ctx.today);
    const notes = projectNotes(ctx.snapshot);
    let groups = notes
      .map((p) => ({ project: p, tasks: availableTasks(p, ctx.today) }))
      .filter((g) => g.tasks.length > 0)
      .sort((a, b) =>
        s.projectSort === "folder" ? a.project.path.localeCompare(b.project.path) : a.project.name.localeCompare(b.project.name)
      );
    if (s.projectSort === "manual") groups = applySavedOrder(groups, (g) => g.project.path, s.projectOrder);

    const inbox = inboxGroups(ctx.snapshot, s.inboxScope === "vault", s.hideSomedayInNextActions).map((g) => ({
      note: { name: g.note.name, path: g.note.path, kind: "inbox" as const },
      tasks: g.tasks.map((t) => toTaskDto(t, g.note, ctx, avail)),
    }));
    const flagged = groups.flatMap((g) =>
      g.tasks.filter((t) => t.tags.includes(s.flagTag)).map((t) => toTaskDto(t, g.project, ctx, avail))
    );
    return ok({
      today: ctx.today,
      inbox,
      flagged,
      projects: groups.map((g) => ({
        project: toProjectSummary(g.project, ctx, avail),
        tasks: g.tasks.map((t) => toTaskDto(t, g.project, ctx, avail)),
      })),
      stalled: notes.filter((p) => stalledState(p, ctx.today)).map((p) => toProjectSummary(p, ctx, avail)),
      brokenLinks: ctx.brokenLinks.map((b) => ({ path: b.path, name: b.name, link: b.link, reason: b.reason })),
    });
  },
});

// --- V2 ---------------------------------------------------------------------

const forecastItemSchema = z.object({
  kind: z.enum(["due", "becomes-available"]),
  preview: z.boolean().describe("a 🔁 next-occurrence preview, not a real task"),
  available: z.boolean(),
  task: taskSchema,
});

const forecastOp = op({
  name: "gtd_forecast",
  route: "/gtd/forecast/",
  title: "GTD forecast",
  description:
    "gtd-flow's Forecast view: day by day from today, what is due and what becomes available (defer date reached). " +
    "Overdue tasks are shown on today, as in the view. Blocked tasks with a due date are included with available=false. " +
    "Repeating tasks may add a preview of their next occurrence (preview=true). days defaults to the user's Forecast setting.",
  input: { days: z.number().int().min(0).max(90).optional().describe("days ahead of today; default the user's setting (usually 7)") },
  output: {
    ...today,
    from: isoDate,
    to: isoDate,
    days: z.array(z.object({ date: isoDate, items: z.array(forecastItemSchema) })),
  },
  run(ctx, args) {
    const n = args.days ?? ctx.settings.forecastDays;
    const avail = new Availability(ctx.today);
    const byDate = new Map<string, z.infer<typeof forecastItemSchema>[]>();
    for (const it of forecast(taskContainers(ctx.snapshot), ctx.today, n)) {
      if (!byDate.has(it.date)) byDate.set(it.date, []);
      byDate.get(it.date)!.push({ kind: it.kind, preview: !!it.preview, available: it.available, task: toTaskDto(it.task, it.project, ctx, avail) });
    }
    return ok({
      today: ctx.today,
      from: ctx.today,
      to: addInterval(ctx.today, `${n}d`) ?? ctx.today,
      days: [...byDate.entries()].map(([date, items]) => ({ date, items })),
    });
  },
});

// --- V3 ---------------------------------------------------------------------

const review = op({
  name: "gtd_review",
  route: "/gtd/review/",
  title: "GTD review",
  description:
    "What a GTD weekly review should look at, as gtd-flow sees it: active projects due for review (by their review " +
    "interval, oldest review first), stalled projects (nothing available, with the reason), and stale projects " +
    "(nothing completed or dropped for the user's staleness threshold, staleAfterDays; 0 disables staleness).",
  input: {},
  output: {
    ...today,
    staleAfterDays: z.number().int(),
    dueForReview: z.array(projectSummarySchema),
    stalled: z.array(projectSummarySchema),
    stale: z.array(z.object({ project: projectSummarySchema, daysSinceProgress: z.number().int() })),
  },
  run(ctx) {
    const avail = new Availability(ctx.today);
    const notes = projectNotes(ctx.snapshot);
    const days = ctx.settings.staleAfterDays;
    const summary = (p: (typeof notes)[number]) => toProjectSummary(p, ctx, avail);
    return ok({
      today: ctx.today,
      staleAfterDays: days,
      dueForReview: notes
        .filter((p) => isDueForReview(p, ctx.today))
        .sort((a, b) => (a.lastReviewed ?? "").localeCompare(b.lastReviewed ?? ""))
        .map(summary),
      stalled: notes.filter((p) => stalledState(p, ctx.today)).map(summary),
      stale: notes
        .filter((p) => isStale(p, ctx.today, days, ctx.ctime(p.path)))
        .map((p) => ({ project: summary(p), daysSinceProgress: daysSinceProgress(p, ctx.today, ctx.ctime(p.path)) ?? 0 })),
    });
  },
});

// --- V4 ---------------------------------------------------------------------

const inbox = op({
  name: "gtd_inbox",
  route: "/gtd/inbox/",
  title: "GTD inbox",
  description:
    "Untriaged open tasks: tasks in notes that are not projects, grouped by note, as in gtd-flow's Next Actions inbox. " +
    "By default it follows the user's view settings: in every-note inbox mode, tasks that already have a written 📅 " +
    "due date are left out (they surface in the forecast instead), and someday-tagged tasks are hidden when the user " +
    "hides them. includeDated / includeSomeday override that.",
  input: {
    includeDated: z.boolean().optional().describe("also list inbox tasks that already have a due date"),
    includeSomeday: z.boolean().optional().describe("also list someday-tagged inbox tasks"),
  },
  output: {
    ...today,
    count: z.number().int(),
    notes: z.array(z.object({ note: containerRefSchema, tasks: z.array(taskSchema) })),
  },
  run(ctx, args) {
    const s = ctx.settings;
    const skipDated = args.includeDated === undefined ? s.inboxScope === "vault" : !args.includeDated;
    const skipSomeday = args.includeSomeday === undefined ? s.hideSomedayInNextActions : !args.includeSomeday;
    const avail = new Availability(ctx.today);
    const notes = inboxGroups(ctx.snapshot, skipDated, skipSomeday).map((g) => ({
      note: { name: g.note.name, path: g.note.path, kind: "inbox" as const },
      tasks: g.tasks.map((t) => toTaskDto(t, g.note, ctx, avail)),
    }));
    return ok({ today: ctx.today, count: notes.reduce((n, g) => n + g.tasks.length, 0), notes });
  },
});

// --- V5 ---------------------------------------------------------------------

const perspectiveSchema = z.object({
  name: z.string(),
  availableOnly: z.boolean(),
  flagged: z.boolean(),
  important: z.boolean(),
  tag: z.string(),
  project: z.string().describe("project-name substring, empty = any"),
  folder: z.string(),
  dueWithin: z.number().int().describe("days; 0 = no date filter; for done perspectives: closed within"),
  groupBy: z.enum(["project", "tag", "due"]),
  someday: z.enum(["exclude", "include", "only"]),
  done: z.boolean(),
});

const listPerspectives = op({
  name: "gtd_list_perspectives",
  route: "/gtd/perspectives/",
  title: "List GTD perspectives",
  description:
    "The user's saved gtd-flow perspectives (saved task filters such as Due soon, Flagged, Important, Someday, Done) " +
    "with their filter settings. Run one with gtd_run_perspective.",
  input: {},
  output: { ...today, perspectives: z.array(perspectiveSchema) },
  run(ctx) {
    return ok({
      today: ctx.today,
      perspectives: ctx.settings.perspectives.map((p) => ({
        name: p.name,
        availableOnly: p.availableOnly,
        flagged: p.flagged,
        important: !!p.important,
        tag: p.tag,
        project: p.project,
        folder: p.folder ?? "",
        dueWithin: p.dueWithin,
        groupBy: p.groupBy,
        someday: somedayModeOf(p),
        done: !!p.done,
      })),
    });
  },
});

const runPerspectiveOp = op({
  name: "gtd_run_perspective",
  route: "/gtd/perspectives/run/",
  title: "Run a GTD perspective",
  description:
    "Run one of the user's saved gtd-flow perspectives by name and return its tasks exactly as the Perspectives view " +
    "shows them, grouped the way the perspective is configured (groups hold task ids that point into tasks).",
  input: { name: z.string().min(1).describe("perspective name (case-insensitive)") },
  output: {
    ...today,
    perspective: z.string(),
    count: z.number().int(),
    tasks: z.array(taskSchema),
    groups: z.array(groupSchema),
  },
  run(ctx, args) {
    const want = args.name.trim().toLowerCase();
    const p = ctx.settings.perspectives.find((x) => x.name.toLowerCase() === want);
    if (!p) {
      return fail(404, `No perspective "${args.name}". Saved perspectives: ${ctx.settings.perspectives.map((x) => x.name).join(", ")}`,
        ctx.settings.perspectives.map((x) => ({ name: x.name })));
    }
    const avail = new Availability(ctx.today);
    const res = queryTasks(ctx, perspectiveToQuery(p), avail);
    const tasks = res.items.map((it) => toTaskDto(it.task, it.project, ctx, avail));
    const idOf = new Map(res.items.map((it, i) => [it, tasks[i].id]));
    return ok({
      today: ctx.today,
      perspective: p.name,
      count: res.count,
      tasks,
      groups: groupItems(res.items, p.groupBy, ctx).map((g) => ({ key: g.key, ids: g.items.map((it) => idOf.get(it)!) })),
    });
  },
});

// --- V6 ---------------------------------------------------------------------

const DONE_RANGES = ["today", "yesterday", "this-week", "last-week", "this-month", "last-month", "last-7-days", "last-30-days", "this-year", "last-year", "all"] as const;

const done = op({
  name: "gtd_done",
  route: "/gtd/done/",
  title: "GTD done report",
  description:
    "What got closed in a period, like gtd-flow's gtd-done block: completed (and optionally dropped) tasks in projects, " +
    "newest first, grouped by project or day. range is a preset (default last-7-days; weeks start Monday); from/to " +
    "override it. Archived project notes are not included.",
  input: {
    range: z.enum(DONE_RANGES).optional().describe("preset period; default last-7-days"),
    from: isoDate.optional().describe("closed on or after (overrides range)"),
    to: isoDate.optional().describe("closed on or before (overrides range)"),
    project: z.string().optional().describe("project path, member note path, or exact project name"),
    folder: z.string().optional(),
    includeDropped: z.boolean().optional().describe("also list dropped tasks; default false"),
    group: z.enum(["project", "day", "none"]).optional().describe("default project"),
    limit: z.number().int().min(1).max(5000).optional(),
  },
  output: {
    ...today,
    range: z.object({ from: z.string(), to: z.string(), label: z.string() }),
    count: z.number().int(),
    groups: z.array(
      z.object({
        key: z.string(),
        entries: z.array(z.object({ date: isoDate, state: z.enum(["done", "dropped"]), task: taskSchema })),
      })
    ),
  },
  run(ctx, args) {
    if (args.from && args.to && args.from > args.to) return fail(400, "from is after to");
    let projects = projectNotes(ctx.snapshot);
    if (args.project) {
      const r = resolveOrFail(ctx, args.project);
      if (!r.ok) return r;
      projects = [r.project];
    }
    const q: DoneQuery = {
      range: args.range,
      from: args.from,
      to: args.to,
      folder: args.folder?.replace(/^\/+|\/+$/g, ""),
      includeDropped: !!args.includeDropped,
      includeArchived: false,
      group: args.group ?? "project",
      limit: args.limit,
    };
    const range = resolveRange(q, ctx.today);
    const entries = collectDone(projects, range, q);
    const avail = new Availability(ctx.today);
    return ok({
      today: ctx.today,
      range: { ...range, label: rangeLabel(range) },
      count: entries.length,
      groups: groupDone(entries, q.group).map((g) => ({
        key: g.label,
        entries: g.entries.map((e) => ({ date: e.date, state: e.state, task: toTaskDto(e.task, e.project, ctx, avail) })),
      })),
    });
  },
});

export const OPERATIONS: Operation[] = [
  listProjects,
  getProject,
  queryTasksOp,
  nextActions,
  forecastOp,
  review,
  inbox,
  listPerspectives,
  runPerspectiveOp,
  done,
];
