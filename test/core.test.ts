import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildReport } from '../src/metrics.ts';
import { costOf, emptyUsage, normalizeModel } from '../src/pricing.ts';
import { TranscriptCollector, projectFromCwd } from '../src/sources/claude.ts';
import { isAiCoAuthor, parseLog } from '../src/sources/git.ts';
import type { PullRequest } from '../src/sources/pr.ts';
import { MINUTE_MS, activeMsByKey, percentile, weekStart } from '../src/time.ts';

const at = (iso: string): number => new Date(iso).getTime();

describe('time', () => {
  it('weekStart returns the Monday of the week', () => {
    assert.equal(weekStart(at('2026-12-08T12:00:00')), '2026-12-07'); // Tuesday
    assert.equal(weekStart(at('2026-12-07T00:00:01')), '2026-12-07'); // Monday
    assert.equal(weekStart(at('2026-12-13T23:59:00')), '2026-12-07'); // Sunday
  });

  it('activeMsByKey adds short gaps and skips breaks', () => {
    const t0 = at('2026-12-08T10:00:00');
    const ts = [t0, t0 + 5 * MINUTE_MS, t0 + 10 * MINUTE_MS, t0 + 60 * MINUTE_MS, t0 + 61 * MINUTE_MS];
    const result = activeMsByKey(ts, 15 * MINUTE_MS, () => 'k');
    assert.equal(result.get('k'), 11 * MINUTE_MS);
  });

  it('activeMsByKey ignores input order and duplicates', () => {
    const t0 = at('2026-12-08T10:00:00');
    const result = activeMsByKey([t0 + 2 * MINUTE_MS, t0, t0], 15 * MINUTE_MS, () => 'k');
    assert.equal(result.get('k'), 2 * MINUTE_MS);
  });

  it('percentile interpolates and handles empty input', () => {
    assert.equal(percentile([], 0.5), null);
    assert.equal(percentile([3, 1, 2], 0.5), 2);
    assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  });
});

describe('pricing', () => {
  it('normalizes dated and suffixed model ids', () => {
    assert.equal(normalizeModel('claude-haiku-4-5-20251001'), 'claude-haiku-4-5');
    assert.equal(normalizeModel('claude-opus-5-5[1m]'), 'claude-opus-5-5');
  });

  it('prices every usage field', () => {
    const usage = { input: 1e6, output: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 };
    // Opus 5.5: 4 + 20 + 4*1.25 + 4*2 + 0.2
    assert.equal(costOf('claude-opus-5-5', usage), 4 + 20 + 5 + 8 + 0.2);
  });

  it('doubles fast mode and returns null for unknown models', () => {
    const usage = { ...emptyUsage(), output: 1e6 };
    assert.equal(costOf('claude-opus-5-5', usage, true), 40);
    assert.equal(costOf('some-other-model', usage), null);
  });

  it('uses the long-prompt Haiku 5.5 price above 100K prompt tokens', () => {
    assert.equal(costOf('claude-haiku-5-5', { ...emptyUsage(), input: 200_000 }), 0.1);
  });
});

