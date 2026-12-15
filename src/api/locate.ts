import { Task } from "../types";
import { parseTaskLine } from "../parser";
import { archiveStart } from "../insertLine";

// Finding the task a write is meant for. Clients name a task by where they last
// saw it plus its text; notes change in between, so the text decides.

export type TaskRef = { path: string; line: number } | { path: string; blockId: string };

// `path:line` (TaskDto.id) or `path#^blockId`
export function parseTaskRef(ref: string): TaskRef | null {
  const block = ref.trim().match(/^(.+)#\^([A-Za-z0-9-]+)$/);
  if (block) return { path: block[1], blockId: block[2] };
  const at = ref.trim().match(/^(.+):(\d+)$/);
  return at ? { path: at[1], line: parseInt(at[2], 10) } : null;
}

export type Located =
  | { ok: true; line: number; raw: string; task: Task; relocatedFrom: string | null }
  | { ok: false; message: string; current: string | null; matches: Task[] };

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

// The line a reference means in `content`. A block id or line whose text is
// `expectText` wins. A `path:line` that no longer fits moves to the one open
// task with that text, since earlier writes shift lines; with none or several,
// it's a conflict. The ## Archive section is never written to.
export function locateTask(content: string, ref: TaskRef, expectText: string): Located {
  const lines = content.split("\n");
  const tasks: Task[] = [];
  const limit = archiveStart(lines);
  for (let i = 0; i < limit; i++) {
    const t = parseTaskLine(lines[i], i);
    if (t) tasks.push(t);
  }
  const found = (task: Task, relocatedFrom: string | null = null): Located => ({ ok: true, line: task.line, raw: lines[task.line], task, relocatedFrom });

  if ("blockId" in ref) {
    const hits = tasks.filter((t) => t.blockId === ref.blockId);
    if (hits.length === 1 && same(hits[0].text, expectText)) return found(hits[0]);
    if (hits.length === 1) return { ok: false, message: "That task's text has changed; read it again", current: hits[0].text, matches: [] };
    const message = hits.length ? `Several tasks have the block id ^${ref.blockId}` : `No task has the block id ^${ref.blockId}; read the note's tasks again`;
    return { ok: false, message, current: null, matches: hits };
  }

  const at = tasks.find((t) => t.line === ref.line);
  if (at && same(at.text, expectText)) return found(at);
  const matches = tasks.filter((t) => !t.done && same(t.text, expectText));
  if (matches.length === 1) return found(matches[0], `${ref.path}:${ref.line}`);
  const message = matches.length
    ? `The task isn't at line ${ref.line} any more, and several open tasks have that text; pass the id of the one you mean`
    : "No such task at that line any more; read the note's tasks again";
  return { ok: false, message, current: at?.text ?? null, matches };
}
