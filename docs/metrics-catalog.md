# Metrics catalog

Every metric scry has or could have, in one place. Views pick from this list. Background and sources: [research.md](research.md).

**Status:** ✅ in the POC · 🔜 planned (data is available) · 💭 idea (needs a new source or a design decision)

**Frameworks:** DORA (delivery speed and stability) · SPACE (Satisfaction, Performance, Activity, Communication, Efficiency) · DevEx (feedback loops, cognitive load, flow) · Core 4 (DX: speed, effectiveness, quality, impact) · AI (DX AI Measurement Framework: utilization, impact, cost)

**Sources:**
- `transcripts`: Claude Code session logs in `~/.claude/projects`. They are local, need no setup, and are an internal format.
- `gh`: GitHub GraphQL search through the `gh` CLI.
- `git`: local repositories under `~/source`.
- `otel`: Claude Code OpenTelemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1`).
- `ado`: Azure DevOps.
- `tracker`: Linear, YouTrack or Notion.
- `wakatime`: WakaTime API.
- `manual`: you type it.

## A. Utilization: how much you work with agents

This group replaces WakaTime's "time in editor".

| ID | Metric | Definition | Framework | Source | Status |
|---|---|---|---|---|---|
| U1 | Prompts | Prompts you typed. Excludes tool results, notifications, messages from other agents, and SDK sessions. | AI: utilization · SPACE: Activity | transcripts | ✅ |
| U2 | Sessions | Sessions you started (not Agent SDK sessions). Counted in the week of their first record. | AI: utilization | transcripts | ✅ |
| U3 | Automated sessions | Sessions that a script or bot started through the Agent SDK (`entrypoint: sdk-*`). | AI: utilization | transcripts | ✅ |
| U4 | Wall time | Union of activity in your sessions. A gap over 15 min counts as a break (WakaTime rule). | AI: utilization | transcripts | ✅ |
| U5 | Agent time | The same rule for each session and subagent stream, then summed. Parallel agents add up. Includes automated sessions. | AI: impact ("agent hours") | transcripts | ✅ |
| U6 | Parallelism | U5 ÷ U4: how many agents work for you at the same time, on average. | — | derived | ✅ |
| U7 | Tokens | Input, output, cache write and cache read tokens. Deduplicated by API message id. | AI: cost | transcripts, otel | ✅ (output and total) |
| U8 | Model mix | Share of tokens and cost per model. | AI: cost | transcripts | 🔜 |
| U9 | Tool calls | Calls per tool (Bash, Edit, MCP servers…) and per skill. | AI: utilization | transcripts, otel `tool_decision` | 🔜 |
| U10 | Subagent share | Share of agent time and tokens spent in subagents. | — | transcripts | 🔜 |
| U11 | Active days and streak | Days with at least one prompt. Shown as a GitHub-style calendar (52 weeks). Streak not yet. | SPACE: Activity | transcripts | ✅ calendar · 🔜 streak |
| U12 | Edit accept rate | Share of proposed edits you accepted. | AI: utilization | otel `code_edit_tool.decision` | 💭 |
| U13 | Hour-of-day profile | When in the day you prompt. | — | transcripts | 🔜 |
| U14 | Interruptions | How often you stop or reject an agent turn. | DevEx: feedback loops | transcripts | 💭 |
| U15 | Pre-agent baseline | Coding time from before agents, to compare with today. | — | wakatime | 💭 |

## B. Impact: throughput and speed

| ID | Metric | Definition | Framework | Source | Status |
|---|---|---|---|---|---|
| I1 | Merged PRs | PRs you authored that were merged in the period, on all GitHub orgs and Azure DevOps projects. Promotion PRs (develop → staging and similar) are not counted. | Core 4: speed · AI: impact | gh, ado | ✅ |
| I2 | Claude-created PRs | PRs that Claude Code opened (`pr-link` records). | AI: impact | transcripts, otel `pull_request.count` | ✅ |
| I3 | Commits | Your non-merge commits on all local branches (author = the repo's `user.email`). | SPACE: Activity | git, otel `commit.count` | ✅ |
| I4 | AI-assisted commit share | Share of I3 with an AI `Co-authored-by` trailer. | AI: utilization | git | ✅ |
| I5 | Lines changed | Additions + deletions in merged PRs. Weak signal: show it, don't rank by it. | SPACE: Activity | gh, otel `lines_of_code.count` | ✅ |
| I6 | PR lead time | PR opened → merged, median (p50). | DORA: lead time | gh, ado | ✅ p50 · 🔜 p90 |
| I7 | Cycle time | First commit → merge. | DORA: lead time | gh | 🔜 |
| I8 | Azure DevOps PRs | I1 and I6 for repos on Azure DevOps. No line counts: the API does not report them. | Core 4: speed | ado | ✅ |
| I9 | Tasks closed | Issues you closed, by type (bug, feature, chore). Closer to "value" than a PR count. | Core 4: impact | tracker | 🔜 |
| I10 | Deployment frequency | Releases or deployments per week. | DORA | ado, gh | 💭 |
| I11 | Human-equivalent hours | Estimated hours a person would need for the agent's work. | AI: impact | needs a model | 💭 |
| I12 | PR size distribution | Small / medium / large PRs by lines and files. | DORA (small batches) | gh | 🔜 |
| I13 | Reviews given | PR reviews and comments you wrote for others. | SPACE: Communication | gh, ado | 🔜 |
| I14 | Repos touched | Distinct repos with merged work. Breadth of work. | — | gh, git | 🔜 |

## C. Quality: did the output hold?

| ID | Metric | Definition | Framework | Source | Status |
|---|---|---|---|---|---|
| Q1 | Fix-PR share | Merged PRs whose title or source branch starts with fix / hotfix / bugfix / revert. On Azure DevOps a `hotfix` branch does not count, because teams use it for any change cut from a release branch. A cheap proxy for rework. | DORA: rework rate (proxy) | gh, ado | ✅ |
| Q2 | Reverts | PRs or commits that revert earlier work. | DORA: rework rate | gh, git | 🔜 |
| Q3 | Rework rate | Share of merged PRs followed within 7 days by a fix PR that touches the same files. | DORA: rework rate | gh | 🔜 |
| Q4 | Change failure rate | Share of deployments that cause an incident or a hotfix. | DORA · Core 4: quality | ado, tracker | 💭 |
| Q5 | Review rounds | Review iterations and requested changes per PR. | DevEx: feedback loops | gh, ado | 🔜 |
| Q6 | CI first-pass rate | Share of PRs whose first CI run is green. | DevEx: feedback loops | gh | 🔜 |
| Q7 | Recovery time | Time from failed deployment to fix. | DORA | ado | 💭 |
| Q8 | Abandoned PRs | PRs closed without merge. | — | gh, ado | 🔜 |
| Q9 | Bugs found later | Bugs filed against your merged work. | Core 4: quality | tracker | 💭 |

## D. Cost and leverage

| ID | Metric | Definition | Framework | Source | Status |
|---|---|---|---|---|---|
| C1 | API-equivalent cost | Tokens × list price per model, including cache and fast mode. Not your bill on a subscription. Prices are in `src/pricing.ts`. | AI: cost | transcripts, otel `cost.usage` | ✅ |
| C2 | Cost per merged PR | C1 ÷ I1. Includes automated sessions, so it is an upper bound. | AI: cost | derived | ✅ |
| C8 | Bot cost | Part of C1 spent by automated (Agent SDK) sessions. | AI: cost | transcripts | ✅ |
| C3 | Tokens per merged PR | U7 ÷ I1. | AI: cost | derived | 🔜 |
| C4 | Agent hourly rate | C1 ÷ U5. | AI: cost | derived | 🔜 |
| C5 | Merged PRs per wall hour | I1 ÷ U4. Output per hour of your attention. | AI: impact | derived | 🔜 |
| C6 | Subscription value | C1 ÷ plan price. | — | derived + manual | 💭 |
| C7 | Prompts per merged PR | U1 ÷ I1. How much steering one PR needs. | DevEx: cognitive load (proxy) | derived | 🔜 |

## E. Experience and wellbeing

| ID | Metric | Definition | Framework | Source | Status |
|---|---|---|---|---|---|
| E1 | Weekly self-rating | 1–5: "How productive did this week feel?" Show it next to hard numbers, because feelings can mislead (METR study). | SPACE: Satisfaction | manual | 💭 |
| E2 | Flow blocks | Stretches of 2 h or more of wall time without a break. | DevEx: flow | transcripts | 🔜 |
| E3 | Late work share | Share of wall time after 20:00 or on weekends. | SPACE: Satisfaction / wellbeing | transcripts | 🔜 |
| E4 | Context switches | Distinct projects per day. | DevEx: cognitive load | transcripts | 🔜 |

## Benchmarks (ghosts)

Published numbers that the dashboard draws as dashed marks and lists under "How you compare". They live in `src/benchmarks.ts` with source, date and definition.

| Benchmark | Value | Compared with | Source | Checked |
|---|---|---|---|---|
| DX median PRs per engineer | 1.94 / week | I1 | [DX Q2 2026](https://getdx.com/news/dx-releases-q2-2026-state-of-ai-impact-in-engineering-report/), 500+ orgs | 2026-12 |
| LinearB elite PR merge rate | 2.6 / week (top 10%; good 1.9, fair 1.3) | I1 | [LinearB 2026](https://linearb.io/resources/ai-engineering-productivity-gap), 253 orgs | 2026-12 |
| Claude Code average cost | $13 / active day | C1 ÷ U11 | [Claude Code docs](https://code.claude.com/docs/en/costs) | 2026-12 |
| Claude Code cost, 90% of users below | $30 / active day | C1 ÷ U11 | [Claude Code docs](https://code.claude.com/docs/en/costs) | 2026-12 |
| DX AI-written share of code | 52.7% | I3 (different measure) | [DX Q2 2026](https://getdx.com/news/dx-releases-q2-2026-state-of-ai-impact-in-engineering-report/) | 2026-12 |

Not added yet, because no primary number was found:
- **Lead time and rework rate:** the DORA 2025 buckets are only in the full report, which is not on dora.dev.
- **Cycle-time bands:** LinearB's full benchmark report needs a sign-up.

Rules: quote the primary source, write down how its definition differs, and check again every few months.

## Framework coverage

| Framework | Covered by |
|---|---|
| DORA | I6, I7, I10, Q1–Q4, Q7 |
| SPACE | S: E1, E3 · P: Q-group · A: U1, I1, I3 · C: I13 · E: U4, E2 |
| DevEx | U14, Q5, Q6, C7, E2, E4 |
| DX Core 4 | Speed: I1 · Effectiveness: E1 · Quality: Q4 · Impact: I9 |
| DX AI framework | Utilization: U1–U12, I4 · Impact: U5, I1, I2, I11 · Cost: C1–C4 |

## Known limits

- Transcripts are an internal Claude Code format. The parser reads few fields and skips unknown records, but a format change can still break it.
- GitHub search returns at most 1000 PRs per query. scry queries 30-day windows to stay under it.
- Azure DevOps API 5.0 has no date filter for PRs, so each sync reads all your completed PRs. That is a few requests per project.
- Promotion PRs are found by source branch name (develop, staging, main, release/…, merge-branch…). A team with other branch names needs the list in `src/sources/pr.ts` changed.
- Lines of code and PR counts are easy to inflate. Read them together with Q- and C-metrics.
- Wall time measures time with an agent, not focus. A long agent run with no prompts still counts as active.
