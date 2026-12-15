import { describe, it, expect } from "vitest";
import { z } from "zod";
import { FakeNote, FakeVault } from "./apiFakeVault";
import { TODAY, YESTERDAY } from "./apiFixtures";
import { WRITE_OPERATIONS } from "../src/api/writeOps";
import { READ_OPERATIONS } from "../src/api/operations";
import { GtdApiBridge } from "../src/api/bridge";
import { completeLine } from "../src/taskWrite";
import { Ready } from "../src/ready";

const A = "GTD/Projects/Alpha.md";
const B = "GTD/Projects/Beta.md";
const HOLD = "GTD/Projects/Hold.md";
const IN = "Notes/Meeting.md";
const REPEAT = `- [ ] Water plants 🔁 every week 📅 ${YESTERDAY}`;

const notes = (): Record<string, FakeNote> => ({
  [A]: { fm: { type: "project", flow: "sequential", "review-interval": "1w" }, body: `# Alpha\n${REPEAT}\n- [ ] Second\n- [ ] Third #home\n\n## Archive\n- [x] Old ✅ 2026-01-01` },
  [B]: { fm: { type: "project" }, body: "- [ ] Group\n\t- [ ] Child\n- [ ] Solo" },
  [HOLD]: { fm: { type: "project", status: "on-hold" }, body: "- [ ] Waiting" },
  "Other/Beta.md": { fm: { type: "project" }, body: "" },
  [IN]: { body: "Talked to Sam\n- [ ] Send deck #work\n- [ ] Book room" },
  "Daily/2026-06-09.md": { body: "- [ ] Dated 🔁 every week" },
});
const vault = () => new FakeVault(notes());

async function run(v: FakeVault, name: string, args: Record<string, unknown>): Promise<any> {
  const o = WRITE_OPERATIONS.find((x) => x.name === name)!;
  const r = await o.run(v.writer(), z.object(o.input).strict().parse(args) as any);
  if (r.ok) z.object(o.output).strict().parse(r.data); // the output schema tells the truth
  return r;
}
const read = (v: FakeVault, name: string, args = {}): any => {
  const r: any = READ_OPERATIONS.find((o) => o.name === name)!.run(v.context(), args as any);
  return r.data;
};
async function refused(v: FakeVault, code: number, name: string, args: Record<string, unknown>) {
  const before = JSON.stringify([...v.notes]);
  const r = await run(v, name, args);
  expect(r.ok, JSON.stringify(args)).toBe(false);
  expect(r.error.code, r.error.message).toBe(code);
  expect(JSON.stringify([...v.notes])).toBe(before);
  return r.error;
}

describe("gtd_set_task_state", () => {
  it("completes a repeating task like a checkbox click", async () => {
    const v = vault();
    const { line, next } = completeLine(REPEAT, TODAY);
    const r = await run(v, "gtd_set_task_state", { task: `${A}:1`, expectText: "Water plants", state: "done" });
    expect(v.body(A).split("\n").slice(0, 4)).toEqual(["# Alpha", next, line, "- [ ] Second"]);
    expect(r.data).toMatchObject({ indexed: true, line: 2, raw: line, task: { id: `${A}:2`, status: "done" }, created: { id: `${A}:1`, status: "todo" } });
  });

  it("finds a later task by an id from before lines shifted", async () => {
    const v = vault();
    await run(v, "gtd_set_task_state", { task: `${A}:1`, expectText: "Water plants", state: "done" });
    const r = await run(v, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "in-progress" });
    expect(r.data).toMatchObject({ relocatedFrom: `${A}:2`, line: 3, raw: "- [/] Second" });
    v.notes.get(A)!.body = "- [ ] Twin\n- [ ] Twin\n- [ ] x";
    const e = await refused(v, 409, "gtd_set_task_state", { task: `${A}:2`, expectText: "Twin", state: "done" });
    expect(e.candidates.map((c: any) => c.id)).toEqual([`${A}:0`, `${A}:1`]);
    expect(e.current).toBe("x");
  });

  it("drops with a reason and reopens", async () => {
    const v = vault();
    const r = await run(v, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "dropped", reason: "not needed" });
    expect(r.data.raw).toBe(`- [-] Second 💬 not needed ❌ ${TODAY}`);
    expect(r.data.task).toMatchObject({ status: "dropped", reason: "not needed" });
    expect((await run(v, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "todo" })).data.task.status).toBe("todo");
  });

  it("keeps a reason given with done", async () => {
    const v = vault();
    const r = await run(v, "gtd_set_task_state", { task: `${A}:1`, expectText: "Water plants", state: "done", reason: "rained" });
    expect(r.data.task).toMatchObject({ reason: "rained", completedOn: TODAY });
    expect(r.data.created.reason).toBeNull();
  });

  it("repeats from a due date that comes from the note's name", async () => {
    const r = await run(vault(), "gtd_set_task_state", { task: "Daily/2026-06-09.md:0", expectText: "Dated", state: "done" });
    expect(r.data.created.due).toBe("2026-06-16");
  });

  it("refuses without touching the note", async () => {
    const v = vault();
    const e = await refused(v, 409, "gtd_set_task_state", { task: `${A}:2`, expectText: "Changed", state: "done" });
    expect(e.current).toBe("Second");
    await refused(v, 409, "gtd_set_task_state", { task: `${A}:6`, expectText: "Old", state: "todo" }); // archived
    await refused(v, 404, "gtd_set_task_state", { task: "Secret/x.md:0", expectText: "a", state: "done" });
    await refused(v, 400, "gtd_set_task_state", { task: "nonsense", expectText: "a", state: "done" });
    await refused(v, 400, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "dropped", reason: "a\n- [ ] b" });
    await run(v, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "done" });
    await refused(v, 409, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "done" });
  });

  it("reports success when the index lags", async () => {
    const v = vault();
    v.frozen = true;
    const r = await run(v, "gtd_set_task_state", { task: `${A}:2`, expectText: "Second", state: "in-progress" });
    expect(r.data).toMatchObject({ indexed: false, task: null, raw: "- [/] Second", path: A, line: 2 });
  });
});

