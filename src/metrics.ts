import { costOf, priceOf, totalTokens } from './pricing.ts';
import type { ClaudeData } from './sources/claude.ts';
import type { Commit } from './sources/git.ts';
import { type PullRequest, isFixPr, isPromotionPr } from './sources/pr.ts';
import { activeMsByKey, HOUR_MS, MINUTE_MS, nextWeek, percentile, weekStart, ymd } from './time.ts';

/** A gap longer than this between two events counts as a break (WakaTime uses 15 min). */
export const ACTIVITY_TIMEOUT_MS = 15 * MINUTE_MS;

export interface Inputs {
  /** Range start. Sessions that began before it are not counted again. */
  sinceMs?: number;
  /** Range end. With `sinceMs`, every week in the range gets a row, also a week with no events. */
  untilMs?: number;
  claude?: ClaudeData;
  prs?: PullRequest[];
  commits?: Commit[];
}

/** One row of numbers. Null means "no data source for it", not zero. */
export interface Row {
  label: string;
  // Utilization (DX AI framework)
  prompts: number | null;
  /** Days with at least one prompt from you. */
  activeDays: number | null;
  sessions: number | null;
  autoSessions: number | null;
  wallHours: number | null;
  agentHours: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  // Cost
  costUsd: number | null;
  /** Part of costUsd spent by automated (Agent SDK) sessions. */
  botCostUsd: number | null;
  // Impact
  claudePrs: number | null;
  mergedPrs: number | null;
  /** Part of mergedPrs merged on Azure DevOps. */
  adoPrs: number | null;
  leadTimeP50Hours: number | null;
  linesChanged: number | null;
  commits: number | null;
  aiCommitShare: number | null;
  // Quality
  fixPrShare: number | null;
  // Leverage (derived)
  costPerMergedPr: number | null;
  parallelism: number | null;
}

export interface Breakdown {
  name: string;
  prompts: number;
  agentHours: number;
  costUsd: number;
  mergedPrs: number;
  linesChanged: number | null;
}

export interface Report {
  weeks: Row[];
  total: Row;
  projects: Breakdown[];
  repos: Breakdown[];
  /** Promotion PRs (develop → staging and similar), left out of every PR number. */
  promotionPrs: number;
  unknownModels: string[];
}

interface Bucket {
  prompts: number;
  days: Set<string>;
  sessions: number;
  autoSessions: number;
  wallMs: number;
  agentMs: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  botCostUsd: number;
  claudePrs: number;
  prs: PullRequest[];
  commits: number;
  aiCommits: number;
}

function emptyBucket(): Bucket {
  return {
    prompts: 0, days: new Set(), sessions: 0, autoSessions: 0, wallMs: 0, agentMs: 0, outputTokens: 0, totalTokens: 0,
    costUsd: 0, botCostUsd: 0, claudePrs: 0, prs: [], commits: 0, aiCommits: 0,
  };
}

/** Lines changed, from the PRs whose host reports them. Null when none of them does. */
function linesOf(prs: readonly PullRequest[]): number | null {
  const known = prs.filter((p) => p.additions !== null || p.deletions !== null);
  if (prs.length > 0 && known.length === 0) return null;
  return known.reduce((s, p) => s + (p.additions ?? 0) + (p.deletions ?? 0), 0);
}

function toRow(label: string, b: Bucket, inputs: Inputs): Row {
  const hasClaude = inputs.claude !== undefined;
  const hasPrs = inputs.prs !== undefined;
  const hasGit = inputs.commits !== undefined;
  const merged = b.prs.length;
  const leadTimes = b.prs.map((p) => (p.mergedAt - p.createdAt) / HOUR_MS);
  const c = <T>(v: T): T | null => (hasClaude ? v : null);
  return {
    label,
    prompts: c(b.prompts),
    activeDays: c(b.days.size),
    sessions: c(b.sessions),
    autoSessions: c(b.autoSessions),
    wallHours: c(b.wallMs / HOUR_MS),
    agentHours: c(b.agentMs / HOUR_MS),
    outputTokens: c(b.outputTokens),
    totalTokens: c(b.totalTokens),
    costUsd: c(b.costUsd),
    botCostUsd: c(b.botCostUsd),
    claudePrs: c(b.claudePrs),
    mergedPrs: hasPrs ? merged : null,
    adoPrs: hasPrs ? b.prs.filter((p) => p.host === 'ado').length : null,
    leadTimeP50Hours: hasPrs ? percentile(leadTimes, 0.5) : null,
    linesChanged: hasPrs ? linesOf(b.prs) : null,
    commits: hasGit ? b.commits : null,
    aiCommitShare: hasGit && b.commits > 0 ? b.aiCommits / b.commits : null,
    fixPrShare: hasPrs && merged > 0 ? b.prs.filter(isFixPr).length / merged : null,
    costPerMergedPr: hasClaude && hasPrs && merged > 0 ? b.costUsd / merged : null,
    parallelism: hasClaude && b.wallMs > 0 ? b.agentMs / b.wallMs : null,
  };
}

