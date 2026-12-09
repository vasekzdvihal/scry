# scry: agent guide

Personal engineering-metrics CLI. TypeScript, run directly by Node (type stripping). No build step.

- Commands: `pnpm start`, `pnpm test` (node:test), `pnpm typecheck`.
- Only erasable TypeScript syntax: no enums, no namespaces, no constructor parameter properties. Import local files with the `.ts` extension.
- Layout: `src/sources/*` read raw data, `src/metrics.ts` aggregates, `src/report.ts` renders. Keep sources free of presentation code.
- Every metric has an ID in `docs/metrics-catalog.md`. When you add or change a metric, update its row and status there.
- The repo is public. Never commit output (`out/`) or real names, paths or numbers from the user's data, including in tests and docs.
- API prices live in `src/pricing.ts`. Do not guess prices: take them from Anthropic's current pricing.
