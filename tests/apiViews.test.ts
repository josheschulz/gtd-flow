import { describe, it, expect } from "vitest";
import { z } from "zod";
import { fixtureContext, FIXTURE_SETTINGS, TODAY } from "./apiFixtures";
import { READ_OPERATIONS as OPERATIONS } from "../src/api/operations";
import { ApiContext } from "../src/api/context";
import { availableTasks, forecast, isDueForReview } from "../src/engine";
import { inboxGroups, projectNotes, taskContainers } from "../src/selectors";
import { isStale, stalledState } from "../src/stalled";
import { taskId } from "../src/api/dto";
import { DEFAULT_PERSPECTIVES, runPerspective } from "../src/perspectives";
import { collectDone, DoneQuery, groupDone, resolveRange } from "../src/doneQuery";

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

describe("gtd_review", () => {
  const ctx = fixtureContext();
  const d = run("gtd_review", ctx);

  it("due for review matches isDueForReview, oldest review first", () => {
    expect(d.dueForReview.map((p: any) => p.name)).toEqual(
      projectNotes(ctx.snapshot).filter((p) => isDueForReview(p, TODAY)).map((p) => p.name)
    );
    expect(d.dueForReview.map((p: any) => p.name)).toEqual(["Launch"]);
  });

  it("stalled matches stalledState", () => {
    expect(d.stalled.map((p: any) => p.name)).toEqual(["Taxes", "Empty"]);
  });

  it("stale uses staleAfterDays and the note creation date as baseline", () => {
    // ctime 2026-01-01 → ~161 days; projects that closed something recently are not stale
    expect(d.staleAfterDays).toBe(30);
    expect(d.stale.map((s: any) => s.project.name)).toEqual(
      projectNotes(ctx.snapshot).filter((p) => isStale(p, TODAY, 30, "2026-01-01")).map((p) => p.name)
    );
    expect(d.stale.map((s: any) => s.project.name)).not.toContain("Launch");
    expect(d.stale.every((s: any) => s.daysSinceProgress >= 30)).toBe(true);
    const off = fixtureContext({ settings: { ...FIXTURE_SETTINGS, staleAfterDays: 0 } });
    expect(run("gtd_review", off).stale).toEqual([]);
  });
});

describe("gtd_inbox", () => {
  const ctx = fixtureContext();

  it("defaults to the Next Actions inbox", () => {
    const d = run("gtd_inbox", ctx);
    const na = run("gtd_next_actions", ctx);
    expect(d.notes).toEqual(na.inbox);
    expect(d.count).toBe(3);
  });

  it("includeDated and includeSomeday widen it", () => {
    const d = run("gtd_inbox", ctx, { includeDated: true, includeSomeday: true });
    expect(d.notes.flatMap((n: any) => n.tasks.map((t: any) => t.text))).toEqual(
      inboxGroups(ctx.snapshot, false, false).flatMap((g) => g.tasks.map((t) => t.text))
    );
    expect(d.count).toBe(5);
  });
});

describe("gtd_list_perspectives / gtd_run_perspective", () => {
  const ctx = fixtureContext();

  it("lists the saved perspectives with normalized fields", () => {
    const d = run("gtd_list_perspectives", ctx);
    expect(d.perspectives.map((p: any) => p.name)).toEqual(DEFAULT_PERSPECTIVES.map((p) => p.name));
    expect(d.perspectives.find((p: any) => p.name === "Someday").someday).toBe("only");
  });

  for (const p of DEFAULT_PERSPECTIVES) {
    it(`runs "${p.name}" exactly like runPerspective`, () => {
      const d = run("gtd_run_perspective", ctx, { name: p.name.toUpperCase() });
      const groups = runPerspective(ctx.snapshot, p, TODAY, "flag", "important");
      const byId = new Map(d.tasks.map((t: any) => [t.id, t]));
      expect(d.groups.map((g: any) => [g.key, g.ids.length])).toEqual([...groups.entries()].map(([k, v]) => [k, v.length]));
      for (const [i, [, items]] of [...groups.entries()].entries()) {
        expect(new Set(d.groups[i].ids)).toEqual(new Set(items.map((it) => taskId(it.project, it.task))));
        for (const id of d.groups[i].ids) expect(byId.has(id)).toBe(true);
      }
    });
  }

  it("unknown perspective → 404 listing the saved names", () => {
    const o = OPERATIONS.find((x) => x.name === "gtd_run_perspective")!;
    const r = o.run(ctx, { name: "Nope" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe(404);
      expect(r.error.candidates?.map((c) => c.name)).toEqual(DEFAULT_PERSPECTIVES.map((p) => p.name));
    }
  });
});

describe("gtd_done", () => {
  const ctx = fixtureContext();
  const q = (over: Partial<DoneQuery> = {}): DoneQuery => ({ includeDropped: false, includeArchived: false, group: "project", ...over });
  const expected = (dq: DoneQuery) => {
    const range = resolveRange(dq, TODAY);
    return groupDone(collectDone(projectNotes(ctx.snapshot), range, dq), dq.group).map((g) => [g.label, g.entries.map((e) => [e.date, e.state, e.task.text])]);
  };
  const actual = (d: any) => d.groups.map((g: any) => [g.key, g.entries.map((e: any) => [e.date, e.state, e.task.text])]);

  for (const range of ["this-week", "last-week", "last-7-days", "all"] as const) {
    it(`matches collectDone/groupDone for ${range}`, () => {
      expect(actual(run("gtd_done", ctx, { range }))).toEqual(expected(q({ range })));
      expect(actual(run("gtd_done", ctx, { range, includeDropped: true, group: "day" }))).toEqual(
        expected(q({ range, includeDropped: true, group: "day" }))
      );
    });
  }

  it("custom from/to, default range, and labels", () => {
    expect(actual(run("gtd_done", ctx, { from: "2026-06-01", to: "2026-06-30", includeDropped: true }))).toEqual(
      expected(q({ from: "2026-06-01", to: "2026-06-30", includeDropped: true }))
    );
    const d = run("gtd_done", ctx);
    expect(d.range).toEqual({ from: "2026-06-05", to: TODAY, label: "2026-06-05 → 2026-06-11" });
    expect(d.count).toBe(1); // Old step (dropped excluded by default)
  });

  it("project filter and errors", () => {
    expect(run("gtd_done", ctx, { project: "Home", includeDropped: true }).groups.map((g: any) => g.key)).toEqual(["Home"]);
    const o = OPERATIONS.find((x) => x.name === "gtd_done")!;
    expect(z.object(o.input).safeParse({ range: "fortnight" }).success).toBe(false);
    const r = o.run(ctx, { from: "2026-07-01", to: "2026-06-01" });
    expect(r.ok ? 200 : r.error.code).toBe(400);
  });
});
