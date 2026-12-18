import { describe, it, expect } from "vitest";
import { locateTask, parseTaskRef } from "../src/api/locate";

const note = ["# Notes", "- [ ] one #home 📅 2026-06-12", "- [ ] two ^abc", "- [x] three ✅ 2026-06-01", "- [ ] dup", "- [ ] dup", "## Archive", "- [ ] old"].join("\n");
const at = (line: number, text: string) => locateTask(note, { path: "n.md", line }, text);

describe("parseTaskRef", () => {
  it("reads ids and block ids, even in awkward paths", () => {
    expect(parseTaskRef("a/b.md:12")).toEqual({ path: "a/b.md", line: 12 });
    expect(parseTaskRef("a: b/10:30 sync.md:0")).toEqual({ path: "a: b/10:30 sync.md", line: 0 });
    expect(parseTaskRef("C# notes.md#^gtd-1")).toEqual({ path: "C# notes.md", blockId: "gtd-1" });
  });
  it("refuses anything else", () => {
    for (const bad of ["", "a.md", "a.md:", "a.md:x", ":3", "a.md#^", "a.md#heading"]) expect(parseTaskRef(bad), bad).toBeNull();
  });
});

describe("locateTask", () => {
  it("accepts a line whose text matches, open or done", () => {
    expect(at(1, "one")).toMatchObject({ ok: true, line: 1, relocatedFrom: null });
    expect(at(3, " three ")).toMatchObject({ ok: true, line: 3 });
  });
  it("relocates to the only open task with that text", () => {
    expect(at(4, "one")).toMatchObject({ ok: true, line: 1, relocatedFrom: "n.md:4" });
    expect(at(0, "one")).toMatchObject({ ok: true, line: 1 }); // the old line isn't a task now
    expect(at(99, "two")).toMatchObject({ ok: true, line: 2 });
  });
  it("picks the addressed one among duplicates, and conflicts when neither is addressed", () => {
    expect(at(5, "dup")).toMatchObject({ ok: true, line: 5 });
    const r = at(1, "dup");
    expect(r).toMatchObject({ ok: false, current: "one" });
    expect(!r.ok && r.matches.map((t) => t.line)).toEqual([4, 5]);
  });
  it("never relocates to a done task, and reports what's there", () => {
    expect(at(1, "three")).toMatchObject({ ok: false, current: "one", matches: [] });
    expect(at(0, "nope")).toMatchObject({ ok: false, current: null });
  });
  it("finds a block id wherever it is, but still checks the text", () => {
    const by = (blockId: string, text: string) => locateTask(note, { path: "n.md", blockId }, text);
    expect(by("abc", "two")).toMatchObject({ ok: true, line: 2, relocatedFrom: null });
    expect(by("abc", "one")).toMatchObject({ ok: false, current: "two" });
    expect(by("zzz", "two")).toMatchObject({ ok: false, current: null });
  });
  it("leaves the archive alone", () => {
    expect(at(7, "old")).toMatchObject({ ok: false });
  });
});
