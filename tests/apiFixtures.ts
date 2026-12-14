import { Project, Task } from "../src/types";
import { ApiContext, ApiSettings } from "../src/api/context";
import { DEFAULT_SETTINGS } from "../src/settingsData";

// A small vault that exercises every rule the API exposes. TODAY is fixed;
// dates are relative to it so the intent is readable.
export const TODAY = "2026-06-11";
export const YESTERDAY = "2026-06-10";
export const LAST_WEEK = "2026-06-04";
export const IN_3 = "2026-06-14";
export const IN_10 = "2026-06-21";
export const TOMORROW = "2026-06-12";

let line = 0;
export function task(text: string, extra: Partial<Task> = {}): Task {
  return { text, done: false, line: line++, indent: 0, tags: [], ...extra };
}

export function project(name: string, extra: Partial<Project> = {}): Project {
  return {
    path: `GTD/Projects/${name}.md`,
    name,
    status: "active",
    flow: "parallel",
    tasks: [],
    ...extra,
  };
}

export function buildSnapshot(): Project[] {
  line = 0;
  const seqPath = "GTD/Projects/Launch.md";
  const memberPath = "Meetings/2026-06-01 Launch sync.md";
  const launch = project("Launch", {
    flow: "sequential",
    reviewInterval: "1w",
    lastReviewed: LAST_WEEK, // due for review
    members: [memberPath],
    tasks: [
      task("Write brief", { path: seqPath, due: YESTERDAY, tags: ["work"] }), // overdue, available (first)
      task("Get sign-off", { path: seqPath, due: TODAY, tags: ["work", "flag"] }), // due today, blocked
      task("Ship", { path: seqPath, due: IN_10 }), // blocked, outside 7d
      task("Old step", { path: seqPath, done: true, completedOn: YESTERDAY }),
      task("Follow up notes", { path: memberPath, due: IN_3, dueFromFile: false, tags: ["work/email"] }), // blocked (sequential)
    ],
  });

  const homePath = "GTD/Projects/Home.md";
  const home = project("Home", {
    tasks: [
      task("Fix sink", { path: homePath, due: LAST_WEEK, tags: ["home/plumbing", "important"] }), // overdue
      task("Garden group", { path: homePath, due: YESTERDAY }), // container: open child → not dated-actionable
      task("Buy seeds", { path: homePath, indent: 2, due: IN_3, tags: ["errand"] }),
      task("Paint fence", { path: homePath, defer: IN_3, due: IN_10 }), // deferred
      task("Learn piano", { path: homePath, due: TOMORROW, tags: ["someday"] }), // parked
      task("Clean gutters", { path: homePath, inProgress: true, tags: ["home", "flag"] }),
      task("Dropped idea", { path: homePath, done: true, dropped: true, cancelledOn: TODAY, reason: "no time" }),
    ],
  });

  const onHold = project("Renovation", {
    status: "on-hold",
    tasks: [task("Get quotes", { path: "GTD/Projects/Renovation.md", due: YESTERDAY })],
  });

  const someday = project("Novel", {
    status: "someday",
    tasks: [task("Outline", { path: "GTD/Projects/Novel.md" })],
  });

  const stalled = project("Taxes", {
    tasks: [task("Wait for forms", { path: "GTD/Projects/Taxes.md", defer: IN_10 })], // stalled: waiting
  });

  const empty = project("Empty", { status: "active", tasks: [] }); // stalled: empty

  const daily = "Daily/2026-06-11.md";
  const inboxA: Project = {
    path: daily,
    name: "2026-06-11",
    kind: "inbox",
    status: "active",
    flow: "parallel",
    tasks: [
      task("Call dentist", { path: daily, due: TODAY, dueFromFile: true }), // inferred from note name
      task("Reply to Sam", { path: daily, due: YESTERDAY, tags: ["flag"] }), // dated inbox overdue
      task("Undated idea", { path: daily }),
    ],
  };
  const inboxB: Project = {
    path: "Notes/Ideas.md",
    name: "Ideas",
    kind: "inbox",
    status: "active",
    flow: "parallel",
    tasks: [
      task("Try new recipe", { path: "Notes/Ideas.md", tags: ["someday"] }),
      task("Read article", { path: "Notes/Ideas.md" }),
    ],
  };

  return [launch, home, onHold, someday, stalled, empty, inboxA, inboxB];
}

export const FIXTURE_SETTINGS: ApiSettings = {
  flagTag: DEFAULT_SETTINGS.flagTag,
  importantTag: DEFAULT_SETTINGS.importantTag,
  somedayTag: DEFAULT_SETTINGS.somedayTag,
  staleAfterDays: DEFAULT_SETTINGS.staleAfterDays,
  perspectives: DEFAULT_SETTINGS.perspectives,
  inboxScope: "vault",
  hideSomedayInNextActions: true,
  forecastDays: 7,
  projectSort: "alpha",
  projectOrder: [],
};

export function fixtureContext(over: Partial<ApiContext> = {}): ApiContext {
  const snapshot = buildSnapshot();
  const launch = snapshot[0];
  return {
    snapshot,
    get(path: string) {
      if (launch.members?.includes(path)) return launch;
      const p = snapshot.find((s) => s.path === path);
      return p?.kind === "inbox" ? undefined : p;
    },
    brokenLinks: [{ path: "Notes/Orphan.md", name: "Orphan", link: "Gone", reason: "links to a missing note" }],
    today: TODAY,
    settings: FIXTURE_SETTINGS,
    ctime: () => "2026-01-01",
    ...over,
  };
}
