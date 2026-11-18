import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** A top-level Codex thread that can be a pane's conversation. */
export interface CodexThreadRef {
  id: string;
  path: string;
  firstUser?: string;
  createdAtMs?: number;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function defaultCodexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

export function codexThreadIdFromPath(path: string): string | null {
  return UUID.exec(path)?.[0]?.toLowerCase() ?? null;
}

/** Both spellings Codex may store for a directory: as reported, and its canonical path. */
function cwdSpellings(cwd: string): string[] {
  const values = new Set([cwd]);
  try { values.add(realpathSync(cwd)); } catch { /* A removed cwd keeps its reported spelling. */ }
  return [...values];
}

function insideStore(home: string, path: string): boolean {
  try {
    const root = `${realpathSync(join(home, 'sessions'))}${sep}`;
    const canonical = realpathSync(path);
    return canonical.startsWith(root) && canonical.endsWith('.jsonl') && statSync(canonical).isFile();
  } catch { return false; }
}

/**
 * Interactive Codex threads stored for this cwd, newest first.
 *
 * Codex's own `state_5.sqlite` is the source of truth for which rollouts exist; scanning
 * the sessions directory by mtime would miss resumed threads and old date directories.
 * Subagents, archived threads and `codex exec` runs are not a TUI's conversation.
 * An incomplete result (more than the limit) is returned as empty: a missing candidate
 * could be the one the pane is showing.
 */
export function codexThreadsForCwd(home: string, cwd: string, limit = 32): CodexThreadRef[] {
  let db: DatabaseSync | undefined;
  try {
    const database = join(home, 'state_5.sqlite');
    if (!existsSync(database)) return [];
    db = new DatabaseSync(database, { readOnly: true });
    const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('threads')").all() as { name?: unknown }[])
      .map(row => typeof row.name === 'string' ? row.name : ''));
    if (!columns.has('id') || !columns.has('cwd') || !columns.has('rollout_path')) return [];
    const filters = [
      columns.has('archived') ? 'archived = 0' : '',
      columns.has('agent_role') ? 'agent_role IS NULL' : '',
      columns.has('source') ? "source IN ('cli', 'vscode')" : '',
    ].filter(Boolean);
    const words = cwdSpellings(cwd);
    const first = columns.has('first_user_message') ? ', first_user_message AS firstUser' : '';
    const created = columns.has('created_at_ms') ? ', created_at_ms AS createdAtMs'
      : columns.has('created_at') ? ', created_at * 1000 AS createdAtMs' : '';
    const order = columns.has('updated_at') ? 'updated_at DESC' : 'rowid DESC';
    const rows = db.prepare(
      `SELECT id, rollout_path AS path${first}${created} FROM threads
       WHERE cwd IN (${words.map(() => '?').join(', ')})${filters.length ? ` AND ${filters.join(' AND ')}` : ''}
       ORDER BY ${order} LIMIT ${limit + 1}`,
    ).all(...words) as { id?: unknown; path?: unknown; firstUser?: unknown; createdAtMs?: unknown }[];
    if (rows.length > limit) return [];
    const threads: CodexThreadRef[] = [];
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id : '';
      const path = typeof row.path === 'string' ? row.path : '';
      if (!UUID.test(id) || !isAbsolute(path) || !insideStore(home, path)) continue;
      threads.push({
        id: id.toLowerCase(),
        path: realpathSync(path),
        ...(typeof row.firstUser === 'string' && row.firstUser ? { firstUser: row.firstUser } : {}),
        ...(typeof row.createdAtMs === 'number' && Number.isFinite(row.createdAtMs) ? { createdAtMs: row.createdAtMs } : {}),
      });
    }
    return threads;
  } catch {
    // A missing/locked/older store is not evidence; the caller falls back to Herdr's session.
    return [];
  } finally { db?.close(); }
}
