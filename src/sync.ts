import { stat } from 'node:fs/promises';
import { type AdoConfig, fetchCompletedPrs, loadAdoConfig } from './sources/ado.ts';
import { TranscriptCollector, listTranscriptFiles, readNewLines } from './sources/claude.ts';
import { collectCommits } from './sources/git.ts';
import { fetchMergedPrsChunked } from './sources/github.ts';
import type { PullRequest } from './sources/pr.ts';
import type { Store } from './store.ts';
import { DAY_MS, ymd } from './time.ts';

export const SOURCES = ['claude', 'github', 'ado', 'git'] as const;
export type Source = (typeof SOURCES)[number];

export interface SyncOptions {
  claudeDir: string;
  roots: readonly string[];
  skip: ReadonlySet<string>;
  /** Start date for PRs and git when there is no earlier sync, or to force a backfill. */
  since?: Date;
  /** Days to fetch on a first sync without `since`. Git reads this window on every sync. */
  backfillDays: number;
  log: (msg: string) => void;
}

/** Re-fetch a few days before the last sync: late merges and clock skew. */
const OVERLAP_MS = 3 * DAY_MS;
/** Files per batch: bounds memory and commits progress during a long backfill. */
const BATCH_FILES = 100;

async function step(label: string, log: (msg: string) => void, f: () => Promise<string>): Promise<boolean> {
  const start = Date.now();
  try {
    const detail = await f();
    log(`  ✓ ${label}: ${detail} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
    return true;
  } catch (err) {
    log(`  ✗ ${label}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    return false;
  }
}

export async function syncClaude(store: Store, claudeDir: string): Promise<string> {
  const files = await listTranscriptFiles(claudeDir);
  let changed = 0;
  let lines = 0;
  let collector = new TranscriptCollector();
  collector.projectLookup = (id) => store.sessionProject(id);
  let pending: Array<{ file: string; size: number; offset: number }> = [];

  const flush = (): void => {
    store.saveClaude(collector.result());
    for (const p of pending) store.setFileState(p.file, p.size, p.offset);
    collector = new TranscriptCollector();
    collector.projectLookup = (id) => store.sessionProject(id);
    pending = [];
  };

  for (const file of files) {
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const state = store.fileState(file);
    if (state && state.size === info.size) continue;
    const read = await readNewLines(file, state?.offset ?? 0);
    for (const line of read.lines) collector.addLine(line);
    lines += read.lines.length;
    changed++;
    pending.push({ file, size: read.size, offset: read.offset });
    if (pending.length >= BATCH_FILES) flush();
  }
  flush();
  return `${changed} of ${files.length} files changed, ${lines} new lines`;
}

function startFrom(store: Store, key: string, opts: SyncOptions, now: number): Date {
  if (opts.since) return opts.since;
  const last = store.getMeta(key);
  if (last) return new Date(Date.parse(last) - OVERLAP_MS);
  return new Date(now - opts.backfillDays * DAY_MS);
}

export async function syncGithub(store: Store, opts: SyncOptions, now = Date.now()): Promise<string> {
  const since = startFrom(store, 'github_synced_at', opts, now);
  const prs = await fetchMergedPrsChunked(ymd(since), ymd(new Date(now)), opts.log);
  store.savePrs(prs);
  store.setMeta('github_synced_at', new Date(now).toISOString());
  return `${prs.length} merged PRs since ${ymd(since)}`;
}

export interface AdoDeps {
  loadConfig: () => Promise<AdoConfig | null>;
  fetchPrs: (cfg: AdoConfig, sinceMs: number) => Promise<PullRequest[]>;
}

const ADO_DEPS: AdoDeps = { loadConfig: () => loadAdoConfig(), fetchPrs: (cfg, since) => fetchCompletedPrs(cfg, since) };

export async function syncAdo(store: Store, opts: SyncOptions, now = Date.now(), deps: AdoDeps = ADO_DEPS): Promise<string> {
  const cfg = await deps.loadConfig();
  if (!cfg) return 'not set up, skipped (see README)';
  const since = startFrom(store, 'ado_synced_at', opts, now);
  const prs = await deps.fetchPrs(cfg, since.getTime());
  store.savePrs(prs);
  store.setMeta('ado_synced_at', new Date(now).toISOString());
  return `${prs.length} merged PRs since ${ymd(since)}`;
}

/**
 * Git reads the whole backfill window on every sync (about a second for a year
 * of 40 repos). A watermark would miss a repo cloned later and commits fetched
 * from another machine days after they were made. Inserts are idempotent.
 */
export async function syncGit(store: Store, opts: SyncOptions, now = Date.now()): Promise<string> {
  const since = opts.since ?? new Date(now - opts.backfillDays * DAY_MS);
  const { commits, repos } = await collectCommits(opts.roots, since.toISOString(), new Date(now).toISOString());
  store.saveCommits(commits);
  store.setMeta('git_synced_at', new Date(now).toISOString());
  return `${commits.length} commits in ${repos} repos since ${ymd(since)}`;
}

/** Brings the store up to date. Returns the sources that synced without error. */
export async function sync(store: Store, opts: SyncOptions): Promise<Set<Source>> {
  const ok = new Set<Source>();
  opts.log('Syncing');
  // SQLite writes are synchronous, so the sources run one after another.
  if (!opts.skip.has('claude') && (await step('Claude Code transcripts', opts.log, () => syncClaude(store, opts.claudeDir)))) ok.add('claude');
  if (!opts.skip.has('github') && (await step('GitHub merged PRs', opts.log, () => syncGithub(store, opts)))) ok.add('github');
  if (!opts.skip.has('ado') && (await step('Azure DevOps merged PRs', opts.log, () => syncAdo(store, opts)))) ok.add('ado');
  if (!opts.skip.has('git') && (await step('Local git commits', opts.log, () => syncGit(store, opts)))) ok.add('git');
  return ok;
}
