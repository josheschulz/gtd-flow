# Implementation Tasks: GTD Flow API (Local REST API extension)

**Status:** 🟢 Complete
**Proposal:** [proposal.md](proposal.md), v2, approved 2026-12-14
**Started:** 2026-12-14
**Completed:** 2026-12-14

Conventions:
- Every task ends with `npm test` and `npx tsc -noEmit -skipLibCheck` both green, on top of its own verification step.
- Pure code lives in `src/api/` and must not import `obsidian`. Only `src/api/bridge.ts` touches Obsidian or the host.
- Fixture snapshots are built in tests with the existing `task()`/`project()` helper pattern (see `tests/engine.test.ts`). Fixed `TODAY = "2026-06-11"`.

## Task List

### Phase 0: Preparation

- [x] **Task 0:** Create branch `gtd-api-extension` from the current branch (`vault-wide-inbox`). Confirm that the starting point builds and that the tests pass.
  - **Verification:** `npm test` and `npm run build` pass on a clean tree. Record the baseline test count.
  - **Estimated Time:** 10 min

- [x] **Task 1:** Add the dependencies to `package.json`:
  - dependency `zod@~3.25.76`
  - dev dependency `obsidian-local-rest-api@^5.3.0`

  Then run `npm install`.
  - **Verification:**
    - `node -e "require('zod')"` and `node -e "require('obsidian-local-rest-api')"` succeed.
    - A scratch `import { getAPI } from "obsidian-local-rest-api"` typechecks.
    - `npm run build` still bundles, and `main.js` grows by about the zod size and no more. Record the before and after sizes.
  - **Estimated Time:** 20 min

### Phase 1: Pure core (no Obsidian, no host)

- [x] **Task 2:** `src/api/context.ts`: the `ApiContext` type.

  ```
  { snapshot: Project[]; get(path): Project|undefined; brokenLinks; today: string;
    settings: Pick<GtdSettings, flagTag|importantTag|somedayTag|staleAfterDays|perspectives|hideSomedayInNextActions|…>;
    ctime(path): string|undefined }
  ```

  Plus a `fixtureContext()` test helper in `tests/apiFixtures.ts`. It builds a vault that has:
  - one sequential project and one parallel project
  - an on-hold project and a someday project
  - a project with a member note
  - two inbox notes
  - an action group, a deferred task, overdue tasks, tasks due today, tasks due in 3 days and in 10 days
  - flagged, important and someday tasks
  - done and dropped tasks
  - **Verification:** `tests/apiFixtures.test.ts` checks the fixture's shape: counts per project and per status.
  - **Estimated Time:** 45 min

- [x] **Task 3:** `src/api/dto.ts`: `toTaskDto(task, container, ctx, availableSet)` and `toProjectSummary(project, ctx)`, following proposal § Shared DTOs.
  - `id` is `path:line`.
  - `status` is derived from `done`/`dropped`/`inProgress`.
  - `overdue`, `flagged`, `important` and `someday` are derived from the tags and dates in the settings.
  - `ProjectSummary` is built with `availableTasks`, `nextAction`, `stalledState`, `isDueForReview` and `lastProgressDate`.
  - **Verification:** `tests/apiDto.test.ts` covers:
    - every status mapping;
    - `dueFromFile`;
    - the member-note `path` against the hub `project.path`;
    - `nextAction` and `stalled`, checked against the engine functions;
    - the output survives a `JSON.parse(JSON.stringify())` round trip unchanged (no `undefined`, no cycles).
  - **Estimated Time:** 1 h

- [x] **Task 4:** `src/api/query.ts`: `resolveProject(ctx, ref)`.
  - It accepts a hub path or a member path (via `ctx.get`), or an exact name ignoring case.
  - It returns `{ok, project} | {error: "not-found" | "ambiguous", candidates}`.
  - **Verification:** unit tests for a hub path, a member path, a name in different letter case, an unknown name, and an ambiguous name (two projects with the same name in different folders).
  - **Estimated Time:** 30 min

- [x] **Task 5:** `src/api/query.ts`: `queryTasks(ctx, q)`, covering every field in proposal § A3.
  - The open-task pool follows `runPerspective`: active containers, and the someday mode.
  - Date filters require `datedActionable`.
  - `state: "done"` uses `completedOn`/`cancelledOn` for the dates.
  - Results are sorted and grouped, and `limit` adds `truncated`.
  - **Verification:** `tests/apiQuery.test.ts` covers:
    - one test per filter field;
    - `dueWithin` includes overdue;
    - `dueFrom`/`dueTo` are inclusive at both ends;
    - `overdue` leaves out tasks due today;
    - `limit`/`truncated`;
    - `groupBy` on each key.
  - **Estimated Time:** 1.5 h

