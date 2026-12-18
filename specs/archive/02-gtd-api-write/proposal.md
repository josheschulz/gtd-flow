# Proposal: GTD Flow Write API

**Status:** Implemented 2026-12-15 · **Date:** 2026-12-14
**Builds on:** [01-gtd-rest-api-extension](../01-gtd-rest-api-extension/)

## Context

### Current State
GTD Flow publishes a **read-only** API through the Obsidian Local REST API plugin (`src/api/*`). It has 10 operations (`gtd_list_projects`, `gtd_query_tasks`, `gtd_next_actions`, …). Each one becomes an MCP tool `gtd_*` and an authenticated `GET /gtd/...` route, and all of them go through `GtdApiBridge.execute`. One setting, `exposeApi` (default on), registers or unregisters the whole API.

Every write in the plugin today comes from a UI action: `CaptureModal`, `completeTask`/`setTaskState`, `EditTaskModal`, `moveTask`, and `ReviewView.markReviewed`/`ProjectPropertiesModal`. They all use the same guard: re-parse the line and abort if its text no longer matches ("Task moved since last index — try again"). `TaskDto.id` (`path:line`) and `blockId` were added to the read API ahead of time so that writes could use them.

### Problem Statement
An assistant connected over MCP (Claude) or a script can *see* the user's GTD system but can't *act* on it: it can't capture a task, complete one, reschedule it or triage the inbox. The user then has to do these steps by hand. Write access is also more sensitive than read access, so users need to be able to turn it on without also choosing the read setting, and keep it off while reads stay on.

### Stakeholder Impact
- **The user, through Claude or another MCP client:** "capture 'call the dentist' due Friday", "mark the tax task done", "move these inbox items to Project X", "push everything overdue to next week".
- **Scripts and automations:** the same operations as REST calls.
- **Users who want read-only:** nothing changes. Writes stay off until they're turned on.

## Requirements

