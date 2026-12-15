import { z } from "zod";
import { Project, Task } from "../types";
import { applyFileDate, parseNoteTasks, parseTaskLine } from "../parser";
import { parseRepeat } from "../repeat";
import { completeLine, moveTaskLines, setStateLine } from "../taskWrite";
import { newTaskLine, patchTaskLine, TaskPatch } from "../taskEdit";
import { insertNear, insertTaskLine } from "../insertLine";
import { markReviewedFm, setProjectStatusFm } from "../projectFrontmatter";
import { ApiContext } from "./context";
import { Availability, TaskDto, toProjectSummary, toTaskDto } from "./dto";
import { Located, locateTask, parseTaskRef } from "./locate";
import { fail, Failure, ok, resolveOrFail, today, WriteOperation, writeOp } from "./opTypes";
import { isoDate, projectStatus, projectSummarySchema, taskSchema } from "./schemas";
import type { WriteContext } from "./writeContext";

// The write half of the GTD Flow API. Each operation finds its line inside the
// same atomic step that rewrites it, then waits for the index to hold what was
// written, so the task it returns is what the next read returns.

export const INDEX_TIMEOUT_MS = 3_000;

// --- inputs -----------------------------------------------------------------

const taskRef = z.string().min(1).describe("the task: its `id` (path:line) as last read, or path#^blockId");
const expectText = z.string().min(1).describe("the task's `text` exactly as last read; the write is refused (409) if it no longer matches");
const tagList = z.array(z.string());

const TEXT_RULES =
  "Dates, repeat rules, flags and other metadata go in their own fields, not in the text; the user's own #tags may be in the text.";
const CONFLICT_RULES =
  "If the line has moved, the task is found again by its text when exactly one open task in that note has it " +
  "(relocatedFrom then says where it used to be); otherwise the call fails with a conflict and changes nothing: " +
  "read the project again, don't guess.";
const RESULT_RULES =
  "The result is the task as it now reads, with its new id. indexed: false means the write succeeded but GTD Flow hadn't " +
  "re-read the note yet, so don't repeat it.";

const taskResult = {
  ...today,
  task: taskSchema.nullable().describe("the task after the write; null when indexed is false"),
  created: taskSchema.nullable().describe("the next occurrence, when completing a repeating task made one"),
  path: z.string().describe("note the task is in now"),
  line: z.number().int().describe("0-based line it is on now"),
  raw: z.string().describe("its Markdown line as written"),
  relocatedFrom: z.string().nullable().describe("the id that was passed, when the task was found on another line"),
  indexed: z.boolean(),
};

function badDate(...dates: (string | null | undefined)[]): Failure | null {
  for (const d of dates) {
    if (!d) continue;
    const t = new Date(d + "T00:00:00Z");
    if (isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d) return fail(400, `${d} is not a real date`);
  }
  return null;
}

// Text must read back as itself. That refuses line breaks (which would add
// lines to the note) and anything the parser takes for metadata.
function badText(text: string): Failure | null {
  if (!text.trim()) return fail(400, "text is empty");
  const want = text.replace(/\s+/g, " ").trim();
  if (/[\r\n]/.test(text) || parseTaskLine(`- [ ] ${want}`, 0)?.inlineText !== want || !parseTaskLine(`- [ ] ${want}`, 0)?.text) {
    return fail(400, "text must be one line of plain task text: pass dates, repeat, flags and other metadata in their own fields");
  }
  return null;
}
function badReason(reason: string | null | undefined): Failure | null {
  if (reason == null) return null;
  const want = reason.trim();
  return !want || /[\r\n]/.test(reason) || parseTaskLine(`- [ ] x 💬 ${want}`, 0)?.reason !== want || parseTaskLine(`- [ ] x 💬 ${want}`, 0)?.tags.length
    ? fail(400, "reason must be one non-empty line without tags or task metadata")
    : null;
}

