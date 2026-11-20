import type { DraftLike } from './offline-send.js';

const STORAGE_KEY = 'better-herdr-offline-sends';

/** The member identity an offline send must still match when it is retried. */
export interface OfflineClaim {
  expectedSession: string;
  runId: string;
  memberKey: string;
}

export interface OfflineSend {
  draft: DraftLike;
  requestId: string;
  /** A member send is retried only into the run/member/session the person approved. */
  claim?: OfflineClaim;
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
      const rawClaim = (value as { claim?: unknown }).claim;
      let claim: OfflineClaim | undefined;
      if (rawClaim && typeof rawClaim === 'object' && !Array.isArray(rawClaim)) {
        const candidate = rawClaim as { expectedSession?: unknown; runId?: unknown; memberKey?: unknown };
        if (typeof candidate.expectedSession === 'string' && candidate.expectedSession
          && typeof candidate.runId === 'string' && candidate.runId
          && typeof candidate.memberKey === 'string' && candidate.memberKey) {
          claim = { expectedSession: candidate.expectedSession, runId: candidate.runId, memberKey: candidate.memberKey };
        }
      }
      entries.set(agentId, { draft: { text, contexts: contexts as string[] }, requestId, ...(claim ? { claim } : {}) });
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
