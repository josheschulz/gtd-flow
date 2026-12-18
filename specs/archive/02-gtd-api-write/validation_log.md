# Validation Log: GTD Flow Write API

Date: 2026-12-15. Baseline: 41 test files / 412 tests passing. Work is uncommitted on `main`.

## Task 1: Host request bodies
- **Status:** ✅ Pass, from the installed host's source (Local REST API 5.6.0 `main.js`); read only
- `express.json` (`application/json`), `express.text` (`text/*`) and `express.raw` (`*/*`) are applied before `apiExtensionRouter`, so extension routes get parsed JSON, a string, or a Buffer. `addRoute` returns Express's `router.route(path)`, so POST and PATCH work. Annotations are passed through.
- **Decision:** use `req.body`; parse text/bytes as JSON ourselves; with no body, use the query string.

## Tasks 2–21
- **Status:** ✅ Pass
- **Verification:** `npm test` → 45 files / 474 tests passed; `npm run build` clean
- Task 3: types and build only. The toggles have not been seen in Obsidian (Task 22).
- Task 20: run against a local stand-in server (the real bridge over `tests/apiFakeVault.ts`), not Obsidian: `--write` 30 passed / 0 failed with both scratch notes deleted; without `--write` 19 / 0; with the write API off, 404 plus a clear message and exit 1.
- Task 21: skill checked by `tests/skillDocs.test.ts`.

### Differences from the plan
- **Task 10:** `TaskIndex`'s event was not changed. A write waits until the index holds exactly the tasks it wrote (`waitForEvent` in `src/ready.ts`). "This path changed" could be satisfied by an earlier pending edit.
- **Tasks 8, 12:** `patchTaskLine` keeps tab indents, `^block-ids`, priorities and `➕` dates, which the edit modal drops. Lines without those are identical to the modal's. The modal itself is unchanged.
- **Task 12:** `durationMin` is a number, so `parseDuration` isn't involved.
- **Validation beyond the plan:** unknown fields on writes are refused; text and reasons that would add lines or be parsed as metadata are refused.

## Task 22: Full suite + manual toggle check
- **Status:** ✅ Pass. Deployed to the user's real vault on 2026-12-15, at their request; installed files match the build.
- Live, write API on: the six write tools register and all 20 read-side smoke checks pass.
- The first live `--write` run failed at "scratch projects are indexed". This was a script bug, not a plugin bug: it defaulted to `GTD/Projects`, but this vault's projects folder is `Projects`. The script now uses the first listed project's folder (first checked against a local mock). Its scratch notes were deleted, and the empty `GTD/Projects` folder it left was removed.
- Live `--write` re-run with the fixed script: all passed, as reported by the user (output not captured here).
- Checked by the user in Obsidian: turning read off greys out write and turning it on restores it; Mark reviewed and the Properties modal work.

## Task 23: End-to-end review loop through Claude
- **Status:** ✅ Pass, as reported by the user on 2026-12-15 ("everything works"). The transcript and note diffs were not captured here. A scripted version over the bridge and the fake vault passes (`tests/apiWrite.test.ts`, "a whole project review").
