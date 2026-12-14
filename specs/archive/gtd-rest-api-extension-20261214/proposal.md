# Proposal: GTD Flow API — a Local REST API extension

**Status:** Draft v2, awaiting approval
**Date:** 2026-12-14
**Repos touched:** `gtd-flow` only. `obsidian-local-rest-api` is unchanged.
**Revision note:** v1 designed four one-off endpoints. v2 exposes gtd-flow's own model (projects, tasks, and the GTD views) as an API. The four original asks are checked against it in [Coverage](#coverage-of-the-original-asks).

## Context

### Current State

- **gtd-flow** keeps a live, in-memory index of the vault's GTD data (`TaskIndex`, `src/taskIndex.ts`). The vocabulary:
  - **Projects** have a status, a sequential/parallel flow, member notes, and a review cadence.
  - **Inbox notes** are notes that hold tasks but aren't projects.
  - **Tasks** have due, defer, flag, important, someday, repeat, duration, status, and an indent that forms action groups.

  Every view is a pure function over that index:

  | gtd-flow surface | Engine function(s) |
  |---|---|
  | Next Actions | `availableTasks`, `nextAction`, `inboxGroups`, `stalledState`, `brokenLinks` |
  | Forecast | `forecast(projects, today, days)` |
  | Overdue badge / notifications | `overdueCount`, `dueOrOverdue` |
  | Review | `isDueForReview`, `stalledState`, `isStale`, `lastProgressDate` |
  | Perspectives | `runPerspective(projects, perspective, today, …)` plus saved perspectives in settings |
  | Done queries | `collectDone`, `resolveRange`, `groupDone` |

  Only the UI can reach any of this.
- **obsidian-local-rest-api** has a public extension API (`src/publicApi.ts`):
  - `getAPI(app, manifest, version)`
  - `addRoute` (needs the API key), `addMcpTool` (definition form, with zod `inputSchema`/`outputSchema`), `addOpenApiDescription`, `addState` (v4), and `unregister()`
  - Extensions must register again when the host fires `obsidian-local-rest-api:loaded`.

### Problem Statement

MCP and REST clients, including Claude through the claude.ai connector, can read raw notes but can't see the GTD layer. They can't tell what's available, what's next, what's due or overdue, which projects are stalled, or what's waiting for review. Rebuilding that from raw Markdown would mean re-implementing gtd-flow's rules, and the result would drift from them.

### Goal

gtd-flow publishes a read-only **GTD Flow API** through the Local REST API extension mechanism. The API is a direct projection of gtd-flow's model and views: the same vocabulary, the same rules and the same numbers as the UI. Every operation is available as an MCP tool and a REST route, and is documented in OpenAPI.

## Design principles

1. **gtd-flow is the source of truth.** Every operation is a thin adapter over an existing engine, selector, or perspective function. When a new primitive is needed (the task query), tests pin its behavior to the existing function it generalizes.
2. **One model, two transports.** Each operation is one pure function, `(snapshot, today, settings, args) → DTO`. The MCP tool and the REST route both call it and return the same JSON.
3. **Expose the model, not one-off endpoints.** The API is made of *resources* (projects, tasks) and *views* (next actions, forecast, review, inbox, perspectives, done). Specific questions are answered by parameters on those.
4. **Read-only in this change.** Writes (complete, capture, reschedule, review) come in a later proposal. DTOs already carry the stable task identity that writes will need.

## The API

All routes need the API key, are `GET`, and live under `/gtd/`. All MCP tools are named `gtd_*`, carry `annotations: { readOnlyHint: true }`, and return `structuredContent` that matches a declared `outputSchema`. Every response includes `today` (local ISO date).

### Shared DTOs

The `Task` object is used by every operation that returns tasks:

```jsonc
{
  "id": "GTD/Projects/Client X.md:12",   // path:line, the identity for future writes
  "blockId": "a1b2",                     // ^id if present, otherwise null
  "text": "Send invoice",
  "path": "GTD/Projects/Client X.md",    // the note the line lives in (projects can span notes)
  "line": 12,
  "indent": 0,
  "project": { "name": "Client X", "path": "GTD/Projects/Client X.md", "kind": "project" }, // kind: project | inbox
  "status": "todo",                      // todo | in-progress | done | dropped
  "available": true,                     // gtd-flow availability (active, not deferred, not blocked, leaf)
  "due": "2026-12-15",
  "dueFromFile": false,
  "overdue": false,
  "defer": null,
  "startTime": null,
  "durationMin": 30,
  "repeat": null,
  "flagged": false,
  "important": true,
  "someday": false,
  "tags": ["work"],
  "completedOn": null,
  "cancelledOn": null,
  "reason": null
}
```

