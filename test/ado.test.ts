import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildReport } from '../src/metrics.ts';
import { type AdoConfig, fetchCompletedPrs, loadAdoConfig } from '../src/sources/ado.ts';
import { type PullRequest, isFixPr, isPromotionPr } from '../src/sources/pr.ts';
import { Store } from '../src/store.ts';
import { syncAdo } from '../src/sync.ts';

const at = (iso: string): number => new Date(iso).getTime();
const CFG: AdoConfig = { baseUrl: 'https://ado.example/DefaultCollection', pat: 'secret' };

function pr(over: Partial<PullRequest>): PullRequest {
  return {
    host: 'ado', repo: 'Proj/app', number: 1, title: 'Merge feature/x to develop', url: `u${Math.random()}`,
    branch: 'feature/x', createdAt: at('2026-12-08T10:00:00'), mergedAt: at('2026-12-08T12:00:00'),
    additions: null, deletions: null, changedFiles: null, commits: null, ...over,
  };
}

describe('PR classification', () => {
  it('finds fix PRs by title or branch', () => {
    assert.ok(isFixPr({ host: 'github', title: 'fix: crash', branch: null }));
    assert.ok(isFixPr({ host: 'ado', title: 'Merge fix/date-picker to develop', branch: 'fix/date-picker' }));
    assert.ok(isFixPr({ host: 'ado', title: 'Merge revert-12-feat to develop', branch: 'revert-12-feat' }));
    assert.ok(isFixPr({ host: 'github', title: 'Small change', branch: 'hotfix/crash' }));
    assert.ok(!isFixPr({ host: 'ado', title: 'Merge hotfix-new-badge to staging', branch: 'hotfix-new-badge' }));
    assert.ok(!isFixPr({ host: 'ado', title: 'Merge feature/prefix to develop', branch: 'feature/prefix' }));
    assert.ok(!isFixPr({ host: 'github', title: 'feat: fixture loader', branch: 'fixtures' }));
  });

  it('marks PRs from long-lived branches as promotions', () => {
    const promotions = ['develop', 'staging', 'main', 'release/2026.12', 'merge-branch-vz', 'merge-vz-branch', 'task-ui-merge-branch-2', 'merge'];
    for (const branch of promotions) assert.ok(isPromotionPr({ branch }), branch);
    const work = ['feature/develop-ui', 'fix/main-menu', 'fix-merge-branches-dialog', 'merged-filters', 'task-emerge', null];
    for (const branch of work) assert.ok(!isPromotionPr({ branch }), String(branch));
  });
});

describe('PR metrics across hosts', () => {
  it('leaves out promotions, counts ADO PRs and keeps unknown lines null', () => {
    const report = buildReport({
      prs: [
        pr({ branch: 'fix/a' }),
        pr({ branch: 'feature/b' }),
        pr({ branch: 'develop', title: 'Merge develop to staging' }),
      ],
    });
    assert.equal(report.total.mergedPrs, 2);
    assert.equal(report.total.adoPrs, 2);
    assert.equal(report.total.fixPrShare, 0.5);
    assert.equal(report.total.linesChanged, null);
    assert.equal(report.promotionPrs, 1);
    assert.equal(report.repos[0]?.linesChanged, null);
  });

  it('sums lines from the hosts that report them', () => {
    const report = buildReport({
      prs: [pr({}), pr({ host: 'github', repo: 'me/r', additions: 10, deletions: 5, changedFiles: 1, commits: 1 })],
    });
    assert.equal(report.total.mergedPrs, 2);
    assert.equal(report.total.adoPrs, 1);
    assert.equal(report.total.linesChanged, 15);
  });
});

