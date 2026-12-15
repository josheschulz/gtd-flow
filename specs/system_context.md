# System Context: GTD Flow

Living architecture summary, updated when a change completes. Full usage: [MANUAL.md](../MANUAL.md) ("Under the hood" covers internals). Change history: [specs/archive/](archive/) (active work lives in `changes/`).

## Core model

- **Markdown is the source of truth.** `TaskIndex` (`src/taskIndex.ts`) keeps an in-memory snapshot of `Project[]`: project notes (with their member notes merged in by `projectAssembly`) plus inbox notes (`kind: "inbox"`). It rebuilds at layout-ready and updates on metadata-cache, delete and rename events.
- **GTD rules are pure functions over the snapshot:** `engine.ts` (availability, forecast, overdue, review), `stalled.ts`, `perspectives.ts`, `doneQuery.ts`, `selectors.ts`. The views and the API call these; neither re-implements them.
- **Tests:** vitest over pure modules only. The `obsidian` package has no runtime code, so anything that imports it is kept thin and its logic is moved into pure helpers (for example `src/ready.ts`).

## GTD Flow API (read: [archive/01-gtd-rest-api-extension](archive/01-gtd-rest-api-extension/); write: [archive/02-gtd-api-write](archive/02-gtd-api-write/))

An API published through the **Obsidian Local REST API** plugin's extension mechanism. Local REST API is optional: without it, nothing changes.

```
src/api/context.ts     ApiContext: snapshot, get(), brokenLinks, today, settings subset, ctime()
src/api/dto.ts         TaskDto / ProjectSummaryDto (+ Availability cache per call)
src/api/query.ts       resolveProject, queryTasks (perspective model + date ranges), groupItems, perspectiveToQuery
src/api/schemas.ts     zod shapes (shared by MCP, REST validation, OpenAPI)
src/api/opTypes.ts     ReadOperation / WriteOperation types, op()/writeOp(), ok/fail, resolveOrFail
src/api/operations.ts  READ_OPERATIONS, and OPERATIONS = read + write: {kind, method, name, route, title, description, input, output, run}
src/api/writeOps.ts    WRITE_OPERATIONS: capture, set state, update, move, mark reviewed, set project status
src/api/locate.ts      task refs (path:line, path#^id) → line, with the expectText check and relocation
src/api/writeContext.ts WriteContext: the vault access a write gets (main.ts implements it; tests/apiFakeVault.ts fakes it)
src/api/openapi.ts     OpenAPI description generated from the table (own small zod→JSON Schema converter)
src/api/state.ts       headline counters for the host's GET / state section
src/api/bridge.ts      GtdApiBridge: getAPI handle → addMcpTool + addRoute (GET/POST/PATCH) per published operation, addOpenApiDescription, addState (v4+)
src/main.ts            setUpApi(): register at load and on `obsidian-local-rest-api:loaded`; syncApi() follows the two settings; apiWriter(); onunload unregisters
```

- **One table, two transports.** Each operation is registered as an MCP tool `gtd_*` and a REST route `/gtd/...`, and both go through `GtdApiBridge.execute` (wait for readiness → zod validation → `run`). REST and MCP therefore return identical JSON.
- **Parity is enforced by tests:** `queryTasks` equals `runPerspective` (the default perspectives plus a 960-case matrix); `overdue` equals `overdueCount`; `dueWithin N` equals Forecast's due items; each view operation equals the function behind its view.
- **GTD defaults:** `dueWithin` includes overdue (like the Due soon perspective); `overdue` counts like the badge (action-group headers that still have open subtasks are excluded). On-hold projects are left out of task queries.
- **Host contract:** extension API v3 is required (`getAPI(app, manifest, 3)`); `addState` is feature-detected for v4. Every registration call is preceded by `unregister()`, because the host returns the same handle per plugin id until it's unregistered.
- **Settings and modes:** `exposeApi` (read, default on) and `exposeWriteApi` (default off, inert while `exposeApi` is off) give a mode: `off`, `read` or `read-write`. The host tears registrations down all at once, so `bridge.sync(mode)` re-registers on a change of mode and otherwise does nothing.
- **Writes:** run one at a time through a queue in the bridge. Each locates its line inside the same `vault.process` call that rewrites it, so a conflict (409) changes nothing. Afterwards it waits (3 s at most) until the index holds exactly the tasks of the text it wrote, not just for "some change", and returns the task as the next read would; `indexed: false` is the timeout case.
- **Same lines as the UI:** modals, commands and API share `taskWrite.ts`, `taskEdit.ts`, `insertLine.ts` and `projectFrontmatter.ts`. `patchTaskLine` additionally keeps what the edit modal drops (tab indents, `^block-id`, priority, `➕`).
- **Write safety:** only indexed notes, never `## Archive`; text and reasons must parse back as themselves, which refuses line breaks and smuggled metadata; unknown fields are refused.
- **Dependencies:** `zod ~3.25.76` (runtime; it must match the host's zod major), plus dev dependencies `obsidian-local-rest-api ^5.3.0` (types and the tiny `getAPI`) and `@types/express`. The install needed `--legacy-peer-deps` because of an unrelated pin conflict between `obsidian@latest` and `@codemirror/state`.
- **Smoke test:** `scripts/smoke-api.sh` (curl + jq) against a running vault; read-only unless `--write`, which uses and deletes its own scratch notes.
- **Agent skill:** `skills/gtd-project-review/SKILL.md`; `tests/skillDocs.test.ts` keeps its tool names and example arguments valid.
- **Not yet:** creating or archiving projects, editing flow/review interval, archived notes in `gtd_done`, Timeline.
