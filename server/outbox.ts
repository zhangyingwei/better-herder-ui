import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { PendingMessage } from '../shared/types.js';

/**
 * Accepted messages and request-id receipts must survive a server restart. Without this file a
 * queued message is silently lost and the client's idempotent retry becomes a second send.
 * Only non-terminal messages are stored; a `sending` message has no delivery proof yet, so the
 * application turns it into `unconfirmed` on load instead of replaying it.
 */
export interface OutboxReceipt {
  requestId: string;
  hash: string;
  pendingId: string;
  expires: number;
  state: PendingMessage['state'];
}

export interface OutboxState {
  pending: PendingMessage[];
  receipts: OutboxReceipt[];
  /** Native session each admitted message was queued for, keyed by pending id. */
  identities?: Record<string, string>;
}

const STATES = new Set<PendingMessage['state']>(['queued', 'sending', 'sent', 'unconfirmed', 'error', 'typed_not_submitted']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validPending(value: unknown): value is PendingMessage {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' && value.id.length > 0
    && typeof value.agentId === 'string' && value.agentId.length > 0
    && typeof value.panelId === 'string' && value.panelId.length > 0
    && typeof value.text === 'string'
    && Array.isArray(value.contexts) && value.contexts.every(context => typeof context === 'string')
    && typeof value.state === 'string' && STATES.has(value.state as PendingMessage['state'])
    && typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
    && (value.error === undefined || typeof value.error === 'string')
    && (value.draft === undefined || typeof value.draft === 'string')
    && (value.blockedBy === undefined || typeof value.blockedBy === 'string');
}

function validReceipt(value: unknown): value is OutboxReceipt {
  if (!isRecord(value)) return false;
  return typeof value.requestId === 'string' && value.requestId.length > 0
    && typeof value.hash === 'string' && value.hash.length > 0
    && typeof value.pendingId === 'string' && value.pendingId.length > 0
    && typeof value.expires === 'number' && Number.isFinite(value.expires)
    && typeof value.state === 'string' && STATES.has(value.state as PendingMessage['state']);
}

function validIdentities(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const entries: [string, string][] = [];
  for (const [pendingId, session] of Object.entries(value)) {
    if (pendingId && typeof session === 'string' && session.length > 0 && session.length <= 4096) entries.push([pendingId, session]);
  }
  return Object.fromEntries(entries);
}

/** Invalid or truncated JSON is treated as an empty outbox; old messages must not block boot. */
export async function readOutbox(path: string): Promise<OutboxState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!isRecord(parsed)) return { pending: [], receipts: [] };
    const pending = Array.isArray(parsed.pending) ? parsed.pending.filter(validPending) : [];
    // Per-agent order is the delivery order; sorting the whole set by creation keeps interleaved
    // queues intact without needing the original map shape on disk.
    pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const receipts = Array.isArray(parsed.receipts) ? parsed.receipts.filter(validReceipt) : [];
    const identities = validIdentities(parsed.identities);
    return { pending, receipts, ...(Object.keys(identities).length ? { identities } : {}) };
  } catch {
    return { pending: [], receipts: [] };
  }
}

/** Write beside the target and rename, so a crash never leaves a half-written queue. */
export async function writeOutbox(path: string, state: OutboxState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}-${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, pending: state.pending, receipts: state.receipts, ...(state.identities && Object.keys(state.identities).length ? { identities: state.identities } : {}) }), { mode: 0o600 });
  await rename(temporary, path);
}
