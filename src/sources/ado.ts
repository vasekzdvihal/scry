import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PullRequest } from './pr.ts';

const run = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Azure DevOps (cloud or Server) pull requests.
 *
 * Credentials, first match wins:
 * 1. AZURE_DEVOPS_BASE_URL + AZURE_DEVOPS_PAT environment variables.
 * 2. The config of @vasekzdvihal/azure-devops-mcp: the URL from
 *    ~/.config/azure-devops-mcp/config.json and the PAT from the macOS keychain.
 * The PAT needs the Code (Read) scope only.
 */
export interface AdoConfig {
  /** Collection or organization URL, e.g. https://dev.azure.com/org or https://host/tfs/DefaultCollection. */
  baseUrl: string;
  pat: string;
}

/** API version 5.0 works on Azure DevOps Server 2019 and later, and on the cloud service. */
const API_VERSION = '5.0';
const PAGE = 200;
const KEYCHAIN_SERVICE = 'azure-devops-mcp';

export function mcpConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'azure-devops-mcp', 'config.json');
}

/** Returns null when Azure DevOps is not set up on this machine. */
export async function loadAdoConfig(env: NodeJS.ProcessEnv = process.env): Promise<AdoConfig | null> {
  if (env.AZURE_DEVOPS_BASE_URL && env.AZURE_DEVOPS_PAT) {
    return { baseUrl: env.AZURE_DEVOPS_BASE_URL.replace(/\/+$/, ''), pat: env.AZURE_DEVOPS_PAT };
  }
  let baseUrl: string;
  try {
    baseUrl = String((JSON.parse(await readFile(mcpConfigFile(env), 'utf8')) as { baseUrl: unknown }).baseUrl).replace(/\/+$/, '');
  } catch {
    return null;
  }
  if (process.platform !== 'darwin') {
    throw new Error('Found the Azure DevOps MCP config, but reading its PAT works on macOS only. Set AZURE_DEVOPS_BASE_URL and AZURE_DEVOPS_PAT.');
  }
  const account = new URL(baseUrl).host;
  try {
    const { stdout } = await run('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w']);
    return { baseUrl, pat: stdout.trim() };
  } catch {
    throw new Error(`No PAT in the macOS keychain for ${KEYCHAIN_SERVICE} / ${account}. Run: npx -y @vasekzdvihal/azure-devops-mcp setup`);
  }
}

type Fetch = typeof fetch;

async function api<T>(cfg: AdoConfig, pathAndQuery: string, fetchImpl: Fetch): Promise<T> {
  const url = `${cfg.baseUrl}${pathAndQuery}`;
  const auth = `Basic ${Buffer.from(`:${cfg.pat}`).toString('base64')}`;
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(url, { headers: { Authorization: auth, Accept: 'application/json' }, redirect: 'manual' });
    } catch (err) {
      if (attempt >= 3) throw new Error(`Azure DevOps request failed after ${attempt} tries: ${(err as Error).message}`);
      await sleep(2000 * attempt);
      continue;
    }
    // An expired PAT gets a 203 or 302 to the sign-in page instead of a 401.
    if (res.status === 401 || res.status === 203 || (res.status >= 300 && res.status < 400)) {
      throw new Error(`Azure DevOps did not accept the PAT (HTTP ${res.status}). It may have expired.`);
    }
    if (res.ok) return (await res.json()) as T;
    const body = (await res.text()).slice(0, 200);
    if (res.status < 500 || attempt >= 3) throw new Error(`Azure DevOps HTTP ${res.status} for ${pathAndQuery}: ${body}`);
    await sleep(2000 * attempt);
  }
}

interface AdoPr {
  pullRequestId: number;
  title: string;
  sourceRefName: string;
  creationDate: string;
  closedDate?: string;
  repository: { name: string; project: { name: string } };
}

/** Your completed (merged) PRs closed at or after `sinceMs`, across all projects. */
export async function fetchCompletedPrs(cfg: AdoConfig, sinceMs: number, fetchImpl: Fetch = fetch): Promise<PullRequest[]> {
  const me = (await api<{ authenticatedUser: { id: string } }>(cfg, '/_apis/connectionData', fetchImpl)).authenticatedUser.id;
  const projects = (await api<{ value: Array<{ name: string }> }>(cfg, `/_apis/projects?$top=1000&api-version=${API_VERSION}`, fetchImpl)).value;
  const prs: PullRequest[] = [];
  for (const project of projects) {
    const p = encodeURIComponent(project.name);
    // The API has no date filter in 5.0, so read every page. A person has a few thousand PRs at most.
    for (let skip = 0; ; skip += PAGE) {
      const query =
        `searchCriteria.creatorId=${me}&searchCriteria.status=completed&$top=${PAGE}&$skip=${skip}&api-version=${API_VERSION}`;
      const page = (await api<{ value: AdoPr[] }>(cfg, `/${p}/_apis/git/pullrequests?${query}`, fetchImpl)).value;
      for (const pr of page) {
        if (!pr.closedDate) continue;
        const mergedAt = Date.parse(pr.closedDate);
        if (mergedAt < sinceMs) continue;
        const repo = pr.repository.name;
        prs.push({
          host: 'ado',
          repo: `${pr.repository.project.name}/${repo}`,
          number: pr.pullRequestId,
          title: pr.title,
          url: `${cfg.baseUrl}/${encodeURIComponent(pr.repository.project.name)}/_git/${encodeURIComponent(repo)}/pullrequest/${pr.pullRequestId}`,
          branch: pr.sourceRefName.replace(/^refs\/heads\//, ''),
          createdAt: Date.parse(pr.creationDate),
          mergedAt,
          additions: null,
          deletions: null,
          changedFiles: null,
          commits: null,
        });
      }
      if (page.length < PAGE) break;
    }
  }
  return prs;
}
