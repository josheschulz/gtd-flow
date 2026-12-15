import { describe, it, expect } from "vitest";
import { fixtureContext } from "./apiFixtures";
import { stateCounters } from "../src/api/state";
import { READ_OPERATIONS as OPERATIONS } from "../src/api/operations";

describe("stateCounters", () => {
  it("summarizes the index consistently with the operations", () => {
    const ctx = fixtureContext();
    const s = stateCounters(ctx, true);
    const run = (name: string, args = {}) => (OPERATIONS.find((o) => o.name === name)!.run(ctx, args) as any).data;
    expect(s).toEqual({
      indexReady: true,
      projects: run("gtd_list_projects").count,
      overdue: run("gtd_query_tasks", { overdue: true }).count,
      dueToday: 2, // Get sign-off, Call dentist
      inbox: run("gtd_inbox").count,
    });
    expect(s).toMatchObject({ projects: 4, overdue: 3, inbox: 3 });
  });
});