// the user's own tags, # stripped; GTD Flow's system tags aren't among them
function cleanTags(tags: string[] | undefined, ctx: ApiContext): { ok: true; tags: string[] } | Failure {
  const { flagTag, somedayTag, importantTag } = ctx.settings;
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw.trim().replace(/^#/, "");
    if (tag === flagTag) return fail(400, `#${tag} is GTD Flow's flag; use flagged`);
    if (tag === somedayTag) return fail(400, `#${tag} parks a task; use someday`);
    if (tag === importantTag || tag === "sequential" || tag === "parallel") return fail(400, `#${tag} is a GTD Flow system tag and can't be changed through the API`);
    if (!/^[\w/-]+$/.test(tag)) return fail(400, `"${raw}" is not a usable tag (letters, digits, _, - and /)`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(tag)) return fail(400, `#${tag} would be read as a due date; use due`);
    if (!out.includes(tag)) out.push(tag);
  }
  return { ok: true, tags: out };
}

// --- reading the index back -------------------------------------------------

const containerOf = (ctx: ApiContext, path: string): Project | undefined =>
  ctx.get(path) ?? ctx.snapshot.find((p) => p.path === path || p.tasks.some((t) => t.path === path));

const indexedTasks = (ctx: ApiContext, path: string): Task[] =>
  ctx.snapshot.flatMap((p) => p.tasks.filter((t) => (t.path ?? p.path) === path));

const identity = (t: Task, due: string | undefined) =>
  JSON.stringify([
    t.line, t.indent, t.inlineText ?? t.text, t.done, !!t.dropped, !!t.inProgress, t.defer, due, t.startTime, t.durationMin,
    t.repeat, t.reason, t.completedOn, t.cancelledOn, t.blockId, t.tags,
  ]);

// whether the index holds exactly the tasks this note text has
function indexMatches(ctx: ApiContext, path: string, content: string): boolean {
  const have = indexedTasks(ctx, path);
  const want = parseNoteTasks(path, content);
  return (
    have.length === want.length &&
    // a due date inferred from the note's name isn't in its text
    want.every((t, i) => identity(t, t.due) === identity(have[i], have[i].dueFromFile ? undefined : have[i].due))
  );
}

const settled = (w: WriteContext, written: { path: string; content: string }[]) =>
  w.waitUntil(() => {
    const ctx = w.context();
    return written.every((n) => indexMatches(ctx, n.path, n.content));
  }, INDEX_TIMEOUT_MS);

function taskAt(ctx: ApiContext, path: string, line: number): TaskDto | null {
  for (const p of ctx.snapshot) {
    const t = p.tasks.find((x) => x.line === line && (x.path ?? p.path) === path);
    if (t) return toTaskDto(t, p, ctx, new Availability(ctx.today));
  }
  return null;
}

async function taskResponse(
  w: WriteContext,
  written: { path: string; content: string }[],
  at: { path: string; line: number },
  extra: { createdLine?: number; relocatedFrom?: string | null } = {}
) {
  const indexed = await settled(w, written);
  const ctx = w.context();
  const content = written.find((n) => n.path === at.path)!.content;
  return ok({
    today: ctx.today,
    task: indexed ? taskAt(ctx, at.path, at.line) : null,
    created: indexed && extra.createdLine !== undefined ? taskAt(ctx, at.path, extra.createdLine) : null,
    path: at.path,
    line: at.line,
    raw: content.split("\n")[at.line],
    relocatedFrom: extra.relocatedFrom ?? null,
    indexed,
  });
}

// --- editing a located line -------------------------------------------------

function conflict(path: string, r: Extract<Located, { ok: false }>): Failure {
  return fail(409, r.message, {
    current: r.current,
    ...(r.matches.length ? { candidates: r.matches.map((t) => ({ name: t.text, path, id: `${path}:${t.line}` })) } : {}),
  });
}

type Found = Extract<Located, { ok: true }>;