/** Builds weekly rows, a total row, and per-project / per-repo breakdowns. */
export function buildReport(inputs: Inputs): Report {
  const weeks = new Map<string, Bucket>();
  const total = emptyBucket();
  const week = (ts: number): Bucket => {
    const key = weekStart(ts);
    let b = weeks.get(key);
    if (!b) weeks.set(key, (b = emptyBucket()));
    return b;
  };
  const both = (ts: number, f: (b: Bucket) => void): void => {
    f(week(ts));
    f(total);
  };

  const projects = new Map<string, Breakdown>();
  const project = (name: string): Breakdown => {
    let p = projects.get(name);
    if (!p) projects.set(name, (p = { name, prompts: 0, agentHours: 0, costUsd: 0, mergedPrs: 0, linesChanged: 0 }));
    return p;
  };
  const unknownModels = new Set<string>();

  const { claude, prs, commits } = inputs;
  if (claude) {
    for (const p of claude.prompts) {
      const day = ymd(new Date(p.ts));
      both(p.ts, (b) => {
        b.prompts++;
        b.days.add(day);
      });
      project(p.project).prompts++;
    }
    for (const s of claude.sessions.values()) {
      if (s.firstTs < (inputs.sinceMs ?? 0)) continue;
      both(s.firstTs, (b) => (s.automated ? b.autoSessions++ : b.sessions++));
    }
    const automated = (sessionId: string): boolean => claude.sessions.get(sessionId)?.automated === true;
    for (const l of claude.prLinks) both(l.ts, (b) => b.claudePrs++);
    for (const t of claude.turns) {
      const cost = costOf(t.model, t.usage, t.fast);
      if (cost === null && !priceOf(t.model)) unknownModels.add(t.model);
      both(t.ts, (b) => {
        b.outputTokens += t.usage.output;
        b.totalTokens += totalTokens(t.usage);
        b.costUsd += cost ?? 0;
        if (automated(t.sessionId)) b.botCostUsd += cost ?? 0;
      });
      project(t.project).costUsd += cost ?? 0;
    }

    // Wall time: when you and Claude were active in any session you started (union of sessions).
    const yours = (t: { sessionId: string; sidechain: boolean }): boolean =>
      !t.sidechain && !automated(t.sessionId);
    const mainTs = [...claude.prompts.map((p) => p.ts), ...claude.turns.filter(yours).map((t) => t.ts)];
    for (const [key, ms] of activeMsByKey(mainTs, ACTIVITY_TIMEOUT_MS, weekStart)) {
      const b = weeks.get(key) ?? emptyBucket();
      weeks.set(key, b);
      b.wallMs += ms;
      total.wallMs += ms;
    }

    // Agent time: the same rule per stream (session or subagent), then summed. Parallel work adds up.
    const streams = new Map<string, { ts: number[]; project: string }>();
    for (const t of claude.turns) {
      let s = streams.get(t.streamKey);
      if (!s) streams.set(t.streamKey, (s = { ts: [], project: t.project }));
      s.ts.push(t.ts);
    }
    for (const s of streams.values()) {
      for (const [key, ms] of activeMsByKey(s.ts, ACTIVITY_TIMEOUT_MS, weekStart)) {
        const b = weeks.get(key) ?? emptyBucket();
        weeks.set(key, b);
        b.agentMs += ms;
        total.agentMs += ms;
        project(s.project).agentHours += ms / HOUR_MS;
      }
    }
  }

  const repos = new Map<string, Breakdown>();
  let promotionPrs = 0;
  if (prs) {
    for (const pr of prs) {
      if (isPromotionPr(pr)) {
        promotionPrs++;
        continue;
      }
      both(pr.mergedAt, (b) => b.prs.push(pr));
      let r = repos.get(pr.repo);
      if (!r) repos.set(pr.repo, (r = { name: pr.repo, prompts: 0, agentHours: 0, costUsd: 0, mergedPrs: 0, linesChanged: null }));
      r.mergedPrs++;
      if (pr.additions !== null || pr.deletions !== null) {
        r.linesChanged = (r.linesChanged ?? 0) + (pr.additions ?? 0) + (pr.deletions ?? 0);
      }
    }
  }
  if (commits) {
    for (const cm of commits) {
      both(cm.ts, (b) => {
        b.commits++;
        if (cm.aiAssisted) b.aiCommits++;
      });
    }
  }

  // A quiet week is a row of zeros, not a missing row: charts keep their spacing and
  // "the last 4 weeks" stays 4 calendar weeks.
  const keys = [...weeks.keys()].sort();
  const first = inputs.sinceMs !== undefined ? weekStart(inputs.sinceMs) : keys[0];
  const last = inputs.untilMs !== undefined ? weekStart(inputs.untilMs) : keys.at(-1);
  if (first && last) {
    for (let key = first; key <= last; key = nextWeek(key)) if (!weeks.has(key)) weeks.set(key, emptyBucket());
  }

  return {
    weeks: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, b]) => toRow(k, b, inputs)),
    total: toRow('Total', total, inputs),
    projects: [...projects.values()].sort((a, b) => b.costUsd - a.costUsd),
    repos: [...repos.values()].sort((a, b) => b.mergedPrs - a.mergedPrs),
    promotionPrs,
    unknownModels: [...unknownModels].sort(),
  };
}
