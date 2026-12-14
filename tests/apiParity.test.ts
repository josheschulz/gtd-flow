import { describe, it, expect } from "vitest";
import { fixtureContext, TODAY } from "./apiFixtures";
import { queryTasks, perspectiveToQuery, groupItems } from "../src/api/query";
import { taskId } from "../src/api/dto";
import { runPerspective, DEFAULT_PERSPECTIVES, Perspective, SomedayMode } from "../src/perspectives";
import { overdueCount, forecast } from "../src/engine";
import { taskContainers } from "../src/selectors";

// The API must give the same answers as gtd-flow's own surfaces. These tests
// pin queryTasks to runPerspective, the overdue badge and Forecast.

const ctx = fixtureContext();
const { flagTag, importantTag } = ctx.settings;

function perspectiveIds(p: Perspective): string[] {
  const groups = runPerspective(ctx.snapshot, p, TODAY, flagTag, importantTag);
  return [...new Set([...groups.values()].flat().map((it) => taskId(it.project, it.task)))].sort();
}
function queryIds(p: Perspective): string[] {
  return queryTasks(ctx, perspectiveToQuery(p)).items.map((it) => taskId(it.project, it.task)).sort();
}

describe("parity with runPerspective", () => {
  for (const p of DEFAULT_PERSPECTIVES) {
    it(`default perspective "${p.name}"`, () => {
      expect(queryIds(p)).toEqual(perspectiveIds(p));
    });
  }

  // every combination of the filters that change the pool, over a few values
  // of the ones that narrow it
  const matrix: Perspective[] = [];
  for (const availableOnly of [false, true])
    for (const flagged of [false, true])
      for (const important of [false, true])
        for (const done of [false, true])
          for (const somedayMode of ["exclude", "include", "only"] as SomedayMode[])
            for (const dueWithin of [0, 1, 3, 30])
              for (const [tag, folder, project] of [["", "", ""], ["home", "", ""], ["work", "GTD", ""], ["", "", "lau"], ["", "Daily", ""]])
                matrix.push({ name: "m", availableOnly, flagged, important, done, somedayMode, dueWithin, tag, folder, project, groupBy: "project" });

  it(`a matrix of ${matrix.length} perspectives`, () => {
    let nonEmpty = 0;
    for (const p of matrix) {
      const ids = perspectiveIds(p);
      if (ids.length) nonEmpty++;
      expect(queryIds(p), JSON.stringify(p)).toEqual(ids);
    }
    expect(nonEmpty).toBeGreaterThan(50); // the matrix actually exercises something
  });

  it("groups the same way as runPerspective", () => {
    for (const groupBy of ["project", "tag", "due"] as const) {
      const p: Perspective = { ...DEFAULT_PERSPECTIVES[0], availableOnly: false, dueWithin: 30, groupBy };
      const expected = [...runPerspective(ctx.snapshot, p, TODAY, flagTag, importantTag).entries()].map(([k, v]) => [k, v.length]);
      const items = queryTasks(ctx, perspectiveToQuery(p)).items;
      expect(groupItems(items, groupBy, ctx).map((g) => [g.key, g.items.length])).toEqual(expected);
    }
  });
});

describe("parity with the overdue badge", () => {
  it("overdue count equals overdueCount", () => {
    expect(queryTasks(ctx, { overdue: true }).count).toBe(overdueCount(taskContainers(ctx.snapshot), TODAY));
  });
});

describe("parity with Forecast", () => {
  for (const days of [0, 1, 3, 7, 30]) {
    it(`dueWithin ${days} ⊆ forecast(${days}) due items`, () => {
      const fc = new Set(
        forecast(taskContainers(ctx.snapshot), TODAY, days)
          .filter((i) => i.kind === "due" && !i.preview)
          .map((i) => taskId(i.project, i.task))
      );
      const q = queryTasks(ctx, days > 0 ? { dueWithin: days } : { dueTo: TODAY }).items.map((it) => taskId(it.project, it.task));
      expect(q.length).toBeGreaterThan(0);
      for (const id of q) expect(fc.has(id), id).toBe(true);
      // and nothing Forecast shows as due is missing
      expect(new Set(q)).toEqual(fc);
    });
  }
});