describe('store migration', () => {
  it('moves a v1 database to v2 and keeps its PRs', async () => {
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'scry-')), 'v1.db');
    const v1 = new DatabaseSync(file);
    v1.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta VALUES ('schema_version', '1'), ('github_synced_at', '2026-12-01T00:00:00Z');
      CREATE TABLE prs (
        url TEXT PRIMARY KEY, repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL,
        created_at INTEGER NOT NULL, merged_at INTEGER NOT NULL, additions INTEGER NOT NULL,
        deletions INTEGER NOT NULL, changed_files INTEGER NOT NULL, commits INTEGER NOT NULL);
      CREATE INDEX prs_merged_at ON prs (merged_at);
      INSERT INTO prs VALUES ('https://gh/1', 'me/r', 1, 'feat: a', 1, 2, 3, 4, 5, 6);`);
    v1.close();

    const store = new Store(file);
    assert.equal(store.getMeta('schema_version'), '2');
    assert.equal(store.getMeta('github_synced_at'), undefined);
    const [old] = store.loadPrs(0, 10);
    assert.deepEqual(
      old && [old.host, old.branch, old.additions, old.deletions, old.commits],
      ['github', null, 3, 4, 6],
    );
    store.savePrs([pr({ url: 'https://ado/1', mergedAt: 5 })]);
    assert.deepEqual(store.loadPrs(0, 10).map((p) => [p.host, p.additions]).sort(), [['ado', null], ['github', 3]]);
    store.close();
    new Store(file).close(); // Opening again does not migrate twice.
  });
});

describe('Azure DevOps source', () => {
  it('reads every project and page, filters by close date and builds web URLs', async () => {
    const calls: string[] = [];
    const page = (n: number, offset: number) =>
      Array.from({ length: n }, (_, i) => ({
        pullRequestId: offset + i,
        title: `PR ${offset + i}`,
        sourceRefName: 'refs/heads/feature/x',
        creationDate: '2026-12-01T10:00:00Z',
        closedDate: offset + i === 0 ? '2025-01-01T00:00:00Z' : '2026-12-02T10:00:00Z',
        repository: { name: 'my app', project: { name: 'Team A' } },
      }));
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      assert.equal((init?.headers as Record<string, string>).Authorization, `Basic ${Buffer.from(':secret').toString('base64')}`);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith('/_apis/connectionData')) return json({ authenticatedUser: { id: 'me-id' } });
      if (url.includes('/_apis/projects')) return json({ value: [{ name: 'Team A' }, { name: 'Empty' }] });
      if (url.includes('/Team%20A/_apis/git/pullrequests')) {
        assert.match(url, /searchCriteria\.creatorId=me-id&searchCriteria\.status=completed/);
        return json({ value: url.includes('$skip=0&') ? page(200, 0) : page(5, 200) });
      }
      if (url.includes('/Empty/_apis/git/pullrequests')) return json({ value: [] });
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;

    const prs = await fetchCompletedPrs(CFG, at('2026-01-01T00:00:00Z'), fake);
    assert.equal(prs.length, 204); // 205 PRs, one closed before the range.
    const first = prs[0];
    assert.equal(first?.repo, 'Team A/my app');
    assert.equal(first?.branch, 'feature/x');
    assert.equal(first?.url, 'https://ado.example/DefaultCollection/Team%20A/_git/my%20app/pullrequest/1');
    assert.equal(first?.additions, null);
    assert.equal(calls.filter((c) => c.includes('Team%20A')).length, 2);
  });

  it('explains a rejected PAT', async () => {
    for (const status of [401, 203]) {
      const fake = (async () => new Response('<html>sign in</html>', { status })) as typeof fetch;
      await assert.rejects(fetchCompletedPrs(CFG, 0, fake), /did not accept the PAT/);
    }
  });

  it('reads credentials from the environment, or reports that it is not set up', async () => {
    const empty = await mkdtemp(path.join(os.tmpdir(), 'scry-'));
    assert.deepEqual(
      await loadAdoConfig({ AZURE_DEVOPS_BASE_URL: 'https://ado.example/org/', AZURE_DEVOPS_PAT: 'p' }),
      { baseUrl: 'https://ado.example/org', pat: 'p' },
    );
    assert.equal(await loadAdoConfig({ XDG_CONFIG_HOME: empty }), null);
    await writeFile(path.join(empty, 'not-the-config.json'), '{}');
    assert.equal(await loadAdoConfig({ XDG_CONFIG_HOME: empty }), null);
  });

  it('syncAdo skips when not set up and remembers the last sync', async () => {
    const store = new Store(':memory:');
    const opts = { claudeDir: '', roots: [], skip: new Set<string>(), backfillDays: 30, log: () => {} };
    const off = { loadConfig: async () => null, fetchPrs: async () => assert.fail('must not fetch') };
    assert.match(await syncAdo(store, opts, Date.now(), off), /not set up/);

    let since = 0;
    const on = {
      loadConfig: async () => CFG,
      fetchPrs: async (_cfg: AdoConfig, s: number) => ((since = s), [pr({ url: 'https://ado/9' })]),
    };
    const now = at('2026-12-09T00:00:00Z');
    assert.match(await syncAdo(store, opts, now, on), /^1 merged PRs since 2026-11-09/);
    assert.equal(store.getMeta('ado_synced_at'), '2026-12-09T00:00:00.000Z');
    await syncAdo(store, opts, now, on);
    assert.equal(since, at('2026-12-06T00:00:00Z')); // Second sync: 3 days of overlap.
  });
});

describe('benchmarks', () => {
  it('scales per-day benchmarks by active days and keeps weekly ones flat', async () => {
    const { BENCHMARKS, weeklyValue } = await import('../src/benchmarks.ts');
    assert.equal(weeklyValue(BENCHMARKS.costAvg, { activeDays: 4 }), 52);
    assert.equal(weeklyValue(BENCHMARKS.costAvg, { activeDays: null }), null);
    assert.equal(weeklyValue(BENCHMARKS.prsDxMedian, { activeDays: 0 }), 1.94);
    for (const b of Object.values(BENCHMARKS)) assert.match(b.url, /^https:\/\//, b.id);
  });

  it('counts active days from your prompts', () => {
    const prompt = (uuid: string, ts: string) => ({ uuid, ts: at(ts), sessionId: 's', project: 'p' });
    const report = buildReport({
      claude: {
        prompts: [prompt('a', '2026-12-08T09:00:00'), prompt('b', '2026-12-08T18:00:00'), prompt('c', '2026-12-10T09:00:00')],
        turns: [], prLinks: [], sessions: new Map(),
      },
    });
    assert.equal(report.total.activeDays, 2);
  });

  it('shows a comparison table with ratios against the benchmarks', async () => {
    const { renderDashboard } = await import('../src/dashboard.ts');
    // Five weeks: the last is the partial current week and is left out.
    const weeks = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'];
    const prs = weeks.flatMap((w, i) =>
      Array.from({ length: 4 }, (_, j) => pr({ url: `u${i}-${j}`, mergedAt: at(`${w}T12:00:00`), createdAt: at(`${w}T10:00:00`) })),
    );
    const inputs = { sinceMs: at('2026-11-02T00:00:00'), prs };
    const html = renderDashboard(buildReport(inputs), inputs, { sinceMs: inputs.sinceMs, untilMs: at('2026-12-01T12:00:00'), historyStart: null });
    assert.match(html, /How you compare/);
    assert.match(html, /4\.0 \/ week<\/td><td class="num">1\.9 \/ week<\/td><td class="num">2\.1×/);
    assert.match(html, /class="ref"/);
  });
});
