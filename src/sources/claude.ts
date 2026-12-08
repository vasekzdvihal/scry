import { open, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Usage, emptyUsage } from '../pricing.ts';

/**
 * Reads Claude Code session transcripts (~/.claude/projects/**\/*.jsonl).
 * Everything stays local. The format is internal to Claude Code and can change,
 * so the parser reads only a few fields and skips what it does not know.
 */

export interface Turn {
  /** API message id. Claude Code writes one record per content block, so one id can repeat. */
  id: string;
  ts: number;
  model: string;
  usage: Usage;
  fast: boolean;
  sessionId: string;
  /** sessionId, plus agentId for subagents: one stream of agent work. */
  streamKey: string;
  project: string;
  sidechain: boolean;
}

export interface Prompt {
  /** Transcript record uuid: makes re-reading a file idempotent. */
  uuid: string;
  ts: number;
  sessionId: string;
  project: string;
}

export interface PrLink {
  ts: number;
  url: string;
  repo: string;
}

export interface SessionInfo {
  project: string;
  /** Started by a script or bot through the Agent SDK, not by you in a terminal. */
  automated: boolean;
  firstTs: number;
  lastTs: number;
}

export interface ClaudeData {
  turns: Turn[];
  prompts: Prompt[];
  prLinks: PrLink[];
  sessions: Map<string, SessionInfo>;
}

/** Repo-ish project name from a working directory. Worktrees map to their repo. */
export function projectFromCwd(cwd: string | undefined, home = os.homedir()): string {
  if (!cwd) return 'unknown';
  const patterns: RegExp[] = [
    /^(.*?)-worktrees\//, // <repo>-worktrees/<branch> (Orca)
    /\/conductor\/workspaces\/([^/]+)\//, // Conductor
    /\/\.?superset\/worktrees\/([^/]+)\//, // Superset
    /^(.*?)\/\.claude\/worktrees\//, // Claude Code worktrees
  ];
  for (const re of patterns) {
    const m = (cwd + '/').match(re);
    if (m?.[1]) return path.basename(m[1]);
  }
  if (cwd === home) return '~';
  return path.basename(cwd);
}

// Records that matter. A cheap substring check skips JSON.parse for the rest.
const INTERESTING = ['"type":"assistant"', '"type":"user"', '"type":"pr-link"'];

interface RawRecord {
  type?: string;
  timestamp?: string;
  sessionId?: string;
  agentId?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  cwd?: string;
  entrypoint?: string;
  origin?: { kind?: string };
  prUrl?: string;
  prRepository?: string;
  uuid?: string;
  message?: {
    id?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
      speed?: string;
    };
  };
}

export class TranscriptCollector {
  private readonly turnsById = new Map<string, Turn>();
  private readonly prompts: Prompt[] = [];
  private readonly prLinks = new Map<string, PrLink>();
  private readonly sessions = new Map<string, SessionInfo>();
  // A subagent transcript has no cwd of its own in some versions: reuse the session's.
  private readonly projectBySession = new Map<string, string>();
  private readonly sinceMs: number;
  private readonly untilMs: number;
  /** Project of a session seen in an earlier sync, for subagent records without a cwd. */
  projectLookup?: (sessionId: string) => string | undefined;

  constructor(sinceMs = 0, untilMs = Number.POSITIVE_INFINITY) {
    this.sinceMs = sinceMs;
    this.untilMs = untilMs;
  }

  addLine(line: string): void {
    if (!INTERESTING.some((s) => line.includes(s))) return;
    let rec: RawRecord;
    try {
      rec = JSON.parse(line) as RawRecord;
    } catch {
      return;
    }
    this.addRecord(rec);
  }