describe('claude transcripts', () => {
  it('maps worktree folders to their repo', () => {
    const home = '/Users/me';
    assert.equal(projectFromCwd('/Users/me/source/GitHub/scry-worktrees/feat-x', home), 'scry');
    assert.equal(projectFromCwd('/Users/me/conductor/workspaces/my-app/branch-x/src', home), 'my-app');
    assert.equal(projectFromCwd('/Users/me/source/GitHub/scry', home), 'scry');
    assert.equal(projectFromCwd('/Users/me', home), '~');
    assert.equal(projectFromCwd(undefined, home), 'unknown');
  });

  const since = at('2026-12-01T00:00:00Z');
  const until = at('2026-12-31T00:00:00Z');
  const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000 };
  const line = (o: object): string => JSON.stringify(o);

  it('dedupes repeated assistant records and counts human prompts only', () => {
    const c = new TranscriptCollector(since, until);
    const base = { sessionId: 's1', cwd: '/x/scry', timestamp: '2026-12-08T10:00:00Z' };
    c.addLine(line({ ...base, type: 'user', origin: { kind: 'human' }, message: { content: 'hi' } }));
    c.addLine(line({ ...base, type: 'user', origin: { kind: 'task-notification' }, message: { content: 'x' } }));
    c.addLine(line({ ...base, type: 'user', message: { content: [{ type: 'tool_result' }] } }));
    c.addLine(line({ ...base, type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage } }));
    c.addLine(line({ ...base, type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage } }));
    c.addLine(line({ ...base, type: 'assistant', message: { id: 'm2', model: '<synthetic>', usage } }));
    c.addLine('not json');
    const data = c.result();
    assert.equal(data.prompts.length, 1);
    assert.equal(data.turns.length, 1);
    assert.equal(data.turns[0]?.project, 'scry');
    assert.equal(data.sessions.size, 1);
  });

  it('marks Agent SDK sessions as automated and skips their prompts', () => {
    const c = new TranscriptCollector(since, until);
    const rec = { type: 'user', entrypoint: 'sdk-py', sessionId: 'bot', timestamp: '2026-12-08T10:00:00Z', origin: { kind: 'human' }, message: { content: 'run' } };
    c.addLine(line(rec));
    const data = c.result();
    assert.equal(data.prompts.length, 0);
    assert.equal(data.sessions.get('bot')?.automated, true);
  });

  it('skips records outside the window and dedupes PR links', () => {
    const c = new TranscriptCollector(since, until);
    c.addLine(line({ type: 'user', sessionId: 's', timestamp: '2026-11-01T00:00:00Z', origin: { kind: 'human' } }));
    const pr = { type: 'pr-link', sessionId: 's', prUrl: 'https://github.com/a/b/pull/1', prRepository: 'a/b', timestamp: '2026-12-08T10:00:00Z' };
    c.addLine(line(pr));
    c.addLine(line(pr));
    const data = c.result();
    assert.equal(data.prompts.length, 0);
    assert.equal(data.prLinks.length, 1);
  });
});

describe('git', () => {
  it('detects AI co-authors', () => {
    assert.equal(isAiCoAuthor('Claude Opus 5.5 <noreply@anthropic.com>'), true);
    assert.equal(isAiCoAuthor('Jane Doe <jane@example.com>'), false);
    assert.equal(isAiCoAuthor(''), false);
  });

  it('parses the log format', () => {
    const out = 'abc\x1f2026-12-08T10:00:00+01:00\x1ffeat: x\x1fClaude <noreply@anthropic.com>\x1e\ndef\x1f2026-12-08T11:00:00+01:00\x1ffix: y\x1f\x1e\n';
    const commits = parseLog('repo', out);
    assert.deepEqual(commits.map((c) => [c.hash, c.aiAssisted]), [['abc', true], ['def', false]]);
  });
});

describe('metrics', () => {
  const pr = (title: string, createdAt: string, mergedAt: string): PullRequest => ({
    host: 'github', repo: 'me/r', number: 1, title, url: '', branch: null, createdAt: at(createdAt), mergedAt: at(mergedAt),
    additions: 10, deletions: 5, changedFiles: 1, commits: 1,
  });

  it('buckets PRs by merge week and computes lead time and fix share', () => {
    const report = buildReport({
      prs: [
        pr('feat: a', '2026-12-08T10:00:00', '2026-12-08T12:00:00'),
        pr('fix: b', '2026-12-08T10:00:00', '2026-12-08T14:00:00'),
        pr('feat: c', '2026-12-01T10:00:00', '2026-12-01T11:00:00'),
      ],
    });
    assert.deepEqual(report.weeks.map((w) => [w.label, w.mergedPrs]), [['2026-11-30', 1], ['2026-12-07', 2]]);
    assert.equal(report.total.mergedPrs, 3);
    assert.equal(report.total.leadTimeP50Hours, 2);
    assert.equal(report.total.fixPrShare, 1 / 3);
    assert.equal(report.total.linesChanged, 45);
  });

  it('reports null, not zero, for a source that did not run', () => {
    const report = buildReport({ prs: [] });
    assert.equal(report.total.mergedPrs, 0);
    assert.equal(report.total.prompts, null);
    assert.equal(report.total.commits, null);
  });
});