### Must Have (Critical)
- [ ] **R1 – Two toggles.** Settings shows **"Expose GTD Flow read API"** (the existing `exposeApi` key, default on, so existing installs are unaffected) and **"Allow GTD Flow write API"** (new `exposeWriteApi` key, default **off**).
- [ ] **R2 – Write requires read.** The write toggle is disabled (greyed, with an explanation in its description) while the read toggle is off. Write operations are registered only when **both** are on. Turning read off unregisters everything. The stored write value is kept, so turning read back on restores the earlier write state.
- [ ] **R3 – Live re-registration.** Flipping either toggle takes effect immediately. The bridge re-registers when the *set* of exposed operations changes and does nothing when it hasn't changed, which keeps the existing "don't churn MCP tool lists" behavior.
- [ ] **R4 – Capture.** `gtd_capture_task`: `text` (required), optional `due`, `defer`, `project` (a project reference resolved like the read API: name or path, with 404/409 and candidates), `flagged`, `someday`, `tags[]`. Without `project`, the task goes to the capture note (inbox or today's daily note, following `inboxScope`) at `insertPosition`, exactly like the Capture modal. Only an **active** project is a valid target.
- [ ] **R5 – Change state.** `gtd_set_task_state`: `state` ∈ `todo | in-progress | done | dropped`, optional `reason` (💬). `done` uses `completeLine`, so the ✅ date and the 🔁 next occurrence match a checkbox click. The other states use `setStateLine`. The response includes the new occurrence if one was created.
- [ ] **R6 – Edit fields.** `gtd_update_task`: a partial patch of `text`, `due`, `defer`, `startTime`, `durationMin`, `repeat`, `reason`, `flagged`, `someday`, `addTags[]`, `removeTags[]`. A missing field means "unchanged", and `null` means "clear". The line is rebuilt the same way `EditTaskModal` rebuilds it (`serializeTask` + `editedSystemTags`), so the API and the modal produce identical lines. Validation: ISO dates, durations matched by `parseDuration`, repeat rules matched by `parseRepeat`, non-empty text, and system tags only through their own flags.
- [ ] **R7 – Move / triage.** `gtd_move_task`: `toProject` (project reference, active only), `position` (`top|bottom`, defaulting to the setting) and `leaveLink` (default off; on behaves like triage and leaves a linked bullet behind). It reuses the `moveTask` algorithm (append to the target first, then remove from the source).
- [ ] **R8 – Task identity with a text check.** Every task-targeting operation takes `task` (either `path:line` as returned in `TaskDto.id`, or `path#^blockId`) and a required **`expectText`** (the task's `text` as last read). If the line is missing, isn't a task, or its text differs → **409** `{ message, current }`, where `current` is the line's current text, if any. With a block id, the line is found by its id, so a reordered file still resolves. **Relocation:** if a `path:line` ref points at a line whose text doesn't match, but exactly one *open* task in that file has `text === expectText`, the write targets that task. The response's `task.id` gives the new location, and `relocatedFrom` gives the old one. Zero matches or more than one → 409 (with `candidates` lines for the ambiguous case). This keeps a multi-step review working after earlier writes have shifted lines (🔁 inserts, moves). Relocation never crosses files, and it runs inside the same `vault.process` call as the write. Nothing is written on a 409.
- [ ] **R9 – Same transports, same guarantees.** Each write operation is one entry in the `OPERATIONS` table with `kind: "write"` and an HTTP method (`POST` for capture/state/move, `PATCH` for update). Both MCP and REST go through `execute`: wait for readiness → zod validation → run, and return identical JSON. MCP annotations: `readOnlyHint: false`, `destructiveHint` true only for `gtd_set_task_state` (dropping) and `gtd_move_task`, `openWorldHint: false`. Write routes are documented in the OpenAPI output and tagged as writes.
- [ ] **R10 – Response.** Successful writes return `{ task: TaskDto, created?: TaskDto }`, read back **from the index after it has seen the change** (it waits for the file's next index update, ≤ 3 s). If the index doesn't catch up in time, the response is `{ task: null, path, line, raw, indexed: false }`, which is still a 200 because the write happened.
- [ ] **R11 – Serialized writes.** Write operations run one at a time through a queue in the bridge, so two concurrent calls can't interleave on the same file.
- [ ] **R12 – Tests.** Pure tests for the identity resolution and text check, for each operation's line transform, and for parity: the API's `update` output equals `EditTaskModal`'s serialization, and the API's `done` equals `completeLine`. Bridge tests cover registration across all four toggle combinations, re-registration only on change, method routing and the write queue.
- [ ] **R13 – Project operations.** `gtd_mark_reviewed` (sets `last-reviewed` to today, like the Review view) and `gtd_set_project_status` (`active|on-hold|someday|completed|dropped`, writes frontmatter `status`), both through `processFrontMatter`. Each takes a `project` reference resolved like the read API (404/409 with candidates); the inbox/capture note isn't a valid target. Returns `{ project: ProjectSummaryDto }` after the index catches up, falling back the same way as R10. This is the same frontmatter edit the Review view and the Project properties modal make, which will be refactored onto a shared helper.
- [ ] **R17 – Review skill for agents.** `skills/gtd-project-review/SKILL.md` explains the project review flow and the `gtd_*` calls each step needs, including 409 handling, when to ask the user, and what the API can't do. A test keeps its tool names and example arguments in step with the operations table.

### Should Have (Important)
- [ ] **R14 – Docs.** MANUAL (an API section on writes, the settings table, the "Ask Claude" row), README, `specs/system_context.md`.
- [ ] **R15 – Smoke test.** `scripts/smoke-api.sh --write` creates a scratch project note, runs each write operation against it, checks the results with the read routes, and deletes the note. Without `--write` it stays read-only, as now.
- [ ] **R16 – Precise capture position.** `gtd_capture_task` accepts an optional `after: <task ref>` (insert directly after that task, including below its subtasks, at the same indent) or `parent: <task ref>` (insert as the last subtask of that task / action group, one indent deeper). Each needs an `expectText` for the anchor (`afterText` / `parentText`) and goes through the same locate/relocate rules as R8. It can't be combined with `project`, because the anchor's file decides. Without these, the task goes at `top`/`bottom` as in R4.

### Won't Have (Out of Scope)
- ❌ Deleting tasks or notes (use drop; the host's own vault routes already delete files)
- ❌ Creating, renaming or archiving projects; reordering tasks; editing perspectives or settings
- ❌ Batch operations in a single call (clients can loop; this could come later)
- ❌ Undo/history, dry-run, or Obsidian notices per write (decided: no extra guards beyond the API key + toggle)
- ❌ Editing project `flow`, `review-interval`, color or banner (only `status` and `last-reviewed` through R13; the rest stays in the Properties modal)
- ❌ Per-operation permission toggles, or separate API keys for read and write
- ❌ Writing to archived tasks/notes or to `## Archive` sections

## Proposed Changes

### Architectural Approach
Extend the existing "one table, two transports" design rather than building a second API.

1. **The operation table gains `kind` and `method`.** Read ops stay `kind: "read", method: "GET"`. Write ops have an **async** `run(ctx, args, w)` that receives a `WriteContext`.
2. **Pure core, thin Obsidian edge.** The logic of each write is a pure function from file content to file content or a conflict: `locateTask(content, ref, expectText)` → `{ line } | conflict`, plus the transforms already in `taskWrite.ts` / `serialize.ts` / `insertLine.ts`. `WriteContext` is the only Obsidian-facing part (`process(path, fn)`, `processFrontMatter`, `ensureCaptureFile`, `markdownLink`, `waitForIndex(path)`), and `main.ts` provides it, the same way `BridgeDeps` is provided today. The plugin's modal code paths are refactored to call the same pure helpers wherever a helper is now shared, so the UI and the API can't drift.
3. **Exposure modes.** `main.ts` computes `mode = !exposeApi ? "off" : exposeWriteApi ? "read-write" : "read"`. `bridge.register(mode)` filters the table, and `syncApi()` re-registers only when the mode changes. The host's handle is per plugin (every registration is preceded by `unregister()`), so the only reliable way to add or remove tools is a full re-register on mode change.
4. **REST bodies.** Write routes read JSON from `req.body`, falling back to the query string so the existing `coerceQuery` still works. Task 1 checks how the host parses extension-route bodies.

### Files to Modify/Create
- `src/settingsData.ts`: add `exposeWriteApi: boolean` (default `false`); update the `exposeApi` comment
- `src/settings.ts`: rename the read toggle's label and description, add the write toggle (disabled while read is off, refreshed when read flips), add a search-index entry
- `src/main.ts`: `apiMode()`, mode-aware `syncApi()`, the `WriteContext` implementation, and `waitForIndex` using `index.on("changed")`
- `src/api/operations.ts`: `kind`/`method` on `Operation`, and split the run signatures for read and write
- `src/api/writeOps.ts` *(new)*: the 6 write operations
- `src/api/locate.ts` *(new, pure)*: parse task refs (`path:line`, `path#^id`), find the line, check the text, build conflicts
- `src/api/schemas.ts`: input schemas for the writes (`taskRef`, patch shape) and output shapes
- `src/api/bridge.ts`: `register(mode)`, method-based routing (`.post`/`.patch`), the write queue, MCP annotations from `kind`, body parsing
- `src/api/openapi.ts`: request bodies for non-GET operations, write tag/notes
- `src/editTaskModal.ts`, `src/completeTask.ts`, `src/moveTask.ts`, `src/reviewView.ts`, `src/projectPropertiesModal.ts`: call the shared pure helpers (behavior unchanged)
- `tests/apiWrite*.test.ts` *(new)*, `tests/apiBridge.test.ts`, `tests/apiOpenapi.test.ts`, `tests/apiDocs.test.ts`: extended
- `scripts/smoke-api.sh`: `--write` mode
- `skills/gtd-project-review/SKILL.md` *(new)* and `tests/skillDocs.test.ts` *(new)*
- `MANUAL.md`, `README.md`, `specs/system_context.md`

### Dependencies
- New libraries: none (zod, Local REST API typings already present)
- System requirements: Local REST API with extension API v3+ (unchanged)

### Data Model Changes
- **Settings:** new `exposeWriteApi: boolean = false`. `exposeApi` keeps its key, so nothing needs migrating.
- **API contract (additive):** new MCP tools `gtd_capture_task`, `gtd_set_task_state`, `gtd_update_task`, `gtd_move_task`, `gtd_mark_reviewed`, `gtd_set_project_status`, with routes `POST /gtd/tasks/`, `POST /gtd/task/state/`, `PATCH /gtd/task/`, `POST /gtd/task/move/`, `POST /gtd/project/review/`, `POST /gtd/project/status/`. A new error case is 409 with `current`. Read operations are unchanged.
- **Markdown:** no new syntax. Writes produce exactly the lines the UI produces.

## Verification Strategy

### Acceptance Criteria
1. With read on and write off (the default), MCP `tools/list` shows only the 10 read tools, and `POST /gtd/tasks/` returns 404 from the host.
2. Turning write on makes the write tools appear without a restart. Turning read off removes all of them, and the write toggle shows as disabled.
3. `gtd_capture_task {text:"X", due:"2026-12-18"}` puts `- [ ] X 📅 2026-12-18` in the capture note at the configured position and returns a `TaskDto` whose `id` resolves on the next read.
4. `gtd_set_task_state {state:"done"}` on a 🔁 task produces the same file content as clicking its checkbox in the Next Actions view, including the next occurrence.
5. `gtd_update_task` with a stale `expectText` returns 409 and leaves the file byte-for-byte unchanged.
5a. After completing a 🔁 task (which inserts a line above it), a second write that uses a task id from the earlier read is relocated and succeeds. If two open tasks share that text, the same write returns 409.
6. `gtd_move_task {leaveLink:true}` produces the same source and target content as the Triage command.
7. REST and MCP return identical JSON for the same write (a test with a fake host).
8. `gtd_mark_reviewed` makes the project drop out of `gtd_review`'s due list. `gtd_set_project_status {status:"on-hold"}` removes the project's tasks from `gtd_next_actions`, and the resulting frontmatter matches what the Project properties modal writes.
9. `npm test`, `npm run build` (strict, unused-code checks) and `scripts/smoke-api.sh --write` all pass.

### Testing Approach
- **Unit tests:** `locate.ts` (refs, block-id lookup, text mismatch, unique-text relocation, ambiguous relocation → 409, done tasks ignored for relocation, a non-task line, an out-of-range line); each write's pure transform; input validation (bad dates, durations, repeat rules, a system tag inside `addTags`).
- **Parity tests:** the API's update and the modal's serialization; the API's done and `completeLine`; the API's move and the `moveTask` line logic.
- **Bridge tests (fake host):** registered tool and route sets for each of the 4 toggle combinations, no re-register when the mode is unchanged, POST/PATCH routing, 409 propagation, the write queue's ordering under concurrent calls, readiness 503.
- **OpenAPI tests:** request bodies present for writes, schema converter coverage for the new shapes.
- **Manual:** toggle UX in Settings; Claude Desktop/Code over MCP: capture → complete → move round trip in a test vault.

### Rollback Plan
The write API is off by default and sits behind its own toggle. Turning it off unregisters the write operations immediately. For a full rollback, revert the merge commit: the settings key `exposeWriteApi` is simply ignored by older builds, and read behavior is unchanged.

## Risks & Mitigation

| Risk | Impact | Mitigation |
|------|--------|------------|
| Host doesn't JSON-parse bodies on extension routes | High | Task 1 spike checks this against a running host. Fallbacks: parse the raw body ourselves, or accept the arguments as query params |
| Index lags after a write, so the response is stale or the 3 s wait times out | Med | Wait for the file's own `changed` event. On timeout, return 200 with `indexed:false` and the raw line |
| An assistant writes to the wrong task | High | `expectText` is required and the line is re-checked inside `vault.process` (atomic with the write). Write access is off by default |
| Modal and API drift apart in line format | Med | Modals are refactored onto the shared pure helpers, with parity tests |
| Re-registering on toggle disrupts connected MCP clients | Low | Re-register only when the mode actually changes, as today |
| Concurrent writes to one note | Med | Global write queue plus `vault.process` per file |
| Move is two writes (target, then source) | Med | Keep the existing "a duplicate beats a lost task" order. On a source conflict, report 409 and include the created target task |

## Timeline Estimate
**Medium–Large:** 23 tasks, about 68 min of Claude's working time, plus approval pauses and hands-on checks in Obsidian. Per-task estimates are in [tasks.md](tasks.md).