// a task reference resolved to a note GTD Flow indexes (so writes can't reach
// ignored folders or the archive)
function resolveRef(ctx: ApiContext, ref: string) {
  const parsed = parseTaskRef(ref);
  if (!parsed) return fail(400, `"${ref}" is not a task reference; use a task's id (path:line) or path#^blockId`);
  const container = containerOf(ctx, parsed.path);
  if (!container) return fail(404, `GTD Flow has no tasks in "${parsed.path}"`);
  return { ok: true as const, ref: parsed, container };
}

// Locate the task and rewrite the note in one atomic step. `edit` changes
// `lines` in place, or returns a failure to leave the note alone.
async function editTask(
  w: WriteContext,
  ref: string,
  text: string,
  edit: (lines: string[], at: Found) => Failure | void
): Promise<{ ok: true; path: string; content: string; at: Found } | Failure> {
  const r = resolveRef(w.context(), ref);
  if (!r.ok) return r;
  const { path } = r.ref;
  let failure: Failure | undefined;
  let at: Found | undefined;
  const content = await w.process(path, (before) => {
    const found = locateTask(before, r.ref, text);
    if (!found.ok) {
      failure = conflict(path, found);
      return before;
    }
    const lines = before.split("\n");
    failure = edit(lines, found) || undefined;
    if (failure) return before;
    at = found;
    return lines.join("\n");
  });
  if (failure) return failure;
  if (content === null || !at) return fail(404, `No note "${path}"`);
  return { ok: true, path, content, at };
}

function activeProject(ctx: ApiContext, ref: string) {
  const r = resolveOrFail(ctx, ref);
  if (!r.ok) return r;
  return r.project.status === "active" ? r : fail(409, `"${r.project.name}" is ${r.project.status}; tasks can only be added to active projects`);
}

// --- W1 ---------------------------------------------------------------------

const captureTask = writeOp({
  name: "gtd_capture_task",
  route: "/gtd/tasks/",
  method: "POST",
  destructive: false,
  title: "Capture a GTD task",
  description:
    "Add a new open task. Without project, after or parent it goes to the user's capture note (inbox or today's daily note). " +
    "`project` adds it to an active project, at the top or bottom of its list as the user has configured. To choose the spot, " +
    "pass `after` (a sibling below that task and its subtasks) or `parent` (that task's last subtask), each with the anchor " +
    `task's text; order matters in sequential projects. ${TEXT_RULES} ${RESULT_RULES}`,
  input: {
    text: z.string().min(1).describe("what needs doing, on one line"),
    project: z.string().min(1).optional().describe("active project: note path, member note path, or exact name"),
    due: isoDate.optional(),
    defer: isoDate.optional().describe("not available before this date"),
    flagged: z.boolean().optional(),
    someday: z.boolean().optional().describe("park it as someday/maybe"),
    tags: tagList.optional().describe("the user's own tags, such as contexts"),
    after: z.string().min(1).optional().describe("task reference: add the new task after this one"),
    afterText: z.string().min(1).optional().describe("that task's `text` as last read; required with after"),
    parent: z.string().min(1).optional().describe("task reference: add the new task as a subtask of this one"),
    parentText: z.string().min(1).optional().describe("that task's `text` as last read; required with parent"),
  },
  output: taskResult,
  async run(w, args) {
    const ctx = w.context();
    if ([args.project, args.after, args.parent].filter((x) => x !== undefined).length > 1) {
      return fail(400, "pass only one of project, after and parent");
    }
    if ((args.after === undefined) !== (args.afterText === undefined)) return fail(400, "after and afterText go together");
    if ((args.parent === undefined) !== (args.parentText === undefined)) return fail(400, "parent and parentText go together");
    const tags = cleanTags(args.tags, ctx);
    if (!tags.ok) return tags;
    const bad = badText(args.text) ?? badDate(args.due, args.defer);
    if (bad) return bad;

    const { flagTag, somedayTag } = ctx.settings;
    const text = args.text.replace(/\s+/g, " ").trim();
    const line = newTaskLine({
      text: [text, ...tags.tags.map((t) => `#${t}`)].join(" "),
      tags: [...(args.flagged ? [flagTag] : []), ...(args.someday ? [somedayTag] : [])],
      defer: args.defer,
      due: args.due,
    });

    const anchor = args.after ?? args.parent;
    if (anchor !== undefined) {
      const r = resolveRef(ctx, anchor);
      if (!r.ok) return r;
      if (r.container.status !== "active") return fail(409, `"${r.container.name}" is ${r.container.status}; tasks can only be added to active projects`);
      let at = 0;
      const e = await editTask(w, anchor, (args.afterText ?? args.parentText)!, (lines, found) => {
        if (args.parent !== undefined && found.task.done) return fail(409, "That parent task is closed; a subtask of it would never show up", { current: found.task.text });
        const next = insertNear(lines.join("\n"), found.line, line, args.parent !== undefined ? "child" : "after");
        at = next.line;
        lines.splice(0, lines.length, ...next.content.split("\n"));
      });
      if (!e.ok) return e;
      return taskResponse(w, [e], { path: e.path, line: at }, { relocatedFrom: e.at.relocatedFrom });
    }

    let path: string;
    if (args.project !== undefined) {
      const r = activeProject(ctx, args.project);
      if (!r.ok) return r;
      path = r.project.path;
    } else {
      path = await w.captureFile();
    }
    let before = "";
    const content = await w.process(path, (c) => insertTaskLine((before = c), line, w.insertPosition));
    if (content === null) return fail(404, `No note "${path}"`);
    return taskResponse(w, [{ path, content }], { path, line: insertedAt(before, content) });
  },
});

