import { BENCHMARKS, type Benchmark, weeklyValue } from './benchmarks.ts';
import type { Breakdown, Inputs, Report, Row } from './metrics.ts';
import { compact } from './report.ts';
import { DAY_MS, ymd } from './time.ts';

/**
 * View V2 (and V3): a static, self-contained HTML dashboard.
 * Charts are inline SVG built here; no libraries, no network.
 * Chart rules follow the dataviz method: thin marks, one axis, one hue per
 * single-series chart, a legend for two series, hover tooltips, a table view.
 */

export interface DashboardMeta {
  sinceMs: number;
  untilMs: number;
  historyStart: number | null;
  /** Prompt timestamps for the activity calendar, which always shows the last 52 weeks. */
  calendarPrompts?: readonly number[];
}

// ── Escaping ─────────────────────────────────────────────────────────

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

/** Tooltip rows as a data attribute. The page script renders them with textContent. */
const tip = (title: string, rows: Array<[string, string]>): string =>
  `data-tip="${esc(JSON.stringify({ title, rows }))}" tabindex="0"`;

// ── Formatting ───────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (weekYmd: string): string => {
  const [, m, d] = weekYmd.split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}`;
};
type Fmt = (n: number) => string;
const fmtInt: Fmt = (n) => compact(n);
// Small values keep two decimals: a 0.25 axis tick must not print as 0.3.
const fmtHours: Fmt = (n) => (n >= 10 ? String(Math.round(n)) : String(Number(n.toFixed(n < 1 ? 2 : 1))));
const fmtUsd: Fmt = (n) => (n >= 1000 ? `$${compact(n)}` : n < 10 ? `$${Number(n.toFixed(2))}` : `$${Math.round(n)}`);
const fmtPct: Fmt = (n) => `${Math.round(n * 100)}%`;

/** Round axis maximum and step: 1, 2, 2.5 or 5 × 10^n, about four ticks. */
export function niceScale(max: number, ticks = 4): { max: number; step: number } {
  if (!(max > 0)) return { max: 1, step: 0.25 };
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  return { max: Math.ceil(max / step) * step, step };
}

// ── Chart geometry ───────────────────────────────────────────────────

const W = 560;
const H = 220;
const PAD = { top: 16, right: 44, bottom: 28, left: 44 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

interface Frame {
  x: (i: number) => number; // band center
  band: number;
  y: (v: number) => number;
  svg: string[];
}

function frame(labels: readonly string[], max: number, fmt: Fmt): Frame {
  const scale = niceScale(max);
  const band = PLOT_W / Math.max(labels.length, 1);
  const x = (i: number): number => PAD.left + band * (i + 0.5);
  const y = (v: number): number => PAD.top + PLOT_H - (v / scale.max) * PLOT_H;
  const svg: string[] = [];
  for (let v = 0; v <= scale.max + scale.step / 2; v += scale.step) {
    const yy = y(v).toFixed(1);
    const cls = v === 0 ? 'baseline' : 'grid';
    svg.push(`<line class="${cls}" x1="${PAD.left}" x2="${W - PAD.right}" y1="${yy}" y2="${yy}"/>`);
    svg.push(`<text class="tick" x="${PAD.left - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${esc(fmt(v))}</text>`);
  }
  // Label about six weeks across the axis, always the first and the last.
  const every = Math.max(1, Math.ceil(labels.length / 6));
  labels.forEach((l, i) => {
    if (i % every !== 0 && i !== labels.length - 1) return;
    if (i !== labels.length - 1 && labels.length - 1 - i < every) return; // Avoid a collision with the last label.
    svg.push(`<text class="tick" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(shortDate(l))}</text>`);
  });
  return { x, band, y, svg };
}

/** Column path with a 4px rounded top and a square base. */
function column(cx: number, width: number, yTop: number, yBase: number): string {
  const h = yBase - yTop;
  if (h <= 0) return '';
  const r = Math.min(4, h, width / 2);
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  return `M${x0},${yBase}V${yTop + r}Q${x0},${yTop} ${x0 + r},${yTop}H${x1 - r}Q${x1},${yTop} ${x1},${yTop + r}V${yBase}Z`;
}

