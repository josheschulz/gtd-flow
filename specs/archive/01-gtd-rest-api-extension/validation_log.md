# Validation Log: GTD Flow API

## Task 0: Branch + baseline
- **Status:** ✅ Pass
- **Verification:** `npm test` → 29 files / 301 tests passed; `npm run build` clean; main.js = 175,342 bytes
- **Branch:** `gtd-api-extension` from `vault-wide-inbox`

## Task 1: Dependencies
- **Status:** ✅ Pass (2nd attempt)
- **Attempt 1:** `npm install zod` OK; `npm install -D obsidian-local-rest-api` → ERESOLVE. Pre-existing conflict: `obsidian@latest` (1.16.0 on the registry) peers `@codemirror/state@6.7.6`, gtd-flow pins 6.5.0.
- **Attempt 2:** `npm install --legacy-peer-deps -D obsidian-local-rest-api@^5.3.0 @types/express@^4.17.13` (express types added explicitly, since legacy mode skips peers).
- **Checks:** installed pins unchanged (obsidian 1.13.1, @codemirror/state 6.5.0, view 6.38.6). Clean `npm ci` from the new lockfile in a scratch dir succeeds without flags. Scratch `import { getAPI } from "obsidian-local-rest-api"` + zod typechecks. Build OK; main.js still 175,342 B (nothing imports yet; re-measure in Task 11). 301 tests pass.
- **Note:** future `npm install <pkg>` in this repo needs `--legacy-peer-deps` until the obsidian/codemirror pin conflict is resolved (out of scope).

## Task 2: ApiContext + fixture
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiFixtures.test.ts` → 5/5; `tsc -noEmit` OK (tests are in tsconfig include)
- **Notes:** fixture covers sequential+member project, parallel with action group, deferred, overdue/today/+3/+10, flag/important/someday, done/dropped, on-hold, someday, stalled (waiting, empty), two inbox notes (one with file-inferred due), one broken link. Baseline facts pinned: overdueCount = 3.

## Task 3: DTO mappers
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiDto.test.ts` → 9/9; tsc OK
- **Notes:** `Availability` caches `availableTasks` per container per call. Every DTO field is always present (null when unset). Summary `overdueTasks` uses the same rule as `overdueCount`; per-project sums equal the badge.

## Task 4: resolveProject
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiResolve.test.ts` → 6/6; tsc OK
- **Notes:** also accepts a path without `.md`; not-found returns substring near-matches as candidates.

## Task 5: queryTasks
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiQuery.test.ts` → 16/16; tsc OK
- **Design note (refines proposal):** gtd-flow itself treats action-group headers (parents with open subtasks) inconsistently: `runPerspective` and `forecast` include them, `overdueCount` excludes them (`datedActionable`). To keep both parity guarantees, `dueWithin`/`dueFrom`/`dueTo` follow perspectives (headers included) and `overdue` follows the badge (headers excluded). Documented in the tool description (Task 7) and MANUAL (Task 18).

