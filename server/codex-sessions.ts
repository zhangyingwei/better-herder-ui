import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { samePath } from './native-path.js';

/**
 * Codex writes one rollout file per thread under sessions/YYYY/MM/DD. A subagent
 * is a sibling file whose session_meta names its parent, not a directory like
 * Claude's. The index is read-only and never guesses: a pane without a reported
 * session is matched only when its cwd has exactly one recently active thread.
 */
const ROLLOUT = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 256 * 1024;
const MAX_FILES = 5_000;
const SCAN_TTL_MS = 5_000;
/** A Codex thread that stopped writing this long ago is historical, not the pane's live one. */
const ACTIVE_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_CHILDREN = 20;
type Wire = Record<string, unknown>;
const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';

export interface CodexSessionRef { id: string; path: string; name?: string }
export interface CodexChildFile { path: string; id: string; name: string; size: number; stamp: string; startedAt: string }
export interface CodexSessionIndex {
  /** Every recently written top-level thread for a cwd; the caller decides whether one is unambiguous. */
  active(input: { cwd: string; exclude?: Iterable<string>; activeWithinMs?: number; now?: number }): Promise<CodexSessionRef[]>;
  /** The only recently written top-level thread for a cwd, or undefined when the answer is ambiguous. */
  match(input: { cwd: string; exclude?: Iterable<string>; activeWithinMs?: number; now?: number }): Promise<CodexSessionRef | undefined>;
  /** Rollout files whose session_meta names `parentId`; ordered by start time and bounded. */
  children(input: { parentId: string; parentPath?: string; cwd: string; limit?: number }): Promise<CodexChildFile[]>;
}
interface Meta { id: string; parentId: string; subagent: boolean; name: string; cwd: string; startedAt: string }
/** Directory listing facts only; the session_meta head is read lazily for the few candidates that matter. */
interface Entry { path: string; size: number; mtimeMs: number; started: string; meta?: Meta }

export interface CodexSessionIndexOptions { scanTtlMs?: number; maxFiles?: number; activeWindowMs?: number }

