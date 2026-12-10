# scry

Personal engineering metrics for the time when agents write the code.

WakaTime measures time in the editor. When Claude Code does the typing, that number goes to zero. scry measures the new loop instead:
- how much you work with agents (utilization)
- what ships (impact)
- whether it holds (quality)
- what it costs (cost)

It follows the [DX AI Measurement Framework](https://getdx.com/ai-measurement-framework/) and [DORA](https://dora.dev/). It is for fun and self-insight, not for judging anyone.

## Quick start

Requires Node 22.18 or later (it runs TypeScript directly). For PR data: the `gh` CLI with a login, and optionally Azure DevOps (see below).

```bash
pnpm install
pnpm start                       # sync, then the last 30 days as a table
pnpm start dashboard --open      # sync, then an HTML dashboard of the last 26 weeks
pnpm start sync                  # only sync
pnpm start --days 90 --json out/snapshot.json
pnpm start --no-sync             # only the data already in the store
pnpm start --skip github,ado     # no network
```

The first sync reads every transcript and fetches a year of PRs and git commits (`--backfill-days`). That takes about a minute. Later syncs read only new transcript lines and the last few days of PRs, so they take a few seconds. Local git is cheap, so every sync reads its whole backfill window again.

**History store.** Data goes into `~/.scry/scry.db` (SQLite, built into Node). Claude Code deletes transcripts after 30 days by default (`cleanupPeriodDays`). Run a sync at least every few weeks to keep the history. A daily sync is best.

**Dashboard.** `out/dashboard.html` is one self-contained file with no network access. It has stat tiles (the last 4 full weeks vs. the 4 before), a 52-week activity calendar, weekly charts, breakdowns, and a table view. It follows your system's light or dark mode. Dashed marks and the "How you compare" table show published benchmarks (DX, LinearB, Anthropic). See `docs/metrics-catalog.md`.

Example columns:

| Column | Meaning |
|---|---|
| Prompts | Prompts you typed into Claude Code |
| Sessions / Auto | Sessions you started / sessions a script or bot started through the Agent SDK |
| Wall h | Time you worked with Claude. A gap over 15 min counts as a break. |
| Agent h | The same, per session and subagent, summed. Parallel agents add up. |
| Parallel | Agent h ÷ Wall h |
| API $ / Bot $ | What the tokens would cost at API list prices, and the part spent by Auto sessions. This is not your subscription bill. |
| Claude PRs | PRs that Claude Code opened |
| Merged PRs, Lead p50 h, Lines | Your merged PRs on GitHub and Azure DevOps, median open → merge time, lines changed (GitHub only). Promotion PRs (develop → staging and similar) are not counted. |
| Commits, AI commits | Your local commits, and the share with an AI `Co-authored-by` trailer |
| Fix PRs | Share of merged PRs with fix/revert in the title or source branch (on Azure DevOps, `hotfix-` branches do not count). A rework proxy. |
| $ / PR | API $ ÷ merged PRs |

## Data sources

All reads are local or go through your own `gh` login and Azure DevOps token. Nothing is uploaded. The store and the dashboard stay on your machine (`out/` is gitignored).

| Source | Where |
|---|---|
| Claude Code transcripts | `~/.claude/projects/**/*.jsonl` (`--claude-dir`) |
| GitHub | `gh api graphql`: PRs you authored, on all orgs |
| Azure DevOps | REST API: completed PRs you created, in all projects of one collection or organization. Optional. |
| Git | Repos under `~/source` (`--roots`). Author = each repo's `user.email`. |

### Azure DevOps setup

scry finds the server and the token (PAT) in this order:

1. The environment variables `AZURE_DEVOPS_BASE_URL` (collection or organization URL, for example `https://dev.azure.com/my-org`) and `AZURE_DEVOPS_PAT`.
2. The config of [@vasekzdvihal/azure-devops-mcp](https://www.npmjs.com/package/@vasekzdvihal/azure-devops-mcp): the URL from `~/.config/azure-devops-mcp/config.json` and the PAT from the macOS keychain. macOS asks once for access to the keychain item. Click **Always Allow**.

If neither is set, the sync skips Azure DevOps. The PAT needs the **Code (Read)** scope only. Azure DevOps does not report lines changed, so the Lines column counts GitHub PRs only.

## Docs

- [Metrics catalog](docs/metrics-catalog.md): every metric, with framework, source and status
- [Plan](docs/plan.md): phases, planned views, open decisions
- [Research](docs/research.md): the frameworks and why a PR count alone is not enough
- [Changelog](CHANGELOG.md): what each version added

## Development

```bash
pnpm test        # node:test
pnpm typecheck   # tsc --noEmit
```
