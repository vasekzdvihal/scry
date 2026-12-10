#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { renderDashboard } from './dashboard.ts';
import { type Inputs, buildReport } from './metrics.ts';
import { renderReport } from './report.ts';
import { DEFAULT_DB, Store } from './store.ts';
import { SOURCES, type SyncOptions, sync } from './sync.ts';
import { DAY_MS, daysBefore, weekStart, ymd } from './time.ts';

const HELP = `scry — personal engineering metrics for agent-driven work

Usage:
  scry [report]      Sync, then print the weekly table (default)
  scry sync          Only bring the local history store up to date
  scry dashboard     Sync, then write an HTML dashboard

Options:
  --days <n>            Range in days (report: 30, dashboard: 182)
  --since <date>        Start date YYYY-MM-DD. With sync: re-fetch PRs (GitHub, Azure DevOps) and commits from this date.
  --no-sync             Use only the data already in the store
  --skip <list>         Sources to skip: claude,github,ado,git
  --backfill-days <n>   First sync: how far back to fetch PRs and commits (default 365)
  --db <file>           History store (default ~/.scry/scry.db)
  --claude-dir <dir>    Claude Code transcripts (default ~/.claude/projects)
  --roots <list>        Folders to scan for git repos (default ~/source)
  --json <file>         report: also write the report as JSON
  --out <file>          dashboard: output file (default out/dashboard.html)
  --open                dashboard: open the file in the browser
  -h, --help            Show this help
`;

const log = (msg: string): void => void process.stderr.write(`${msg}\n`);

function parseDate(value: string): Date {
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad date: ${value} (use YYYY-MM-DD).`);
  return d;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: 'string' },
      since: { type: 'string' },
      'no-sync': { type: 'boolean', default: false },
      skip: { type: 'string', default: '' },
      'backfill-days': { type: 'string', default: '365' },
      db: { type: 'string', default: DEFAULT_DB },
      'claude-dir': { type: 'string', default: path.join(os.homedir(), '.claude', 'projects') },
      roots: { type: 'string', default: path.join(os.homedir(), 'source') },
      json: { type: 'string' },
      out: { type: 'string', default: path.join('out', 'dashboard.html') },
      open: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? 'report';
  if (values.help || !['report', 'sync', 'dashboard'].includes(command)) {
    process.stdout.write(HELP);
    if (!values.help) process.exitCode = 1;
    return;
  }

  const days = Number(values.days ?? (command === 'dashboard' ? 182 : 30));
  const backfillDays = Number(values['backfill-days']);
  if (!(days > 0) || !(backfillDays > 0)) throw new Error('--days and --backfill-days must be positive numbers.');
  const since = values.since ? parseDate(values.since) : undefined;
  const skip = new Set(values.skip.split(',').map((s) => s.trim()).filter(Boolean));
  const unknown = [...skip].filter((s) => !(SOURCES as readonly string[]).includes(s));
  if (unknown.length) throw new Error(`Unknown --skip source: ${unknown.join(', ')} (use ${SOURCES.join(', ')}).`);

  const store = new Store(values.db);
  try {
    if (!values['no-sync']) {
      const opts: SyncOptions = { claudeDir: values['claude-dir'], roots: values.roots.split(','), skip, backfillDays, log };
      // Only `scry sync --since` re-fetches history; for report and dashboard, --since is the view range.
      if (command === 'sync' && since) opts.since = since;
      const ok = await sync(store, opts);
      // A scheduled sync must fail loudly, or the history gap grows unnoticed.
      if (SOURCES.some((s) => !skip.has(s) && !ok.has(s))) process.exitCode = 1;
    }
    if (command === 'sync') return;

    const untilMs = Date.now();
    let sinceMs = since ? since.getTime() : daysBefore(untilMs, days);
    if (command === 'dashboard') sinceMs = parseDate(weekStart(sinceMs)).getTime(); // Whole weeks.

    const inputs: Inputs = { sinceMs, untilMs };
    if (!skip.has('claude')) inputs.claude = store.loadClaude(sinceMs, untilMs);
    if (!skip.has('github') || !skip.has('ado')) inputs.prs = store.loadPrs(sinceMs, untilMs).filter((p) => !skip.has(p.host));
    if (!skip.has('git')) inputs.commits = store.loadCommits(sinceMs, untilMs);
    const report = buildReport(inputs);

    if (command === 'report') {
      process.stdout.write(`\n${renderReport(report, `${ymd(new Date(sinceMs))} → ${ymd(new Date(untilMs))}`)}`);
      if (values.json) {
        const file = path.resolve(values.json);
        await mkdir(path.dirname(file), { recursive: true });
        const snapshot = { generatedAt: new Date(untilMs).toISOString(), since: new Date(sinceMs).toISOString(), ...report };
        await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`);
        log(`Wrote ${file}`);
      }
      return;
    }

    const file = path.resolve(values.out);
    await mkdir(path.dirname(file), { recursive: true });
    const calendarPrompts = skip.has('claude') ? [] : store.promptTimestamps(untilMs - 371 * DAY_MS, untilMs);
    await writeFile(file, renderDashboard(report, inputs, { sinceMs, untilMs, historyStart: store.firstEventTs(), calendarPrompts }));
    log(`Wrote ${file}`);
    if (values.open) execFile('open', [file]);
  } finally {
    store.close();
  }
}

main().catch((err: unknown) => {
  log(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
