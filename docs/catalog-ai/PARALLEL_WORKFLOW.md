# Parallel catalog AI: Claude Code + Codex as equal workers

Status (2026-12-15): coordination layer + importer gate built, 23 unit tests green, Codex audits 1–2 addressed. **Queue not seeded, no end-to-end integration test, no mass publishing yet** — see HANDOFF.md.

## Rules
- Both agents are equal. Priority is global: `rejected` → `draft` → `new`. No static split.
- Work only through `corepack pnpm catalog:coord ...` (file `.catalog-work/coord.db`, SQLite WAL, every write in `BEGIN IMMEDIATE`). Never edit `state.json`/`coord.db` by hand.
- Agent id = `claude-<n>` / `codex-<n>`; register once: `catalog:coord register --agent codex-1 --kind codex`.
- One product has one owner at a time (`claim` is atomic). Lease 900 s by default; renew with `heartbeat` (per product, with your token). An expired lease returns the product to the queue and the old token is rejected.
- Author ≠ reviewer, both registered. Flow: `claim` → author writes output → `submit --result <resultHash>` → OTHER agent `review --verdict approve|reject --result <resultHash>` (stale hash refused) → author `begin-publish --hash <sourceHash> --result <resultHash>` → importer writes → `finish-publish`. `catalog:coord hashes --batch <id>` prints both hashes. Empty hashes are refused.
- `catalog import --apply` needs `batches/<id>/claims.json` = `{ "<productId>": {"agent":"claude-1","token":"<claim token>"} }`. The importer itself calls begin-publish (hash of the row locked FOR UPDATE), re-asserts the ticket before each write and before COMMIT, finishes (`published`, or `staged` for low-confidence drafts), aborts to the queue only if COMMIT was never attempted, and quarantines (`publish_unknown`) if COMMIT's outcome is unknown. Integrity errors stop the whole import. No flag bypasses this.
- Other write paths: `replace-spec-descriptions --apply` needs `JOAN_HUMAN_MASS_UPDATE=1` (human only); `manual.ts` (dashboard manual approvals), the admin UI "publish AI content" and server job auto-publish are human/owner paths — agents must not use them.
- Publishing: `begin-publish --hash <current source hash>` must succeed first (blocks: not owner / lease expired / already published / source changed since enqueue / previous publish unfinished). After the DB write, `finish-publish`. Status `publish_unknown` (crash mid-publish) is never retried automatically: check the DB, then `reconcile --outcome queued|published`.
- Forbidden: prices, promo prices, stock, variants, internal codes, categories, units, relations (existing allowlist in `catalog import` applies); production DB; push; deploy; deleting data; editing the other agent's claimed batch files.
- Infra files (`scripts/catalog-content/*`, `server/*`, docs) are edited by ONE agent at a time: announce with `send --to '*' --kind lock --body '{"files":[...]}'` and release with kind `unlock`. Code changes in parallel go in a separate git worktree.

## Mailbox (async, both directions)
`send --agent A --body-file f.json (preferred: pnpm/cmd.exe mangles quotes in --body) --to B|'*' --kind task|note|result|lock|unlock|question --body '<json>'`; `inbox --agent A` (prints unread, marks you seen); `ack --agent A --id N`. Delegate = `kind task` with `{"productIds":[...],"why":"..."}`. Check `inbox` at the start of every batch and after every ~10 products.

## Recovery
Interrupted? Run `claim` again: expired leases are reclaimed by whoever asks next. `status` shows tasks per state, agents and last_seen.
