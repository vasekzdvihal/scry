/** Where a pull request lives. Also the source name for `--skip`. */
export type PrHost = 'github' | 'ado';

/** A merged pull request you authored, from any host. */
export interface PullRequest {
  host: PrHost;
  /** `owner/name` on GitHub, `project/name` on Azure DevOps. */
  repo: string;
  number: number;
  title: string;
  url: string;
  /** Source branch, without `refs/heads/`. Null for rows stored before scry kept it. */
  branch: string | null;
  createdAt: number;
  mergedAt: number;
  /** Null when the host does not report it (Azure DevOps). */
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  commits: number | null;
}

const FIX_TITLE = /^(fix|hotfix|bugfix|revert)\b/i;
const FIX_BRANCH = /^(fix|hotfix|bugfix|revert)[/-]/i;

/** A fix or revert PR, by title or source branch. A cheap proxy for DORA rework rate. */
export function isFixPr(pr: Pick<PullRequest, 'title' | 'branch'>): boolean {
  return FIX_TITLE.test(pr.title) || (pr.branch !== null && FIX_BRANCH.test(pr.branch));
}

const LONG_LIVED_BRANCH = /^(main|master|develop|development|dev|staging|stage|test|production|prod)$|^release\//i;

/**
 * A promotion PR moves already merged work between long-lived branches
 * (for example develop → staging). Counting it would count the same work twice.
 */
export function isPromotionPr(pr: Pick<PullRequest, 'branch'>): boolean {
  return pr.branch !== null && LONG_LIVED_BRANCH.test(pr.branch);
}
