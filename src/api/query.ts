import { Project, Task } from "../types";
import { projectNotes } from "../selectors";
import { ApiContext } from "./context";
import { addInterval, datedActionable, isSomedayTask } from "../engine";
import { inFolder, tagMatches, Perspective, somedayModeOf, SomedayMode } from "../perspectives";
import { Availability } from "./dto";

export interface ProjectCandidate {
  name: string;
  path: string;
}

export type ResolveResult =
  | { ok: true; project: Project }
  | { ok: false; error: "not-found" | "ambiguous"; candidates: ProjectCandidate[] };

const cand = (p: Project): ProjectCandidate => ({ name: p.name, path: p.path });

// A project reference as a client would give it: the hub note's path, a member
// note's path (either with or without ".md"), or the project's exact name
// (case-insensitive). Unknown names come back with near matches as candidates.
export function resolveProject(ctx: ApiContext, ref: string): ResolveResult {
  const r = ref.trim();
  for (const path of [r, r.endsWith(".md") ? "" : r + ".md"]) {
    const p = path ? ctx.get(path) : undefined;
    if (p) return { ok: true, project: p };
  }
  const projects = projectNotes(ctx.snapshot);
  const lower = r.toLowerCase();
  const exact = projects.filter((p) => p.name.toLowerCase() === lower);
  if (exact.length === 1) return { ok: true, project: exact[0] };
  if (exact.length > 1) return { ok: false, error: "ambiguous", candidates: exact.map(cand) };
  const near = lower ? projects.filter((p) => p.name.toLowerCase().includes(lower)) : [];
  return { ok: false, error: "not-found", candidates: near.map(cand) };
}

// ---------------------------------------------------------------------------
// Task query: gtd-flow's Perspective filter model as an API, plus date ranges.
// With only perspective fields set it returns exactly what runPerspective does
// (pinned by tests/apiParity.test.ts); `overdue` returns exactly what the
// status-bar badge counts (overdueCount).

export type QueryState = "open" | "done";
export type QuerySort = "due" | "project" | "note";
export type QueryGroupBy = "project" | "tag" | "due";

export interface TaskQuery {
  state?: QueryState; // default "open"
  project?: Project; // resolved: only this project's tasks
  projectContains?: string; // perspective-style name substring (internal, for parity)
  folder?: string;
  tag?: string;
  flagged?: boolean;
  important?: boolean;
  availableOnly?: boolean;
  someday?: SomedayMode; // default "exclude"
  dueWithin?: number; // open: due on/before today+N (overdue included); done: closed within N days
  dueFrom?: string; // inclusive; for done queries, the closed date
  dueTo?: string; // inclusive
  overdue?: boolean; // open only: due before today, counted as the overdue badge does
  hasDue?: boolean;
  sort?: QuerySort;
  limit?: number; // default 500
}

export interface QueryItem {
  project: Project;
  task: Task;
}

export interface QueryResult {
  count: number; // matches before the limit
  truncated: boolean;
  items: QueryItem[];
}

export const DEFAULT_LIMIT = 500;

