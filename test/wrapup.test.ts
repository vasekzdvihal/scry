import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { buildReport } from '../src/metrics.ts';
import { Store } from '../src/store.ts';
import { syncGit } from '../src/sync.ts';
import { DAY_MS, daysBefore, nextWeek } from '../src/time.ts';

const run = promisify(execFile);
const at = (iso: string): number => new Date(iso).getTime();

describe('calendar helpers', () => {
  it('steps weeks and days by calendar date, across a DST change', () => {
    assert.equal(nextWeek('2026-10-19'), '2026-10-26');
    assert.equal(nextWeek('2026-10-26'), '2026-11-02');
    assert.equal(nextWeek('2026-12-28'), '2027-01-04');
    const start = new Date(daysBefore(at('2026-11-02T00:30:00'), 14));
    assert.deepEqual([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours()], [2026, 9, 19, 0]);
  });
});

describe('weekly rows', () => {
  it('gives a quiet week a row of zeros, through the week of the range end', () => {
    const commit = (iso: string) => ({ repo: 'my-app', hash: iso, ts: at(iso), subject: 'x', aiAssisted: false });
    const report = buildReport({
      sinceMs: at('2026-11-02T00:00:00'),
      untilMs: at('2026-11-25T12:00:00'),
      commits: [commit('2026-11-03T10:00:00'), commit('2026-11-18T10:00:00')],
    });
    assert.deepEqual(report.weeks.map((w) => w.label), ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']);
    assert.deepEqual(report.weeks.map((w) => w.commits), [1, 0, 1, 0]);
  });
});

describe('git sync', () => {
  async function repoWith(commits: Array<{ email: string; daysAgo: number }>): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'scry-git-'));
    const repo = path.join(dir, 'my-app');
    await run('git', ['init', '-q', repo]);
    await run('git', ['-C', repo, 'config', 'user.email', 'me@example.com']);
    await run('git', ['-C', repo, 'config', 'user.name', 'Me']);
    for (const [i, c] of commits.entries()) {
      const date = new Date(Date.now() - c.daysAgo * DAY_MS).toISOString();
      const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      await run('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', `c${i}`, `--author=Someone <${c.email}>`], { env });
    }
    return dir;
  }

  it('reads the whole backfill window, also after an earlier sync, and matches the exact email', async () => {
    const root = await repoWith([
      { email: 'me@example.com', daysAgo: 30 },
      { email: 'me@example.com', daysAgo: 1 },
      { email: 'dime@example.com', daysAgo: 1 },
    ]);
    const store = new Store(':memory:');
    // A repo cloned after the last sync: its older commits must still arrive.
    store.setMeta('git_synced_at', new Date().toISOString());
    const opts = { claudeDir: '', roots: [root], skip: new Set<string>(), backfillDays: 365, log: () => {} };
    await syncGit(store, opts);
    const subjects = store.loadCommits(0, Date.now() + DAY_MS).map((c) => c.subject).sort();
    assert.deepEqual(subjects, ['c0', 'c1']); // c0 is 30 days old; c2 is by dime@, not me@.
    store.close();
  });
});
