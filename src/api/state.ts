import { datedActionable, overdueCount } from "../engine";
import { inboxGroups, projectNotes, taskContainers } from "../selectors";
import { ApiContext } from "./context";

// Headline counts published in Local REST API's `GET /` state section. The
// plugin recomputes them when the index changes, so the host's read is free.
export interface ApiState {
  indexReady: boolean;
  projects: number; // active projects
  overdue: number; // same number as the overdue badge
  dueToday: number;
  inbox: number; // open tasks in the Next Actions inbox
  [key: string]: unknown;
}

export function stateCounters(ctx: ApiContext, indexReady: boolean): ApiState {
  const containers = taskContainers(ctx.snapshot);
  let dueToday = 0;
  for (const p of containers) {
    if (p.status !== "active") continue;
    p.tasks.forEach((t, i) => {
      if (t.due === ctx.today && datedActionable(p.tasks, i)) dueToday++;
    });
  }
  const s = ctx.settings;
  return {
    indexReady,
    projects: projectNotes(ctx.snapshot).filter((p) => p.status === "active").length,
    overdue: overdueCount(containers, ctx.today),
    dueToday,
    inbox: inboxGroups(ctx.snapshot, s.inboxScope === "vault", s.hideSomedayInNextActions).reduce((n, g) => n + g.tasks.length, 0),
  };
}