// the line insertTaskLine put the new task on. Among equal neighbours this is
// the first one, which holds the same text anyway.
function insertedAt(before: string, after: string): number {
  const a = before.split("\n");
  const b = after.split("\n");
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

// --- W2 ---------------------------------------------------------------------

const setTaskState = writeOp({
  name: "gtd_set_task_state",
  route: "/gtd/task/state/",
  method: "POST",
  destructive: true,
  title: "Complete, drop, start or reopen a GTD task",
  description:
    "Change a task's state, exactly as GTD Flow's own checkbox and Drop command do: done stamps today's date and, for a " +
    "repeating task, adds its next occurrence (returned as `created`); dropped means decided against, best with a reason; " +
    "in-progress marks it started; todo reopens it. Subtasks keep their own state. Completing a repeating task shifts the " +
    "lines below it, and leaves the next occurrence under the old id, so never repeat the call. " +
    `${CONFLICT_RULES} ${RESULT_RULES}`,
  input: {
    task: taskRef,
    expectText,
    state: z.enum(["todo", "in-progress", "done", "dropped"]),
    reason: z.string().min(1).optional().describe("why, kept on the task (💬)"),
  },
  output: taskResult,
  async run(w, args) {
    const bad = badReason(args.reason);
    if (bad) return bad;
    const day = w.context().today;
    let line = 0;
    let createdLine: number | undefined;
    const e = await editTask(w, args.task, args.expectText, (lines, at) => {
      line = at.line;
      if (args.state !== "done") {
        lines[line] = setStateLine(at.raw, args.state, day, args.reason);
        return;
      }
      if (at.task.done) return fail(409, `That task is already ${at.task.dropped ? "dropped" : "done"}`, { current: at.task.text });
      const dated = w.inferDueFromFileName ? applyFileDate(at.task, parseTaskRef(args.task)!.path) : at.task;
      const done = completeLine(at.raw, day, dated.dueFromFile ? dated.due : undefined);
      lines[line] = args.reason ? setStateLine(at.raw, "done", day, args.reason) : done.line;
      if (done.next) {
        // the next occurrence goes above the finished one
        lines.splice(line, 0, done.next);
        createdLine = line;
        line++;
      }
    });
    if (!e.ok) return e;
    return taskResponse(w, [e], { path: e.path, line }, { createdLine, relocatedFrom: e.at.relocatedFrom });
  },
});

// --- W3 ---------------------------------------------------------------------

const updateTask = writeOp({
  name: "gtd_update_task",
  route: "/gtd/task/",
  method: "PATCH",
  destructive: false,
  title: "Edit a GTD task",
  description:
    "Change some of a task's fields: reschedule, defer, rename, flag, park as someday, set a repeat rule, retag. Fields you " +
    `leave out stay as they are; null clears one. Use gtd_set_task_state to complete or drop. ${TEXT_RULES} ` +
    `${CONFLICT_RULES} ${RESULT_RULES}`,
  input: {
    task: taskRef,
    expectText,
    text: z.string().min(1).optional().describe("new text; replaces the user's inline #tags too, so include the ones to keep"),
    due: isoDate.nullable().optional(),
    defer: isoDate.nullable().optional(),
    startTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "expected a time as HH:MM")
      .nullable()
      .optional(),
    durationMin: z.number().int().min(1).nullable().optional().describe("estimated minutes"),
    repeat: z.string().nullable().optional().describe('such as "every week", "every 2 months" or "every 3 days when done"'),
    reason: z.string().nullable().optional(),
    flagged: z.boolean().optional(),
    someday: z.boolean().optional(),
    addTags: tagList.optional().describe("the user's own tags"),
    removeTags: tagList.optional(),
  },
  output: taskResult,
  async run(w, args) {
    const ctx = w.context();
    const { task, expectText: expected, ...fields } = args;
    if (Object.values(fields).every((v) => v === undefined)) return fail(400, "nothing to change: pass at least one field");
    const add = cleanTags(args.addTags, ctx);
    if (!add.ok) return add;
    const remove = cleanTags(args.removeTags, ctx);
    if (!remove.ok) return remove;
    const bad =
      (args.text !== undefined ? badText(args.text) : null) ??
      badDate(args.due, args.defer) ??
      badReason(args.reason) ??
      (args.repeat != null && !parseRepeat(args.repeat) ? fail(400, `"${args.repeat}" is not a repeat rule; try "every week" or "every 3 days when done"`) : null);
    if (bad) return bad;

    const patch: TaskPatch = { ...fields, repeat: args.repeat?.trim() ?? args.repeat, reason: args.reason?.trim() ?? args.reason, addTags: add.tags, removeTags: remove.tags };
    const e = await editTask(w, task, expected, (lines, at) => {
      lines[at.line] = patchTaskLine(at.raw, at.task, patch, ctx.settings);
    });
    if (!e.ok) return e;
    return taskResponse(w, [e], { path: e.path, line: e.at.line }, { relocatedFrom: e.at.relocatedFrom });
  },
});