The `ProjectSummary` object:

```jsonc
{
  "name": "Client X",
  "path": "GTD/Projects/Client X.md",
  "status": "active",              // active | on-hold | someday | completed | dropped
  "flow": "sequential",            // sequential | parallel
  "members": ["Meetings/2026-12-01 Client X.md"],
  "openTasks": 6,
  "availableTasks": 1,
  "overdueTasks": 0,
  "nextAction": { /* Task */ },    // or null
  "stalled": null,                 // or { kind, reason, until? }
  "reviewInterval": "1w",
  "lastReviewed": "2026-12-08",
  "dueForReview": false,
  "lastProgress": "2026-12-10"
}
```

### Resources

| # | MCP tool | REST route | Backed by | Returns |
|---|---|---|---|---|
| A1 | `gtd_list_projects` | `GET /gtd/projects?status=&folder=` | `projectNotes`, `availableTasks`, `nextAction`, `stalledState`, `isDueForReview`, `lastProgressDate` | `{ projects: ProjectSummary[] }`. `status` is one of `active` (the default), `on-hold`, `someday`, `completed`, `dropped` or `all`. `folder` uses the same matching as the perspective folder filter. |
| A2 | `gtd_get_project` | `GET /gtd/project?project=&includeDone=` | `index.get(path)`, `buildTree`, `availableTasks` | `{ project: ProjectSummary, tasks: Task[] }`. Tasks come in note order; `includeDone` defaults to `false`. `project` can be the hub path, a member path, or an exact project name (ignoring case). |
| A3 | `gtd_query_tasks` | `GET /gtd/tasks?…` | new `queryTasks`, a generalization of `runPerspective` | `{ count, tasks: Task[] }`, or `{ groups: [{key, tasks}] }` when `groupBy` is set. The filters are listed below. |

**The A3 task query.** This turns the Perspective filter model into an API and adds date-range filters. Every field is optional:

| Field | Meaning | Default |
|---|---|---|
| `state` | `open` or `done` | `open` |
| `project` | Hub path, member path, or exact name | any |
| `folder` | Project folder (matched like perspectives) | any |
| `tag` | Context tag; `home` also matches `home/…` | any |
| `flagged`, `important` | Only flagged / only important tasks | `false` |
| `availableOnly` | Only tasks gtd-flow considers available | `false` |
| `someday` | `exclude`, `include` or `only` | `exclude` |
| `dueWithin` | Due on or before today + N days. Overdue tasks are included, as in perspectives. | none |
| `dueFrom`, `dueTo` | An explicit due-date range | none |
| `overdue` | Only tasks due before today | `false` |
| `hasDue` | Only tasks with or without a due date | any |
| `sort` | `due`, `project` or `note` | `due` if a date filter is set, otherwise `project` |
| `groupBy` | `project`, `tag` or `due` | none (flat list) |
| `limit` | Maximum tasks returned | 500 |

Rules for open-task queries:
- Tasks come from active containers only, inbox notes included. Someday follows the `someday` mode.
- Action-group parents that still have open children are left out of dated queries, using `datedActionable`. That keeps `overdue` equal to the overdue badge.
- For done queries, the date filters apply to `completedOn` or `cancelledOn`, as the Done perspective does.

### Views

| # | MCP tool | REST route | Backed by | Returns |
|---|---|---|---|---|
| V1 | `gtd_next_actions` | `GET /gtd/next-actions` | as the Next Actions view | `{ inbox: [{note, tasks}], flagged: Task[], projects: [{project: ProjectSummary, tasks: Task[]}], stalled: ProjectSummary[], brokenLinks }` |
| V2 | `gtd_forecast` | `GET /gtd/forecast?days=7` | `forecast()` | `{ from, to, days: [{date, items: [{kind: "due"/"becomes-available", preview, task: Task}]}] }`. Overdue items are moved to today, as in the view. |
| V3 | `gtd_review` | `GET /gtd/review` | `isDueForReview`, `stalledState`, `isStale` | `{ dueForReview: ProjectSummary[], stalled: ProjectSummary[], stale: ProjectSummary[] }`, using the user's `staleAfterDays` setting |
| V4 | `gtd_inbox` | `GET /gtd/inbox` | `inboxGroups` | `{ notes: [{path, name, tasks: Task[]}] }`, following the user's skip-dated and skip-someday settings |
| V5 | `gtd_list_perspectives` / `gtd_run_perspective` | `GET /gtd/perspectives`, `GET /gtd/perspectives/run?name=` | settings and `runPerspective` | The saved perspective definitions; the results of running one, grouped as configured |
| V6 | `gtd_done` | `GET /gtd/done?range=&from=&to=&project=&folder=&includeDropped=&group=` | `resolveRange`, `collectDone`, `groupDone` | `{ range: {from,to,label}, groups: [{key, entries: [{date, state, task: Task}]}] }` |

