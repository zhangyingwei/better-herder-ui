import test from 'node:test';
import assert from 'node:assert/strict';
import { readOfflineSends, saveOfflineSends, type OfflineSend } from '../src/offline-queue.js';

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

test('a queued send survives a reload with its draft and request id', () => {
  const store = storage();
  const entries = new Map<string, OfflineSend>([
    ['agent-1', { draft: { text: '还没发出去', contexts: ['a.md'] }, requestId: 'request-1' }],
  ]);
  saveOfflineSends(entries, store);
  const restored = readOfflineSends(store);
  assert.deepEqual([...restored.entries()], [[
    'agent-1',
    { draft: { text: '还没发出去', contexts: ['a.md'] }, requestId: 'request-1' },
  ]]);
});

test('a member retry keeps the run, member and native session it was approved for', () => {
  const store = storage();
  const entries = new Map<string, OfflineSend>([
    ['member-pane', { draft: { text: '继续', contexts: [] }, requestId: 'request-2', claim: { expectedSession: 'session-2', runId: 'r-2', memberKey: 'coder' } }],
  ]);
  saveOfflineSends(entries, store);
  const restored = readOfflineSends(store);
  assert.deepEqual(restored.get('member-pane')?.claim, { expectedSession: 'session-2', runId: 'r-2', memberKey: 'coder' });
});

test('a malformed claim falls back to the unguarded entry', () => {
  const store = storage({ 'better-herdr-offline-sends': JSON.stringify([['agent', { draft: { text: 'x', contexts: [] }, requestId: 'x', claim: { expectedSession: 7 } }]]) });
  assert.equal(readOfflineSends(store).get('agent')?.claim, undefined);
});

test('malformed persistence is ignored instead of breaking boot', () => {
  assert.equal(readOfflineSends(storage({ 'better-herdr-offline-sends': '{not json' })).size, 0);
  assert.equal(readOfflineSends(storage({ 'better-herdr-offline-sends': JSON.stringify([['agent', { draft: { text: 1, contexts: [] }, requestId: 'x' }]]) })).size, 0);
  assert.equal(readOfflineSends(storage({ 'better-herdr-offline-sends': JSON.stringify([['agent', { draft: { text: 'x', contexts: [1] }, requestId: 'x' }]]) })).size, 0);
  assert.equal(readOfflineSends(storage({ 'better-herdr-offline-sends': JSON.stringify([['agent', { draft: { text: 'x', contexts: [] } }]]) })).size, 0);
});

test('an empty queue clears storage', () => {
  const store = storage({ 'better-herdr-offline-sends': '[]' });
  saveOfflineSends(new Map(), store);
  assert.equal(store.data.has('better-herdr-offline-sends'), false);
});
