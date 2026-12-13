import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isAbsolutePath, sameRealPath } from './native-path.js';
import { ompTranscriptRoot } from './transcripts.js';

/**
 * OMP writes one JSONL file per session under
 * `sessions/<project-key>/<filesystem-safe-timestamp>_<uuid>.jsonl`, next to a
 * `<timestamp>_<uuid>/` artifact directory that also holds `changes.jsonl` and,
 * for `task` subagents, sibling `*.jsonl` files. Herdr (0.9.3, without the OMP
 * integration) reports the pane but no session, so the workbench has to find the
 * conversation itself. This index is read-only: it never writes to Herdr and
 * never touches OMP's files.
 */
export interface OmpSessionHit {
  id: string;
  path: string;
  title: string;
  cwd: string;
  updatedAt: number;
}

export interface OmpSessionIndex {
  /** Every main session file this root holds, newest first. */
  list(): Promise<OmpSessionHit[]>;
  /** The session behind one pane, or undefined when the evidence is not unique. */
  findForPane(input: { cwd: string; title?: string; claimed?: ReadonlySet<string> }): Promise<OmpSessionHit | undefined>;
}

export interface OmpSessionIndexOptions {
  /** How long a full directory scan is reused; a live session appears within it. */
  scanTtlMs?: number;
  /** Upper bound on parsed session files, newest names first. */
  maxSessions?: number;
  /** A session older than this is historical, not the one a fresh pane is running. */
  recentMs?: number;
  /** Injectable clock, so age rules are testable without waiting. */
  now?: () => number;
}

/** A main session file: local start timestamp, then the session uuid. */
const MAIN_SESSION = /^\d{4}-\d{2}-\d{2}T.*_[0-9a-f-]{36}\.jsonl$/;
/** The title record fits in the first 256 bytes; 16 KiB also covers a long session header. */
const HEAD_BYTES = 16 * 1024;
const MAX_SESSIONS = 500;
const SCAN_TTL_MS = 3_000;
const RECENT_MS = 60_000;
/** `<project-key>/<session>.jsonl`; a deeper layout is not where main sessions live. */
const MAX_DEPTH = 3;
const HEAD_BATCH = 16;
/** A pathological root must not turn one refresh into an unbounded walk. */
const MAX_WALKED = 4_000;

const text = (value: unknown): string => typeof value === 'string' ? value : '';
/**
 * Pane titles and OMP titles differ in padding and whitespace runs, and Herdr keeps OMP's
 * own prompt marker: the pane reads `π > <title>` when idle and `π ⠙ <title>` while working,
 * while the session title record stores only `<title>`. Strip that marker before comparing.
 */