- [x] **Task 6:** Parity tests in `tests/apiParity.test.ts`. Map each `Perspective` to a `TaskQuery` (`perspectiveToQuery`, exported from `query.ts` for V5).
  - **Verification:**
    - For every `DEFAULT_PERSPECTIVES` entry, and for a generated matrix of `{availableOnly, flagged, important, tag, folder, dueWithin, somedayMode, done}`, the task ids from `queryTasks` equal the ids from `runPerspective`.
    - `queryTasks({overdue:true}).count === overdueCount(taskContainers(snapshot), TODAY)`.
    - Every `queryTasks({dueWithin:N})` id appears in `forecast(snapshot, TODAY, N)` with kind `due`, apart from preview items.
  - **Estimated Time:** 1 h

- [x] **Task 7:** `src/api/operations.ts`, resources A1–A3. Each operation is one entry in the table: `{ name, route, title, description, input (zod shape), output (zod shape), run(ctx, args) }`.
  - `gtd_list_projects`: `status` (default `active`), `folder`
  - `gtd_get_project`: `project`, `includeDone`
  - `gtd_query_tasks`: the full query

  The `run` functions return `{ok: data} | {error: {code: 400|404|409, message, candidates?}}`. The descriptions follow the GTD defaults decision: say to use `dueWithin` for "due in x days", and explain availability and someday.
  - **Verification:** `tests/apiOperations.test.ts` checks:
    - each `run` against the fixture;
    - each result parses with its own `z.object(output)`;
    - each error path returns the right code;
    - the descriptions mention `dueWithin`.
  - **Estimated Time:** 1.5 h

- [x] **Task 8:** Add views V1 (`gtd_next_actions`) and V2 (`gtd_forecast`, `days` from 0 to 90, default 7) to the operations table.
  - **Verification:** unit tests check that:
    - V1's projects equal `projectNotes` filtered to those with `availableTasks` not empty, and that each project's task ids match;
    - V1's `inbox` equals `inboxGroups(snapshot, true, settings.hideSomedayInNextActions)` (confirm in `nextActionsView.ts` which skip flags the view passes, and mirror them);
    - V1's `stalled` equals the projects where `stalledState` isn't null;
    - V2's items equal `forecast()` item for item, grouped by date;
    - outputs match their schemas.
  - **Estimated Time:** 1 h

### Phase 2: Host integration

- [x] **Task 9:** `src/taskIndex.ts`: add `ready: Promise<void>`, resolved after the first `rebuild()` finishes. Add `waitReady(timeoutMs)` returning `boolean`.
  - **Verification:**
    - A unit test with a stub `TaskIndex`, or with `rebuild` exercised through a minimal fake `app`, covers both the resolve case and the timeout case.
    - Existing tests stay green.
  - **Estimated Time:** 30 min

- [x] **Task 10:** `src/api/openapi.ts`: generate the `OpenApiDescription` from the operations table.
  - One `GET` path item for each route, under the `GTD Flow` tag.
  - Query parameters come from the input zod shapes; response schemas are put in `components.schemas` with `zod-to-json-schema`, or a small converter written for this if the bundle cost is too high (decide by the build size measured in Task 1).
  - Responses: 200, 400, 401, 404, 409 and 503.
  - **Verification:** a unit test checks that every operation route has a path item, every `$ref` resolves within the document, and no path is outside `/gtd/`.
  - **Estimated Time:** 1 h

- [x] **Task 11:** `src/api/bridge.ts`: `GtdApiBridge` with `register()`, `unregister()`, `enable()` and `disable()`.
  - `register()`:
    - calls `unregister()` on the old handle first;
    - takes a fresh `getAPI(app, manifest, 3)` and catches `ApiVersionUnsupportedError`, logging once;
    - loops over the operations table, calling `addMcpTool({name, title, description, inputSchema, outputSchema, annotations: {readOnlyHint: true, openWorldHint: false}, callback})` and `addRoute(route).get(handler)`;
    - calls `addOpenApiDescription`;
    - if `apiVersion >= 4`, calls `addState`.
  - Callbacks and handlers:
    - `await index.waitReady(10_000)`, otherwise 503 or `isError`;
    - build a fresh `ApiContext`;
    - parse the arguments with zod (REST query strings are coerced first);
    - call `run`;
    - return the result as `structuredContent` plus a JSON text block, or as an HTTP status with a JSON body.
  - State counters are cached when the index fires `changed`.
  - **Verification:**
    - `tests/apiBridge.test.ts` uses a fake host API object that records the calls. It checks that registering twice unregisters first, that a missing host is a no-op, and that the version error is caught.
    - A REST handler called with a fake req/res returns 400 for `days=abc`, 404 for an unknown project, and 200 with JSON equal to the MCP `structuredContent`.
  - **Estimated Time:** 1.5 h

- [x] **Task 12:** Wire it into `src/main.ts` and the settings.
  - Add `exposeApi: boolean` (default `true`) to `settingsData.ts`, with a toggle in `settings.ts` that calls `bridge.enable()` or `bridge.disable()`.
  - In `onload`: create the bridge, call `register()` if enabled, and listen for `obsidian-local-rest-api:loaded` with `this.registerEvent`.
  - In `onunload`: call `bridge.unregister()`.
  - **Verification:** `npm run build` passes. The bridge tests from Task 11 cover the toggle path (enable, disable, enable leaves exactly one registration).
  - **Estimated Time:** 30 min