const barWidth = (band: number): number => Math.min(24, band * 0.6);

interface Series {
  name: string;
  values: Array<number | null>;
  cls: string; // CSS class that sets the series color
}

function card(title: string, subtitle: string, svg: string, legend: Series[] = [], refs: readonly Ref[] = []): string {
  const keys = [
    ...legend.map((s) => `<span class="key"><span class="swatch ${s.cls}"></span>${esc(s.name)}</span>`),
    ...refs.map((r) => `<span class="key"><span class="swatch-ref"></span>${esc(r.label)}</span>`),
  ].join('');
  return `<section class="card">
  <h3>${esc(title)}</h3><p class="sub">${esc(subtitle)}</p>
  <div class="legend">${keys}</div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${svg}</svg>
</section>`;
}

/** A published benchmark drawn as a dashed "ghost" line. Values are per week. */
interface Ref {
  label: string;
  values: Array<number | null>;
}

const refMax = (refs: readonly Ref[]): number => Math.max(0, ...refs.flatMap((r) => r.values.map((v) => v ?? 0)));
const refTips = (refs: readonly Ref[], i: number, fmt: Fmt): Array<[string, string]> =>
  refs.map((r) => [r.label, r.values[i] == null ? '–' : fmt(r.values[i]!)]);

/**
 * A dashed target mark across each week's column, like a racing ghost. A constant
 * benchmark reads as one dashed line. Named in the legend, so no label in the plot.
 */
function drawRefs(f: Frame, refs: readonly Ref[]): void {
  const half = (f.band * 0.85) / 2;
  for (const r of refs) {
    const d = r.values
      .map((v, i) => (v == null || v <= 0 ? '' : `M${(f.x(i) - half).toFixed(1)},${f.y(v).toFixed(1)}H${(f.x(i) + half).toFixed(1)}`))
      .join('');
    if (d) f.svg.push(`<path class="ref" d="${d}"/>`);
  }
}

/** Single-series weekly columns. The latest value is labeled; the rest are in tooltips. */
function columnChart(
  title: string,
  subtitle: string,
  labels: string[],
  values: Array<number | null>,
  fmt: Fmt,
  refs: readonly Ref[] = [],
): string {
  const max = Math.max(0, refMax(refs), ...values.map((v) => v ?? 0));
  const f = frame(labels, max, fmt);
  const base = f.y(0);
  const w = barWidth(f.band);
  values.forEach((v, i) => {
    if (v !== null && v > 0) f.svg.push(`<path class="bar s1" d="${column(f.x(i), w, f.y(v), base)}"/>`);
  });
  drawRefs(f, refs);
  values.forEach((v, i) => {
    const cx = f.x(i);
    f.svg.push(
      `<rect class="hit" x="${(cx - f.band / 2).toFixed(1)}" y="${PAD.top}" width="${f.band.toFixed(1)}" height="${PLOT_H}" ${tip(
        `Week of ${shortDate(labels[i]!)}`,
        [[title, v === null ? '–' : fmt(v)], ...refTips(refs, i, fmt)],
      )}/>`,
    );
  });
  const last = values.length - 1;
  const lv = values[last];
  if (lv != null) {
    f.svg.push(`<text class="value" x="${f.x(last).toFixed(1)}" y="${(f.y(lv) - 6).toFixed(1)}" text-anchor="middle">${esc(fmt(lv))}</text>`);
  }
  return card(title, subtitle, f.svg.join(''), [], refs);
}