describe("gtd_update_task", () => {
  const upd = (v: FakeVault, f: Record<string, unknown>) => run(v, "gtd_update_task", { task: `${A}:3`, expectText: "Third", ...f });
  it("sets and clears fields", async () => {
    const v = vault();
    const r = await upd(v, { due: "2026-06-20", defer: "2026-06-15", flagged: true, repeat: "every month", addTags: ["#phone"], removeTags: ["home"] });
    expect(r.data.raw).toBe("- [ ] Third #phone #flag 🔁 every month 🛫 2026-06-15 📅 2026-06-20");
    expect(r.data.task).toMatchObject({ due: "2026-06-20", flagged: true, tags: ["phone", "flag"] });
    expect((await upd(v, { due: null, defer: null, flagged: false, repeat: null })).data.raw).toBe("- [ ] Third #phone");
  });
  it("renames", async () => {
    expect((await upd(vault(), { text: "Renamed #work" })).data).toMatchObject({ raw: "- [ ] Renamed #work", task: { text: "Renamed" } });
  });
  it("refuses bad values and conflicts", async () => {
    const v = vault();
    const bad = [
      {}, { due: "2026-02-30" }, { repeat: "sometimes" }, { repeat: "" }, { reason: "" }, { text: "  " }, { text: "a\n## Archive" }, { text: "pay 📅 2026-01-01" },
      { text: "x #flag" }, { text: "x ^id" }, { text: "#home" }, { addTags: ["flag"] }, { addTags: ["important"] }, { removeTags: ["someday"] }, { addTags: ["two words"] }, { addTags: ["2026-01-01"] },
    ];
    for (const f of bad) await refused(v, 400, "gtd_update_task", { task: `${A}:3`, expectText: "Third", ...f });
    await refused(v, 409, "gtd_update_task", { task: `${A}:3`, expectText: "Thrid", due: null });
  });
});

