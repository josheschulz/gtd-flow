import { describe, it, expect } from "vitest";
import { fixtureContext, TODAY, IN_3, YESTERDAY } from "./apiFixtures";
import { queryTasks, groupItems, TaskQuery } from "../src/api/query";

const ctx = fixtureContext();
const texts = (q: TaskQuery) => queryTasks(ctx, q).items.map((i) => i.task.text);
const set = (q: TaskQuery) => new Set(texts(q));
const [launch, home] = ctx.snapshot;

describe("queryTasks: pool", () => {
  it("defaults to open, active, non-someday tasks in projects and inbox notes", () => {
    const s = set({});
    for (const t of ["Write brief", "Fix sink", "Garden group", "Call dentist", "Read article", "Wait for forms"]) expect(s.has(t)).toBe(true);
    for (const t of ["Old step", "Dropped idea", "Learn piano", "Try new recipe", "Get quotes", "Outline"]) expect(s.has(t)).toBe(false);
  });

  it("someday include/only", () => {
    expect(set({ someday: "only" })).toEqual(new Set(["Learn piano", "Try new recipe", "Outline"]));
    const inc = set({ someday: "include" });
    expect(inc.has("Learn piano") && inc.has("Fix sink") && inc.has("Outline")).toBe(true);
  });

  it("done state lists closed tasks", () => {
    expect(set({ state: "done" })).toEqual(new Set(["Old step", "Dropped idea"]));
  });

  it("availableOnly uses gtd-flow availability", () => {
    expect(set({ availableOnly: true, project: launch })).toEqual(new Set(["Write brief"]));
  });
});

describe("queryTasks: filters", () => {
  it("project (resolved) includes member-note tasks", () => {
    // note order: hub note lines first, then the member note
    expect(texts({ project: launch, sort: "note" })).toEqual(["Write brief", "Get sign-off", "Ship", "Follow up notes"]);
  });

  it("folder", () => {
    expect(set({ folder: "Daily" })).toEqual(new Set(["Call dentist", "Reply to Sam", "Undated idea"]));
  });

  it("tag is hierarchy-aware", () => {
    expect(set({ tag: "home" })).toEqual(new Set(["Fix sink", "Clean gutters"]));
    expect(set({ tag: "work" })).toEqual(new Set(["Write brief", "Get sign-off", "Follow up notes"]));
  });

  it("flagged and important", () => {
    expect(set({ flagged: true })).toEqual(new Set(["Get sign-off", "Clean gutters", "Reply to Sam"]));
    expect(set({ important: true })).toEqual(new Set(["Fix sink"]));
  });

  it("hasDue", () => {
    expect(set({ hasDue: false, project: home })).toEqual(new Set(["Clean gutters"]));
  });
});

describe("queryTasks: dates", () => {
  it("dueWithin includes overdue (GTD default)", () => {
    const s = set({ dueWithin: 3 });
    for (const t of ["Write brief", "Fix sink", "Reply to Sam", "Get sign-off", "Call dentist", "Follow up notes", "Buy seeds"]) expect(s.has(t)).toBe(true);
    expect(s.has("Ship")).toBe(false); // +10
    expect(s.has("Learn piano")).toBe(false); // someday
  });

  it("dueFrom/dueTo is inclusive at both ends and leaves overdue out", () => {
    expect(set({ dueFrom: TODAY, dueTo: IN_3 })).toEqual(new Set(["Get sign-off", "Call dentist", "Follow up notes", "Buy seeds"]));
    expect(set({ dueFrom: TODAY, dueTo: TODAY })).toEqual(new Set(["Get sign-off", "Call dentist"]));
  });

  it("overdue excludes today, containers and inactive projects", () => {
    expect(set({ overdue: true })).toEqual(new Set(["Write brief", "Fix sink", "Reply to Sam"]));
  });

  it("done + dueWithin means closed within N days", () => {
    expect(set({ state: "done", dueWithin: 1 })).toEqual(new Set(["Old step", "Dropped idea"]));
    expect(set({ state: "done", dueFrom: TODAY })).toEqual(new Set(["Dropped idea"]));
  });

  it("date filters sort by due date by default", () => {
    const due = queryTasks(ctx, { overdue: true }).items.map((i) => i.task.due);
    expect(due).toEqual([...due].sort());
    expect(due[due.length - 1]).toBe(YESTERDAY);
  });
});

describe("queryTasks: limit and grouping", () => {
  it("limit truncates but count reports all matches", () => {
    const r = queryTasks(ctx, { dueWithin: 3, limit: 2 });
    expect(r.items).toHaveLength(2);
    expect(r.truncated).toBe(true);
    expect(r.count).toBeGreaterThan(2);
  });

  it("groups by project, due and tag like perspectives", () => {
    const items = queryTasks(ctx, { flagged: true }).items;
    expect(groupItems(items, "project", ctx).map((g) => g.key)).toEqual(["2026-06-11", "Home", "Launch"]);
    expect(groupItems(items, "due", ctx).map((g) => g.key)).toEqual(["2026-06-10", "2026-06-11", "no due date"]);
    expect(groupItems(items, "tag", ctx).map((g) => [g.key, g.items.length])).toEqual([
      ["#home", 1],
      ["#work", 1],
      ["untagged", 1],
    ]);
  });
});
