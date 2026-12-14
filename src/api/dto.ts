import { Project, Task } from "../types";
import { availableTasks, datedActionable, isDueForReview, isSomedayTask, nextAction } from "../engine";
import { lastProgressDate, stalledState, StalledKind } from "../stalled";
import { ApiContext } from "./context";

// Plain-JSON shapes the API returns. Every field is always present (null when
// unset) so clients and output schemas never have to guess.

export type TaskStatus = "todo" | "in-progress" | "done" | "dropped";

export interface ContainerRef {
  name: string;
  path: string;
  kind: "project" | "inbox";
}

export interface TaskDto {
  id: string; // `${path}:${line}`: identity for future write operations
  blockId: string | null;
  text: string;
  path: string;
  line: number;
  indent: number;
  project: ContainerRef;
  status: TaskStatus;
  available: boolean;
  due: string | null;
  dueFromFile: boolean;
  overdue: boolean;
  defer: string | null;
  startTime: string | null;
  durationMin: number | null;
  repeat: string | null;
  flagged: boolean;
  important: boolean;
  someday: boolean;
  tags: string[];
  completedOn: string | null;
  cancelledOn: string | null;
  reason: string | null;
}

export interface StalledDto {
  kind: StalledKind;
  reason: string;
  until: string | null;
}

export interface ProjectSummaryDto {
  name: string;
  path: string;
  status: Project["status"];
  flow: Project["flow"];
  members: string[];
  openTasks: number;
  availableTasks: number;
  overdueTasks: number;
  nextAction: TaskDto | null;
  stalled: StalledDto | null;
  reviewInterval: string | null;
  lastReviewed: string | null;
  dueForReview: boolean;
  lastProgress: string | null;
}

// Availability per container, computed once per API call: availableTasks walks
// the whole project tree, and most operations ask about many of its tasks.
export class Availability {
  private cache = new Map<Project, Set<Task>>();
  constructor(private today: string) {}
  of(p: Project): Set<Task> {
    let s = this.cache.get(p);
    if (!s) {
      s = new Set(availableTasks(p, this.today));
      this.cache.set(p, s);
    }
    return s;
  }
}

export function containerRef(p: Project): ContainerRef {
  return { name: p.name, path: p.path, kind: p.kind === "inbox" ? "inbox" : "project" };
}

export function taskStatus(t: Task): TaskStatus {
  if (t.dropped) return "dropped";
  if (t.done) return "done";
  if (t.inProgress) return "in-progress";
  return "todo";
}

export function taskId(container: Project, t: Task): string {
  return `${t.path ?? container.path}:${t.line}`;
}

export function toTaskDto(t: Task, container: Project, ctx: ApiContext, avail: Availability): TaskDto {
  const { flagTag, importantTag } = ctx.settings;
  return {
    id: taskId(container, t),
    blockId: t.blockId ?? null,
    text: t.text,
    path: t.path ?? container.path,
    line: t.line,
    indent: t.indent,
    project: containerRef(container),
    status: taskStatus(t),
    available: avail.of(container).has(t),
    due: t.due ?? null,
    dueFromFile: !!t.dueFromFile,
    overdue: !t.done && !!t.due && t.due < ctx.today,
    defer: t.defer ?? null,
    startTime: t.startTime ?? null,
    durationMin: t.durationMin ?? null,
    repeat: t.repeat ?? null,
    flagged: t.tags.includes(flagTag),
    important: t.tags.includes(importantTag),
    someday: isSomedayTask(t),
    tags: [...t.tags],
    completedOn: t.completedOn ?? null,
    cancelledOn: t.cancelledOn ?? null,
    reason: t.reason ?? null,
  };
}

// overdue tasks as the status-bar badge counts them (overdueCount), per project
export function overdueIn(p: Project, today: string): number {
  if (p.status !== "active") return 0;
  let n = 0;
  p.tasks.forEach((t, i) => {
    if (datedActionable(p.tasks, i) && t.due && t.due < today) n++;
  });
  return n;
}

export function toProjectSummary(p: Project, ctx: ApiContext, avail: Availability): ProjectSummaryDto {
  const today = ctx.today;
  const next = nextAction(p, today);
  const stalled = stalledState(p, today);
  return {
    name: p.name,
    path: p.path,
    status: p.status,
    flow: p.flow,
    members: [...(p.members ?? [])],
    openTasks: p.tasks.filter((t) => !t.done).length,
    availableTasks: avail.of(p).size,
    overdueTasks: overdueIn(p, today),
    nextAction: next ? toTaskDto(next, p, ctx, avail) : null,
    stalled: stalled ? { kind: stalled.kind, reason: stalled.reason, until: stalled.until ?? null } : null,
    reviewInterval: p.reviewInterval ?? null,
    lastReviewed: p.lastReviewed ?? null,
    dueForReview: isDueForReview(p, today),
    lastProgress: lastProgressDate(p) ?? null,
  };
}
