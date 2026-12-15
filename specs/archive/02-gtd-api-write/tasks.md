# Implementation Tasks: GTD Flow Write API

**Status:** 🟢 Complete
**Started:** 2026-12-15
**Completed:** 2026-12-15
**Proposal:** [proposal.md](proposal.md)

Conventions for every task: `npm test` and `npm run build` (strict tsc + unused-code checks) must stay green at the end of each task unless the task says otherwise. Each task's result is logged in `validation_log.md`.

## Task List

### Phase 1: De-risk

- [x] **Task 1: Spike: how the host passes request bodies to extension routes**
  - Read the installed Local REST API `main.js` in the test vault (or the matching upstream source for the installed version). Determine whether `addRoute(...).post/.patch` handlers receive a parsed JSON `req.body`, which content types are parsed, and whether PATCH is routed for extension paths. Confirm that `addMcpTool` accepts `destructiveHint`/`idempotentHint`.
  - Decide the body strategy: use `req.body`, parse a raw text body ourselves, or fall back to the query string. Record the decision and its evidence in `validation_log.md`. No production code.
  - **Verification:** a curl against a throwaway local route or a cited host code path proves the behavior. The decision is logged.
  - **Covers:** risk "host body parsing"
  - **Estimated Time:** 3 min

### Phase 2: Settings and exposure modes

- [x] **Task 2: `exposeWriteApi` setting**
  - `src/settingsData.ts`: add `exposeWriteApi: boolean` (default `false`) and update the `exposeApi` comment to say "read API".
  - **Verification:** a new test asserts `DEFAULT_SETTINGS.exposeWriteApi === false` and `exposeApi === true`. Loading settings saved without the key yields `false`. Build passes.
  - **Covers:** R1
  - **Estimated Time:** 1 min

- [x] **Task 3: Two toggles in Settings**
  - `src/settings.ts`: relabel the read toggle as "Expose GTD Flow read API" and add "Allow GTD Flow write API". The write toggle is disabled with an explanatory description while read is off, and flipping read refreshes the write control's disabled state. Add both to the settings-search index (around line 62). Both toggles call `plugin.syncApi()` (the existing save path).
  - **Verification:** build passes. Toggle behavior is checked manually in Task 22.
  - **Covers:** R1, R2
  - **Estimated Time:** 2 min

- [x] **Task 4: `kind` and `method` on operations; the `WriteContext` contract**
  - `src/api/operations.ts`: add `kind: "read" | "write"` and `method: "GET" | "POST" | "PATCH"` to `Operation`, and mark all 10 existing operations `read`/`GET`. Split the run signatures: read `run(ctx, args)` stays sync, write `run(ctx, args, w: WriteContext)` is async.
  - New `src/api/writeContext.ts` (types only): `process(path, fn) → { ok } | conflict`, `processFrontMatter(path, fn)`, `captureFile() → path`, `markdownLink(toPath, fromPath, subpath, alias)`, `waitForIndex(paths, timeoutMs) → boolean`, `insertPosition`, `today`.
  - Add the `409` shape (`current?`, `candidates?`, `relocatedFrom?`) to `ApiError`.
  - **Verification:** build passes, and all existing API tests pass without changing their expectations.
  - **Covers:** R9 (structure)
  - **Estimated Time:** 3 min

- [x] **Task 5: Bridge exposure modes and main.ts sync**
  - `src/api/bridge.ts`: `register(mode: "read" | "read-write")` filters operations by `kind`, the `mode` getter returns `"off" | "read" | "read-write"`, and MCP annotations are derived from `kind` (writes: `readOnlyHint:false`; `destructiveHint` only on state/move).
  - `src/main.ts`: `apiMode()` from both settings. `syncApi()` re-registers only when the mode differs, and the `obsidian-local-rest-api:loaded` handler registers with the current mode.
  - **Verification:** new tests in `tests/apiBridge.test.ts`:
    - With read on and write off, the host has exactly the 10 read tools and routes.
    - With both on, it also has the write tools.
    - With read off and write either on or off, nothing is registered.
    - A repeated sync with an unchanged mode makes no `unregister` calls.
    - The read tools' annotations are unchanged.
  - **Covers:** R2, R3, acceptance 1 and 2 (unit level)
  - **Estimated Time:** 3 min

- [x] **Task 6: Bridge write transport: methods, bodies, queue**
  - `src/api/bridge.ts`: register non-GET routes with `.post`/`.patch`, read input from the body (per the Task 1 decision), and send write operations through a single promise-chain queue. `execute` passes a `WriteContext` (a new `BridgeDeps.writer()`) to write runs and maps 409 conflicts, including `current`/`candidates`.
  - **Verification:**
    - The fake host gains `.post/.patch` and a dummy write operation.
    - A POST with a JSON body reaches `run` with validated arguments, a bad body gets a 400, and a conflict gets a 409 with `current`.
    - Two concurrent calls run strictly in order, checked with a recorded start/end trace.
    - A 503 is still returned while the index isn't ready.
  - **Covers:** R9, R11
  - **Estimated Time:** 3 min

