import { describe, it, expect } from "vitest";
import { parseTaskLine } from "../src/parser";
import { serializeTask, stateOf } from "../src/serialize";
import { editedSystemTags, moveTaskLines } from "../src/taskWrite";
import { editedTaskLine, newTaskLine, patchTaskLine, TaskPatch } from "../src/taskEdit";
import { insertNear } from "../src/insertLine";
import { markReviewedFm, setProjectStatusFm } from "../src/projectFrontmatter";
import { DEFAULT_SETTINGS } from "../src/settingsData";

const TAGS = { flagTag: "flag", somedayTag: "someday" };
const patch = (raw: string, p: TaskPatch) => patchTaskLine(raw, parseTaskLine(raw, 0)!, p, TAGS);

const LINES = [
  "- [ ] plain",
  "  - [/] nested @call #home/phone with Sam 🛫 2026-06-01 📅 2026-06-12",
  "- [ ] water plants #flag 🔁 every week 📅 2026-06-12 ⏰ 09:00 ⏱ 1h30m",
  "- [-] dropped #someday 💬 no time ❌ 2026-06-10",
  "- [x] finished #important #sequential ✅ 2026-06-10",
];

describe("editedTaskLine", () => {
  // the field assembly EditTaskModal.save had before it was extracted
  it("writes what the edit modal always wrote", () => {
    for (const raw of LINES) {
      const t = parseTaskLine(raw, 0)!;
      const state = stateOf(t);
      const flagged = t.tags.includes("flag");
      const someday = t.tags.includes("someday");
      const text = t.inlineText!;
      const old = serializeTask({
        indent: t.indent, done: t.done, dropped: state === "dropped", inProgress: state === "in-progress",
        completedOn: state === "done" ? t.completedOn : undefined, cancelledOn: state === "dropped" ? t.cancelledOn : undefined,
        text, tags: editedSystemTags(t.tags, { tag: "flag", on: flagged }, { tag: "someday", on: someday }),
        repeat: t.repeat, defer: t.defer, due: t.due, durationMin: t.durationMin, startTime: t.startTime, reason: t.reason,
      });
      const edit = { text, state, repeat: t.repeat, defer: t.defer, due: t.due, durationMin: t.durationMin, startTime: t.startTime, reason: t.reason, flagged, someday };
      expect(editedTaskLine(t, edit, TAGS, "2026-06-11")).toBe(old);
      expect(patch(raw, { text })).toBe(old); // and the API writes the same
    }
  });
});

describe("patchTaskLine", () => {
  it("sets, clears and leaves fields", () => {
    const raw = LINES[2];
    expect(patch(raw, { due: "2026-06-20" })).toBe("- [ ] water plants #flag 🔁 every week 📅 2026-06-20 ⏰ 09:00 ⏱ 1h30m");
    expect(patch(raw, { due: null, repeat: null, startTime: null, durationMin: null, flagged: false })).toBe("- [ ] water plants");
    expect(patch("- [ ] a", { defer: "2026-07-01", someday: true, durationMin: 45, reason: "why" })).toBe("- [ ] a #someday 🛫 2026-07-01 ⏱ 45m 💬 why");
  });
  it("edits the user's own tags only", () => {
    expect(patch("- [ ] call #home Sam #flag", { addTags: ["phone", "home"] })).toBe("- [ ] call #home Sam #phone #flag");
    expect(patch("- [ ] call #home #home/desk", { removeTags: ["home"] })).toBe("- [ ] call #home/desk");
  });
  it("keeps what the modal can't represent", () => {
    expect(patch("\t* [ ] deep 🔺 ➕ 2026-01-01 💬 soon ^abc", { due: "2026-06-20" })).toBe("\t* [ ] deep 🔺 ➕ 2026-01-01 📅 2026-06-20 💬 soon ^abc");
    const back = parseTaskLine(patch("- [ ] x 🔺 ^abc", { reason: "r" }), 0)!;
    expect(back).toMatchObject({ text: "x", reason: "r", blockId: "abc" });
  });
  it("doesn't invent a completion date", () => {
    expect(patch("- [x] old", { text: "older" })).toBe("- [x] older");
  });
});

describe("line helpers", () => {
  it("newTaskLine writes what the capture modal did", () => {
    expect(newTaskLine({ text: "a", defer: "2026-06-01", due: "2026-06-02" })).toBe("- [ ] a 🛫 2026-06-01 📅 2026-06-02");
  });
  it("moveTaskLines", () => {
    const raw = "  - [ ] call #home 📅 2026-06-12 ^id1";
    const t = parseTaskLine(raw, 0)!;
    expect(moveTaskLines(raw, t)).toEqual({ moved: raw.trim(), source: null });
    expect(moveTaskLines(raw, t, (id) => `[[P#^${id}]]`)).toEqual({ moved: raw.trim(), source: "  - call #home → [[P#^id1]]" });
    const fresh = moveTaskLines("- [ ] b", parseTaskLine("- [ ] b", 0)!, (id) => id);
    expect(fresh.moved).toBe(`- [ ] b ^${fresh.source!.split("→ ")[1]}`);
  });
  it("insertNear places siblings and children, in the note's own indent style", () => {
    const doc = "- [ ] a\n\t- [ ] a1\n\t- a note\n- [ ] b\n\ntext";
    expect(insertNear(doc, 0, "- [ ] n", "after")).toEqual({ content: "- [ ] a\n\t- [ ] a1\n\t- a note\n- [ ] n\n- [ ] b\n\ntext", line: 3 });
    expect(insertNear(doc, 0, "- [ ] n", "child").content.split("\n")[3]).toBe("\t- [ ] n");
    expect(insertNear(doc, 3, "- [ ] n", "child").content.split("\n")[4]).toBe("\t- [ ] n");
    expect(insertNear("- [ ] a\n  - [ ] a1\n- [ ] b", 2, "- [ ] n", "child").content).toBe("- [ ] a\n  - [ ] a1\n- [ ] b\n  - [ ] n");
    expect(insertNear("- [ ] a", 0, "- [ ] n", "child").content).toBe("- [ ] a\n\t- [ ] n");
  });
  it("frontmatter edits touch only their own key", () => {
    const fm: Record<string, unknown> = { type: "project", color: "#fff" };
    markReviewedFm(fm, "2026-06-11");
    setProjectStatusFm(fm, "on-hold");
    expect(fm).toEqual({ type: "project", color: "#fff", "last-reviewed": "2026-06-11", status: "on-hold" });
  });
  it("the write API is off by default, the read API on", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ exposeApi: true, exposeWriteApi: false });
    expect({ ...DEFAULT_SETTINGS, ...{ exposeApi: true } }.exposeWriteApi).toBe(false); // settings saved before the key existed
  });
});
