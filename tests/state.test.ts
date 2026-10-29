import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent } from '../src/state.js';
import type { Snapshot } from '../shared/types.js';
test('replayed event is idempotent and independent messages retain ownership', () => {
  const state = { seq: 0, messages: [] } as unknown as Snapshot;
  const record = { id: 'm1', panelId: 'p1', agentId: 'a1', role: 'assistant' as const, blocks: [{ type: 'text' as const, text: 'Hi' }], createdAt: '' };
  const e = { seq: 1, type: 'upsert' as const, entity: 'messages' as const, record };
  const next = applyEvent(state, e);
  assert.equal(applyEvent(next, e), next);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].agentId, 'a1');
});

test('history pages arriving after the live tail are inserted chronologically', () => {
  const message = (id: string, createdAt: string) => ({ id, panelId: 'p1', agentId: 'a1', role: 'user' as const, blocks: [{ type: 'text' as const, text: id }], createdAt });
  const state = { seq: 1, messages: [message('newer', '2026-10-28T12:00:00.000Z')] } as unknown as Snapshot;
  const event = { seq: 2, type: 'upsert' as const, entity: 'messages' as const, record: message('older', '2026-10-28T11:00:00.000Z') };
  const next = applyEvent(state, event);
  assert.deepEqual(next.messages.map(item => item.id), ['older', 'newer']);
  assert.deepEqual(applyEvent(next, { ...event, seq: 3, record: message('newest', '2026-10-28T13:00:00.000Z') }).messages.map(item => item.id), ['older', 'newer', 'newest']);
});
