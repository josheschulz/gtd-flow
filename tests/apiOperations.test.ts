import { describe, it, expect } from "vitest";
import { z } from "zod";
import { fixtureContext, TODAY } from "./apiFixtures";
import { READ_OPERATIONS as OPERATIONS } from "../src/api/operations";
import type { ReadOperation as Operation, OpResult } from "../src/api/opTypes";

const ctx = fixtureContext();
const opNamed = (name: string) => OPERATIONS.find((o) => o.name === name)!;

// run through input validation exactly as the bridge does
function call(name: string, args: Record<string, unknown> = {}): OpResult<Record<string, unknown>> {
  const o = opNamed(name);
  const parsed = z.object(o.input).safeParse(args);
  if (!parsed.success) return { ok: false, error: { code: 400, message: parsed.error.message } };
  const r = o.run(ctx, parsed.data);
  if (r.ok) z.object(o.output).parse(r.data); // every result matches its declared output schema
  return r as OpResult<Record<string, unknown>>;
}
const data = (name: string, args: Record<string, unknown> = {}) => {
  const r = call(name, args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const errCode = (name: string, args: Record<string, unknown>) => {
  const r = call(name, args);
  return r.ok ? 200 : r.error.code;
};

describe("operations table", () => {
  it("has unique names and routes, all under /gtd/", () => {
    const names = OPERATIONS.map((o: Operation) => o.name);
    const routes = OPERATIONS.map((o: Operation) => o.route);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(routes).size).toBe(routes.length);
    for (const o of OPERATIONS) {
      expect(o.name).toMatch(/^gtd_[a-z_]+$/);
      expect(o.route).toMatch(/^\/gtd\/[a-z\-/]+\/$/);
      expect(o.description.length).toBeGreaterThan(40);
    }
  });

  it("query description steers 'due in N days' to dueWithin (GTD default)", () => {
    const d = opNamed("gtd_query_tasks").description;
    expect(d).toContain("{dueWithin: N}");
    expect(d).toMatch(/INCLUDES overdue/);
    expect(d).toContain("{overdue: true}");
  });
});

describe("gtd_list_projects", () => {
  it("lists active projects by default, sorted by name", () => {
    const d = data("gtd_list_projects");
    expect(d.today).toBe(TODAY);
    expect(d.projects.map((p: any) => p.name)).toEqual(["Empty", "Home", "Launch", "Taxes"]);
  });
  it("filters by status and folder", () => {
    expect(data("gtd_list_projects", { status: "all" }).count).toBe(6);
    expect(data("gtd_list_projects", { status: "on-hold" }).projects[0].name).toBe("Renovation");
    expect(data("gtd_list_projects", { folder: "Work" }).count).toBe(0);
  });
  it("rejects an unknown status", () => {
    expect(errCode("gtd_list_projects", { status: "paused" })).toBe(400);
  });
});

describe("gtd_get_project", () => {
  it("returns open tasks across member notes with availability", () => {
    const d = data("gtd_get_project", { project: "launch" });
    expect(d.project.name).toBe("Launch");
    expect(d.project.nextAction.text).toBe("Write brief");
    expect(d.tasks.map((t: any) => [t.text, t.available])).toEqual([
      ["Write brief", true],
      ["Get sign-off", false],
      ["Ship", false],
      ["Follow up notes", false],
    ]);
  });
  it("includeDone adds closed tasks", () => {
    expect(data("gtd_get_project", { project: "Launch", includeDone: true }).tasks).toHaveLength(5);
  });
  it("errors: missing → 400, unknown → 404, ambiguous → 409", () => {
    expect(errCode("gtd_get_project", {})).toBe(400);
    expect(errCode("gtd_get_project", { project: "Nope" })).toBe(404);
    const amb = fixtureContext({
      snapshot: [...ctx.snapshot, { ...ctx.snapshot[1], path: "Work/Home.md" }],
      get: () => undefined,
    });
    const r = opNamed("gtd_get_project").run(amb, { project: "home" });
    expect(r.ok ? 200 : r.error.code).toBe(409);
    if (!r.ok) expect(r.error.candidates).toHaveLength(2);
  });
});

describe("gtd_query_tasks", () => {
  it("overdue", () => {
    const d = data("gtd_query_tasks", { overdue: true });
    expect(d.count).toBe(3);
    expect(d.tasks.every((t: any) => t.overdue)).toBe(true);
  });
  it("dueWithin with a project by name", () => {
    const d = data("gtd_query_tasks", { dueWithin: 7, project: "Launch" });
    expect(d.tasks.map((t: any) => t.text)).toEqual(["Write brief", "Get sign-off", "Follow up notes"]);
  });
  it("groupBy returns ids that point into tasks", () => {
    const d = data("gtd_query_tasks", { flagged: true, groupBy: "project" });
    const ids = new Set(d.tasks.map((t: any) => t.id));
    expect(d.groups.length).toBe(3);
    for (const g of d.groups) for (const id of g.ids) expect(ids.has(id)).toBe(true);
  });
  it("validation errors", () => {
    expect(errCode("gtd_query_tasks", { dueFrom: "June 1" })).toBe(400);
    expect(errCode("gtd_query_tasks", { dueWithin: 0 })).toBe(400);
    expect(errCode("gtd_query_tasks", { overdue: true, state: "done" })).toBe(400);
    expect(errCode("gtd_query_tasks", { dueFrom: "2026-07-01", dueTo: "2026-06-01" })).toBe(400);
    expect(errCode("gtd_query_tasks", { project: "Nope" })).toBe(404);
  });
});
