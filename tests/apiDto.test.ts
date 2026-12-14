import { describe, it, expect } from "vitest";
import { fixtureContext, TODAY } from "./apiFixtures";
import { Availability, toProjectSummary, toTaskDto, taskStatus, overdueIn } from "../src/api/dto";
import { nextAction, overdueCount } from "../src/engine";
import { stalledState } from "../src/stalled";
import { projectNotes, taskContainers } from "../src/selectors";

const ctx = fixtureContext();
const [launch, home, , , taxes] = ctx.snapshot;
const inbox = ctx.snapshot[6];
const byText = (p: typeof home, text: string) => p.tasks.find((t) => t.text === text)!;

describe("toTaskDto", () => {
  const avail = new Availability(TODAY);

  it("maps every status", () => {
    expect(taskStatus(byText(home, "Fix sink"))).toBe("todo");
    expect(taskStatus(byText(home, "Clean gutters"))).toBe("in-progress");
    expect(taskStatus(byText(launch, "Old step"))).toBe("done");
    expect(taskStatus(byText(home, "Dropped idea"))).toBe("dropped");
  });

  it("derives flags from the configured tags and dates from today", () => {
    const d = toTaskDto(byText(home, "Fix sink"), home, ctx, avail);
    expect(d).toMatchObject({ important: true, flagged: false, someday: false, overdue: true, available: true });
    expect(toTaskDto(byText(home, "Clean gutters"), home, ctx, avail).flagged).toBe(true);
    expect(toTaskDto(byText(home, "Learn piano"), home, ctx, avail).someday).toBe(true);
    expect(toTaskDto(byText(launch, "Get sign-off"), launch, ctx, avail)).toMatchObject({ overdue: false, available: false });
  });

  it("uses the member note's path for tasks that live there, and the hub for the project", () => {
    const d = toTaskDto(byText(launch, "Follow up notes"), launch, ctx, avail);
    expect(d.path).toBe("Meetings/2026-06-01 Launch sync.md");
    expect(d.id).toBe(`Meetings/2026-06-01 Launch sync.md:${d.line}`);
    expect(d.project).toEqual({ name: "Launch", path: "GTD/Projects/Launch.md", kind: "project" });
  });

  it("marks inbox containers and file-inferred due dates", () => {
    const d = toTaskDto(byText(inbox, "Call dentist"), inbox, ctx, avail);
    expect(d.project.kind).toBe("inbox");
    expect(d.dueFromFile).toBe(true);
  });

  it("is plain JSON with every field present", () => {
    const d = toTaskDto(byText(home, "Dropped idea"), home, ctx, avail);
    expect(JSON.parse(JSON.stringify(d))).toEqual(d);
    expect(Object.values(d).some((v) => v === undefined)).toBe(false);
    expect(d).toMatchObject({ reason: "no time", cancelledOn: TODAY, due: null, blockId: null });
  });
});

describe("toProjectSummary", () => {
  const avail = new Availability(TODAY);

  it("agrees with the engine on next action, stalled and counts", () => {
    for (const p of projectNotes(ctx.snapshot)) {
      const s = toProjectSummary(p, ctx, avail);
      expect(s.nextAction?.text ?? null).toBe(nextAction(p, TODAY)?.text ?? null);
      expect(s.stalled?.kind ?? null).toBe(stalledState(p, TODAY)?.kind ?? null);
      expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    }
  });

  it("summarizes a sequential project with a member note", () => {
    const s = toProjectSummary(launch, ctx, avail);
    expect(s).toMatchObject({
      flow: "sequential",
      members: ["Meetings/2026-06-01 Launch sync.md"],
      openTasks: 4,
      availableTasks: 1,
      overdueTasks: 1,
      dueForReview: true,
      lastProgress: "2026-06-10",
    });
  });

  it("reports waiting projects with their wake-up date", () => {
    expect(toProjectSummary(taxes, ctx, avail).stalled).toEqual({ kind: "waiting", reason: expect.any(String), until: "2026-06-21" });
  });

  it("per-project overdue counts add up to the badge", () => {
    const sum = taskContainers(ctx.snapshot).reduce((n, p) => n + overdueIn(p, TODAY), 0);
    expect(sum).toBe(overdueCount(taskContainers(ctx.snapshot), TODAY));
  });
});