describe("gtd_capture_task", () => {
  it("captures to the default note, whose id the next read resolves", async () => {
    const v = vault();
    const r = await run(v, "gtd_capture_task", { text: "X", due: "2026-12-18" });
    expect(v.body(v.captureNote)).toContain("- [ ] X 📅 2026-12-18");
    expect(read(v, "gtd_query_tasks", { dueFrom: "2026-12-18", dueTo: "2026-12-18" }).tasks[0].id).toBe(r.data.task.id);
  });
  it("captures into a project, above the archive, at the configured end", async () => {
    const v = vault();
    const r = await run(v, "gtd_capture_task", { text: "New", project: "alpha", tags: ["home"], flagged: true });
    expect(r.data).toMatchObject({ path: A, line: 4, raw: "- [ ] New #home #flag" });
    v.insertPosition = "top";
    expect((await run(v, "gtd_capture_task", { text: "First", project: A })).data.line).toBe(1);
  });
  it("places a sibling after a whole subtree, and a child last in its group", async () => {
    const v = vault();
    const after = await run(v, "gtd_capture_task", { text: "Next", after: `${B}:0`, afterText: "Group" });
    expect(after.data).toMatchObject({ line: 2, raw: "- [ ] Next" });
    const child = await run(v, "gtd_capture_task", { text: "Child 2", parent: `${B}:0`, parentText: "Group" });
    expect(v.body(B)).toBe("- [ ] Group\n\t- [ ] Child\n\t- [ ] Child 2\n- [ ] Next\n- [ ] Solo");
    expect(child.data.task.indent).toBe(1);
  });
  it("a new subtask becomes the group's next action", async () => {
    const v = vault();
    await run(v, "gtd_capture_task", { text: "Fill can", parent: `${A}:1`, parentText: "Water plants" });
    expect(read(v, "gtd_get_project", { project: A }).project.nextAction.text).toBe("Fill can");
  });
  it("finds a moved anchor and refuses an ambiguous one", async () => {
    const v = vault();
    expect((await run(v, "gtd_capture_task", { text: "n", after: `${B}:0`, afterText: "Solo" })).data).toMatchObject({ relocatedFrom: `${B}:0`, line: 3 });
    v.notes.get(B)!.body = "- [ ] x\n- [ ] T\n- [ ] T";
    await refused(v, 409, "gtd_capture_task", { text: "n", after: `${B}:0`, afterText: "T" });
  });
  it("refuses what it can't do properly", async () => {
    const v = vault();
    await refused(v, 409, "gtd_capture_task", { text: "n", project: "Hold" });
    await refused(v, 409, "gtd_capture_task", { text: "n", after: `${HOLD}:0`, afterText: "Waiting" });
    expect((await refused(v, 409, "gtd_capture_task", { text: "n", project: "Beta" })).candidates).toHaveLength(2);
    await refused(v, 404, "gtd_capture_task", { text: "n", project: "Nope" });
    await refused(v, 400, "gtd_capture_task", { text: "n", project: A, after: `${A}:1`, afterText: "Water plants" });
    await refused(v, 400, "gtd_capture_task", { text: "n", after: `${A}:1` });
    await refused(v, 400, "gtd_capture_task", { text: "a\nb" });
    await refused(v, 400, "gtd_capture_task", { text: "n", due: "2026-13-01" });
    await run(v, "gtd_set_task_state", { task: `${B}:2`, expectText: "Solo", state: "done" });
    await refused(v, 409, "gtd_capture_task", { text: "n", parent: `${B}:2`, parentText: "Solo" });
  });
});

describe("gtd_move_task", () => {
  it("leaves a link behind, like triage", async () => {
    const v = vault();
    const r = await run(v, "gtd_move_task", { task: `${IN}:1`, expectText: "Send deck", toProject: A, leaveLink: true });
    const id = r.data.task.blockId;
    expect(r.data).toMatchObject({ path: A, line: 4, raw: `- [ ] Send deck #work ^${id}` });
    expect(v.body(IN)).toBe(`Talked to Sam\n- Send deck #work → [[${A}#^${id}]]\n- [ ] Book room`);
    expect((await run(v, "gtd_update_task", { task: `${A}#^${id}`, expectText: "Send deck", due: TODAY })).data.task.blockId).toBe(id);
  });
  it("otherwise removes the source line", async () => {
    const v = vault();
    expect((await run(v, "gtd_move_task", { task: `${IN}:1`, expectText: "Send deck", toProject: "Alpha", position: "top" })).data.line).toBe(1);
    expect(v.body(IN)).toBe("Talked to Sam\n- [ ] Book room");
  });
  it("says so when the source changed after the target was written", async () => {
    const v = vault();
    v.beforeProcess = (p) => {
      if (p === IN) v.notes.get(IN)!.body = "new first line\n" + v.notes.get(IN)!.body;
    };
    const r = await run(v, "gtd_move_task", { task: `${IN}:1`, expectText: "Send deck", toProject: A });
    expect(r.error).toMatchObject({ code: 409, created: { path: A, text: "Send deck" } });
    expect(v.body(IN)).toContain("- [ ] Send deck"); // a duplicate, never a lost task
  });
  it("refuses a move that makes no sense", async () => {
    const v = vault();
    await refused(v, 400, "gtd_move_task", { task: `${A}:2`, expectText: "Second", toProject: A });
    await refused(v, 409, "gtd_move_task", { task: `${IN}:1`, expectText: "Send deck", toProject: "Hold" });
    await refused(v, 409, "gtd_move_task", { task: `${IN}:1`, expectText: "Gone", toProject: A });
  });
});