  addRecord(rec: RawRecord): void {
    const ts = Date.parse(rec.timestamp ?? '');
    if (!Number.isFinite(ts) || ts < this.sinceMs || ts >= this.untilMs) return;
    const sessionId = rec.sessionId ?? 'unknown';

    if (rec.type === 'pr-link') {
      if (rec.prUrl) this.prLinks.set(rec.prUrl, { ts, url: rec.prUrl, repo: rec.prRepository ?? '' });
      return;
    }

    let project = this.projectBySession.get(sessionId) ?? this.projectLookup?.(sessionId);
    if (rec.cwd) {
      project = projectFromCwd(rec.cwd);
      if (!rec.isSidechain) this.projectBySession.set(sessionId, project);
    }
    project ??= 'unknown';

    if (!rec.isSidechain && (rec.type === 'user' || rec.type === 'assistant')) {
      const s = this.sessions.get(sessionId);
      if (s) {
        s.firstTs = Math.min(s.firstTs, ts);
        s.lastTs = Math.max(s.lastTs, ts);
      } else {
        this.sessions.set(sessionId, { project, automated: isAutomated(rec), firstTs: ts, lastTs: ts });
      }
    }

    if (rec.type === 'user') {
      if (!rec.isSidechain && !rec.isMeta && !isAutomated(rec) && isHumanPrompt(rec)) {
        this.prompts.push({ uuid: rec.uuid ?? `${sessionId}:${ts}`, ts, sessionId, project });
      }
      return;
    }

    if (rec.type === 'assistant') {
      const msg = rec.message;
      const model = msg?.model;
      if (!msg?.usage || !model || model === '<synthetic>') return;
      const u = msg.usage;
      const cacheWrite = u.cache_creation_input_tokens ?? 0;
      const cw1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
      const cw5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : cacheWrite;
      const usage: Usage = {
        ...emptyUsage(),
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheWrite5m: cw5m,
        cacheWrite1h: cw1h,
        cacheRead: u.cache_read_input_tokens ?? 0,
      };
      const id = msg.id ?? rec.uuid ?? `${sessionId}:${ts}`;
      const prev = this.turnsById.get(id);
      // Repeated records of one message carry the same usage; keep the largest output.
      if (prev && prev.usage.output >= usage.output) return;
      this.turnsById.set(id, {
        id,
        ts: prev?.ts ?? ts,
        model,
        usage,
        fast: u.speed === 'fast',
        sessionId,
        streamKey: rec.agentId ? `${sessionId}:${rec.agentId}` : sessionId,
        project,
        sidechain: Boolean(rec.isSidechain),
      });
    }
  }

  result(): ClaudeData {
    return {
      turns: [...this.turnsById.values()],
      prompts: this.prompts,
      prLinks: [...this.prLinks.values()],
      sessions: this.sessions,
    };
  }
}

/** Agent SDK entrypoints (sdk-py, sdk-ts, sdk-cli) mean a script or bot drives the session. */
function isAutomated(rec: RawRecord): boolean {
  return rec.entrypoint?.startsWith('sdk') ?? false;
}

function isHumanPrompt(rec: RawRecord): boolean {
  if (rec.origin?.kind) return rec.origin.kind === 'human';
  // Older transcripts have no origin: a typed prompt is plain string content.
  const content = rec.message?.content;
  return typeof content === 'string' && !content.startsWith('<');
}

/** All transcript files below `dir`, main sessions and subagents. */
export async function listTranscriptFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.filter((rel) => rel.endsWith('.jsonl')).map((rel) => path.join(dir, rel));
}

/**
 * Reads the complete lines of `file` from byte `offset`. A last line without a
 * newline is still being written: it is left for the next read.
 */
export async function readNewLines(file: string, offset: number): Promise<{ lines: string[]; offset: number; size: number }> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = size >= offset ? offset : 0; // A shorter file was rewritten: read it again.
    const buffer = Buffer.alloc(size - start);
    if (buffer.length > 0) await handle.read(buffer, 0, buffer.length, start);
    const end = buffer.lastIndexOf(0x0a);
    if (end < 0) return { lines: [], offset: start, size };
    const lines = buffer.toString('utf8', 0, end).split('\n');
    return { lines, offset: start + end + 1, size };
  } finally {
    await handle.close();
  }
}