function shiftDays(iso: string, days: number): string {
  return addInterval(iso, `${days}d`) ?? iso;
}
function minusDays(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export function hasDateFilter(q: TaskQuery): boolean {
  return !!(q.dueWithin || q.dueFrom || q.dueTo || q.overdue);
}

export function queryTasks(ctx: ApiContext, q: TaskQuery, avail = new Availability(ctx.today)): QueryResult {
  const today = ctx.today;
  const done = q.state === "done";
  const mode: SomedayMode = q.someday ?? "exclude";
  const { flagTag, importantTag } = ctx.settings;
  const horizon = q.dueWithin && q.dueWithin > 0 ? shiftDays(today, q.dueWithin) : "";
  const closedSince = done && q.dueWithin && q.dueWithin > 0 ? minusDays(today, q.dueWithin) : "";

  const items: QueryItem[] = [];
  for (const project of ctx.snapshot) {
    if (q.project && project !== q.project) continue;
    if (q.projectContains && !project.name.toLowerCase().includes(q.projectContains.toLowerCase())) continue;
    if (q.folder && !inFolder(project.path, q.folder)) continue;

    let pool: Task[];
    if (done) {
      pool = project.tasks.filter((t) => t.done);
    } else {
      const open = project.tasks.filter((t) => !t.done);
      const active = project.status === "active";
      let actionable = active ? open.filter((t) => !isSomedayTask(t)) : [];
      if (q.availableOnly) {
        const a = avail.of(project);
        actionable = actionable.filter((t) => a.has(t));
      }
      const parked =
        mode === "exclude" ? [] : project.status === "someday" ? open : active ? open.filter(isSomedayTask) : [];
      pool = mode === "only" ? parked : [...actionable, ...parked];
    }

    for (const task of pool) {
      if (q.flagged && !task.tags.includes(flagTag)) continue;
      if (q.important && !task.tags.includes(importantTag)) continue;
      if (q.tag && !tagMatches(task.tags, q.tag)) continue;
      if (q.hasDue !== undefined && !!task.due !== q.hasDue) continue;
      if (done) {
        const closed = task.completedOn ?? task.cancelledOn;
        if (closedSince && (!closed || closed < closedSince)) continue;
        if (q.dueFrom && (!closed || closed < q.dueFrom)) continue;
        if (q.dueTo && (!closed || closed > q.dueTo)) continue;
      } else {
        if (horizon && (!task.due || task.due > horizon)) continue;
        if (q.dueFrom && (!task.due || task.due < q.dueFrom)) continue;
        if (q.dueTo && (!task.due || task.due > q.dueTo)) continue;
        if (q.overdue) {
          const i = project.tasks.indexOf(task);
          if (project.status !== "active" || !task.due || task.due >= today || !datedActionable(project.tasks, i)) continue;
        }
      }
      items.push({ project, task });
    }
  }

  sortItems(items, q.sort ?? (hasDateFilter(q) ? "due" : "project"), done);
  const limit = q.limit ?? DEFAULT_LIMIT;
  return { count: items.length, truncated: items.length > limit, items: items.slice(0, limit) };
}

function sortItems(items: QueryItem[], sort: QuerySort, done: boolean): void {
  const order = new Map(items.map((it, i) => [it, i]));
  const stable = (a: QueryItem, b: QueryItem) => order.get(a)! - order.get(b)!;
  const pathOf = (it: QueryItem) => it.task.path ?? it.project.path;
  const dateOf = (it: QueryItem) => (done ? it.task.completedOn ?? it.task.cancelledOn : it.task.due) ?? "￿";
  if (sort === "due") items.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || stable(a, b));
  else if (sort === "project") items.sort((a, b) => a.project.name.localeCompare(b.project.name) || stable(a, b));
  else items.sort((a, b) => pathOf(a).localeCompare(pathOf(b)) || a.task.line - b.task.line);
}

export interface QueryGroup {
  key: string;
  items: QueryItem[];
}

// The grouping runPerspective uses, so a perspective and its query group alike.
export function groupItems(items: QueryItem[], by: QueryGroupBy, ctx: ApiContext): QueryGroup[] {
  const { flagTag, importantTag } = ctx.settings;
  const groups = new Map<string, QueryItem[]>();
  const add = (key: string, it: QueryItem) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(it);
  };
  for (const it of items) {
    if (by === "project") add(it.project.name, it);
    else if (by === "due") add(it.task.due ?? "no due date", it);
    else {
      const tags = it.task.tags.filter((t) => t !== flagTag && t !== importantTag && t !== "sequential" && t !== "parallel");
      const roots = new Set(tags.map((t) => t.split("/")[0]));
      if (roots.size === 0) add("untagged", it);
      else for (const r of roots) add("#" + r, it);
    }
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, items]) => ({ key, items }));
}

// A saved perspective as a query: same filters, no limit.
export function perspectiveToQuery(p: Perspective): TaskQuery {
  return {
    state: p.done ? "done" : "open",
    projectContains: p.project || undefined,
    folder: p.folder || undefined,
    tag: p.tag || undefined,
    flagged: p.flagged,
    important: !!p.important,
    availableOnly: p.availableOnly,
    someday: somedayModeOf(p),
    dueWithin: p.dueWithin > 0 ? p.dueWithin : undefined,
    limit: Number.MAX_SAFE_INTEGER,
  };
}
