import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentPrompt } from './types.js';
import { answeredCounts, pendingPrompt, promptRecords } from './prompt-lifecycle.js';

const prompt = (id: string, questions = 1): AgentPrompt => ({
  id,
  kind: 'question',
  title: id,
  questions: Array.from({ length: questions }, (_, index) => ({ question: `${id} q${index}`, options: [{ label: 'A' }, { label: 'B' }] })),
  allowCancel: true,
  source: 'native',
  confidence: 'exact',
});

test('a visible newest prompt is pending', () => {
  const records = promptRecords([prompt('a')], { visible: () => true, now: 'T' });
  assert.equal(records[0].status, 'pending');
  assert.equal(records[0].evidence.terminalSeenAt, 'T');
  assert.equal(pendingPrompt(records)?.id, 'a');
});

test('an invisible newest prompt is history, never resurrected', () => {
  const records = promptRecords([prompt('a')], { visible: () => false, now: 'T' });
  assert.equal(records[0].status, 'expired');
  assert.equal(pendingPrompt(records), undefined);
});

test('a newer prompt supersedes an older one even when both ids are unresolved', () => {
  const records = promptRecords([prompt('a'), prompt('b')], { visible: () => true, now: 'T' });
  assert.deepEqual(records.map(record => record.status), ['expired', 'pending']);
  assert.equal(pendingPrompt(records)?.id, 'b');
});

test('a resolved or fully answered prompt is answered, not pending', () => {
  const [resolved] = promptRecords([prompt('a')], { resolved: new Set(['a']), visible: () => true });
  assert.equal(resolved.status, 'answered');
  const [answered] = promptRecords([prompt('b', 2)], { answered: new Map([['b', 2]]), visible: () => true });
  assert.equal(answered.status, 'answered');
  assert.equal(pendingPrompt([answered]), undefined);
});

test('partially answered multi-question prompts stay pending', () => {
  const [record] = promptRecords([prompt('a', 3)], { answered: new Map([['a', 2]]), visible: () => true });
  assert.equal(record.status, 'pending');
});

test('answeredCounts clamps markers to the question count at the caller', () => {
  const counts = answeredCounts([prompt('a', 2)], id => id === 'a' ? 2 : 0);
  assert.equal(counts.get('a'), 2);
});

test('a prompt with no questions is history, never an empty pending card', () => {
  const [record] = promptRecords([prompt('empty', 0)], { visible: () => true, now: 'T' });
  assert.equal(record.status, 'expired');
  assert.equal(pendingPrompt([record]), undefined);
});

test('malformed prompts never throw', () => {
  assert.deepEqual(promptRecords(null as unknown as AgentPrompt[]), []);
  assert.deepEqual(promptRecords([null as unknown as AgentPrompt]), []);
});