### State (host API v4, optional)

`addState` publishes `{ indexReady, projects, overdue, dueToday, inbox }` under `state["gtd-flow"]` in the host's `GET /` response and in its MCP status resource. These are counters cached when the index changes, so reading them is cheap. It's skipped on hosts with API v3.

### Errors

| Condition | MCP | REST |
|---|---|---|
| Invalid argument (zod) | `isError` with a message | `400` |
| Unknown project or perspective | `isError` | `404` |
| Ambiguous project name | `isError` listing the candidate paths | `409` with the candidates |
| Index not built within 10 s of the first call | `isError` | `503` |

## Requirements

### Must Have (Critical)

- [ ] **R1.** The bridge (`src/api/bridge.ts`) registers with `getAPI(app, manifest, 3)`:
  - at load, and again on every `obsidian-local-rest-api:loaded`, with a fresh handle each time;
  - it calls `unregister()` before registering again and in `onunload`.
  - If the host is missing or too old, it logs once and gtd-flow carries on normally.
- [ ] **R2.** `TaskIndex.ready` makes calls wait for the first `rebuild()`, up to 10 s.
- [ ] **R3.** Resources A1–A3, with shared Task and ProjectSummary DTOs, over both MCP and REST, returning the same JSON.
- [ ] **R4.** `queryTasks` matches `runPerspective` exactly for every default perspective and for a matrix of settings. With `overdue: true`, it matches `overdueCount`.
- [ ] **R5.** Views V1 (next actions) and V2 (forecast), over both transports.
- [ ] **R6.** OpenAPI descriptions for every route, via `addOpenApiDescription`, under a `GTD Flow` tag. The components schemas are generated from the same zod definitions.
- [ ] **R7.** A setting, "Expose GTD Flow API via Local REST API", on by default. Changing it registers or unregisters live.

### Should Have (Important)

- [ ] **R8.** Views V3 (review), V4 (inbox), V5 (perspectives) and V6 (done).
- [ ] **R9.** `addState` counters when the host API is v4 or later.
- [ ] **R10.** A MANUAL.md section "GTD Flow API" and a README feature bullet.

### Won't Have (Out of Scope)