### Phase 3: Pure core

- [x] **Task 7: `src/api/locate.ts`: task refs, text check, relocation**
  - `parseTaskRef("path:line" | "path#^id")`, and `locateTask(content, ref, expectText) → { line, relocatedFrom? } | conflict`.
  - Rules: the block id is found anywhere in the file; when `path:line` matches, use it. When it doesn't, look for exactly one *open* task with `text === expectText` and relocate to it. No match or several matches → 409 with `current`/`candidates`. Done tasks are never relocation targets. Never cross files.
  - **Verification:** `tests/apiLocate.test.ts` covers:
    - Valid and invalid refs, and a block-id hit or miss.
    - A matching line, a shifted line relocated to a unique match, and an ambiguous match (409 with candidates).
    - Only a done task matching (409), a non-task line, and an out-of-range line.
  - **Covers:** R8, acceptance 5a (logic)
  - **Estimated Time:** 3 min

- [x] **Task 8: Shared pure task transforms + parity**
  - Extract from `EditTaskModal.save` a pure `editTaskLine(task, patch, { flagTag, somedayTag, today })` built on `serializeTask` + `editedSystemTags`. It applies the R6 patch semantics: a missing field means unchanged, `null` means clear, and `addTags`/`removeTags` handle user tags only.
  - Extract a pure `moveTaskLines(raw, opts)` (the moved line + the source replacement) from `moveTask`.
  - Refactor `editTaskModal.ts` and `moveTask.ts` to call the extracted helpers, with no change in behavior.
  - **Verification:**
    - Existing tests (`taskWrite`, `roundTrip`, `serialize`, `moveTaskLine`) pass.
    - A new parity test shows that a patch with all fields gives the same line the modal's field assembly did, for a fixture set that includes repeat, duration, startTime, reason, flag and someday.
    - `npm run build` passes.
  - **Covers:** R6, R7 (shared logic), the drift risk
  - **Estimated Time:** 5 min

- [x] **Task 9: Shared project-frontmatter helpers**
  - Pure `markReviewedFm(fm, today)` and `setProjectStatusFm(fm, status)` in a new `src/projectFrontmatter.ts`. `reviewView.ts` (`markReviewed`) and the status write in `projectPropertiesModal.ts` call them.
  - **Verification:** unit tests on plain objects. The existing Review and Properties behavior is unchanged (build + existing tests). Smoke-checked manually in Task 22.
  - **Covers:** R13 (shared logic)
  - **Estimated Time:** 2 min

### Phase 4: Obsidian edge

- [x] **Task 10: `WriteContext` implementation in main.ts**
  - Implement each part:
    - `process`: `vault.process` around a locate-then-transform callback, which returns a conflict without writing.
    - `processFrontMatter`.
    - `captureFile`: through `ensureCaptureFile`.
    - `markdownLink`: through `fileManager.generateMarkdownLink`.
    - `waitForIndex`.
  - `TaskIndex`'s `"changed"` event carries no path, so add the changed paths as an event argument in `src/taskIndex.ts` and keep existing listeners compatible. `waitForIndex` resolves when every requested path has been re-indexed, or returns false after the timeout.
  - **Verification:** a pure test of the wait logic against a fake emitter covers resolving on the matching path, ignoring other paths, and the timeout. Existing `TaskIndex`-related tests and the build pass.
  - **Covers:** R10 (mechanism)
  - **Estimated Time:** 5 min

### Phase 5: Write operations

All operations are tested in `tests/apiWrite.test.ts` against an in-memory `FakeWriter`: a map of path to content, with `waitForIndex` rebuilding the fixture snapshot from it.

- [x] **Task 11: `gtd_set_task_state` (`POST /gtd/task/state/`)**
  - `done` uses `completeLine` (with the 🔁 next occurrence returned as `created`); `todo`/`in-progress`/`dropped` use `setStateLine` with an optional `reason`. The response is `{ task, created? }`, or the `indexed:false` fallback.
  - **Verification:**
    - Completing a 🔁 fixture task gives the same content as `completeLine` applied by hand (acceptance 4).
    - Dropping with a reason writes 💬 and ❌.
    - A stale `expectText` gives a 409 and leaves the content unchanged (acceptance 5).
    - A second write that uses an id from before the 🔁 insert is relocated (acceptance 5a).
  - **Covers:** R5, R8, R10
  - **Estimated Time:** 3 min

