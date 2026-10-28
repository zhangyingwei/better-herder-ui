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