- ❌ Writes: complete or drop, capture, edit, reschedule, move, archive, mark reviewed. These are a follow-up proposal; `Task.id` and `blockId` are here to support them.
- ❌ Timeline/Gantt output (it's a rendering concern).
- ❌ Changes to obsidian-local-rest-api or obsidian_facts_mcp.
- ❌ Paging beyond `limit`.

## Proposed Changes

### Layout

```
src/api/dto.ts        Task/ProjectSummary mappers (pure)
src/api/query.ts      queryTasks + resolveProject (pure)
src/api/operations.ts one pure function per resource/view: (ctx, args) → DTO
src/api/schemas.ts    zod input/output per operation, plus OpenAPI components derived from them
src/api/bridge.ts     Obsidian glue: getAPI lifecycle, MCP tools + REST routes generated from one operations table
tests/api*.test.ts    vitest over fixture snapshots
```

`operations.ts` exports a single table:

```
{ name, route, description, input, output, run }[]
```

`bridge.ts` loops over that table to register each MCP tool and REST route. That way the two transports can't drift apart: an operation can't exist on one and not the other.

### Files modified

- `src/taskIndex.ts`: add the `ready` promise.
- `src/main.ts`: create the bridge in `onload` and tear it down in `onunload`.
- `src/settings.ts`, `src/settingsData.ts`: R7 toggle.
- `package.json`:
  - dev dependency `obsidian-local-rest-api@^5.3.0` (types plus the small bundled `getAPI` runtime);
  - dependency `zod@^3.25.76`, the host's major version.
- `MANUAL.md`, `README.md`

### Dependencies

No new runtime services. `zod` 3.x is bundled. The host passes our zod objects to its MCP SDK and `zod-to-json-schema`, so the major version has to match.

## Verification Strategy

### Acceptance Criteria

1. MCP `tools/list` on the host's `/mcp/` shows every `gtd_*` tool, marked read-only, with correct JSON input and output schemas.
2. For each operation, the REST route and the MCP tool return the same JSON for the same arguments.
3. `queryTasks` agrees with `runPerspective` for all `DEFAULT_PERSPECTIVES` on the fixture vault. `queryTasks({overdue:true}).count === overdueCount(...)`.
4. `gtd_forecast` agrees with `forecast()`. `gtd_next_actions` agrees with `availableTasks` for each project and with `inboxGroups`.
5. `/openapi.yaml` lists every `/gtd/` path, tagged `x-obsidian-extension: gtd-flow`.
6. If you reload the host plugin, the tools come back. If you disable gtd-flow or turn off R7, they go away. Without the host installed, gtd-flow works normally.
7. Requests without the API key get `401`. Bad parameters get `400`.

### Testing Approach

- **Unit tests** (vitest): DTO mapping, every operation, the `queryTasks` filter matrix and parity tests, project resolution (by hub, member, name, or an ambiguous name), and the error paths.
- **Manual / smoke:** `scripts/smoke-api.sh` runs curl and MCP JSON-RPC against a live vault with `OBSIDIAN_API_KEY` set, covering criteria 1, 2, 5, 6 and 7. Then try it from Claude through the existing connector.

### Rollback Plan

Everything is additive under `src/api/`, plus small hooks in `main.ts` and the settings. You can switch it off at runtime with R7, or revert the commits. Nothing in the vault or in the REST API plugin changes.

## Risks & Mitigation

| Risk | Impact | Mitigation |
|---|---|---|
| `queryTasks` drifts from the perspective and view semantics | Med | Parity tests against `runPerspective`, `overdueCount` and `forecast`. Consider refactoring `runPerspective` to call `queryTasks` in a later change. |
| zod instance or version mismatch with the host | Med | Pin zod 3.25.x. Acceptance criterion 1 checks the generated schemas. |
| Load order or reload of the host | Med | Register at both `onload` and the `:loaded` event, with a fresh handle each time. |
| Calls before the index is built | Med | `ready` promise with a timeout, then a 503 or `isError`. |
| Large result sets in big vaults | Low | `limit` defaults to 500, and responses include `count` and a `truncated` flag. |
| Exposure through the remote OAuth connector | Low | Reads only, behind the same auth as `vault_read`. The R7 toggle can switch it off. |

## Timeline Estimate

**Medium–Large**: about 2–3 days. The Must items (bridge, A1–A3, V1–V2, OpenAPI) are about 1.5 days. The Should items (V3–V6, state, docs) are about 1 day.

## Coverage of the original asks

| Ask | Covered by | Example call | Notes |
|---|---|---|---|
| 1. See tasks due within a period (now → x days) | **A3** `gtd_query_tasks` | `{ dueWithin: x }`, the GTD default, which includes overdue; or `{ dueFrom: today, dueTo: today+x }` for a strict range | ✅ Also **V2** `gtd_forecast {days: x}`, which is the Forecast view with defer-starts and overdue moved to today. `dueFrom`/`dueTo` gives exactly "now → x days" with no overdue; `dueWithin` follows the perspective rule, which includes overdue. |
| 2. See overdue tasks | **A3** `gtd_query_tasks` | `{ overdue: true }` | ✅ It equals the status-bar overdue badge (acceptance criterion 3). Add `project`, `tag` or `flagged` to narrow it. |
| 3. See projects | **A1** `gtd_list_projects` | `{}` for active projects; `{ status: "all" }` for everything | ✅ Each project comes with its next action, counts, stalled reason and review state. **V3** `gtd_review` adds the review, stalled and stale lists. |
| 4. See tasks for a project | **A2** `gtd_get_project` | `{ project: "Client X" }` | ✅ All of the project's tasks in note order, across member notes, each marked available or not, with the next action. **A3** `{ project: "Client X", overdue: true }` covers filtered questions. |

All four asks are covered by Must-Have items (A1, A2, A3), so they're delivered even if the Should-Have views slip.

**Decision (2026-12-14): tool descriptions follow GTD defaults.**
- `gtd_query_tasks` tells Claude to answer "due in the next x days" with `{ dueWithin: x }`, which includes overdue, the same as the "Due soon" perspective.
- It tells Claude to use `{ dueFrom, dueTo }` only when the user explicitly wants to leave overdue out, or asks for a specific date range.
- In the same spirit, the descriptions say that `availableOnly` reflects gtd-flow availability (project order, defer dates, action groups), and that someday tasks are left out unless asked for.
