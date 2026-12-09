import assert from 'node:assert/strict';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { niceScale, renderDashboard } from '../src/dashboard.ts';
import { buildReport } from '../src/metrics.ts';
import { TranscriptCollector, readNewLines } from '../src/sources/claude.ts';
import { dateWindows } from '../src/sources/github.ts';
import { Store } from '../src/store.ts';
import { syncClaude } from '../src/sync.ts';

const at = (iso: string): number => new Date(iso).getTime();
const line = (o: object): string => `${JSON.stringify(o)}\n`;
const usage = (output: number) => ({ input_tokens: 10, output_tokens: output, cache_read_input_tokens: 100 });

function collect(lines: object[]) {
  const c = new TranscriptCollector();
  for (const l of lines) c.addLine(JSON.stringify(l));
  return c.result();
}

describe('store', () => {
  it('is idempotent and keeps the largest output of a repeated message', () => {
    const store = new Store(':memory:');
    const base = { sessionId: 's1', cwd: '/x/app', timestamp: '2026-12-08T10:00:00Z' };
    const data = collect([
      { ...base, type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { content: 'hi' } },
      { ...base, type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage: usage(50) } },
    ]);
    store.saveClaude(data);
    store.saveClaude(data);
    store.saveClaude(collect([{ ...base, type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage: usage(80) } }]));
    store.saveClaude(collect([{ ...base, type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage: usage(10) } }]));
    const loaded = store.loadClaude(0, Number.MAX_SAFE_INTEGER);
    assert.equal(loaded.prompts.length, 1);
    assert.equal(loaded.turns.length, 1);
    assert.equal(loaded.turns[0]?.usage.output, 80);
  });

  it('merges a session across syncs and fixes subagent turns without a project', () => {
    const store = new Store(':memory:');
    // The subagent record arrives first, without a cwd.
    store.saveClaude(collect([{ type: 'assistant', sessionId: 's1', isSidechain: true, agentId: 'a1', timestamp: '2026-12-08T12:00:00Z', message: { id: 'm2', model: 'claude-haiku-5-5', usage: usage(5) } }]));
    store.saveClaude(collect([
      { type: 'user', sessionId: 's1', cwd: '/x/app', uuid: 'u1', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00Z', message: { content: 'go' } },
    ]));
    store.saveClaude(collect([
      { type: 'user', sessionId: 's1', cwd: '/x/app', uuid: 'u2', origin: { kind: 'human' }, timestamp: '2026-12-08T11:00:00Z', message: { content: 'more' } },
    ]));
    const loaded = store.loadClaude(0, Number.MAX_SAFE_INTEGER);
    const s = loaded.sessions.get('s1');
    assert.equal(s?.firstTs, at('2026-12-08T10:00:00Z'));
    assert.equal(s?.lastTs, at('2026-12-08T11:00:00Z'));
    assert.equal(loaded.turns[0]?.project, 'app');
  });

  it('loads only the requested range', () => {
    const store = new Store(':memory:');
    store.saveCommits([
      { repo: 'r', hash: 'a', ts: at('2026-11-01T00:00:00Z'), subject: 'old', aiAssisted: false },
      { repo: 'r', hash: 'b', ts: at('2026-12-01T00:00:00Z'), subject: 'new', aiAssisted: true },
    ]);
    const commits = store.loadCommits(at('2026-11-15T00:00:00Z'), at('2026-12-31T00:00:00Z'));
    assert.deepEqual(commits.map((c) => [c.hash, c.aiAssisted]), [['b', true]]);
  });

  it('stores meta values', () => {
    const store = new Store(':memory:');
    store.setMeta('k', 'v1');
    store.setMeta('k', 'v2');
    assert.equal(store.getMeta('k'), 'v2');
    assert.equal(store.getMeta('schema_version'), '2');
  });
});

