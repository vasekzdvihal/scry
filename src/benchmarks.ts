import type { Row } from './metrics.ts';

/**
 * Published reference numbers ("ghosts") to read your own numbers against.
 *
 * Rules for adding one:
 * - Quote it from the primary source (not a blog that cites it) and keep the URL.
 * - Write down how its definition differs from scry's metric.
 * - Update `asOf` when you check it again. Benchmarks drift fast in the AI era.
 *
 * They describe engineers inside organizations, measured with other tools. Use them
 * as a rough frame, not as a grade.
 */
export interface Benchmark {
  id: string;
  /** The metric it applies to, in words. */
  metric: string;
  /** Short name for the chart line, e.g. "DX median". */
  label: string;
  /** The published figure, in the unit of `unit`. */
  value: number;
  unit: 'prsPerWeek' | 'usdPerActiveDay' | 'share';
  source: string;
  url: string;
  /** When the source was published or last checked (YYYY-MM). */
  asOf: string;
  /** How the source defines it, and how that differs from scry. */
  note: string;
}

export const BENCHMARKS = {
  prsDxMedian: {
    id: 'prsDxMedian',
    metric: 'Merged PRs per week',
    label: 'DX median (1.9 / week)',
    value: 1.94,
    unit: 'prsPerWeek',
    source: 'DX, State of AI Impact in Engineering, Q2 2026 (500+ orgs)',
    url: 'https://getdx.com/news/dx-releases-q2-2026-state-of-ai-impact-in-engineering-report/',
    asOf: '2026-07',
    note: 'Median weekly TrueThroughput per engineer, up from 1.42 four quarters before. Mostly team repos with review; scry counts every merged PR you authored.',
  },
  prsLinearbElite: {
    id: 'prsLinearbElite',
    metric: 'Merged PRs per week',
    label: 'LinearB top 10%',
    value: 2.6,
    unit: 'prsPerWeek',
    source: 'LinearB, AI engineering productivity gap, 2026 (253 orgs, 83k developers)',
    url: 'https://linearb.io/resources/ai-engineering-productivity-gap',
    asOf: '2026-05',
    note: 'PR merge rate per developer per week. Elite = top 10% of organizations; good 1.9, fair 1.3.',
  },
  costAvg: {
    id: 'costAvg',
    metric: 'Claude Code cost per active day',
    label: 'Anthropic avg ($13 / active day)',
    value: 13,
    unit: 'usdPerActiveDay',
    source: 'Anthropic, Claude Code docs: Manage costs',
    url: 'https://code.claude.com/docs/en/costs',
    asOf: '2026-12',
    note: 'Average across enterprise deployments, at API prices. scry counts an active day as a day with at least one prompt from you.',
  },
  costP90: {
    id: 'costP90',
    metric: 'Claude Code cost per active day',
    label: '90% of users below',
    value: 30,
    unit: 'usdPerActiveDay',
    source: 'Anthropic, Claude Code docs: Manage costs',
    url: 'https://code.claude.com/docs/en/costs',
    asOf: '2026-12',
    note: 'Costs stay below this for 90% of enterprise users.',
  },
  aiShareDx: {
    id: 'aiShareDx',
    metric: 'AI share (your commits vs. all code)',
    label: 'DX: AI-written share of code (53%)',
    value: 0.527,
    unit: 'share',
    source: 'DX, State of AI Impact in Engineering, Q2 2026 (500+ orgs)',
    url: 'https://getdx.com/news/dx-releases-q2-2026-state-of-ai-impact-in-engineering-report/',
    asOf: '2026-07',
    note: 'Share of all code that AI generated, up from 24% two quarters before. scry measures a different thing: the share of commits with an AI co-author trailer.',
  },
} as const satisfies Record<string, Benchmark>;

/** The benchmark in a week's unit: per-day figures scale with your active days that week. */
export function weeklyValue(b: Benchmark, row: Pick<Row, 'activeDays'>): number | null {
  if (b.unit === 'usdPerActiveDay') return row.activeDays === null ? null : b.value * row.activeDays;
  return b.value;
}
