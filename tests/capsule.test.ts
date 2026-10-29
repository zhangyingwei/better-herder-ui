import assert from 'node:assert/strict';
import test from 'node:test';
import { capsuleIndex } from '../src/capsule';

const thread = ['user', 'assistant', 'user', 'assistant', 'user', 'assistant'].map(role => ({ role }));

test('the capsule points at the newest message of mine above the viewport', () => {
  assert.equal(capsuleIndex(thread, 5, false), 4, 'the message right above the first visible row');
  assert.equal(capsuleIndex(thread, 3, false), 2, 'an older visible row skips to the previous one of mine');
  assert.equal(capsuleIndex(thread, 1, false), 0, 'the first message of mine is still reachable');
});

test('a message of mine that is on screen hides the capsule', () => {
  assert.equal(capsuleIndex(thread, 5, true), null);
});

test('no capsule when nothing of mine sits above the viewport', () => {
  assert.equal(capsuleIndex(thread, 0, false), null);
  assert.equal(capsuleIndex([{ role: 'assistant' }, { role: 'assistant' }], 2, false), null);
  assert.equal(capsuleIndex([], 0, false), null);
});