/** Two series stacked in one column, with a 2px surface gap between segments. */
function stackedChart(
  title: string,
  subtitle: string,
  labels: string[],
  series: [Series, Series],
  fmt: Fmt,
  refs: readonly Ref[] = [],
): string {
  const totals = labels.map((_, i) => (series[0].values[i] ?? 0) + (series[1].values[i] ?? 0));
  const f = frame(labels, Math.max(0, refMax(refs), ...totals), fmt);
  const base = f.y(0);
  const w = barWidth(f.band);
  labels.forEach((_, i) => {
    const cx = f.x(i);
    const a = series[0].values[i] ?? 0;
    const b = series[1].values[i] ?? 0;
    const yA = f.y(a);
    if (a > 0) f.svg.push(`<path class="bar ${series[0].cls}" d="${b > 0 ? `M${cx - w / 2},${base}V${yA}H${cx + w / 2}V${base}Z` : column(cx, w, yA, base)}"/>`);
    if (b > 0) f.svg.push(`<path class="bar ${series[1].cls}" d="${column(cx, w, f.y(a + b), a > 0 ? yA - 2 : base)}"/>`);
  });
  drawRefs(f, refs);
  labels.forEach((label, i) => {
    const cx = f.x(i);
    const a = series[0].values[i] ?? 0;
    const b = series[1].values[i] ?? 0;
    f.svg.push(
      `<rect class="hit" x="${(cx - f.band / 2).toFixed(1)}" y="${PAD.top}" width="${f.band.toFixed(1)}" height="${PLOT_H}" ${tip(
        `Week of ${shortDate(label)}`,
        [[series[0].name, fmt(a)], [series[1].name, fmt(b)], ['Total', fmt(a + b)], ...refTips(refs, i, fmt)],
      )}/>`,
    );
  });
  const last = labels.length - 1;
  if (last >= 0) {
    f.svg.push(`<text class="value" x="${f.x(last).toFixed(1)}" y="${(f.y(totals[last]!) - 6).toFixed(1)}" text-anchor="middle">${esc(fmt(totals[last]!))}</text>`);
  }
  return card(title, subtitle, f.svg.join(''), series, refs);
}

/** Lines over weeks. One tooltip per week lists every series. */
function lineChart(
  title: string,
  subtitle: string,
  labels: string[],
  series: Series[],
  fmt: Fmt,
  fixedMax?: number,
  refs: readonly Ref[] = [],
): string {
  const max = fixedMax ?? Math.max(0, refMax(refs), ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const f = frame(labels, max, fmt);
  drawRefs(f, refs);
  for (const s of series) {
    let d = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${f.x(i).toFixed(1)},${f.y(v).toFixed(1)}`;
      pen = true;
    });
    if (d) f.svg.push(`<path class="line ${s.cls}" d="${d}"/>`);
    const lastIdx = s.values.findLastIndex((v) => v !== null);
    const lv = s.values[lastIdx];
    if (lastIdx >= 0 && lv != null) {
      f.svg.push(`<circle class="dot ${s.cls}" cx="${f.x(lastIdx).toFixed(1)}" cy="${f.y(lv).toFixed(1)}" r="4"/>`);
      if (series.length === 1) {
        f.svg.push(`<text class="value" x="${(f.x(lastIdx) + 8).toFixed(1)}" y="${f.y(lv).toFixed(1)}" dominant-baseline="middle">${esc(fmt(lv))}</text>`);
      }
    }
  }
  labels.forEach((label, i) => {
    const cx = f.x(i);
    f.svg.push(
      `<g class="band" ${tip(
        `Week of ${shortDate(label)}`,
        [...series.map((s): [string, string] => [s.name, s.values[i] == null ? '–' : fmt(s.values[i]!)]), ...refTips(refs, i, fmt)],
      )}><line class="xline" x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${PAD.top}" y2="${PAD.top + PLOT_H}"/><rect class="hit" x="${(cx - f.band / 2).toFixed(1)}" y="${PAD.top}" width="${f.band.toFixed(1)}" height="${PLOT_H}"/></g>`,
    );
  });
  return card(title, subtitle, f.svg.join(''), series.length > 1 ? series : [], refs);
}

// ── Activity calendar (V3) ───────────────────────────────────────────

