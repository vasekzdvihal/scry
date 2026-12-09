import type { Breakdown, Report, Row } from './metrics.ts';

const DASH = '–';

export function compact(n: number | null): string {
  if (n === null) return DASH;
  const abs = Math.abs(n);
  const short = (v: number, unit: string): string => `${v.toFixed(1).replace(/\.0$/, '')}${unit}`;
  if (abs >= 1e9) return short(n / 1e9, 'B');
  if (abs >= 1e6) return short(n / 1e6, 'M');
  if (abs >= 1e3) return short(n / 1e3, 'k');
  return String(Math.round(n));
}

const fixed = (n: number | null, digits = 1): string => (n === null ? DASH : n.toFixed(digits));
const usd = (n: number | null): string => (n === null ? DASH : `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`);
const pct = (n: number | null): string => (n === null ? DASH : `${Math.round(n * 100)}%`);
const times = (n: number | null): string => (n === null ? DASH : `${n.toFixed(1)}×`);

export function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join('  ');
  return [line(headers), widths.map((w) => '─'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

const COLUMNS: Array<[string, (r: Row) => string]> = [
  ['Week', (r) => r.label],
  ['Prompts', (r) => compact(r.prompts)],
  ['Sessions', (r) => compact(r.sessions)],
  ['Auto', (r) => compact(r.autoSessions)],
  ['Wall h', (r) => fixed(r.wallHours)],
  ['Agent h', (r) => fixed(r.agentHours)],
  ['Parallel', (r) => times(r.parallelism)],
  ['Out tok', (r) => compact(r.outputTokens)],
  ['API $', (r) => usd(r.costUsd)],
  ['Bot $', (r) => usd(r.botCostUsd)],
  ['Claude PRs', (r) => compact(r.claudePrs)],
  ['Merged PRs', (r) => compact(r.mergedPrs)],
  ['Lead p50 h', (r) => fixed(r.leadTimeP50Hours)],
  ['Lines', (r) => compact(r.linesChanged)],
  ['Commits', (r) => compact(r.commits)],
  ['AI commits', (r) => pct(r.aiCommitShare)],
  ['Fix PRs', (r) => pct(r.fixPrShare)],
  ['$ / PR', (r) => usd(r.costPerMergedPr)],
];

function breakdown(title: string, items: readonly Breakdown[], cols: Array<[string, (b: Breakdown) => string]>): string {
  if (items.length === 0) return '';
  return `\n${title}\n${table(cols.map(([h]) => h), items.slice(0, 10).map((b) => cols.map(([, f]) => f(b))))}\n`;
}

export function renderReport(report: Report, range: string): string {
  const rows = [...report.weeks, report.total].map((r) => COLUMNS.map(([, f]) => f(r)));
  let out = `scry — ${range}\n\n${table(COLUMNS.map(([h]) => h), rows)}\n`;
  out += breakdown('Top projects (Claude Code)', report.projects, [
    ['Project', (b) => b.name],
    ['Prompts', (b) => compact(b.prompts)],
    ['Agent h', (b) => fixed(b.agentHours)],
    ['API $', (b) => usd(b.costUsd)],
  ]);
  out += breakdown('Top repos (merged PRs)', report.repos, [
    ['Repo', (b) => b.name],
    ['Merged PRs', (b) => compact(b.mergedPrs)],
    ['Lines', (b) => compact(b.linesChanged)],
  ]);
  if (report.promotionPrs) out += `\n${report.promotionPrs} promotion PRs are not counted.\n`;
  if (report.unknownModels.length) {
    out += `\nNo price for: ${report.unknownModels.join(', ')} (cost counts them as $0).\n`;
  }
  out +=
    '\nSessions = ones you started. Auto = sessions a script or bot started through the Agent SDK.' +
    '\nWall h = time you worked with Claude (gaps over 15 min are breaks). Agent h = the same per session and subagent, summed.' +
    '\nAPI $ = API-list-price equivalent, not your bill. Bot $ = the part spent by Auto sessions. Fix PRs = fix/revert in the title or branch (rework proxy).' +
    '\nMerged PRs = GitHub and Azure DevOps, without promotion PRs (develop → staging and similar). Lines = GitHub only.\n';
  return out;
}