export function createCodexSessionIndex(
  root = join(homedir(), '.codex', 'sessions'),
  options: CodexSessionIndexOptions = {},
): CodexSessionIndex {
  const ttl = options.scanTtlMs ?? SCAN_TTL_MS;
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const activeWindowMs = options.activeWindowMs ?? ACTIVE_WINDOW_MS;
  let entries: Entry[] = [];
  let scannedAt = 0;
  let scanning: Promise<Entry[]> | undefined;
  /** session_meta never changes for a rollout path, so the head is read at most once per file. */
  const metas = new Map<string, Meta | undefined>();

  async function readMeta(path: string): Promise<Meta | undefined> {
    let handle;
    try { handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return undefined; }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size <= 0) return undefined;
      const buffer = Buffer.allocUnsafe(Math.min(info.size, HEAD_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const line = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0];
      const row: Wire = JSON.parse(line);
      if (row.type !== 'session_meta') return undefined;
      const payload = object(row.payload);
      const id = text(payload.id), cwd = text(payload.cwd), parentId = text(payload.parent_thread_id);
      if (!SESSION_ID.test(id) || !isAbsolute(cwd) || cwd.includes('\0')) return undefined;
      const subagent = payload.thread_source === 'subagent';
      if (subagent && !SESSION_ID.test(parentId)) return undefined;
      return {
        id, parentId, subagent, cwd: resolve(cwd),
        name: text(payload.agent_nickname).slice(0, 120),
        startedAt: text(payload.timestamp),
      };
    } catch { return undefined; }
    finally { await handle.close(); }
  }

  async function meta(entry: Entry): Promise<Meta | undefined> {
    if (entry.meta) return entry.meta;
    if (metas.has(entry.path)) { entry.meta = metas.get(entry.path); return entry.meta; }
    const value = await readMeta(entry.path);
    // A partially written head is retried next poll; only a complete session_meta is sticky.
    if (value) metas.set(entry.path, value);
    entry.meta = value;
    return value;
  }

  async function list(directory: string, depth: number, out: string[]): Promise<void> {
    let dirents;
    try { dirents = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    // Newest date directories first, so a cap drops ancient history instead of today's threads.
    dirents.sort((a, b) => b.name.localeCompare(a.name));
    for (const dirent of dirents) {
      if (out.length >= maxFiles) return;
      if (dirent.isDirectory()) {
        if (depth < 3 && !dirent.name.startsWith('.')) await list(join(directory, dirent.name), depth + 1, out);
      } else if (dirent.isFile() && ROLLOUT.test(dirent.name)) out.push(join(directory, dirent.name));
    }
  }

  async function scan(force = false): Promise<Entry[]> {
    if (!force && entries.length && Date.now() - scannedAt < ttl) return entries;
    if (scanning) return scanning;
    scanning = (async () => {
      const paths: string[] = [];
      await list(root, 0, paths);
      const found: Entry[] = [];
      for (let index = 0; index < paths.length; index += 32) {
        const batch = await Promise.all(paths.slice(index, index + 32).map(async path => {
          try {
            const info = await fs.lstat(path);
            if (!info.isFile()) return undefined;
            return { path, size: info.size, mtimeMs: info.mtimeMs, started: ROLLOUT.exec(basename(path))![1] } as Entry;
          } catch { return undefined; }
        }));
        for (const entry of batch) if (entry) found.push(entry);
      }
      // Keep the parsed heads of paths that survived; forget deleted sessions.
      const present = new Set(found.map(entry => entry.path));
      for (const key of metas.keys()) if (!present.has(key)) metas.delete(key);
      entries = found;
      scannedAt = Date.now();
      return entries;
    })().finally(() => { scanning = undefined; });
    return scanning;
  }

  return {
    async active({ cwd, exclude = [], activeWithinMs = activeWindowMs, now = Date.now() }) {
      const target = resolve(cwd);
      const known = new Set([...exclude].map(value => value.toLowerCase()));
      const recent = (await scan()).filter(entry => now - entry.mtimeMs <= activeWithinMs);
      const matches = new Map<string, CodexSessionRef>();
      for (const entry of recent) {
        const info = await meta(entry);
        if (!info || info.subagent || known.has(info.id.toLowerCase()) || !samePath(info.cwd, target)) continue;
        if (!matches.has(info.id)) matches.set(info.id, { id: info.id, path: entry.path, ...(info.name ? { name: info.name } : {}) });
      }
      return [...matches.values()];
    },

    async match(input) {
      const active = await this.active(input);
      // Two live threads in one cwd belong to different panes; picking either would show the wrong conversation.
      return active.length === 1 ? active[0] : undefined;
    },

    async children({ parentId, parentPath, cwd, limit = MAX_CHILDREN }) {
      const target = resolve(cwd);
      const parentStarted = parentPath ? ROLLOUT.exec(basename(parentPath))?.[1] ?? '' : '';
      const found = new Map<string, CodexChildFile>();
      for (const entry of await scan()) {
        // A child cannot start before the parent rollout file was created.
        if (parentStarted && entry.started < parentStarted) continue;
        const info = await meta(entry);
        if (!info || !info.subagent || info.parentId.toLowerCase() !== parentId.toLowerCase() || !samePath(info.cwd, target)) continue;
        let current;
        try { current = await fs.lstat(entry.path); } catch { continue; }
        if (!current.isFile()) continue;
        const file = { path: entry.path, id: info.id, name: info.name || '子代理', size: current.size,
          stamp: `${current.size}:${Math.round(current.mtimeMs)}`, startedAt: info.startedAt || entry.started };
        const previous = found.get(info.id);
        // A resumed thread can have more than one rollout file; keep the file that extends furthest.
        if (!previous || file.size >= previous.size) found.set(info.id, file);
      }
      return [...found.values()]
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
        .slice(0, limit);
    },
  };
}