- [x] **Task 12: `gtd_update_task` (`PATCH /gtd/task/`)**
  - zod patch schema: ISO dates and `null`, duration checked by `parseDuration`, repeat checked by `parseRepeat`, non-empty text, and system tags rejected in `addTags`/`removeTags` with a 400 that names the flag to use instead.
  - **Verification:** tests for each field (set, clear, unchanged), the validation errors, a 409 on a stale text, and parity with the Task 8 helper.
  - **Covers:** R6
  - **Estimated Time:** 3 min

- [x] **Task 13: `gtd_capture_task` (`POST /gtd/tasks/`)**
  - Without `project`, the task goes to the capture note; with it, the project is resolved (only active ones accepted, otherwise 404/409 with candidates). The line is built like `CaptureModal`, plus `flagged`/`someday`/`tags`, and inserted with `insertTaskLine` at `insertPosition`.
  - **Verification:**
    - A capture with a due date writes `- [ ] X 📅 2026-12-18` to the capture note at the configured position and returns a `TaskDto` whose `id` resolves (acceptance 3).
    - An on-hold project is rejected.
    - An ambiguous name gets a 409 with candidates.
  - **Covers:** R4
  - **Estimated Time:** 3 min

- [x] **Task 14: `gtd_move_task` (`POST /gtd/task/move/`)**
  - Target first, then source, using the Task 8 helper. `leaveLink` adds the block id and the link bullet. A conflict on the source after the target write returns 409 with the created target task.
  - **Verification:**
    - A move with `leaveLink:true` produces the same source and target content as the triage algorithm (acceptance 6).
    - A plain move deletes the source line.
    - A source that changed in between gets a 409 that includes `created`.
  - **Covers:** R7
  - **Estimated Time:** 3 min

- [x] **Task 15: `gtd_mark_reviewed` and `gtd_set_project_status`**
  - Routes `POST /gtd/project/review/` and `POST /gtd/project/status/`. Projects are resolved like the read API, and inbox notes are rejected. Both use the Task 9 helpers and return `{ project: ProjectSummaryDto }`.
  - **Verification:**
    - After `gtd_mark_reviewed`, the project is no longer in `gtd_review`'s `dueForReview`.
    - After `on-hold`, its tasks are no longer in `gtd_next_actions`, and the frontmatter equals what the Properties modal helper writes (acceptance 8).
  - **Covers:** R13
  - **Estimated Time:** 3 min

- [x] **Task 16 (Should Have): capture `after` / `parent`**
  - `after` + `afterText`, or `parent` + `parentText`, located with the Task 7 rules. `after` inserts below the anchor's subtree at the same indent; `parent` inserts as the last child, one indent deeper. Either one combined with `project` is a 400.
  - **Verification:** tests cover inserting after a task that has subtasks, adding a child to an action group (the next action is then recomputed correctly), a relocated anchor, an ambiguous anchor (409), and the combination with `project` (400).
  - **Covers:** R16
  - **Estimated Time:** 3 min

### Phase 6: Contract and transports

- [x] **Task 17: OpenAPI for write routes**
  - `src/api/openapi.ts`: a `requestBody` (JSON) for non-GET operations, documented 409 responses, a description that says writes need the write toggle. Extend the zod converter to cover any new zod features, so an unsupported one throws.
  - **Verification:** `tests/apiOpenapi.test.ts` gives every write operation a path with the right method and a request body schema, and the converter test passes.
  - **Covers:** R9
  - **Estimated Time:** 3 min

- [x] **Task 18: REST and MCP give identical results for writes**
  - **Verification:** for each write operation, a fake-host test sends the same arguments over MCP and REST on two identical in-memory vaults. The JSON and the resulting file contents are equal.
  - **Covers:** R9, acceptance 7
  - **Estimated Time:** 3 min

### Phase 7: Docs, smoke test and agent skill

- [x] **Task 19: Documentation**
  - `MANUAL.md`:
    - A write-API subsection covering every write tool and its route, the text check and relocation, the 409 shapes, and the `indexed:false` fallback.
    - The settings table with both toggles.
    - The "Ask Claude" row.
    - A short example of a review loop driven by Claude.
  - `README.md`: a feature line.
  - Update `tests/apiDocs.test.ts` so it checks for `<METHOD> <route>`.
  - **Verification:** `tests/apiDocs.test.ts` passes for all 16 operations, and the links in the manual resolve.
  - **Covers:** R14
  - **Estimated Time:** 3 min

