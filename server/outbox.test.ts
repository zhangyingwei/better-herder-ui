import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOutbox, writeOutbox, type OutboxReceipt } from './outbox.js';
import type { PendingMessage } from '../shared/types.js';

const pending = (id: string, state: PendingMessage['state'], createdAt: string): PendingMessage => ({
  id, agentId: 'agent-1', panelId: 'panel-1', text: `message ${id}`, contexts: [], state, createdAt,
});
const receipt = (requestId: string, pendingId: string): OutboxReceipt => ({
  requestId, hash: 'hash', pendingId, expires: Date.UTC(2030, 0, 1), state: 'queued',
});

async function directory(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'bh-outbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('outbox round-trips non-terminal messages in delivery order', async t => {
  const root = await directory(t);
  const path = join(root, 'outbox.json');
  await writeOutbox(path, {
    pending: [pending('b', 'unconfirmed', '2026-01-01T00:00:02.000Z'), pending('a', 'queued', '2026-01-01T00:00:01.000Z')],
    receipts: [receipt('request-1', 'a')],
  });
  const restored = await readOutbox(path);
  assert.deepEqual(restored.pending.map(item => item.id), ['a', 'b']);
  assert.deepEqual(restored.receipts, [receipt('request-1', 'a')]);
});

test('a typed message and its draft survive the outbox round-trip', async t => {
  const root = await directory(t);
  const path = join(root, 'outbox.json');
  const typed: PendingMessage = {
    ...pending('typed', 'typed_not_submitted', '2026-01-01T00:00:03.000Z'),
    draft: '未发送的草稿', blockedBy: 'older-pending',
  };
  await writeOutbox(path, { pending: [typed], receipts: [{ ...receipt('request-typed', 'typed'), state: 'typed_not_submitted' }] });
  const restored = await readOutbox(path);
  assert.deepEqual(restored.pending, [typed]);
  assert.equal(restored.receipts[0].state, 'typed_not_submitted');
});

test('the native session each message was admitted for survives the outbox', async t => {
  const root = await directory(t);
  const path = join(root, 'outbox.json');
  await writeOutbox(path, {
    pending: [pending('a', 'queued', '2026-01-01T00:00:01.000Z')],
    receipts: [],
    identities: { a: 'session-a', ghost: 'session-ghost' },
  });
  const restored = await readOutbox(path);
  assert.deepEqual(restored.identities, { a: 'session-a', ghost: 'session-ghost' });
});

test('malformed outbox identities are dropped without losing the queue', async t => {
  const root = await directory(t);
  const path = join(root, 'outbox.json');
  await writeFile(path, JSON.stringify({
    version: 1,
    pending: [pending('a', 'queued', '2026-01-01T00:00:01.000Z')],
    receipts: [],
    identities: { a: 'session-a', empty: '', numeric: 7 },
  }));
  const restored = await readOutbox(path);
  assert.deepEqual(restored.pending.map(item => item.id), ['a']);
  assert.deepEqual(restored.identities, { a: 'session-a' });
});

test('a missing or malformed outbox is an empty outbox, not a boot failure', async t => {
  const root = await directory(t);
  assert.deepEqual(await readOutbox(join(root, 'missing.json')), { pending: [], receipts: [] });
  await writeFile(join(root, 'broken.json'), '{ not json');
  assert.deepEqual(await readOutbox(join(root, 'broken.json')), { pending: [], receipts: [] });
  await writeFile(join(root, 'wrong.json'), JSON.stringify({ pending: [{ id: 1 }], receipts: [{ requestId: 'x' }] }));
  assert.deepEqual(await readOutbox(join(root, 'wrong.json')), { pending: [], receipts: [] });
});

test('pending entries with unknown states or non-string contexts are discarded individually', async t => {
  const root = await directory(t);
  const path = join(root, 'outbox.json');
  await writeFile(path, JSON.stringify({
    version: 1,
    pending: [
      { ...pending('good', 'queued', '2026-01-01T00:00:01.000Z'), contexts: ['a.md'] },
      { ...pending('bad-state', 'queued', '2026-01-01T00:00:02.000Z'), state: 'unknown' },
      { ...pending('bad-context', 'queued', '2026-01-01T00:00:03.000Z'), contexts: [1] },
    ],
    receipts: [],
  }));
  const restored = await readOutbox(path);
  assert.deepEqual(restored.pending.map(item => item.id), ['good']);
});
