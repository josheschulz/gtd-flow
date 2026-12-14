# System Context: GTD Flow

Living architecture summary, updated when a change completes. Full usage: [MANUAL.md](../MANUAL.md) ("Under the hood" covers internals). Change history: [specs/archive/](archive/) (active work lives in `changes/`).

## Core model

- **Markdown is the source of truth.** `TaskIndex` (`src/taskIndex.ts`) keeps an in-memory snapshot of `Project[]`: project notes (with their member notes merged in by `projectAssembly`) plus inbox notes (`kind: "inbox"`). It rebuilds at layout-ready and updates on metadata-cache, delete and rename events.
- **GTD rules are pure functions over the snapshot:** `engine.ts` (availability, forecast, overdue, review), `stalled.ts`, `perspectives.ts`, `doneQuery.ts`, `selectors.ts`. The views and the API call these; neither re-implements them.
- **Tests:** vitest over pure modules only. The `obsidian` package has no runtime code, so anything that imports it is kept thin and its logic is moved into pure helpers (for example `src/ready.ts`).

## GTD Flow API (added 2026-12-14; spec: [archive/gtd-rest-api-extension-20261214](archive/gtd-rest-api-extension-20261214/))

A read-only API published through the **Obsidian Local REST API** plugin's extension mechanism. Local REST API is optional: without it, nothing changes.

```
src/api/context.ts     ApiContext: snapshot, get(), brokenLinks, today, settings subset, ctime()
src/api/dto.ts         TaskDto / ProjectSummaryDto (+ Availability cache per call)
src/api/query.ts       resolveProject, queryTasks (perspective model + date ranges), groupItems, perspectiveToQuery
src/api/schemas.ts     zod shapes (shared by MCP, REST validation, OpenAPI)
src/api/operations.ts  OPERATIONS table: {name, route, title, description, input, output, run}
src/api/openapi.ts     OpenAPI description generated from the table (own small zod→JSON Schema converter)
src/api/state.ts       headline counters for the host's GET / state section
src/api/bridge.ts      GtdApiBridge: getAPI handle → addMcpTool + addRoute(GET) per operation, addOpenApiDescription, addState (v4+)
src/main.ts            setUpApi(): register at load and on `obsidian-local-rest-api:loaded`; syncApi() follows the setting; onunload unregisters
```

- **One table, two transports.** Each operation is registered as an MCP tool `gtd_*` and a REST route `GET /gtd/...`, and both go through `GtdApiBridge.execute` (wait for readiness → zod validation → `run`). REST and MCP therefore return identical JSON.
- **Parity is enforced by tests:** `queryTasks` equals `runPerspective` (the default perspectives plus a 960-case matrix); `overdue` equals `overdueCount`; `dueWithin N` equals Forecast's due items; each view operation equals the function behind its view.
- **GTD defaults:** `dueWithin` includes overdue (like the Due soon perspective); `overdue` counts like the badge (action-group headers that still have open subtasks are excluded). On-hold projects are left out of task queries.
- **Host contract:** extension API v3 is required (`getAPI(app, manifest, 3)`); `addState` is feature-detected for v4. Every registration call is preceded by `unregister()`, because the host returns the same handle per plugin id until it's unregistered.
- **Setting:** `exposeApi` (default on).
- **Dependencies:** `zod ~3.25.76` (runtime; it must match the host's zod major), plus dev dependencies `obsidian-local-rest-api ^5.3.0` (types and the tiny `getAPI`) and `@types/express`. The install needed `--legacy-peer-deps` because of an unrelated pin conflict between `obsidian@latest` and `@codemirror/state`.
- **Smoke test:** `scripts/smoke-api.sh` (curl + jq, read-only) against a running vault.
- **Not yet:** writes (complete, capture, reschedule; `TaskDto.id = path:line` and `blockId` are there for this), archived notes in `gtd_done`, Timeline.