describe("project operations", () => {
  it("a reviewed project leaves the review list", async () => {
    const v = vault();
    expect(read(v, "gtd_review").dueForReview.map((p: any) => p.name)).toEqual(["Alpha"]);
    expect((await run(v, "gtd_mark_reviewed", { project: "Alpha" })).data.project).toMatchObject({ lastReviewed: TODAY, dueForReview: false });
    expect(read(v, "gtd_review").dueForReview).toEqual([]);
  });
  it("a project on hold offers no next actions", async () => {
    const v = vault();
    const shown = () => JSON.stringify(read(v, "gtd_next_actions")).includes(A);
    expect(shown()).toBe(true);
    await run(v, "gtd_set_project_status", { project: A, status: "on-hold" });
    expect(shown()).toBe(false);
    expect(v.notes.get(A)!.fm).toEqual({ type: "project", flow: "sequential", "review-interval": "1w", status: "on-hold" });
  });
  it("inbox notes aren't projects", async () => {
    await refused(vault(), 404, "gtd_mark_reviewed", { project: IN });
  });
});

describe("REST and MCP do the same", () => {
  const CALLS: Record<string, Record<string, unknown>> = {
    gtd_capture_task: { text: "New", project: "Alpha", due: TODAY },
    gtd_set_task_state: { task: `${A}:1`, expectText: "Water plants", state: "done" },
    gtd_update_task: { task: `${A}:2`, expectText: "Second", due: null, flagged: true },
    gtd_move_task: { task: `${IN}:1`, expectText: "Send deck", toProject: A },
    gtd_mark_reviewed: { project: A },
    gtd_set_project_status: { project: A, status: "completed" },
  };
  it("for every write operation", async () => {
    expect(Object.keys(CALLS)).toEqual(WRITE_OPERATIONS.map((o) => o.name));
    for (const o of WRITE_OPERATIONS) {
      const ready = new Ready();
      ready.open();
      const on = (v: FakeVault) => new GtdApiBridge({ getApi: () => undefined, context: v.context, writer: () => v.writer(), ready, state: () => ({}), log: () => {} });
      const [viaMcp, viaRest] = [vault(), vault()];
      const mcp = await on(viaMcp).mcpCall(o, CALLS[o.name]);
      const res: any = { status: (c: number) => ((res.code = c), res), json: (b: unknown) => (res.body = b) };
      await on(viaRest).restCall(o, { body: CALLS[o.name], query: {} } as any, res);
      expect(res.code, o.name).toBe(200);
      expect(mcp.structuredContent).toEqual(res.body);
      expect([...viaMcp.notes]).toEqual([...viaRest.notes]);
      expect([...viaMcp.notes]).not.toEqual([...vault().notes]);
    }
  });
});

// the loop skills/gtd-project-review describes, over MCP, with ids read once per project
describe("a whole project review", () => {
  it("ends with nothing due and the notes intact", async () => {
    const v = vault();
    Object.assign(v.notes.get(B)!.fm!, { "review-interval": "1w", "last-reviewed": "2026-05-01" });
    v.reindex();
    const ready = new Ready();
    ready.open();
    const bridge = new GtdApiBridge({ getApi: () => undefined, context: v.context, writer: () => v.writer(), ready, state: () => ({}), log: () => {} });
    const call = async (name: string, args = {}): Promise<any> => {
      const r = await bridge.mcpCall([...READ_OPERATIONS, ...WRITE_OPERATIONS].find((o) => o.name === name)!, args);
      expect(r.isError, `${name}: ${JSON.stringify(r.content)}`).toBeUndefined();
      return r.structuredContent;
    };
    const due = (await call("gtd_review")).dueForReview.map((p: any) => p.path);
    expect(due).toEqual([A, B]); // never reviewed first

    const tasks = (await call("gtd_get_project", { project: A })).tasks;
    const ref = (text: string) => ({ task: tasks.find((t: any) => t.text === text).id, expectText: text });
    await call("gtd_set_task_state", { ...ref("Water plants"), state: "done" });
    await call("gtd_update_task", { ...ref("Third"), defer: "2026-07-01" });
    await call("gtd_set_task_state", { ...ref("Second"), state: "dropped", reason: "not needed" });
    const third = ref("Third");
    await call("gtd_capture_task", { text: "Prep third", parent: third.task, parentText: third.expectText });
    await call("gtd_mark_reviewed", { project: A });
    await call("gtd_set_project_status", { project: B, status: "on-hold" });

    expect((await call("gtd_review")).dueForReview).toEqual([]);
    expect(v.body(A).split("\n")).toEqual([
      "# Alpha",
      "- [ ] Water plants 🔁 every week 📅 2026-06-17",
      `- [x] Water plants 🔁 every week 📅 ${YESTERDAY} ✅ ${TODAY}`,
      `- [-] Second 💬 not needed ❌ ${TODAY}`,
      "- [ ] Third #home 🛫 2026-07-01",
      "\t- [ ] Prep third",
      "",
      "## Archive",
      "- [x] Old ✅ 2026-01-01",
    ]);
  });
});
