import { describe, it, expect } from "vitest";
import { z } from "zod";
import { fixtureContext, FIXTURE_SETTINGS, TODAY } from "./apiFixtures";
import { OPERATIONS } from "../src/api/operations";
import { ApiContext } from "../src/api/context";
import { availableTasks, forecast } from "../src/engine";
import { inboxGroups, projectNotes, taskContainers } from "../src/selectors";
import { stalledState } from "../src/stalled";
import { taskId } from "../src/api/dto";

function run(name: string, ctx: ApiContext, args: Record<string, unknown> = {}): any {
  const o = OPERATIONS.find((x) => x.name === name)!;
  const r = o.run(ctx, z.object(o.input).parse(args));
  if (!r.ok) throw new Error(r.error.message);
  z.object(o.output).parse(r.data);
  return r.data;
}

describe("gtd_next_actions", () => {
  const ctx = fixtureContext();
  const d = run("gtd_next_actions", ctx);

  it("lists projects with available tasks, with the same tasks as the engine", () => {
    const expected = projectNotes(ctx.snapshot)
      .filter((p) => availableTasks(p, TODAY).length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(d.projects.map((g: any) => g.project.path)).toEqual(expected.map((p) => p.path));
    for (const [i, p] of expected.entries()) {
      expect(d.projects[i].tasks.map((t: any) => t.id)).toEqual(availableTasks(p, TODAY).map((t) => taskId(p, t)));
    }
  });

  it("inbox matches inboxGroups with the view's flags", () => {
    const g = inboxGroups(ctx.snapshot, true, true);
    expect(d.inbox.map((x: any) => [x.note.path, x.tasks.map((t: any) => t.text)])).toEqual(
      g.map((x) => [x.note.path, x.tasks.map((t) => t.text)])
    );
    // vault mode skips dated tasks unless the date came from the file name; someday hidden
    expect(d.inbox.flatMap((x: any) => x.tasks.map((t: any) => t.text))).toEqual(["Call dentist", "Undated idea", "Read article"]);
  });

  it("flagged, stalled and broken links", () => {
    expect(d.flagged.map((t: any) => t.text)).toEqual(["Clean gutters"]);
    expect(d.stalled.map((p: any) => p.name)).toEqual(projectNotes(ctx.snapshot).filter((p) => stalledState(p, TODAY)).map((p) => p.name));
    expect(d.brokenLinks).toHaveLength(1);
  });

  it("honours folder and manual project order", () => {
    const manual = fixtureContext({ settings: { ...FIXTURE_SETTINGS, projectSort: "manual", projectOrder: ["GTD/Projects/Launch.md", "GTD/Projects/Home.md"] } });
    expect(run("gtd_next_actions", manual).projects.map((g: any) => g.project.name)).toEqual(["Launch", "Home"]);
  });
});

describe("gtd_forecast", () => {
  const ctx = fixtureContext();

  for (const days of [0, 3, 7, 30]) {
    it(`matches forecast() item for item (${days} days)`, () => {
      const d = run("gtd_forecast", ctx, { days });
      const flat = d.days.flatMap((day: any) => day.items.map((i: any) => [day.date, i.kind, i.preview, i.available, i.task.id]));
      const expected = forecast(taskContainers(ctx.snapshot), TODAY, days).map((i) => [i.date, i.kind, !!i.preview, i.available, taskId(i.project, i.task)]);
      expect(flat).toEqual(expected);
    });
  }

  it("defaults to the user's forecastDays and reports the window", () => {
    const d = run("gtd_forecast", ctx);
    expect([d.from, d.to]).toEqual([TODAY, "2026-06-18"]);
    expect(d.days[0].date).toBe(TODAY); // overdue pulled to today
  });

  it("rejects days out of range", () => {
    const o = OPERATIONS.find((x) => x.name === "gtd_forecast")!;
    expect(z.object(o.input).safeParse({ days: 91 }).success).toBe(false);
  });
});