function calendar(prompts: readonly number[], meta: DashboardMeta): string {
  const perDay = new Map<string, number>();
  for (const ts of prompts) {
    const k = ymd(new Date(ts));
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }
  const end = new Date(meta.untilMs);
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 7 * 52 - ((end.getDay() + 6) % 7));
  const days: Date[] = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d.getTime() <= meta.untilMs; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    days.push(d);
  }
  // Five sequential steps split by quartiles of active days, so one huge day does not wash out the rest.
  const counts = [...perDay.values()].sort((a, b) => a - b);
  const q = (p: number): number => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))] ?? 0;
  const cuts = [q(0.25), q(0.5), q(0.75), q(0.9)];
  const level = (n: number): number => (n === 0 ? 0 : 1 + cuts.filter((c) => n > c).length);

  const CELL = 12;
  const GAP = 2;
  const LEFT = 30;
  const TOP = 16;
  const weeks = Math.ceil(days.length / 7) + 1;
  const width = LEFT + weeks * (CELL + GAP);
  const height = TOP + 7 * (CELL + GAP);
  const svg: string[] = [];
  ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'].forEach((name, row) => {
    if (name) svg.push(`<text class="tick cal" x="${LEFT - 6}" y="${TOP + row * (CELL + GAP) + CELL / 2}" text-anchor="end" dominant-baseline="middle">${name}</text>`);
  });
  let lastMonth = -1;
  const firstMonday = new Date(days[0]!.getTime() - ((days[0]!.getDay() + 6) % 7) * DAY_MS);
  for (const d of days) {
    const col = Math.floor(Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - firstMonday.getTime()) / DAY_MS) / 7);
    const row = (d.getDay() + 6) % 7;
    const x = LEFT + col * (CELL + GAP);
    const y = TOP + row * (CELL + GAP);
    if (d.getMonth() !== lastMonth && row === 0) {
      svg.push(`<text class="tick cal" x="${x}" y="${TOP - 5}">${MONTHS[d.getMonth()]}</text>`);
      lastMonth = d.getMonth();
    }
    const n = perDay.get(ymd(d)) ?? 0;
    svg.push(`<rect class="cell l${level(n)}" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" ${tip(ymd(d), [['Prompts', String(n)]])}/>`);
  }
  const scale = [0, 1, 2, 3, 4, 5]
    .map((l) => `<svg width="12" height="12" aria-hidden="true"><rect class="cell l${l}" width="12" height="12" rx="2"/></svg>`)
    .join('');
  const active = perDay.size;
  return `<section class="card wide">
  <h3>Activity calendar</h3><p class="sub">Prompts you typed per day, last 52 weeks · ${active} active days</p>
  <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Prompts per day">${svg.join('')}</svg>
  <div class="scale">Less ${scale} More</div>
</section>`;
}

// ── Stat tiles ───────────────────────────────────────────────────────

function sum(rows: Row[], key: keyof Row): number | null {
  const vals = rows.map((r) => r[key]).filter((v): v is number => typeof v === 'number');
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}

function tiles(weeks: Row[]): string {
  // Compare the last four full weeks with the four before. The current week is partial.
  const full = weeks.slice(0, -1);
  const recent = full.slice(-4);
  const before = full.slice(-8, -4);
  const defs: Array<[string, keyof Row, Fmt]> = [
    ['Prompts', 'prompts', fmtInt],
    ['Wall hours', 'wallHours', fmtHours],
    ['Agent hours', 'agentHours', fmtHours],
    ['Merged PRs', 'mergedPrs', fmtInt],
    ['Commits', 'commits', fmtInt],
    ['API-equivalent $', 'costUsd', fmtUsd],
  ];
  const html = defs.map(([label, key, fmt]) => {
    const now = sum(recent, key);
    const prev = before.length === 4 ? sum(before, key) : null;
    let delta = '';
    if (now !== null && prev !== null && prev > 0) {
      const change = (now - prev) / prev;
      const arrow = change > 0.005 ? '▲' : change < -0.005 ? '▼' : '■';
      delta = `<div class="delta">${arrow} ${Math.abs(Math.round(change * 100))}% vs prior 4 wks</div>`;
    }
    return `<div class="tile"><div class="label">${esc(label)}</div><div class="figure">${now === null ? '–' : esc(fmt(now))}</div>${delta}</div>`;
  });
  return `<section class="tiles" aria-label="Last 4 full weeks">${html.join('')}</section>`;
}

// ── Benchmarks ───────────────────────────────────────────────────────

