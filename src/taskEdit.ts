import { Task } from "./types";
import { serializeTask, stateOf, TaskState } from "./serialize";
import { editedSystemTags } from "./taskWrite";

// Building task lines from field values: what the edit modal, the capture modal
// and the write API share.

export interface TaskEdit {
  text: string; // with the user's own #tags where they were written
  state: TaskState;
  defer?: string;
  due?: string;
  startTime?: string;
  durationMin?: number;
  repeat?: string;
  reason?: string;
  flagged: boolean;
  someday: boolean;
}

export interface EditTags {
  flagTag: string;
  somedayTag: string;
}

// Rebuild a task's line from edited values. `today` stamps a closed task that
// has no closing date yet; without it such a task stays undated.
export function editedTaskLine(task: Task, e: TaskEdit, t: EditTags, today?: string): string {
  return serializeTask({
    indent: task.indent,
    done: e.state === "done" || e.state === "dropped",
    dropped: e.state === "dropped",
    inProgress: e.state === "in-progress",
    completedOn: e.state === "done" ? task.completedOn ?? today : undefined,
    cancelledOn: e.state === "dropped" ? task.cancelledOn ?? today : undefined,
    text: e.text,
    tags: editedSystemTags(task.tags, { tag: t.flagTag, on: e.flagged }, { tag: t.somedayTag, on: e.someday }),
    repeat: e.repeat,
    defer: e.defer,
    due: e.due,
    durationMin: e.durationMin,
    startTime: e.startTime,
    reason: e.reason,
  });
}

// a new open task, unindented
export function newTaskLine(f: { text: string; tags?: string[]; defer?: string; due?: string }): string {
  return serializeTask({ indent: 0, done: false, text: f.text, tags: f.tags ?? [], defer: f.defer, due: f.due });
}

// A partial edit: a missing field stays as it is, null clears it.
export interface TaskPatch {
  text?: string;
  due?: string | null;
  defer?: string | null;
  startTime?: string | null;
  durationMin?: number | null;
  repeat?: string | null;
  reason?: string | null;
  flagged?: boolean;
  someday?: boolean;
  addTags?: string[]; // the user's own tags, without #
  removeTags?: string[];
}

const PRIORITY_RE = /[🔺⏫🔼🔽⏬]/u;
const CREATED_RE = /➕ *\d{4}-\d{2}-\d{2}/u;
const SCHEDULED_RE = /⏳ *\d{4}-\d{2}-\d{2}/u;

// Apply a patch to a task line. For fields GTD Flow models the result is what
// the edit modal writes. A client can't see that a line also holds things the
// modal would drop (tab indents, a ^block-id, a Tasks-plugin priority or
// created date), so those are carried over rather than lost unannounced.
export function patchTaskLine(raw: string, task: Task, p: TaskPatch, t: EditTags): string {
  const pick = <V>(patched: V | null | undefined, current: V | undefined): V | undefined =>
    patched === undefined ? current : patched ?? undefined;

  let text = (p.text ?? task.inlineText ?? task.text).replace(/\s+/g, " ").trim();
  for (const tag of p.removeTags ?? []) {
    text = text.replace(new RegExp(`#${tag}(?![\\w/-])`, "g"), "").replace(/\s+/g, " ").trim();
  }
  for (const tag of p.addTags ?? []) {
    if (!new RegExp(`#${tag}(?![\\w/-])`).test(text)) text += ` #${tag}`;
  }
  // the extras go right after the text: after a 💬 reason they'd become part of it
  const extras = [raw.match(PRIORITY_RE)?.[0], raw.match(CREATED_RE)?.[0]];
  if (raw.includes("🛫") && p.defer !== null) extras.push(raw.match(SCHEDULED_RE)?.[0]); // a lone ⏳ is the defer date itself

  const line = editedTaskLine(
    task,
    {
      text: [text, ...extras].filter(Boolean).join(" "),
      state: stateOf(task),
      defer: pick(p.defer, task.defer),
      due: pick(p.due, task.dueFromFile ? undefined : task.due),
      startTime: pick(p.startTime, task.startTime),
      durationMin: pick(p.durationMin, task.durationMin),
      repeat: pick(p.repeat, task.repeat),
      reason: pick(p.reason, task.reason),
      flagged: p.flagged ?? task.tags.includes(t.flagTag),
      someday: p.someday ?? task.tags.includes(t.somedayTag),
    },
    t
  );
  const lead = raw.match(/^\s*[-*] /)![0];
  return lead + line.replace(/^\s*- /, "") + (task.blockId ? ` ^${task.blockId}` : "");
}