// --- W4 ---------------------------------------------------------------------

const moveTask = writeOp({
  name: "gtd_move_task",
  route: "/gtd/task/move/",
  method: "POST",
  destructive: true,
  title: "Move a GTD task to a project",
  description:
    "Move a task into an active project, for example to file an inbox task. Only that one line moves: subtasks stay behind, so " +
    "move them one by one. With leaveLink the source note keeps a plain bullet linking to the task, which suits meeting and " +
    `daily notes. ${CONFLICT_RULES} ${RESULT_RULES}`,
  input: {
    task: taskRef,
    expectText,
    toProject: z.string().min(1).describe("active project: note path, member note path, or exact name"),
    position: z.enum(["top", "bottom"]).optional().describe("where in the project's list; default is the user's setting"),
    leaveLink: z.boolean().optional().describe("leave a link to the task in the source note; default false"),
  },
  output: taskResult,
  async run(w, args) {
    const ctx = w.context();
    const target = activeProject(ctx, args.toProject);
    if (!target.ok) return target;
    const to = target.project.path;
    const from = resolveRef(ctx, args.task);
    if (!from.ok) return from;
    const path = from.ref.path;
    if (path === to) return fail(400, `The task is already in "${target.project.name}"`);

    const source = await w.read(path);
    if (source === null) return fail(404, `No note "${path}"`);
    const at = locateTask(source, from.ref, args.expectText);
    if (!at.ok) return conflict(path, at);
    const halves = moveTaskLines(at.raw, at.task, args.leaveLink ? (id) => w.blockLink(to, path, id) : undefined);

    // target first, then source: a duplicate beats a lost task
    let before = "";
    const added = await w.process(to, (c) => insertTaskLine((before = c), halves.moved, args.position ?? w.insertPosition));
    if (added === null) return fail(404, `No note "${to}"`);
    const line = insertedAt(before, added);

    let removed = false;
    const left = await w.process(path, (c) => {
      const lines = c.split("\n");
      if (lines[at.line] !== at.raw) return c;
      if (halves.source === null) lines.splice(at.line, 1);
      else lines[at.line] = halves.source;
      removed = true;
      return lines.join("\n");
    });
    if (!removed || left === null) {
      await settled(w, [{ path: to, content: added }]);
      return fail(409, `The task was added to "${target.project.name}", but "${path}" changed meanwhile, so the original is still there. Check for a duplicate; don't repeat the move.`, {
        created: taskAt(w.context(), to, line),
      });
    }
    return taskResponse(w, [{ path: to, content: added }, { path, content: left }], { path: to, line }, { relocatedFrom: at.relocatedFrom });
  },
});

