# Research: measuring engineering output when agents write the code

Research date: 2026-12-08. Purpose: a fun personal metric that replaces WakaTime "time in editor".

## TL;DR

- Yes, standards exist. Do not invent your own model. Use one of these as the skeleton:
  - **DORA** — team delivery speed and stability.
  - **SPACE** — says "measure several dimensions, never one number".
  - **DX Core 4** — a practical merge of DORA + SPACE + DevEx.
  - **DX AI Measurement Framework** — the newest one, made for AI and agents. Three groups: **Utilization, Impact, Cost**. This one fits your case best.
- "Count PRs and commits", which some companies use, is one row of DX Core 4 (PR throughput). Alone, it is easy to inflate, and agents inflate it for free.
- Your WakaTime replacement already exists in two forms: **Claude Code OpenTelemetry metrics** (sessions, active time, commits, PRs, lines, tokens, cost) and the **WakaTime plugin for Claude Code**.

## 1. The standard frameworks

| Framework | Year / who | What it measures | Use for you |
|---|---|---|---|
| **DORA** | 2014+, Google DORA team | Deployment frequency, lead time for changes, failed deployment recovery time, change failure rate, rework rate (added 2024) | Team-level. Lead time and rework rate also work per person. |
| **SPACE** | 2021, Forsgren, Storey et al. (GitHub/Microsoft) | **S**atisfaction, **P**erformance, **A**ctivity, **C**ommunication, **E**fficiency/flow | A rule, not a metric set: pick at least 3 dimensions. Activity (PRs, commits) is only one. |
| **DevEx** | 2023, Noda, Storey, Forsgren, Greiler | Feedback loops, cognitive load, flow state | Survey-based. Less useful solo. |
| **DX Core 4** | 2024, DX (Abi Noda, Laura Tacho) | Speed (PRs/engineer), Effectiveness (DXI survey), Quality (change failure rate), Impact (% time on new features) | Good compact skeleton. |
| **DX AI Measurement Framework** | Jul 2025, DX | **Utilization** (how much AI is used), **Impact** (PR throughput, time saved, human-equivalent hours done by agents, quality), **Cost** (spend vs. output, "agent hourly rate") | Best match. Treats agents as part of your team, not as separate contributors. |

The 2025 DORA report (renamed *State of AI-assisted Software Development*) found: AI adoption goes with **higher throughput** but **lower stability** (more change failures, more rework). So if you count only PRs, you see only the good half.

## 2. Why PR count alone is a weak metric

- **Goodhart's law.** When a number becomes the target, people optimise the number. An agent can split one change into five PRs at no cost.
- **Perception gap.** The METR study (July 2025, randomised trial, 16 experienced OSS developers) found that developers with AI took **19% longer**, but believed they were **20% faster**. So "it feels productive" is not evidence. Pair any feeling with a hard number.
- **Size and quality vary.** One PR can be a typo or a whole feature. Rework and reverts show whether the output held.

That said: as a *fun* personal number, merged PRs per week is fine. Just put quality and cost next to it.

## 3. Suggested personal scoreboard

Built on the DX AI framework (Utilization / Impact / Cost) plus one DORA quality signal.

| Group | Metric | Data source |
|---|---|---|
| **Utilization** (the new "WakaTime") | Claude Code sessions/day, active time, tokens | Claude Code OTel: `claude_code.session.count`, `claude_code.active_time.total`, `claude_code.token.usage`. Or local transcripts in `~/.claude/projects` (ccusage-style tools). Or the WakaTime Claude Code plugin. |
| **Impact – throughput** | Merged PRs/week, commits/week | `gh` (GitHub), the Azure DevOps API (work repos). OTel also has `claude_code.commit.count`, `claude_code.pull_request.count`. |
| **Impact – speed** | PR lead time (first commit → merge) | Same PR APIs. |
| **Impact – done work** | Tasks closed (YouTrack / Linear / Notion) | Tracker APIs. Closer to "value" than PR count. |
| **Quality** | Rework rate: PRs followed by a fix/revert PR within 7 days; review rounds per PR; first-try CI pass | PR + commit history. |
| **Cost / leverage** | $ per merged PR, tokens per merged PR | OTel `claude_code.cost.usage` ÷ merged PRs. |
| **Feel** (SPACE "S") | Weekly 1–5 self-rating | Manual. Keep it, but don't trust it alone (METR). |

Note: all your commits from Claude carry a `Co-Authored-By: Claude` trailer. That gives a free "AI-assisted share" per repo: `git log --grep "Co-Authored-By: Claude"`.

## 4. Existing tools (so you don't build it)

- **Claude Code OTel telemetry** — set `CLAUDE_CODE_ENABLE_TELEMETRY=1` and point it at an OTel collector (e.g. the community `claude-code-otel` stack with Grafana).
- **WakaTime Claude Code plugin** — WakaTime now tracks AI-attributed changes, prompts and tokens. Lowest effort, since you already use WakaTime. Some AI features may be paid (not verified).
- **Local CLIs** — ccusage, codeburn, vibe_coding_tracker (vct), agent-usage. They read local transcripts. Early-stage; they can break when the log format changes.
- **Team tools** (overkill for you): DX, LinearB, Jellyfish, Faros.

## Summary

- Standard to use: **DX AI Measurement Framework** (Utilization / Impact / Cost), with **DORA rework rate** for quality.
- PR/commit count = one legit row (throughput), but it needs a quality and a cost number next to it.
- Fastest start: install the WakaTime Claude Code plugin, or turn on Claude Code OTel. Then add merged PRs/week and rework rate from `gh`.

## Sources

- [DX AI Measurement Framework](https://getdx.com/ai-measurement-framework/) · [PDF](https://getdx.com/uploads/ai-measurement-framework.pdf) · [Measuring AI code assistants and agents](https://getdx.com/research/measuring-ai-code-assistants-and-agents/)
- [The New Stack: How to measure the ROI of AI coding assistants](https://thenewstack.io/how-to-measure-the-roi-of-ai-coding-assistants/)
- [O'Reilly: Measuring what matters in the age of AI agents](https://www.oreilly.com/radar/measuring-what-matters-in-the-age-of-ai-agents/)
- [2025 DORA report (PDF)](https://services.google.com/fh/files/misc/2025_state_of_ai_assisted_software_development.pdf) · [Google announcement](https://cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report) · [RedMonk review](https://redmonk.com/rstephens/2025/12/18/dora2025/)
- [METR study blog](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/) · [arXiv 2507.09089](https://arxiv.org/pdf/2507.09089)
- [Claude Code monitoring (OTel)](https://code.claude.com/docs/en/monitoring-usage) · [Claude Code analytics](https://code.claude.com/docs/en/analytics) · [Contribution metrics blog](https://claude.com/blog/contribution-metrics) · [claude-code-otel](https://github.com/ColeMurray/claude-code-otel)
- [WakaTime Claude Code tracking](https://wakatime.com/claude-code-time-tracking) · [WakaTime AI dashboard](https://wakatime.com/ai)
- [agent-usage](https://github.com/bahirul/agent-usage) · [vibe_coding_tracker](https://docs.rs/crate/vibe_coding_tracker/0.5.8)
