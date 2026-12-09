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

Now (POC):

```
sources/claude.ts  ─┐
sources/github.ts  ─┼─▶ metrics.ts (weekly rows, totals, breakdowns) ─▶ report.ts (terminal) / --json
sources/git.ts     ─┘
```

Target:

```
sources/*  ─▶  normalized events  ─▶  store (~/.scry/scry.db, SQLite)  ─▶  metrics  ─▶  views/*
               (prompt, turn,          incremental: only new
                pr, commit, task)      transcript lines / PRs
```

Normalized events decouple views from sources. A new view reads only the store, and a new source writes only events.

## Phases

### Phase 0: POC ✅

- [x] CLI `scry` with `--days`, `--since`, `--skip`, `--json`
- [x] Claude Code transcripts: prompts, sessions (yours and automated), wall time, agent time, tokens, API-equivalent cost, Claude-created PRs
- [x] GitHub: merged PRs, lead time, lines, fix-PR share
- [x] Local git: commits and AI-assisted share
- [x] Weekly table, top projects, top repos
- [x] Metrics catalog (this folder)

### Phase 1: history and store

- [ ] SQLite store with normalized events. Keep a per-file offset so the CLI parses only new transcript lines.
- [ ] Daily snapshot (launchd or `/schedule`) so history survives transcript cleanup. Claude Code deletes old transcripts after a retention period.
- [ ] Config file `~/.scry/config.json`: roots, extra author emails, timezone, activity timeout.
- [ ] Backfill from all transcripts that still exist.

### Phase 2: more sources

- [ ] Azure DevOps PRs (I8), for work repos that are not on GitHub.
- [ ] Trackers: Linear, YouTrack, Notion (I9, Q9).
- [ ] WakaTime API: the pre-agent baseline (U15).
- [ ] Optional OpenTelemetry receiver for the official Claude Code metrics (U12, cross-check of C1).
- [ ] Other agents (Codex, Cursor) if you use them.

### Phase 3: views

Each view is a separate module on top of the store. Pick metrics by ID from the catalog.

| View | What | Metrics |
|---|---|---|
| V1 Terminal table | Today's POC output | U1–U7, I1–I6, Q1, C1, C2 |
| V2 HTML dashboard | Static page with weekly charts. Open it locally or publish it as a private artifact. | all ✅ and 🔜 |
| V3 Activity calendar | GitHub-style year heatmap of prompts or agent hours | U11, U4 |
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
- [ ] Publish as a CLI (`npx scry`) if it proves useful

## Open decisions

1. **Store:** SQLite (`node:sqlite`, built into Node) or JSON snapshots? Recommendation: SQLite. It is built in, needs no dependencies, and makes views simple queries.
2. **First view after the POC:** V2 HTML dashboard or V5 status line? V5 is small and gives a daily glance. V2 shows trends.
3. **Automated sessions in cost:** C2 counts bot sessions too. Should it split "your" cost from "bot" cost?
4. **Pricing upkeep:** the price table is hand-maintained. It could read prices from a JSON file you update, or the CLI could warn when a model is missing (it does already).

## Calculation notes

- Week = Monday to Sunday, local time. The first and last weeks of a range are usually partial.
- Activity timeout = 15 min, the same as WakaTime's default.
- One API message can appear in several transcript records (one per content block). Dedupe by `message.id`.
- PR lead time uses `createdAt`, so draft time counts.