// --- W5, W6 -----------------------------------------------------------------

const projectInput = z.string().min(1).describe("project note path, member note path, or exact project name (case-insensitive)");
const projectResult = {
  ...today,
  project: projectSummarySchema.nullable().describe("the project after the write; null when indexed is false"),
  path: z.string(),
  indexed: z.boolean(),
};

async function editProject(w: WriteContext, ref: string, edit: (fm: Record<string, unknown>) => void, done: (p: Project) => boolean) {
  const r = resolveOrFail(w.context(), ref);
  if (!r.ok) return r;
  const { path } = r.project;
  if (!(await w.processFrontMatter(path, edit))) return fail(404, `No note "${path}"`);
  const indexed = await w.waitUntil(() => {
    const p = w.context().get(path);
    return !!p && done(p);
  }, INDEX_TIMEOUT_MS);
  const ctx = w.context();
  const p = indexed ? ctx.get(path) : undefined;
  return ok({ today: ctx.today, project: p ? toProjectSummary(p, ctx, new Availability(ctx.today)) : null, path, indexed });
}

const markReviewed = writeOp({
  name: "gtd_mark_reviewed",
  route: "/gtd/project/review/",
  method: "POST",
  destructive: false,
  title: "Mark a GTD project reviewed",
  description:
    "Record that a project was reviewed today, like the Review view's button, so it leaves gtd_review until its review " +
    "interval has passed again. Only call it once the user has actually been through the project.",
  input: { project: projectInput },
  output: projectResult,
  run(w, args) {
    const day = w.context().today;
    return editProject(w, args.project, (fm) => markReviewedFm(fm, day), (p) => p.lastReviewed === day);
  },
});

const setProjectStatus = writeOp({
  name: "gtd_set_project_status",
  route: "/gtd/project/status/",
  method: "POST",
  destructive: false,
  title: "Set a GTD project's status",
  description:
    "Make a project active, on-hold, someday, completed or dropped. Only active projects offer next actions. Its tasks are left " +
    "as they are, and the note isn't archived.",
  input: { project: projectInput, status: projectStatus },
  output: projectResult,
  run(w, args) {
    return editProject(w, args.project, (fm) => setProjectStatusFm(fm, args.status), (p) => p.status === args.status);
  },
});

export const WRITE_OPERATIONS: WriteOperation[] = [captureTask, setTaskState, updateTask, moveTask, markReviewed, setProjectStatus];