export function normalizeOmpTitle(value: string | undefined): string {
  return (value ?? '')
    .replace(/^\s*[πΠ]\s*(?:[⠀-⣿]|[>›❯»]|·|\*)?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The session root, in the order OMP itself resolves it: an explicit override, then
 * the CLI's own agent directory, then the default install. It delegates to the reader's own
 * resolver, so a session this index adopts is always inside the store the reader will open.
 */
export function ompSessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return ompTranscriptRoot(env);
}

interface Entry { path: string; mtimeMs: number; size: number }
interface Head { id: string; cwd: string; title: string }
interface Scanned { hits: OmpSessionHit[]; at: number }

const UUID_FROM_NAME = /_([0-9a-f-]{36})\.jsonl$/i;

/**
 * The first records of a session file: the `title` record OMP rewrites in place, then the
 * `session` header. A header naming a `parentSession` is a forked/subagent transcript, not a
 * conversation a pane is running, so it is skipped. A partially written tail line is ignored.
 */
async function readHead(path: string): Promise<Head | undefined> {
  let handle;
  try { handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return undefined; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0) return undefined;
    const buffer = Buffer.allocUnsafe(Math.min(info.size, HEAD_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const raw = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = raw.split('\n');
    // The last piece is only a record when the read stopped on a newline boundary.
    if (!raw.endsWith('\n')) lines.pop();
    let header: Record<string, unknown> | undefined;
    let title = '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let row: unknown;
      try { row = JSON.parse(trimmed); } catch { continue; }
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const record = row as Record<string, unknown>;
      if (record.type === 'session' && !header) { header = record; continue; }
      if (record.type === 'title' || record.type === 'session_title') {
        const value = normalizeOmpTitle(text(record.title) || text(record.value));
        if (value) title = value;
      }
    }
    if (!header) return undefined;
    const id = text(header.id) || (UUID_FROM_NAME.exec(path)?.[1] ?? '');
    const cwd = text(header.cwd);
    const parent = text(header.parentSession) || text(header.parentSessionId);
    if (!id || parent || !isAbsolutePath(cwd) || cwd.includes('\0')) return undefined;
    return { id, cwd: resolve(cwd), title: title || normalizeOmpTitle(text(header.title)) };
  } catch { return undefined; }
  finally { await handle.close(); }
}

export function createOmpSessionIndex(root?: string, options: OmpSessionIndexOptions = {}): OmpSessionIndex {
  const ttl = options.scanTtlMs ?? SCAN_TTL_MS;
  const maxSessions = options.maxSessions ?? MAX_SESSIONS;
  const recentMs = options.recentMs ?? RECENT_MS;
  const now = options.now ?? Date.now;
  const fixedRoot = root ? resolve(root) : '';
  const rootOf = () => fixedRoot || ompSessionsRoot();
  let scanned: Scanned | undefined;
  let scanning: Promise<Scanned> | undefined;
  /** A session header never changes for a path once it is complete, so the stamp keys the read. */
  const heads = new Map<string, { stamp: string; head: Head | undefined }>();

  async function collect(directory: string, depth: number, out: Entry[]): Promise<void> {
    let dirents;
    try { dirents = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const dirent of dirents) {
      if (out.length >= MAX_WALKED) return;
      if (dirent.name.startsWith('.')) continue;
      const path = join(directory, dirent.name);
      if (dirent.isDirectory()) {
        if (depth < MAX_DEPTH) await collect(path, depth + 1, out);
      } else if (dirent.isFile() && MAIN_SESSION.test(dirent.name)) {
        try {
          const info = await fs.lstat(path);
          if (info.isFile()) out.push({ path, mtimeMs: info.mtimeMs, size: info.size });
        } catch { /* A session that vanished between readdir and lstat is simply gone. */ }
      }
    }
  }

  async function head(entry: Entry): Promise<Head | undefined> {
    const stamp = `${Math.round(entry.mtimeMs)}:${entry.size}`;
    const cached = heads.get(entry.path);
    if (cached && cached.stamp === stamp) return cached.head;
    const value = await readHead(entry.path);
    heads.set(entry.path, { stamp, head: value });
    return value;
  }

  async function scan(force = false): Promise<Scanned> {
    if (!force && scanned && now() - scanned.at < ttl) return scanned;
    if (scanning) return scanning;
    scanning = (async () => {
      const entries: Entry[] = [];
      await collect(rootOf(), 0, entries);
      // The cap must drop old history, not the sessions a pane is running now.
      entries.sort((left, right) => right.mtimeMs - left.mtimeMs || left.path.localeCompare(right.path));
      const bounded = entries.slice(0, maxSessions);
      const hits: OmpSessionHit[] = [];
      for (let index = 0; index < bounded.length; index += HEAD_BATCH) {
        const batch = await Promise.all(bounded.slice(index, index + HEAD_BATCH).map(async entry => {
          const info = await head(entry);
          return info ? { id: info.id, path: entry.path, title: info.title, cwd: info.cwd, updatedAt: entry.mtimeMs } : undefined;
        }));
        for (const hit of batch) if (hit) hits.push(hit);
      }
      hits.sort((left, right) => right.updatedAt - left.updatedAt || left.path.localeCompare(right.path));
      const present = new Set(bounded.map(entry => entry.path));
      for (const key of heads.keys()) if (!present.has(key)) heads.delete(key);
      scanned = { hits, at: now() };
      return scanned;
    })().finally(() => { scanning = undefined; });
    return scanning;
  }

  return {
    async list() {
      // A directory or file that cannot be read is not an error for a pane refresh.
      try { return [...(await scan()).hits]; } catch { return []; }
    },

    async findForPane({ cwd, title, claimed = new Set<string>() }) {
      if (!cwd || !isAbsolutePath(cwd) || cwd.includes('\0')) return undefined;
      const known = new Set([...claimed].map(value => value.toLowerCase()));
      const target = resolve(cwd);
      let all: OmpSessionHit[];
      try { all = (await scan()).hits; } catch { return undefined; }
      const candidates = all.filter(hit => !known.has(hit.id.toLowerCase()) && !known.has(hit.path.toLowerCase()) && sameRealPath(hit.cwd, target));
      const wanted = normalizeOmpTitle(title);
      if (wanted) {
        // The pane title is the OMP session title; the newest one wins when a cwd reused it.
        const titled = candidates.filter(hit => normalizeOmpTitle(hit.title) === wanted);
        if (titled.length) return titled.reduce((best, hit) => hit.updatedAt > best.updatedAt ? hit : best);
      }
      // Without a title match, cwd alone only proves a link when a single session is live here.
      if (candidates.length !== 1) return undefined;
      const only = candidates[0];
      return only && now() - only.updatedAt <= recentMs ? only : undefined;
    },
  };
}

/** Production index: one per process, sharing its scan between refreshes. */
export const ompSessions: OmpSessionIndex = createOmpSessionIndex();
