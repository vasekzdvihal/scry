# scry

Personal engineering metrics for the time when agents write the code.

WakaTime measures time in the editor. When Claude Code does the typing, that number goes to zero. scry measures the new loop instead:
- how much you work with agents (utilization)
- what ships (impact)
- whether it holds (quality)
- what it costs (cost)

It follows the [DX AI Measurement Framework](https://getdx.com/ai-measurement-framework/) and [DORA](https://dora.dev/). It is for fun and self-insight, not for judging anyone.

## Quick start

Requires Node 22.18 or later (it runs TypeScript directly) and, for PR data, the `gh` CLI with a login.

```bash
pnpm install
pnpm start                       # last 30 days
pnpm start --days 90 --json out/snapshot.json
pnpm start --skip github         # no network
```

Example columns:

| Column | Meaning |
|---|---|
| Prompts | Prompts you typed into Claude Code |
| Sessions / Auto | Sessions you started / sessions a script or bot started through the Agent SDK |
| Wall h | Time you worked with Claude. A gap over 15 min counts as a break. |
| Agent h | The same, per session and subagent, summed. Parallel agents add up. |
| Parallel | Agent h ÷ Wall h |
| API $ | What the tokens would cost at API list prices. This is not your subscription bill. |
| Claude PRs | PRs that Claude Code opened |
| Merged PRs, Lead p50 h, Lines | Your merged GitHub PRs, median open → merge time, lines changed |
| Commits, AI commits | Your local commits, and the share with an AI `Co-authored-by` trailer |
| Fix PRs | Share of merged PRs titled fix/revert. A rework proxy. |
| $ / PR | API $ ÷ merged PRs |

## Data sources

All reads are local or go through your own `gh` login. Nothing is uploaded.

| Source | Where |
|---|---|
| Claude Code transcripts | `~/.claude/projects/**/*.jsonl` (`--claude-dir`) |
| GitHub | `gh api graphql`: PRs you authored, on all orgs |
| Git | Repos under `~/source` (`--roots`). Author = each repo's `user.email`. |

## Docs

- [Metrics catalog](docs/metrics-catalog.md): every metric, with framework, source and status
- [Plan](docs/plan.md): phases, planned views, open decisions
- [Research](docs/research.md): the frameworks and why a PR count alone is not enough

## Development

```bash
pnpm test        # node:test
pnpm typecheck   # tsc --noEmit
```
