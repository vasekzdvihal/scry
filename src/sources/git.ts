import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** A commit you authored in a local repository. */
export interface Commit {
  repo: string;
  hash: string;
  ts: number;
  subject: string;
  /** True when a Co-authored-by trailer names an AI agent. */
  aiAssisted: boolean;
}

const AI_COAUTHOR = /\b(claude|anthropic|copilot|cursor|codex|openai|gemini|devin)\b/i;

export function isAiCoAuthor(trailers: string): boolean {
  return AI_COAUTHOR.test(trailers);
}

/** Main checkouts (a `.git` directory, not a worktree's `.git` file) below the roots. */
export async function findRepos(roots: readonly string[], maxDepth = 3): Promise<string[]> {
  const repos: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === '.git' && e.isDirectory())) {
      repos.push(dir);
      return; // Do not descend into a repo.
    }
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      if (e.name.endsWith('-worktrees')) continue; // Worktrees share the main repo's history.
      await walk(path.join(dir, e.name), depth + 1);
    }
  }
  for (const root of roots) {
    if ((await stat(root).catch(() => null))?.isDirectory()) await walk(root, 0);
  }
  return repos;
}

const FS = '\x1f';
const RS = '\x1e';

export function parseLog(repo: string, stdout: string): Commit[] {
  const commits: Commit[] = [];
  for (const raw of stdout.split(RS)) {
    const rec = raw.trim();
    if (!rec) continue;
    const [hash, date, subject, trailers] = rec.split(FS);
    if (!hash || !date) continue;
    commits.push({
      repo,
      hash,
      ts: Date.parse(date),
      subject: subject ?? '',
      aiAssisted: isAiCoAuthor(trailers ?? ''),
    });
  }
  return commits;
}

/** Your commits on all local branches. "You" = the repo's configured user.email. */
export async function commitsIn(repo: string, sinceIso: string, untilIso: string): Promise<Commit[]> {
  const email = (await run('git', ['-C', repo, 'config', 'user.email']).catch(() => ({ stdout: '' }))).stdout.trim();
  if (!email) return [];
  const format = ['%H', '%aI', '%s', '%(trailers:key=Co-authored-by,valueonly,separator=%x2C)'].join('%x1f') + '%x1e';
  const { stdout } = await run(
    'git',
    ['-C', repo, 'log', '--all', '--no-merges', '--fixed-strings', `--author=<${email}>`, `--since=${sinceIso}`, `--until=${untilIso}`, `--format=${format}`],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return parseLog(path.basename(repo), stdout);
}

export async function collectCommits(
  roots: readonly string[],
  sinceIso: string,
  untilIso: string,
): Promise<{ commits: Commit[]; repos: number }> {
  const repos = await findRepos(roots);
  const byHash = new Map<string, Commit>();
  for (const repo of repos) {
    for (const c of await commitsIn(repo, sinceIso, untilIso).catch(() => [])) byHash.set(c.hash, c);
  }
  return { commits: [...byHash.values()], repos: repos.length };
}
