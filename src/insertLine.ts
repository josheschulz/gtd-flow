import { parseTaskLine } from "./parser";

export type InsertPosition = "top" | "bottom";

const ARCHIVE_HEADING_RE = /^##+\s+Archive\s*$/;

// first line of the ## Archive section, or the end of the note
export function archiveStart(lines: string[]): number {
  const i = lines.findIndex((l) => ARCHIVE_HEADING_RE.test(l));
  return i === -1 ? lines.length : i;
}

const indentWidth = (line: string): number => line.length - line.trimStart().length;

// Insert a task next to an existing one: "after" = a sibling below the anchor's
// whole subtree (its notes and subtasks), "child" = the anchor's last subtask.
// Returns the new content and the line the task landed on.
export function insertNear(content: string, anchor: number, line: string, where: "after" | "child"): { content: string; line: number } {
  const lines = content.split("\n");
  const own = lines[anchor].match(/^\s*/)![0];
  let end = anchor + 1;
  while (end < lines.length && lines[end].trim() !== "" && indentWidth(lines[end]) > own.length) end++;
  let indent = own;
  if (where === "child") {
    const child = lines.slice(anchor + 1, end).find((l, i) => parseTaskLine(l, i));
    indent = child ? child.match(/^\s*/)![0] : own + indentUnit(lines);
  }
  lines.splice(end, 0, indent + line);
  return { content: lines.join("\n"), line: end };
}

// one level of nesting as this note writes it; a tab (Obsidian's default) when
// nothing in it is nested yet
function indentUnit(lines: string[]): string {
  const nested = lines.find((l, i) => /^\s+/.test(l) && parseTaskLine(l, i));
  return nested && !nested.startsWith("\t") ? nested.match(/^ +/)![0] : "\t";
}

// "bottom" = after the last active task (always above ## Archive);
// "top" = before the first task; falls back to bottom when there are none
export function insertTaskLine(content: string, line: string, pos: InsertPosition): string {
  const lines = content.split("\n");
  const limit = archiveStart(lines);

  let at = -1;
  if (pos === "top") {
    for (let i = 0; i < limit; i++) {
      if (parseTaskLine(lines[i], i)) {
        at = i;
        break;
      }
    }
  }
  if (at === -1) {
    // after the last task line before the archive; else end of pre-archive body
    at = limit;
    for (let i = limit - 1; i >= 0; i--) {
      if (parseTaskLine(lines[i], i)) {
        at = i + 1;
        break;
      }
      if (lines[i].trim() !== "") {
        at = i + 1;
        break;
      }
    }
  }
  lines.splice(at, 0, line);
  return lines.join("\n");
}
