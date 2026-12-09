import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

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
  search(query: $q, type: ISSUE, first: 100, after: $after) {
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

export async function fetchMergedPrs(sinceYmd: string, warn: (msg: string) => void): Promise<PullRequest[]> {
  const q = `author:@me is:pr is:merged merged:>=${sinceYmd}`;
  const prs: PullRequest[] = [];
  let after: string | null = null;
  for (;;) {
    const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`];
    if (after) args.push('-f', `after=${after}`);
    const { stdout } = await run('gh', args, { maxBuffer: 64 * 1024 * 1024 });
    const page = (JSON.parse(stdout) as SearchPage).data.search;
    if (after === null && page.issueCount > SEARCH_LIMIT) {
      warn(`GitHub search found ${page.issueCount} PRs but returns only ${SEARCH_LIMIT}. Use a shorter range.`);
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