### Phase 3: Live verification (MVP: all four asks working end to end)

- [x] **Task 13:** `scripts/smoke-api.sh`, using curl against `OBSIDIAN_API_URL` (default `http://127.0.0.1:27123`) with `OBSIDIAN_API_KEY`. It checks:
  - every `/gtd/` route returns 200 and valid JSON;
  - a request without the key gets 401;
  - `?days=abc` gets 400;
  - MCP `tools/list` over `POST /mcp/` contains every `gtd_*` tool;
  - one `tools/call` per tool returns `structuredContent` deep-equal to the REST JSON (`jq -S` diff);
  - `/openapi.yaml` contains `/gtd/`.
  - **Verification:** run `npm run deploy` to a test vault, then run the script; it exits 0. Paste the output into `validation_log.md`.
  - **Estimated Time:** 1 h

- [x] **Task 14:** Manual lifecycle and client check in Obsidian. This covers acceptance criteria 6 and 7:
  - Disable and re-enable Local REST API → the tools return.
  - Disable gtd-flow → the tools are gone.
  - Turn the setting off → the tools are gone.
  - With Local REST API uninstalled or disabled at startup → gtd-flow loads cleanly with no console errors.

  Then, from Claude through the connector, ask:
  - "what's due in the next 5 days"
  - "what's overdue"
  - "list my projects"
  - "show tasks for project X"

  Check that Claude picks `dueWithin` for the first one.
  - **Verification:** a checklist of observed results in `validation_log.md`. Compare the overdue count against the status-bar badge.
  - **Estimated Time:** 45 min

### Phase 4: Should-have views and state

- [x] **Task 15:** Add V3 `gtd_review` and V4 `gtd_inbox` to the operations table.
  - **Verification:** unit tests check that V3's `dueForReview` equals `projectNotes.filter(isDueForReview)` in Review-view order, that `stale` uses `settings.staleAfterDays` and `ctx.ctime`, and that V4 matches `inboxGroups`. The smoke script is extended and passes.
  - **Estimated Time:** 1 h

- [x] **Task 16:** Add V5 `gtd_list_perspectives` and `gtd_run_perspective` (unknown name → 404), plus V6 `gtd_done`, which uses `resolveRange`, `collectDone` and `groupDone`, with the same parameter names as the `gtd-done` code block.
  - **Verification:**
    - V5's run results equal `runPerspective` groups for each saved perspective.
    - V6 agrees with `collectDone`/`groupDone` for the presets `this-week` and `last-week` and for a custom `from`/`to`; check the preset names in `doneQuery.ts`.
    - The smoke script is extended and passes.
  - **Estimated Time:** 1.5 h

- [x] **Task 17:** `addState` counters `{indexReady, projects, overdue, dueToday, inbox}`, registered only when the host's `apiVersion >= 4`.
  - **Verification:** the bridge unit test checks that `addState` is skipped on a v3 fake and called on a v4 fake, and that `read()` returns the cached counters without recomputing them. Live: `GET /` with the key shows `state["gtd-flow"]`.
  - **Estimated Time:** 30 min

### Phase 5: Documentation and close-out

- [x] **Task 18:** Add a "GTD Flow API" section to `MANUAL.md` covering:
  - setup (install Local REST API; the setting)
  - a table of tools and routes
  - the Task and ProjectSummary fields
  - the GTD-default semantics (`dueWithin` includes overdue, availability, someday)
  - errors
  - example curl and MCP calls

  Add a feature bullet to `README.md`, and a row to MANUAL's "How do I…?" table.
  - **Verification:** every operation name in the operations table appears in MANUAL.md. Check this with a unit test or a grep in the smoke script.
  - **Estimated Time:** 45 min

- [x] **Task 19:** Final validation.
  - Run `npm test` and `npm run build`, run the smoke script again, and go through every acceptance criterion in proposal.md (1–7), recording each one in `validation_log.md`.
  - **Verification:** all criteria are recorded as passing, with evidence.
  - **Estimated Time:** 30 min

## Notes

- **Commits:** one commit per task, or per pair of tightly coupled tasks, on `gtd-api-extension`. Nothing gets pushed or turned into a PR without asking.
- **MVP checkpoint:** after Task 14, all four original asks work end to end. Phase 4 can be deferred without affecting them.
- **Settings scope:** settings read by operations (flag, important and someday tags, `staleAfterDays`, perspectives, inbox options) are read fresh on each call through `ApiContext`, so a settings change needs no re-registration.
- **Inbox flags:** Task 8 must check the exact `inboxGroups` flags the Next Actions view passes, and mirror them, rather than assume them.
- **Bundle size:** if adding zod or `zod-to-json-schema` makes `main.js` too large (more than about +150 KB), Task 10 uses a small converter written for this instead; zod itself is required by the host API.
- **Host interface:** the host repo `obsidian-local-rest-api` is used read-only as a reference, for `publicApi.ts` and the README extension sections.
