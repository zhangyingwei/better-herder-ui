import type { DraftLike } from './offline-send.js';

const STORAGE_KEY = 'better-herdr-offline-sends';

export interface OfflineSend {
  draft: DraftLike;
  requestId: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The in-memory queue used to vanish on a reload, which is exactly when a phone user needs it.
 * Persist agent → draft + requestId so the retry after reopening uses the same idempotency key.
 */
export function readOfflineSends(storage: StorageLike | undefined = defaultStorage()): Map<string, OfflineSend> {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const entries = new Map<string, OfflineSend>();
    for (const row of parsed) {
      if (!Array.isArray(row) || row.length !== 2) continue;
      const [agentId, value] = row;
      if (typeof agentId !== 'string' || !agentId || !value || typeof value !== 'object') continue;
      const draft = (value as { draft?: unknown }).draft;
      const requestId = (value as { requestId?: unknown }).requestId;
      if (!draft || typeof draft !== 'object') continue;
      const text = (draft as { text?: unknown }).text;
      const contexts = (draft as { contexts?: unknown }).contexts;
      if (typeof text !== 'string' || !Array.isArray(contexts) || contexts.some(item => typeof item !== 'string')) continue;
      if (typeof requestId !== 'string' || !requestId) continue;
      entries.set(agentId, { draft: { text, contexts: contexts as string[] }, requestId });
    }
    return entries;
  } catch {
    return new Map();
  }
}

export function saveOfflineSends(entries: Map<string, OfflineSend>, storage: StorageLike | undefined = defaultStorage()): void {
  try {
    if (!entries.size) { storage?.removeItem(STORAGE_KEY); return; }
    storage?.setItem(STORAGE_KEY, JSON.stringify([...entries.entries()]));
  } catch { /* Quota or private mode: the in-memory queue still works for this page. */ }
}
