import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Runs `gh` with up to 3 tries: GitHub search sometimes fails with 502 or a timeout. */
async function gh(args: string[]): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await run('gh', args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr?.trim();
      if (attempt >= 3) throw new Error(`gh failed after ${attempt} tries: ${stderr || (err as Error).message}`);
      await sleep(2000 * attempt);
    }
  }
}

/** A merged pull request you authored, from GitHub search through the `gh` CLI. */
export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: number;
  mergedAt: number;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: number;
}

const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 50, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url createdAt mergedAt additions deletions changedFiles
        commits { totalCount }
        repository { nameWithOwner }
      }
    }
  }
}`;

interface SearchPage {
  data: {
    search: {
      issueCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: Array<{
        number: number;
        title: string;
        url: string;
        createdAt: string;
        mergedAt: string | null;
        additions: number;
        deletions: number;
        changedFiles: number;
        commits: { totalCount: number };
        repository: { nameWithOwner: string };
      }>;
    };
  };
}

/** GitHub search returns at most 1000 results per query. */
const SEARCH_LIMIT = 1000;

/** Your PRs merged between two dates (YYYY-MM-DD, both inclusive). */
export async function fetchMergedPrs(sinceYmd: string, untilYmd: string, warn: (msg: string) => void): Promise<PullRequest[]> {
  const q = `author:@me is:pr is:merged merged:${sinceYmd}..${untilYmd}`;
  const prs: PullRequest[] = [];
  let after: string | null = null;
  for (;;) {
    const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`];
    if (after) args.push('-f', `after=${after}`);
    const page = (JSON.parse(await gh(args)) as SearchPage).data.search;
    if (after === null && page.issueCount > SEARCH_LIMIT) {
      warn(`GitHub search found ${page.issueCount} PRs for ${sinceYmd}..${untilYmd} but returns only ${SEARCH_LIMIT}.`);
    }
    for (const n of page.nodes) {
      if (!n.mergedAt) continue;
      prs.push({
        repo: n.repository.nameWithOwner,
        number: n.number,
        title: n.title,
        url: n.url,
        createdAt: Date.parse(n.createdAt),
        mergedAt: Date.parse(n.mergedAt),
        additions: n.additions,
        deletions: n.deletions,
        changedFiles: n.changedFiles,
        commits: n.commits.totalCount,
      });
    }
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) break;
    after = page.pageInfo.endCursor;
  }
  return prs;
}

/** Date windows of at most `days` days that cover since..until (YYYY-MM-DD, inclusive). */
export function dateWindows(sinceYmd: string, untilYmd: string, days: number): Array<[string, string]> {
  const day = (ymd: string): Date => new Date(`${ymd}T00:00:00Z`);
  const fmt = (d: Date): string => d.toISOString().slice(0, 10);
  const windows: Array<[string, string]> = [];
  const end = day(untilYmd);
  for (let start = day(sinceYmd); start <= end; ) {
    const last = new Date(Math.min(end.getTime(), start.getTime() + (days - 1) * 86_400_000));
    windows.push([fmt(start), fmt(last)]);
    start = new Date(last.getTime() + 86_400_000);
  }
  return windows;
}

/** Like fetchMergedPrs, split into 30-day windows to stay under the search limit. */
export async function fetchMergedPrsChunked(
  sinceYmd: string,
  untilYmd: string,
  warn: (msg: string) => void,
): Promise<PullRequest[]> {
  const prs: PullRequest[] = [];
  for (const [a, b] of dateWindows(sinceYmd, untilYmd, 30)) prs.push(...(await fetchMergedPrs(a, b, warn)));
  return prs;
}