## Task 6: Parity tests
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiParity.test.ts` → 13/13
  - 5 default perspectives: identical task ids
  - 960-perspective matrix (availableOnly × flagged × important × done × someday mode × dueWithin {0,1,3,30} × {tag/folder/project} variants): identical ids, >50 non-empty
  - groupBy project/tag/due: identical keys and sizes
  - `queryTasks({overdue:true}).count === overdueCount(...)`
  - `dueWithin N` id set **equals** Forecast's non-preview `due` items for N ∈ {1,3,7,30}; N=0 checked as `dueTo: today`

## Task 7: Operations A1–A3 + schemas
- **Status:** ✅ Pass (one tsc fix: `fail()` narrowed to the failure branch)
- **Verification:** `npx vitest run tests/apiOperations.test.ts` → 12/12, every result parsed against its own output schema; tsc OK; full suite 362/362
- **Notes:** routes use the host's trailing-slash convention (`/gtd/tasks/`); Express matches with or without it. `groupBy` returns `groups: [{key, ids}]` pointing into the flat `tasks` list instead of duplicating task objects.

## Task 8: Views V1 next actions, V2 forecast
- **Status:** ✅ Pass
- **Verification:** `npx vitest run tests/apiViews.test.ts` → 10/10; full suite 372/372; tsc OK
- **Notes:** confirmed the Next Actions view calls `inboxGroups(snapshot, inboxScope === "vault", hideSomedayInNextActions)`; the API mirrors it. Added `projectSort`/`projectOrder` to ApiSettings so V1 follows the user's project order (alpha/folder/manual) via the pure `applySavedOrder`. V2 equals `forecast()` item for item for 0/3/7/30 days.

## Task 9: Index readiness
- **Status:** ✅ Pass
- **Verification:** `tests/ready.test.ts` → 3/3 (open, timeout with fake timers, idempotent); tsc OK; full suite 375/375
- **Deviation:** the `obsidian` package has no runtime, and no existing test imports it, so `TaskIndex` can't be loaded in vitest. Readiness lives in a pure `src/ready.ts` latch (`Ready.wait(ms)`); `TaskIndex.ready` holds one and opens it at the end of `rebuild()`.

## Task 10: OpenAPI description
- **Status:** ✅ Pass
- **Verification:** `tests/apiOpenapi.test.ts` → 5/5 (path per operation, query params = inputs, all `$ref`s resolve, Gtd-prefixed components only, converter rejects unsupported zod types); tsc OK
- **Decision:** a small zod→JSON Schema converter in `src/api/openapi.ts` instead of `zod-to-json-schema`: smaller bundle, stable `$ref` names (GtdTask, GtdProjectSummary, GtdError), and unsupported zod features throw in tests rather than publishing a wrong spec.

## Task 11: Bridge
- **Status:** ✅ Pass
- **Verification:** `tests/apiBridge.test.ts` → 12/12 with a fake host handle: one tool + route per operation, OpenAPI once, re-register unregisters first, enable/disable/enable leaves one registration, no host = no-op, `ApiVersionUnsupportedError` caught and logged once, rollback when the host refuses, `addState` only on v4+, REST JSON == MCP `structuredContent`, 400/404 REST, `isError` MCP, 503/`isError` on the readiness timeout (fake timers). Full suite 392/392; tsc OK.
- **Host facts checked:** the host returns the existing handle for a plugin id until it's unregistered (`requestHandler.ts:292`), so `register()` always unregisters first. The host's MCP SDK skips output-schema validation for `isError` results (`@modelcontextprotocol/server` mcp-*.cjs:1443). The host wraps our zod shapes in its own `z.object` (same zod 3.25 line). `addState` isn't in the published 5.3.0 typings, so it's feature-detected.

## Task 12: main.ts + settings wiring
- **Status:** ✅ Pass
- **Verification:** `tsc` OK; `npm run build` OK; tests 392/392 (the toggle path enable→disable→enable is covered in apiBridge tests).
- **Wiring:** `setUpApi()` at the end of `onload`; re-registers on `obsidian-local-rest-api:loaded` when enabled; `onunload` unregisters. `syncApi()` runs after every `saveSettings()`, and only registers/unregisters when the setting and the registration state disagree (no tool-list churn on unrelated settings). `exposeApi` (default true) is in both the 1.13+ declarative settings and the `display()` fallback.
- **Bundle:** main.js 175,342 → 333,241 B (+158 KB). Almost all of it is zod, bundled unminified (gtd-flow doesn't minify, as is usual for community-plugin review; minified zod would be ~62 KB). zod is required by the host's tool contract; accepted.

## Task 15: Views V3 review, V4 inbox
- **Status:** ✅ Pass (unit). Live check is in the Task 13/19 smoke run (the script picks up the optional views when they're listed).
- **Verification:** `tests/apiViews.test.ts` → 15/15: review due list == `isDueForReview` in oldest-first order; stalled == `stalledState`; stale == `isStale(…, staleAfterDays, ctime)`, empty when staleAfterDays = 0; inbox default == the Next Actions inbox; `includeDated`/`includeSomeday` == `inboxGroups(…, false, false)`. Full suite green; tsc OK.

## Task 16: Views V5 perspectives, V6 done
- **Status:** ✅ Pass (unit)
- **Verification:** `tests/apiViews.test.ts` → 28/28: every default perspective run by name (case-insensitive) has identical group keys, sizes and task ids to `runPerspective`; unknown name → 404 with the saved names; `gtd_done` equals `collectDone`/`groupDone` for this-week, last-week, last-7-days and all, with and without dropped, grouped by project and by day, plus custom from/to and the default range (last 7 days). Full suite green; tsc OK.
- **Limitation (documented in the tool description):** `gtd_done` covers indexed projects only. The gtd-done block's `archived: true` reads archive notes through an async plugin method, and API operations are synchronous over the index snapshot.
- **Project filter:** resolved exactly (path/member/name) like the other tools, rather than the done block's name substring.

## Task 17: State counters
- **Status:** ✅ Pass (unit; the live `GET /` check is in the smoke run)
- **Verification:** `tests/apiState.test.ts`: counters equal the operations' own counts (projects == list_projects, overdue == query overdue == badge, inbox == gtd_inbox); bridge tests already cover `addState` only on v4+ and `read()` returning the cached object. Full suite 411/411; tsc OK.
- **Wiring:** `main.ts` recomputes `apiState` on the index's `changed` event (registered with `registerEvent`); the bridge's `state()` returns the cached object.

## Task 18: Documentation
- **Status:** ✅ Pass
- **Verification:** `tests/apiDocs.test.ts` checks that every operation's tool name and `GET <route>` appear in MANUAL.md (1/1); full suite green.
- **Changes:** MANUAL gets a new "GTD Flow API (MCP and REST)" section (setup, tool/route table, the query filter table with GTD-default semantics, task fields, errors, state, OpenAPI, smoke script, limitations), plus a TOC link, a "How do I…?" row and a settings-reference row. README gets a feature-highlights bullet.
- **Self-review fix:** the first draft said on-hold projects show up with `someday: include`; the code (same as `runPerspective`) never includes on-hold projects. Corrected.

## Task 13: Live smoke test (deployed to the Personal Notes vault)
- **Run 1:** 13 passed / 1 failed. Every REST route returned JSON identical to its MCP tool (projects, projects?status=all, tasks?dueWithin=7, tasks?overdue=true, next-actions, forecast?days=7, project?project=…). 401 without a key, 400 for days=abc, 404 for an unknown project, MCP `isError` for an unknown project. 10 `/gtd/` paths in /openapi.json tagged `x-obsidian-extension: gtd-flow`. `state[gtd-flow]` = `{"indexReady":true,"projects":6,"overdue":1,"dueToday":0,"inbox":0}`.
- **Failure (script bug, not the API):** macOS `/bin/bash` 3.2 with `set -u` treats an empty array as unbound, so `tools/list` crashed (`hdr[@]: unbound variable`). That left the tool list empty and skipped the optional views.
- **Fix:** `${hdr[@]+"${hdr[@]}"}`; checked under bash 3.2.57. Waiting on run 2.

- **Run 2 (after the fix):** user reported "All tests passed". The output wasn't pasted into the session. With the script fixed, this run also covers `tools/list` (all gtd_* tools listed, all read-only, all with outputSchema) and REST == MCP parity for gtd_review, gtd_inbox, gtd_list_perspectives and gtd_done.
- **Status:** ✅ Pass (as reported by the user)

## Task 14: Manual lifecycle and Claude check
- **Status:** ✅ Pass (user-reported: "these all worked correctly")
- **Covered:** (1) tools survive a Local REST API off/on; (2) setting off removes tools and routes, on restores them; (3) disabling gtd-flow removes them, re-enabling restores them; (4) startup with the host disabled gives no console errors; (5) "due in the next 5 days" → `gtd_query_tasks {dueWithin: 5}`; (6) "overdue" matches the status-bar badge; (7) "list my projects" → `gtd_list_projects`; (8) "tasks for Agentic Frameworks" → `gtd_get_project`.

## Task 19: Final validation
- **Status:** ✅ Pass
- **Automated:** `npm test` → 41 files / 412 tests (baseline 29 / 301); `tsc -noEmit` OK; `npm run build` OK, main.js 343,696 B.

| # | Acceptance criterion (proposal v2) | Evidence | Result |
|---|---|---|---|
| 1 | `tools/list` shows every `gtd_*` tool, read-only, with input/output schemas | Smoke run 2 (user-reported) + apiBridge tests | ✅ |
| 2 | REST route and MCP tool return identical JSON | Smoke runs 1 and 2 (jq -S diff per route) + apiBridge test | ✅ |
| 3 | queryTasks == runPerspective (defaults + 960-case matrix); overdue == overdueCount | apiParity tests; live overdue == badge (Task 14 #6) | ✅ |
| 4 | forecast and next actions agree with the engine | apiParity + apiViews tests | ✅ |
| 5 | /openapi.yaml lists every /gtd/ path tagged x-obsidian-extension: gtd-flow | Smoke run 1: 10 paths | ✅ |
| 6 | Host reload restores tools; disabling gtd-flow or the setting removes them; no host = normal load | Task 14 #1–4 (user-reported) + apiBridge tests | ✅ |
| 7 | 401 without key; 400 for bad parameters | Smoke run 1 | ✅ |

| Original ask | Delivered by | Verified |
|---|---|---|
| Tasks due now → x days | `gtd_query_tasks {dueWithin: x}` (overdue included per GTD default); `{dueFrom, dueTo}` for a strict range; `gtd_forecast` | Task 14 #5 |
| Overdue tasks | `gtd_query_tasks {overdue: true}` | Task 14 #6 |
| Projects | `gtd_list_projects` | Task 14 #7 |
| Tasks for a project | `gtd_get_project` | Task 14 #8 |
