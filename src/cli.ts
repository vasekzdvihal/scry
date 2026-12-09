#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { type Inputs, buildReport } from './metrics.ts';
import { renderReport } from './report.ts';
import { readClaudeTranscripts } from './sources/claude.ts';
import { collectCommits } from './sources/git.ts';
import { fetchMergedPrs } from './sources/github.ts';
import { DAY_MS, ymd } from './time.ts';

const HELP = `scry — personal engineering metrics for agent-driven work

Usage: scry [options]

Options:
  --days <n>          Look back n days (default 30)
  --since <date>      Start date YYYY-MM-DD (overrides --days)
  --skip <list>       Sources to skip: claude,github,git
  --claude-dir <dir>  Claude Code transcripts (default ~/.claude/projects)
  --roots <list>      Folders to scan for git repos (default ~/source)
  --json <file>       Also write the report as JSON
  -h, --help          Show this help
`;

const log = (msg: string): void => void process.stderr.write(`${msg}\n`);

async function timed<T>(label: string, f: () => Promise<T>): Promise<T | undefined> {
  const start = Date.now();
  try {
    const value = await f();
    log(`  ✓ ${label} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
    return value;
  } catch (err) {
    log(`  ✗ ${label}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    return undefined;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '30' },
      since: { type: 'string' },
      skip: { type: 'string', default: '' },
      'claude-dir': { type: 'string', default: path.join(os.homedir(), '.claude', 'projects') },
      roots: { type: 'string', default: path.join(os.homedir(), 'source') },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }

  const untilMs = Date.now();
  const sinceDate = values.since ? new Date(`${values.since}T00:00:00`) : new Date(untilMs - Number(values.days) * DAY_MS);
  if (Number.isNaN(sinceDate.getTime())) throw new Error(`Bad --since or --days value.`);
  const since = new Date(sinceDate.getFullYear(), sinceDate.getMonth(), sinceDate.getDate());
  const sinceMs = since.getTime();
  const skip = new Set(values.skip.split(',').map((s) => s.trim()).filter(Boolean));
  const range = `${ymd(since)} → ${ymd(new Date(untilMs))}`;

  log(`Collecting ${range}`);
  const inputs: Inputs = {};
  const [claude, prs, git] = await Promise.all([
    skip.has('claude')
      ? undefined
      : timed('Claude Code transcripts', () => readClaudeTranscripts(values['claude-dir'], sinceMs, untilMs)),
    skip.has('github') ? undefined : timed('GitHub merged PRs (gh)', () => fetchMergedPrs(ymd(since), log)),
    skip.has('git')
      ? undefined
      : timed('Local git commits', () =>
          collectCommits(values.roots.split(','), since.toISOString(), new Date(untilMs).toISOString()),
        ),
  ]);
  if (claude) inputs.claude = claude;
  if (prs) inputs.prs = prs;
  if (git) inputs.commits = git.commits;

  const report = buildReport(inputs);
  process.stdout.write(`\n${renderReport(report, range)}`);

  if (values.json) {
    const file = path.resolve(values.json);
    await mkdir(path.dirname(file), { recursive: true });
    const snapshot = {
      generatedAt: new Date(untilMs).toISOString(),
      since: since.toISOString(),
      until: new Date(untilMs).toISOString(),
      sources: {
        claude: claude ? { files: claude.filesRead, sessions: claude.sessions.size } : null,
        github: prs ? { mergedPrs: prs.length } : null,
        git: git ? { repos: git.repos, commits: git.commits.length } : null,
      },
      ...report,
    };
    await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`);
    log(`Wrote ${file}`);
  }
}

main().catch((err: unknown) => {
  log(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