/** Your last 4 full weeks next to each published benchmark. */
function compareTable(weeks: Row[]): string {
  const recent = weeks.slice(0, -1).slice(-4);
  if (recent.length === 0) return '';
  const total = (k: keyof Row): number | null => sum(recent, k);
  const prs = total('mergedPrs');
  const cost = total('costUsd');
  const days = total('activeDays');
  const commits = total('commits');
  const aiCommits = recent.reduce((s, r) => s + (r.aiCommitShare ?? 0) * (r.commits ?? 0), 0);
  const you: Record<Benchmark['unit'], number | null> = {
    prsPerWeek: prs === null ? null : prs / recent.length,
    usdPerActiveDay: cost === null || !days ? null : cost / days,
    share: !commits ? null : aiCommits / commits,
  };
  const fmtUnit: Record<Benchmark['unit'], Fmt> = {
    prsPerWeek: (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} / week`,
    usdPerActiveDay: (n) => `${fmtUsd(n)} / day`,
    share: fmtPct,
  };
  const rows = Object.values(BENCHMARKS).map((b: Benchmark) => {
    const mine = you[b.unit];
    const ratio = mine === null ? '–' : `${(mine / b.value).toFixed(mine / b.value < 10 ? 1 : 0)}×`;
    return `<tr><td>${esc(b.metric)}</td><td class="num">${mine === null ? '–' : esc(fmtUnit[b.unit](mine))}</td><td class="num">${esc(
      fmtUnit[b.unit](b.value),
    )}</td><td class="num">${esc(ratio)}</td><td><a href="${esc(b.url)}" title="${esc(b.note)}">${esc(b.label.replace(/ \(.*\)$/, ''))}</a> <span class="muted">${esc(
      `${b.source.split(',')[0]} · ${b.asOf}`,
    )}</span></td></tr>`;
  });
  return `<section class="card compare">
  <h3>How you compare</h3><p class="sub">Your last 4 full weeks against published numbers. They describe engineers in organizations, measured with other tools: a rough frame, not a grade. Hover a source for its definition.</p>
  <div class="scroll"><table><thead><tr><th>Metric</th><th class="num">You</th><th class="num">Benchmark</th><th class="num">You ÷ benchmark</th><th>Source</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
</section>`;
}

// ── Tables ───────────────────────────────────────────────────────────

function table(headers: string[], rows: string[][], numericFrom = 1): string {
  const th = headers.map((h, i) => `<th${i >= numericFrom ? ' class="num"' : ''}>${esc(h)}</th>`).join('');
  const tr = rows.map((r) => `<tr>${r.map((c, i) => `<td${i >= numericFrom ? ' class="num"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
}

const opt = (v: number | null, fmt: Fmt): string => (v === null ? '–' : fmt(v));

function weeklyTable(report: Report): string {
  const rows = [...report.weeks, report.total].map((r) => [
    r.label,
    opt(r.prompts, fmtInt),
    opt(r.sessions, fmtInt),
    opt(r.autoSessions, fmtInt),
    opt(r.wallHours, fmtHours),
    opt(r.agentHours, fmtHours),
    opt(r.costUsd, fmtUsd),
    opt(r.botCostUsd, fmtUsd),
    opt(r.claudePrs, fmtInt),
    opt(r.mergedPrs, fmtInt),
    opt(r.leadTimeP50Hours, fmtHours),
    opt(r.commits, fmtInt),
    opt(r.aiCommitShare, fmtPct),
    opt(r.fixPrShare, fmtPct),
  ]);
  return table(
    ['Week', 'Prompts', 'Sessions', 'Auto', 'Wall h', 'Agent h', 'API $', 'Bot $', 'Claude PRs', 'Merged PRs', 'Lead p50 h', 'Commits', 'AI commits', 'Fix PRs'],
    rows,
  );
}

function breakdownTable(title: string, items: Breakdown[], cols: Array<[string, (b: Breakdown) => string]>): string {
  if (items.length === 0) return '';
  return `<section class="card"><h3>${esc(title)}</h3>${table(cols.map(([h]) => h), items.slice(0, 10).map((b) => cols.map(([, f]) => f(b))))}</section>`;
}

// ── Page ─────────────────────────────────────────────────────────────

const CSS = `
.viz-root {
  color-scheme: light;
  --page: #f9f9f9; --surface-1: #ffffff; --text-primary: #191919; --text-secondary: #666666;
  --grid: #e7e7e7; --axis: #c2c2c2; --border: rgba(11,11,11,0.10);
  --series-1: #257de0; --series-2: #f47230;
  --seq-0: #efefef; --seq-1: #cce3fd; --seq-2: #84b9f3; --seq-3: #338ced; --seq-4: #2370cd; --seq-5: #0f4a96;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) .viz-root {
    color-scheme: dark;
    --page: #0b0b0b; --surface-1: #191919; --text-primary: #efefef; --text-secondary: #9c9c9c;
    --grid: #303030; --axis: #474747; --border: rgba(255,255,255,0.10);
    --series-1: #338ced; --series-2: #e76624;
    --seq-0: #262626; --seq-1: #0e3d7e; --seq-2: #1757ac; --seq-3: #2370cd; --seq-4: #519ced; --seq-5: #9dc8f7;
  }
}
* { box-sizing: border-box; }
body { margin: 0; }
.viz-root { background: var(--page); color: var(--text-primary); min-height: 100vh;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 32px; }
.wrap { max-width: 1200px; margin: 0 auto; }
header h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
header p { margin: 0; color: var(--text-secondary); }
h2 { font-size: 15px; font-weight: 600; margin: 32px 0 12px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; margin-top: 24px; }
.tile, .card { background: var(--surface-1); border: 1px solid var(--border); border-radius: 12px; }
.tile { padding: 14px 16px; }
.tile .label { color: var(--text-secondary); font-size: 13px; }
.tile .figure { font-size: 26px; font-weight: 600; margin-top: 2px; }
.tile .delta { color: var(--text-secondary); font-size: 12px; margin-top: 2px; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 12px; }
.card { padding: 16px 16px 8px; min-width: 0; }
.card.wide { grid-column: 1 / -1; }
.card h3 { font-size: 14px; font-weight: 600; margin: 0; }
.card .sub { color: var(--text-secondary); font-size: 12px; margin: 2px 0 8px; }
.card svg { width: 100%; height: auto; display: block; overflow: visible; }
.legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; min-height: 18px; font-size: 12px; color: var(--text-secondary); margin-bottom: 4px; }
.key { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.swatch.s1 { background: var(--series-1); } .swatch.s2 { background: var(--series-2); }
.grid { stroke: var(--grid); stroke-width: 1; }
.baseline { stroke: var(--axis); stroke-width: 1; }
.tick { fill: var(--text-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
.tick.cal { font-size: 8px; } /* The calendar scales up about 1.4x to fill the card. */
.value { fill: var(--text-primary); font-size: 11px; font-weight: 600; paint-order: stroke; stroke: var(--surface-1); stroke-width: 3px; stroke-linejoin: round; }
.bar.s1 { fill: var(--series-1); } .bar.s2 { fill: var(--series-2); }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.ref { fill: none; stroke: var(--text-primary); stroke-width: 1.5; stroke-dasharray: 3 2; opacity: 0.7; }
.swatch-ref { display: inline-block; width: 14px; height: 0; border-top: 2px dashed var(--text-secondary); vertical-align: middle; margin-right: 6px; }
.compare { margin-top: 16px; padding-bottom: 12px; }
.compare .scroll { overflow-x: auto; }
.compare a { color: var(--text-primary); text-decoration: underline; text-decoration-color: var(--axis); text-underline-offset: 2px; }
.compare a:hover { text-decoration-color: currentColor; }
.muted { color: var(--text-secondary); }
.line.s1 { stroke: var(--series-1); } .line.s2 { stroke: var(--series-2); }
.dot { stroke: var(--surface-1); stroke-width: 2; }
.dot.s1 { fill: var(--series-1); } .dot.s2 { fill: var(--series-2); }
.hit { fill: transparent; cursor: default; }
.hit:hover, .hit:focus { fill: var(--text-primary); fill-opacity: 0.04; outline: none; }
.xline { stroke: var(--axis); stroke-width: 1; opacity: 0; }
.band:hover .xline, .band:focus .xline { opacity: 1; }
.band:focus { outline: none; }
.cell.l0 { fill: var(--seq-0); } .cell.l1 { fill: var(--seq-1); } .cell.l2 { fill: var(--seq-2); }
.cell.l3 { fill: var(--seq-3); } .cell.l4 { fill: var(--seq-4); } .cell.l5 { fill: var(--seq-5); }
.cell:hover, .cell:focus { stroke: var(--text-primary); stroke-width: 1.5; outline: none; }
.scale { display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--text-secondary); margin: 8px 0 6px; }
.scale svg { width: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
th { color: var(--text-secondary); font-weight: 500; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
tbody tr:last-child td { border-bottom: 0; }
details { margin-top: 12px; background: var(--surface-1); border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px; }
details summary { cursor: pointer; font-weight: 600; }
details .scroll { overflow-x: auto; margin-top: 8px; }
.notes { color: var(--text-secondary); font-size: 12px; margin-top: 24px; }
.notes li { margin: 2px 0; }
#tip { position: fixed; pointer-events: none; z-index: 10; background: var(--surface-1); color: var(--text-primary);
  border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 12px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.12); display: none; min-width: 140px; }
#tip .t { color: var(--text-secondary); margin-bottom: 4px; }
#tip .r { display: flex; justify-content: space-between; gap: 16px; }
#tip .r b { font-variant-numeric: tabular-nums; }
`;

// Tooltip: rows come from data-tip and are inserted with textContent only.
const SCRIPT = `
(() => {
  const tip = document.getElementById('tip');
  const show = (el, x, y) => {
    const data = JSON.parse(el.getAttribute('data-tip'));
    tip.replaceChildren();
    const t = document.createElement('div'); t.className = 't'; t.textContent = data.title; tip.append(t);
    for (const [name, value] of data.rows) {
      const r = document.createElement('div'); r.className = 'r';
      const n = document.createElement('span'); n.textContent = name;
      const v = document.createElement('b'); v.textContent = value;
      r.append(n, v); tip.append(r);
    }
    tip.style.display = 'block';
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(x + 14, innerWidth - w - 8) + 'px';
    tip.style.top = Math.max(8, y - h - 10) + 'px';
  };
  const hide = () => { tip.style.display = 'none'; };
  document.addEventListener('pointermove', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    el ? show(el, e.clientX, e.clientY) : hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (!el) return hide();
    const b = el.getBoundingClientRect();
    show(el, b.left + b.width / 2, b.top);
  });
  document.addEventListener('focusout', hide);
})();
`;

export function renderDashboard(report: Report, inputs: Inputs, meta: DashboardMeta): string {
  const weeks = report.weeks;
  const labels = weeks.map((w) => w.label);
  const col = (k: keyof Row): Array<number | null> => weeks.map((w) => w[k] as number | null);
  const yours = weeks.map((w) => (w.costUsd === null ? null : w.costUsd - (w.botCostUsd ?? 0)));
  const range = `${ymd(new Date(meta.sinceMs))} → ${ymd(new Date(meta.untilMs))}`;
  const history = meta.historyStart ? ` · history since ${ymd(new Date(meta.historyStart))}` : '';

  // Weeks without a Claude source have no active days, so per-day benchmarks fall back to 5 workdays.
  const ghost = (b: Benchmark): Ref => ({
    label: b.label,
    values: weeks.map((w) => weeklyValue(b, inputs.claude ? w : { activeDays: 5 })),
  });

  const charts: string[] = [];
  if (inputs.claude) {
    charts.push(columnChart('Prompts', 'Prompts you typed into Claude Code, per week', labels, col('prompts'), fmtInt));
    charts.push(
      lineChart('Wall vs. agent hours', 'Your time with Claude vs. summed agent time, per week', labels, [
        { name: 'Wall hours', values: col('wallHours'), cls: 's1' },
        { name: 'Agent hours', values: col('agentHours'), cls: 's2' },
      ], fmtHours),
    );
    charts.push(
      stackedChart('API-equivalent cost', 'Tokens at API list prices, per week. Not your bill.', labels, [
        { name: 'Your sessions', values: yours, cls: 's1' },
        { name: 'Bot sessions', values: col('botCostUsd'), cls: 's2' },
      ], fmtUsd, [ghost(BENCHMARKS.costAvg)]),
    );
  }
  if (inputs.prs) {
    const ado = col('adoPrs');
    charts.push(
      ado.some((v) => (v ?? 0) > 0)
        ? stackedChart('Merged PRs', 'Your merged PRs per week, without promotion PRs', labels, [
          { name: 'GitHub', values: weeks.map((w) => (w.mergedPrs === null ? null : w.mergedPrs - (w.adoPrs ?? 0))), cls: 's1' },
          { name: 'Azure DevOps', values: ado, cls: 's2' },
        ], fmtInt, [ghost(BENCHMARKS.prsDxMedian)])
        : columnChart('Merged PRs', 'Your merged PRs per week, without promotion PRs', labels, col('mergedPrs'), fmtInt, [ghost(BENCHMARKS.prsDxMedian)]),
    );
    charts.push(lineChart('PR lead time', 'Median hours from PR opened to merged, per week', labels, [
      { name: 'Lead time p50', values: col('leadTimeP50Hours'), cls: 's1' },
    ], fmtHours));
    charts.push(lineChart('Fix-PR share', 'Merged PRs with a fix / revert title or branch: a rework proxy', labels, [
      { name: 'Fix-PR share', values: col('fixPrShare'), cls: 's1' },
    ], fmtPct, 1));
  }
  if (inputs.commits) {
    charts.push(columnChart('Commits', 'Your commits in local repos, per week', labels, col('commits'), fmtInt));
    charts.push(lineChart('AI-assisted commits', 'Share of commits with an AI Co-authored-by trailer', labels, [
      { name: 'AI-assisted share', values: col('aiCommitShare'), cls: 's1' },
    ], fmtPct, 1, [ghost(BENCHMARKS.aiShareDx)]));
  }

  const projects = breakdownTable('Top projects (Claude Code)', report.projects, [
    ['Project', (b) => b.name],
    ['Prompts', (b) => fmtInt(b.prompts)],
    ['Agent h', (b) => fmtHours(b.agentHours)],
    ['API $', (b) => fmtUsd(b.costUsd)],
  ]);
  const repos = breakdownTable('Top repos (merged PRs)', report.repos, [
    ['Repo', (b) => b.name],
    ['Merged PRs', (b) => fmtInt(b.mergedPrs)],
    ['Lines', (b) => compact(b.linesChanged)],
  ]);
  const unknown = report.unknownModels.length
    ? `<li>No price for ${esc(report.unknownModels.join(', '))}: counted as $0.</li>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>scry dashboard</title>
<style>${CSS}</style>
</head>
<body>
<div class="viz-root"><div class="wrap">
<header>
  <h1>scry</h1>
  <p>${esc(range)}${esc(history)} · generated ${esc(`${ymd(new Date(meta.untilMs))} ${new Date(meta.untilMs).toTimeString().slice(0, 5)}`)}</p>
</header>
${tiles(weeks)}
${compareTable(weeks)}
<h2>Weekly trends</h2>
<div class="grid2">
${inputs.claude ? calendar(meta.calendarPrompts ?? inputs.claude.prompts.map((p) => p.ts), meta) : ''}
${charts.join('\n')}
</div>
<h2>Breakdowns</h2>
<div class="grid2">${projects}${repos}</div>
<details><summary>Weekly table</summary><div class="scroll">${weeklyTable(report)}</div></details>
<ul class="notes">
  <li>Tiles compare the last 4 full weeks with the 4 weeks before. The last week in the charts is the current, partial week.</li>
  <li>Wall hours: time you worked with Claude; a gap over 15 minutes is a break. Agent hours: the same per session and subagent, summed.</li>
  <li>Bot sessions: sessions a script started through the Agent SDK.</li>
  <li>Dashed marks are published benchmarks (src/benchmarks.ts), drawn per week. The cost benchmark is $13 × your active days that week.</li>
  ${report.promotionPrs ? `<li>${fmtInt(report.promotionPrs)} promotion PRs (for example develop → staging) are not counted: they move work that was already merged.</li>` : ''}
  ${report.total.adoPrs ? '<li>Lines changed come from GitHub only: Azure DevOps does not report them.</li>' : ''}
  <li>Metric definitions: docs/metrics-catalog.md.</li>
  ${unknown}
</ul>
</div>
<div id="tip" role="tooltip"></div>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
