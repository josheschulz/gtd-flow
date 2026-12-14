import { describe, it, expect } from "vitest";
import { fixtureContext, TODAY } from "./apiFixtures";
import { projectNotes, taskContainers } from "../src/selectors";
import { availableTasks, overdueCount } from "../src/engine";
import { stalledState } from "../src/stalled";

describe("api fixture", () => {
  const ctx = fixtureContext();

  it("has projects of every status plus inbox notes", () => {
    expect(projectNotes(ctx.snapshot).map((p) => [p.name, p.status])).toEqual([
      ["Launch", "active"],
      ["Home", "active"],
      ["Renovation", "on-hold"],
      ["Novel", "someday"],
      ["Taxes", "active"],
      ["Empty", "active"],
    ]);
    expect(ctx.snapshot.filter((p) => p.kind === "inbox").map((p) => p.name)).toEqual(["2026-06-11", "Ideas"]);
  });

  it("has the availability shape the tests rely on", () => {
    const [launch, home] = ctx.snapshot;
    expect(availableTasks(launch, TODAY).map((t) => t.text)).toEqual(["Write brief"]);
    expect(availableTasks(home, TODAY).map((t) => t.text)).toEqual(["Fix sink", "Buy seeds", "Clean gutters"]);
  });

  it("has overdue tasks in projects and the inbox, excluding containers and inactive projects", () => {
    // Write brief, Fix sink, Reply to Sam (Garden group is a container; Renovation is on hold)
    expect(overdueCount(taskContainers(ctx.snapshot), TODAY)).toBe(3);
  });

  it("has stalled projects", () => {
    const kinds = projectNotes(ctx.snapshot).map((p) => stalledState(p, TODAY)?.kind ?? null);
    expect(kinds).toEqual([null, null, null, null, "waiting", "empty"]);
  });

  it("resolves members to their hub", () => {
    expect(ctx.get("Meetings/2026-06-01 Launch sync.md")?.name).toBe("Launch");
    expect(ctx.get("Daily/2026-06-11.md")).toBeUndefined();
  });
});