describe('incremental transcripts', () => {
  it('reads complete lines only and continues from the offset', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'scry-'));
    const file = path.join(dir, 'a.jsonl');
    await writeFile(file, 'one\ntwo\npart');
    const first = await readNewLines(file, 0);
    assert.deepEqual(first.lines, ['one', 'two']);
    await appendFile(file, 'ial\nthree\n');
    const second = await readNewLines(file, first.offset);
    assert.deepEqual(second.lines, ['partial', 'three']);
    await writeFile(file, 'new\n'); // Rewritten shorter: start again.
    assert.deepEqual((await readNewLines(file, second.offset)).lines, ['new']);
  });

  it('syncClaude skips unchanged files and picks up appended lines', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'scry-'));
    const file = path.join(dir, 'proj', 's1.jsonl');
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }));
    const prompt = (uuid: string, ts: string) =>
      line({ type: 'user', sessionId: 's1', cwd: '/x/app', uuid, origin: { kind: 'human' }, timestamp: ts, message: { content: 'x' } });
    await writeFile(file, prompt('u1', '2026-12-08T10:00:00Z'));
    const store = new Store(':memory:');
    assert.match(await syncClaude(store, dir), /^1 of 1 files changed, 1 new lines/);
    assert.match(await syncClaude(store, dir), /^0 of 1 files changed/);
    await appendFile(file, prompt('u2', '2026-12-08T10:05:00Z'));
    assert.match(await syncClaude(store, dir), /^1 of 1 files changed, 1 new lines/);
    assert.equal(store.loadClaude(0, Number.MAX_SAFE_INTEGER).prompts.length, 2);
  });
});

describe('github windows', () => {
  it('covers the range with non-overlapping windows', () => {
    assert.deepEqual(dateWindows('2026-01-01', '2026-03-05', 30), [
      ['2026-01-01', '2026-01-30'],
      ['2026-01-31', '2026-03-01'],
      ['2026-03-02', '2026-03-05'],
    ]);
    assert.deepEqual(dateWindows('2026-01-01', '2026-01-01', 30), [['2026-01-01', '2026-01-01']]);
  });
});

describe('metrics with a range', () => {
  it('does not count sessions that started before the range, and splits bot cost', () => {
    const data = collect([
      { type: 'user', sessionId: 'old', uuid: 'u0', origin: { kind: 'human' }, timestamp: '2026-11-01T10:00:00Z', message: { content: 'x' } },
      { type: 'user', sessionId: 'bot', entrypoint: 'sdk-py', uuid: 'u1', timestamp: '2026-12-08T10:00:00Z', message: { content: 'x' } },
      { type: 'assistant', sessionId: 'bot', entrypoint: 'sdk-py', timestamp: '2026-12-08T10:01:00Z', message: { id: 'b1', model: 'claude-opus-5-5', usage: { output_tokens: 1_000_000 } } },
      { type: 'assistant', sessionId: 'old', timestamp: '2026-12-08T11:00:00Z', message: { id: 'o1', model: 'claude-opus-5-5', usage: { output_tokens: 1_000_000 } } },
    ]);
    const report = buildReport({ sinceMs: at('2026-12-01T00:00:00Z'), claude: data });
    assert.equal(report.total.sessions, 0);
    assert.equal(report.total.autoSessions, 1);
    assert.equal(report.total.costUsd, 40);
    assert.equal(report.total.botCostUsd, 20);
  });
});

describe('dashboard', () => {
  it('picks round axis scales', () => {
    assert.deepEqual(niceScale(289), { max: 300, step: 100 });
    assert.deepEqual(niceScale(8.6), { max: 10, step: 2.5 });
    assert.deepEqual(niceScale(0), { max: 1, step: 0.25 });
  });

  it('escapes names from the data', () => {
    const data = collect([
      { type: 'user', sessionId: 's', cwd: '/x/<img src=x onerror=alert(1)>', uuid: 'u', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00Z', message: { content: 'x' } },
    ]);
    const inputs = { sinceMs: at('2026-12-07T00:00:00'), claude: data };
    const html = renderDashboard(buildReport(inputs), inputs, { sinceMs: inputs.sinceMs, untilMs: at('2026-12-08T12:00:00'), historyStart: null });
    assert.ok(!html.includes('<img src=x'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  });
});
