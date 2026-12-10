import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ClaudeData, PrLink, Prompt, SessionInfo, Turn } from './sources/claude.ts';
import type { Commit } from './sources/git.ts';
import type { PullRequest } from './sources/pr.ts';

/**
 * Local history in SQLite (~/.scry/scry.db). Sources write normalized events;
 * reports and views read them. Every write is an upsert, so a sync can run again
 * over the same data without double counting.
 *
 * Costs are not stored: they are computed from tokens at report time, so a
 * price-table update applies to all history.
 */

export const DEFAULT_DB = path.join(os.homedir(), '.scry', 'scry.db');

const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, size INTEGER NOT NULL, offset INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY, project TEXT NOT NULL, automated INTEGER NOT NULL,
  first_ts INTEGER NOT NULL, last_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prompts (
  uuid TEXT PRIMARY KEY, ts INTEGER NOT NULL, session_id TEXT NOT NULL, project TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prompts_ts ON prompts (ts);
CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, model TEXT NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_write_5m INTEGER NOT NULL,
  cache_write_1h INTEGER NOT NULL, cache_read INTEGER NOT NULL, fast INTEGER NOT NULL,
  session_id TEXT NOT NULL, stream_key TEXT NOT NULL, project TEXT NOT NULL, sidechain INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS turns_ts ON turns (ts);
CREATE TABLE IF NOT EXISTS pr_links (url TEXT PRIMARY KEY, ts INTEGER NOT NULL, repo TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS prs (
  url TEXT PRIMARY KEY, host TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL,
  title TEXT NOT NULL, branch TEXT, created_at INTEGER NOT NULL, merged_at INTEGER NOT NULL,
  additions INTEGER, deletions INTEGER, changed_files INTEGER, commits INTEGER
);
CREATE TABLE IF NOT EXISTS commits (
  hash TEXT PRIMARY KEY, repo TEXT NOT NULL, ts INTEGER NOT NULL, subject TEXT NOT NULL,
  ai_assisted INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS commits_ts ON commits (ts);
`;

/** Indexes on tables that a migration may rebuild: created after migrations run. */
const INDEXES = `
CREATE INDEX IF NOT EXISTS prs_merged_at ON prs (merged_at);
CREATE INDEX IF NOT EXISTS turns_project ON turns (project);`;

/**
 * v1 → v2: prs gets `host` and `branch`, and line counts become nullable
 * (Azure DevOps does not report them). Old rows are GitHub PRs. The GitHub sync
 * mark is cleared, so the next sync fetches the branch for the backfill range.
 */
const MIGRATE_V2 = `
ALTER TABLE prs RENAME TO prs_v1;
DROP INDEX IF EXISTS prs_merged_at;
CREATE TABLE prs (
  url TEXT PRIMARY KEY, host TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL,
  title TEXT NOT NULL, branch TEXT, created_at INTEGER NOT NULL, merged_at INTEGER NOT NULL,
  additions INTEGER, deletions INTEGER, changed_files INTEGER, commits INTEGER
);
INSERT INTO prs (url, host, repo, number, title, branch, created_at, merged_at, additions, deletions, changed_files, commits)
  SELECT url, 'github', repo, number, title, NULL, created_at, merged_at, additions, deletions, changed_files, commits FROM prs_v1;
DROP TABLE prs_v1;
DELETE FROM meta WHERE key = 'github_synced_at';
`;

type Row = Record<string, string | number | null>;
const num = (v: unknown): number => Number(v);
const str = (v: unknown): string => String(v);
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string = DEFAULT_DB) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    const version = Number(this.getMeta('schema_version') ?? SCHEMA_VERSION);
    if (version > SCHEMA_VERSION) {
      throw new Error(`Database schema ${version} is newer than this scry (${SCHEMA_VERSION}). Update scry.`);
    }
    this.transaction(() => {
      if (version < 2) this.db.exec(MIGRATE_V2);
      this.setMeta('schema_version', String(SCHEMA_VERSION));
    });
    this.db.exec(INDEXES);
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(f: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = f();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
    return row ? str(row.value) : undefined;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // ── Transcript files ────────────────────────────────────────────────

  fileState(file: string): { size: number; offset: number } | undefined {
    const row = this.db.prepare('SELECT size, offset FROM files WHERE path = ?').get(file) as Row | undefined;
    return row ? { size: num(row.size), offset: num(row.offset) } : undefined;
  }

  setFileState(file: string, size: number, offset: number): void {
    this.db
      .prepare('INSERT INTO files (path, size, offset) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, offset = excluded.offset')
      .run(file, size, offset);
  }

  sessionProject(sessionId: string): string | undefined {
    const row = this.db.prepare('SELECT project FROM sessions WHERE session_id = ?').get(sessionId) as Row | undefined;
    return row ? str(row.project) : undefined;
  }

  // ── Writes ──────────────────────────────────────────────────────────

  saveClaude(data: ClaudeData): void {
    const session = this.db.prepare(`
      INSERT INTO sessions (session_id, project, automated, first_ts, last_ts) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        project = CASE WHEN sessions.project = 'unknown' THEN excluded.project ELSE sessions.project END,
        automated = MAX(sessions.automated, excluded.automated),
        first_ts = MIN(sessions.first_ts, excluded.first_ts),
        last_ts = MAX(sessions.last_ts, excluded.last_ts)`);
    const prompt = this.db.prepare('INSERT OR IGNORE INTO prompts (uuid, ts, session_id, project) VALUES (?, ?, ?, ?)');
    const turn = this.db.prepare(`
      INSERT INTO turns (id, ts, model, input, output, cache_write_5m, cache_write_1h, cache_read, fast,
        session_id, stream_key, project, sidechain)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        input = excluded.input, output = excluded.output, cache_write_5m = excluded.cache_write_5m,
        cache_write_1h = excluded.cache_write_1h, cache_read = excluded.cache_read
      WHERE excluded.output > turns.output`);
    const prLink = this.db.prepare('INSERT OR IGNORE INTO pr_links (url, ts, repo) VALUES (?, ?, ?)');

    this.transaction(() => {
      for (const [id, s] of data.sessions) session.run(id, s.project, s.automated ? 1 : 0, s.firstTs, s.lastTs);
      for (const p of data.prompts) prompt.run(p.uuid, p.ts, p.sessionId, p.project);
      for (const t of data.turns) {
        const u = t.usage;
        turn.run(t.id, t.ts, t.model, u.input, u.output, u.cacheWrite5m, u.cacheWrite1h, u.cacheRead,
          t.fast ? 1 : 0, t.sessionId, t.streamKey, t.project, t.sidechain ? 1 : 0);
      }
      for (const l of data.prLinks) prLink.run(l.url, l.ts, l.repo);
      // Subagent records read before their parent session: take the parent's project.
      this.db.exec(`
        UPDATE turns SET project = (SELECT project FROM sessions s WHERE s.session_id = turns.session_id)
        WHERE project = 'unknown'
          AND EXISTS (SELECT 1 FROM sessions s WHERE s.session_id = turns.session_id AND s.project <> 'unknown')`);
    });
  }

  savePrs(prs: readonly PullRequest[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO prs (url, host, repo, number, title, branch, created_at, merged_at, additions, deletions, changed_files, commits)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET title = excluded.title, branch = excluded.branch, merged_at = excluded.merged_at,
        additions = excluded.additions, deletions = excluded.deletions, changed_files = excluded.changed_files,
        commits = excluded.commits`);
    this.transaction(() => {
      for (const p of prs) {
        stmt.run(p.url, p.host, p.repo, p.number, p.title, p.branch, p.createdAt, p.mergedAt, p.additions, p.deletions, p.changedFiles, p.commits);
      }
    });
  }

  saveCommits(commits: readonly Commit[]): void {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO commits (hash, repo, ts, subject, ai_assisted) VALUES (?, ?, ?, ?, ?)');
    this.transaction(() => {
      for (const c of commits) stmt.run(c.hash, c.repo, c.ts, c.subject, c.aiAssisted ? 1 : 0);
    });
  }

  // ── Reads (half-open range [sinceMs, untilMs)) ─────────────────────

  loadClaude(sinceMs: number, untilMs: number): ClaudeData {
    const range = [sinceMs, untilMs] as const;
    const prompts: Prompt[] = (this.db.prepare('SELECT * FROM prompts WHERE ts >= ? AND ts < ?').all(...range) as Row[]).map(
      (r) => ({ uuid: str(r.uuid), ts: num(r.ts), sessionId: str(r.session_id), project: str(r.project) }),
    );
    const turns: Turn[] = (this.db.prepare('SELECT * FROM turns WHERE ts >= ? AND ts < ?').all(...range) as Row[]).map((r) => ({
      id: str(r.id),
      ts: num(r.ts),
      model: str(r.model),
      usage: {
        input: num(r.input),
        output: num(r.output),
        cacheWrite5m: num(r.cache_write_5m),
        cacheWrite1h: num(r.cache_write_1h),
        cacheRead: num(r.cache_read),
      },
      fast: num(r.fast) === 1,
      sessionId: str(r.session_id),
      streamKey: str(r.stream_key),
      project: str(r.project),
      sidechain: num(r.sidechain) === 1,
    }));
    const prLinks: PrLink[] = (this.db.prepare('SELECT * FROM pr_links WHERE ts >= ? AND ts < ?').all(...range) as Row[]).map(
      (r) => ({ ts: num(r.ts), url: str(r.url), repo: str(r.repo) }),
    );
    // Sessions that overlap the range: needed to classify turns, counted only if they start in it.
    const sessions = new Map<string, SessionInfo>();
    for (const r of this.db.prepare('SELECT * FROM sessions WHERE last_ts >= ? AND first_ts < ?').all(...range) as Row[]) {
      sessions.set(str(r.session_id), {
        project: str(r.project),
        automated: num(r.automated) === 1,
        firstTs: num(r.first_ts),
        lastTs: num(r.last_ts),
      });
    }
    return { prompts, turns, prLinks, sessions };
  }

  loadPrs(sinceMs: number, untilMs: number): PullRequest[] {
    return (this.db.prepare('SELECT * FROM prs WHERE merged_at >= ? AND merged_at < ?').all(sinceMs, untilMs) as Row[]).map((r) => ({
      url: str(r.url),
      host: str(r.host) === 'ado' ? 'ado' : 'github',
      repo: str(r.repo),
      number: num(r.number),
      title: str(r.title),
      branch: r.branch == null ? null : str(r.branch),
      createdAt: num(r.created_at),
      mergedAt: num(r.merged_at),
      additions: numOrNull(r.additions),
      deletions: numOrNull(r.deletions),
      changedFiles: numOrNull(r.changed_files),
      commits: numOrNull(r.commits),
    }));
  }

  loadCommits(sinceMs: number, untilMs: number): Commit[] {
    return (this.db.prepare('SELECT * FROM commits WHERE ts >= ? AND ts < ?').all(sinceMs, untilMs) as Row[]).map((r) => ({
      hash: str(r.hash),
      repo: str(r.repo),
      ts: num(r.ts),
      subject: str(r.subject),
      aiAssisted: num(r.ai_assisted) === 1,
    }));
  }

  promptTimestamps(sinceMs: number, untilMs: number): number[] {
    return (this.db.prepare('SELECT ts FROM prompts WHERE ts >= ? AND ts < ?').all(sinceMs, untilMs) as Row[]).map((r) => num(r.ts));
  }

  /** Earliest event in the store, to show how far history goes back. */
  firstEventTs(): number | null {
    const row = this.db
      .prepare('SELECT MIN(ts) AS ts FROM (SELECT MIN(ts) AS ts FROM prompts UNION ALL SELECT MIN(merged_at) FROM prs UNION ALL SELECT MIN(ts) FROM commits)')
      .get() as Row | undefined;
    return row?.ts == null ? null : num(row.ts);
  }
}