- [x] **Task 20 (Should Have): `scripts/smoke-api.sh --write`**
  - Create the scratch project note through the host's vault route. Then:
    - Capture, update, set state (including 🔁), move, mark reviewed and set status, checking each with the read routes.
    - Expect a 409 on a stale `expectText`.
    - Delete the scratch note.
  - Without `--write`, the script stays read-only.
  - **Verification:** the script exits 0 against the test vault with write on. With write off, the first write gets a 404 and the script reports "write API disabled" clearly.
  - **Covers:** R15
  - **Estimated Time:** 3 min

- [x] **Task 21: Agent skill for project reviews**
  - Create `skills/gtd-project-review/SKILL.md` with `name` and `description` frontmatter that triggers on requests such as "do my weekly review" or "review my projects". Contents:
    - **Before starting:** check that the `gtd_*` tools are there (clients may prefix the names). If only the read tools are, say the write toggle is off and offer a read-only review.
    - **The flow, with the call for each step:**
      1. `gtd_review` for due, stalled and stale projects; optionally `gtd_inbox` first and `gtd_done` / `gtd_forecast` for context.
      2. `gtd_get_project` for one project at a time, oldest review first.
      3. Summarize the project, propose changes, and get the user's decision.
      4. Apply it with `gtd_set_task_state`, `gtd_update_task`, `gtd_capture_task`, `gtd_move_task` or `gtd_set_project_status`.
      5. `gtd_mark_reviewed` only once the user is finished with that project.
      6. `gtd_review` again to confirm, then a short wrap-up of what changed.
    - **What to do for each stalled reason:** no tasks, all closed, all someday, deferred, blocked.
    - **Call rules:** pass `task` and `expectText` exactly as last read; on a 409, re-read the project and never guess; `indexed:false` means the write succeeded, so don't retry it.
    - **Judgment rules:** never complete, drop or change status without the user's decision; never mark a project reviewed that was skipped.
    - **Limits:** no project creation, archiving, or flow/review-interval edits; point the user to the plugin UI.
    - A short worked example with real arguments.
  - Document in `MANUAL.md` and `README.md` how to install it (copy the folder to `~/.claude/skills/`).
  - Describe `after`/`parent` only if Task 16 shipped.
  - **Verification:** new `tests/skillDocs.test.ts` checks that the frontmatter has `name` and `description`, every `gtd_*` name in the skill exists in `OPERATIONS`, all six write operations are mentioned, and the example arguments parse against the operations' zod schemas. Used for real in Task 23.
  - **Covers:** R17
  - **Estimated Time:** 3 min

### Phase 8: Validation

- [x] **Task 22: Full suite + manual toggle check**
  - Run `npm test` and `npm run build`, then `npm run deploy` to the test vault.
  - In Settings:
    - Read on and write off (the default) shows only the read tools.
    - Turning write on adds the write tools without a restart.
    - Turning read off greys out write and removes every tool.
    - Turning read back on restores the earlier write state.
    - Review's "Mark reviewed" and the Properties modal still work.
  - **Verification:** all tests and the build pass; the checklist above is recorded in the validation log (acceptance 1, 2, 9).
  - **Estimated Time:** 2 min

- [x] **Task 23: End-to-end review loop through Claude**
  - Install the Task 21 skill. In a test vault with Claude connected over MCP, ask for a project review and let the skill drive it:
    - Start from `gtd_review`.
    - For each project due, read it with `gtd_get_project`, complete or drop some tasks (including a 🔁 task, followed by a later write that uses an id from before the write), defer a task, and add a next action (including a `parent` capture).
    - Put one project on hold, mark the others reviewed, and finish with `gtd_review` empty.
  - **Verification:** the transcript and the resulting note diffs are recorded in the validation log. No 409s are left unresolved, and no lines are corrupted or duplicated. Claude follows the skill's order and asks before changing anything; any unclear step is fixed in `SKILL.md`.
  - **Estimated Time:** 3 min

## Notes
- **Order:** Task 1 can change how Task 6 reads bodies. Tasks 7–9 come before the operations so the operations stay thin. Task 10 changes `TaskIndex`'s event payload, so it stays backward-compatible for existing listeners.
- **Optional tasks:** Tasks 16 and 20 are Should Have. If time runs short they can be deferred without blocking Must Have acceptance (5a/8 don't depend on them; Task 23 then skips the `parent` capture).
- **Out of scope (per proposal):** project creation, archiving, editing project flow/review-interval, deletes, batch calls, dry-run, notices on each write.
- **Completion phase:** update `specs/system_context.md` (API section: writes, modes, `WriteContext`, locate/relocate, changed-paths event) and archive this folder to `specs/archive/02-gtd-api-write`.
- **Estimate:** about 68 min of Claude's working time in total. This excludes approval pauses between tasks and the hands-on checks in Obsidian (Tasks 22 and 23).
