# scry: agent guide

Personal engineering-metrics CLI. TypeScript, run directly by Node (type stripping). No build step.

- Commands: `pnpm start`, `pnpm test` (node:test), `pnpm typecheck`.
- Only erasable TypeScript syntax: no enums, no namespaces, no constructor parameter properties. Import local files with the `.ts` extension.
- Layout: `src/sources/*` read raw data. `src/sync.ts` writes it into `src/store.ts` (SQLite, `~/.scry/scry.db`). `src/metrics.ts` aggregates what the store loads. `src/report.ts` (terminal) and `src/dashboard.ts` (HTML) render. Keep sources free of presentation code.
- Store writes must stay idempotent (upserts). A sync can run again over the same data.
- Schema changes: bump `SCHEMA_VERSION` in `src/store.ts` and add a migration. Never drop user history.
- Dashboard: escape every value from the data with `esc()`. Tooltips go through `data-tip` and `textContent` only. Check charts in light and dark mode before you call a change done.
- Every metric has an ID in `docs/metrics-catalog.md`. When you add or change a metric, update its row and status there.
- The repo is public. Never commit output (`out/`) or real names, paths or numbers from the user's data, including in tests and docs.
- PR rules (promotion PRs, fix PRs) live in `src/sources/pr.ts`. Every source and metric uses them; do not copy the regexes elsewhere.
- Benchmarks live in `src/benchmarks.ts`. Each value needs a primary source URL and an `asOf` date. Never add a number you did not find in that source.
- Do not run `pnpm start` to test a change: it writes to the user's real store and reads the keychain. Use tests with a temporary `--db`, or ask the user to run it.
- API prices live in `src/pricing.ts`. Do not guess prices: take them from Anthropic's current pricing.
