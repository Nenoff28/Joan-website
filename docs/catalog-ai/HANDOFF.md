# Handoff (2026-12-15, written by Claude Code)

## Verified
- `scripts/catalog-content/coord.ts` + `coord-cli.ts` (`pnpm catalog:coord`); tests `server/catalogCoord.test.ts` (11 pass): priority claim, no double-claim, lease expiry + token fencing, heartbeat, source-changed block, single publish, publish_unknown, author≠reviewer, mailbox, two connections on one file.
- Existing pipeline (state.json): 4837 products tracked — imported 2710, staged_low (drafts) 1135, validation_failed 815, rejected 42, input_conflict 77, skipped 51, approved 7. (state.json snapshot of 2026-12-07; DB counts NOT re-verified.)

## Services (started 2026-12-15, by Claude, from existing config)
MySQL 3306 (`mysqld --defaults-file=%USERPROFILE%\joan-mysql\my.ini`), site http://localhost:3000 (run from the MAIN worktree `Joan-website`: the catalog worktree shares node_modules and fails with missing axios/xlsx — pre-existing, 13 test files/6 tests fail there identically without our changes), dashboard http://127.0.0.1:3200 (panel "Общ екип (coord)" + `/api/coord`).

## Codex audit findings → status
Fixed + regression tests (REG1–REG7): publish without QA; wrong token on approve/begin/finish; unregistered reviewer; empty digests; legacy coord.db migration; staged ≠ published; uncertain commit quarantined; source hash from locked row; importer gate for apply/replay/staged_low.
Open: (a) compare the current AI draft row version before replacing it (importer); (b) unit test of the importer gate itself needs a dry-run DB batch (not run); (c) admin UI / job auto-publish paths are not technically gated.

## Not done / not verified
1. DB counts of Rejected/Drafts not re-read from joan_local (state.json snapshot above is from 2026-12-07).
2. Queue seeded 2026-12-15 (`catalog:coord seed`): 540 new + 779 rejected, 0 drafts (staged_low drafts are outside the audit queue). Re-seed after a new audit is idempotent. NEVER run `audit --target dryrun`: it overwrites the shared `.catalog-work/audit/*` that the dashboard reads (restore with `audit --target local`).
3. No end-to-end integration test (claim→submit→review→import on joan_dryrun) and no independent re-audit after the latest fixes. No mass publishing started.
4. Tests not yet written: interrupt during research, parallel protected-field check at DB level, dashboard counts vs DB.
5. `.env` was not read by Claude; services use it internally.
