# Changelog

All notable changes to scry. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.1.0] - 2026-12-10

The proof of concept: a local scoreboard for agent-driven engineering work, built on the DX AI Measurement Framework and DORA quality signals.

### Added

- **CLI** `scry` with three commands: `report` (weekly terminal table, the default), `sync` and `dashboard`. Options for the range (`--days`, `--since`), sources (`--skip`), JSON output and file locations.
- **Claude Code source:** prompts, sessions (yours and automated Agent SDK sessions, shown as "Auto"), wall time and agent time with a 15-minute break rule, tokens, API-price cost, and the PRs that Claude opened.
- **GitHub source:** your merged PRs on all orgs through `gh`, with lead time, lines changed and source branch.
- **Azure DevOps source:** your completed PRs in all projects of one collection or organization, through REST API 5.0 (works on Azure DevOps Server 2019 and later). It reuses the URL and PAT of the Azure DevOps MCP, or reads `AZURE_DEVOPS_BASE_URL` and `AZURE_DEVOPS_PAT`.
- **Git source:** your local commits under `~/source`, and the share with an AI `Co-authored-by` trailer.
- **History store** in `~/.scry/scry.db` (SQLite through `node:sqlite`). Syncs are incremental: transcripts resume from a byte offset, and PRs re-fetch only the last few days. The first sync backfills 365 days. This keeps history after Claude Code deletes its transcripts (30 days by default).
- **HTML dashboard** (`out/dashboard.html`, one self-contained file): stat tiles for the last 4 weeks vs. the 4 before, a 52-week activity calendar, weekly charts, top projects and repos, and a table view. Light and dark mode, hover tooltips.
- **Benchmarks ("ghosts"):** dashed marks on the charts and a "How you compare" table, from DX (Q2 2026), LinearB (2026) and Anthropic's Claude Code cost data. Each benchmark records its source and date.
- **Rules for PR counting:** promotion PRs (develop → staging, release branches, merge-branch syncs) are stored but not counted. Fix PRs are found by title or source branch; on Azure DevOps, `hotfix-` branches do not count as fixes.
- **Docs:** research report, metrics catalog with about 60 metric IDs, and a phased plan.

### Fixed

Found in the end-of-POC code review:

- **Quiet weeks:** a week without any data was missing from the weekly rows. The charts then closed the gap, and "the last 4 full weeks" on the tiles and in "How you compare" could cover 5 or more calendar weeks. Every week in the range now has a row.
- **Git history:** the git sync started 3 days before the last sync. A repo cloned later, or commits fetched from another machine days after they were made, never reached the store. Git now reads the whole backfill window on every sync (about a second for a year of 40 repos).
- **Git author:** `--author` was a regular expression, so `me@x.com` also matched `dime@x.com`. It now matches the exact address.
- **Failed syncs:** `scry sync` now exits with code 1 when a source fails, so a scheduled sync can report it.
- **`--skip`:** an unknown source name is now an error, not a silent no-op.
- **Range start:** the start of `--days` is now a calendar date, also across a daylight-saving change.
- **Axis labels:** small hour and dollar ticks printed 0.25 as 0.3. They now keep two decimals.
