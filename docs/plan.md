# Plan

## Goal

A fun, private scoreboard for agent-driven engineering work. It replaces "time in editor" (WakaTime) now that agents write the code.

Non-goals:
- Ranking or judging people. A single number like a PR count is easy to game (Goodhart's law).
- A team tool. Tools such as DX, LinearB and Jellyfish already do that.

Design rules:
- Use standard frameworks, not our own: the DX AI Measurement Framework (utilization, impact, cost) plus DORA quality signals. See [research.md](research.md).
- Show every throughput number next to a quality number and a cost number.
- All data stays on this machine. The repo is public, so never commit output (`out/` is gitignored).
- Null means "no data". Zero means "measured, none".

## Architecture

```
sources/claude.ts  ─┐  sync.ts                 store.ts                     metrics.ts      report.ts (terminal, --json)
sources/github.ts  ─┤
sources/ado.ts     ─┼─▶ (incremental) ─▶ ~/.scry/scry.db (SQLite) ─▶ (weekly rows) ─▶ dashboard.ts (HTML)
sources/git.ts     ─┘                    sessions, prompts, turns,
                                         pr_links, prs, commits
```

The store holds normalized events. Views read only the store, and sources write only events. Costs are computed from tokens at report time, so a price update applies to all history.

## Phases

### Phase 0: POC ✅

- [x] CLI `scry` with `--days`, `--since`, `--skip`, `--json`
- [x] Claude Code transcripts: prompts, sessions (yours and automated), wall time, agent time, tokens, API-equivalent cost, Claude-created PRs
- [x] GitHub: merged PRs, lead time, lines, fix-PR share
- [x] Local git: commits and AI-assisted share
- [x] Weekly table, top projects, top repos
- [x] Metrics catalog (this folder)

### Phase 1: history and store

- [x] SQLite store with normalized events (`node:sqlite`). A per-file byte offset means a sync parses only new transcript lines.
- [x] Backfill: all transcripts that still exist, plus 365 days of GitHub and git (`--backfill-days`).
- [x] Idempotent upserts: dedupes prompts copied into resumed sessions, which the POC counted twice.
- [ ] Daily sync (launchd or `/schedule`) so history survives transcript cleanup. Claude Code deletes transcripts after 30 days by default.
- [ ] Config file `~/.scry/config.json`: roots, extra author emails, timezone, activity timeout.

### Phase 2: more sources

- [x] Azure DevOps PRs (I8), for work repos that are not on GitHub. Reuses the Azure DevOps MCP's URL and keychain PAT, or env vars.
- [x] Promotion PRs (develop → staging, release branches, merge-branch syncs) are stored but not counted. Fix PRs are found by title or source branch (on Azure DevOps without `hotfix-` branches).
- [ ] Trackers: Linear, YouTrack, Notion (I9, Q9).
- [ ] WakaTime API: the pre-agent baseline (U15).
- [ ] Optional OpenTelemetry receiver for the official Claude Code metrics (U12, cross-check of C1).
- [ ] Other agents (Codex, Cursor) if you use them.

### Phase 3: views

Each view is a separate module on top of the store. Pick metrics by ID from the catalog.

| View | What | Metrics |
|---|---|---|
| V1 Terminal table ✅ | `scry report` | U1–U7, I1–I6, Q1, C1, C2, C8 |
| V2 HTML dashboard ✅ | `scry dashboard`: tiles, weekly charts, breakdowns, table view. Light and dark mode, hover tooltips. | U1, U4, U5, I1, I3, I4, I6, Q1, C1, C8 |
| V3 Activity calendar ✅ | Part of V2: 52-week heatmap of prompts per day | U11 |
| Benchmarks (ghosts) ✅ | Part of V2: dashed benchmark marks on charts and a "How you compare" table. See the catalog. | I1, I3, C1 |
| V4 "Wrapped" | Yearly or monthly story: top repos, records, longest streak, most expensive day | mixed |
| V5 Status line | One line in the Claude Code status line or the Orca bar: today's prompts, agent hours, $ | U1, U5, C1 |
| V6 Leverage card | Throughput vs. quality vs. cost on one card, framed like the DX AI framework | I1, Q1–Q3, C2, C4 |
| V7 Weekly digest | Markdown summary with week-over-week change | any |

### Phase 4: real quality metrics

- [ ] Q2 reverts, Q3 rework rate (follow-up fix on the same files within 7 days)
- [ ] Q5 review rounds, Q6 CI first-pass rate, Q8 abandoned PRs
- [ ] E1 weekly self-rating prompt, shown next to the numbers

### Phase 5: project hygiene

- [ ] Apply the personal JS/TS baseline: ESLint config, pre-commit hook, GitHub Actions CI
- [ ] Minor findings left from the POC review:
  - A broken Azure DevOps `config.json` (no `baseUrl`) fails with "Invalid URL". Check it and say what is wrong.
  - The transcript reader loads the whole unread part of a file. Read in chunks, for very large first syncs.
  - A transcript that is rewritten with the same size is not read again. This is rare.
  - The table helper and the breakdown columns exist in both `report.ts` and `dashboard.ts`. The three PR and git sync steps repeat the same pattern.
- [ ] Publish as a CLI (`npx scry`) if it proves useful

## Decisions

1. **Store:** SQLite through `node:sqlite`. It is built into Node and adds no dependency. (Decided.)
2. **First view after the POC:** V2 HTML dashboard with the V3 calendar. V5 status line is next. (Decided by default; change it if you prefer.)
3. **Automated sessions in cost:** shown both ways. API $ is the total, Bot $ is the bot part (C8). C2 still uses the total. (Decided by default.)

## Open decisions

1. **Pricing upkeep:** the price table is hand-maintained. It could read prices from a JSON file you update. The CLI already warns when a model has no price.
2. **Daily sync:** a launchd agent on this Mac, or a Claude Code scheduled task?

## Calculation notes

- Week = Monday to Sunday, local time. The first and last weeks of a range are usually partial.
- Activity timeout = 15 min, the same as WakaTime's default.
- One API message can appear in several transcript records (one per content block). Dedupe by `message.id`.
- PR lead time uses `createdAt`, so draft time counts.
