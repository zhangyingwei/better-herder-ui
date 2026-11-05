import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PROMPT_HISTORY, addPromptHistory, parsePromptHistory, promptHistoryKey } from '../src/prompt-history.js';

test('new prompts go first and the repeated previous prompt is not duplicated', () => {
  let entries: string[] = [];
  entries = addPromptHistory(entries, '第一条');
  entries = addPromptHistory(entries, '第二条');
  entries = addPromptHistory(entries, '第二条');
  assert.deepEqual(entries, ['第二条', '第一条']);
});

test('blank prompts never enter history', () => {
  assert.deepEqual(addPromptHistory(['a'], '   '), ['a']);
  assert.deepEqual(addPromptHistory([], ''), []);
});

test('history keeps only the newest prompts', () => {
  let entries: string[] = [];
  for (let index = 0; index < MAX_PROMPT_HISTORY + 10; index++) entries = addPromptHistory(entries, `prompt-${index}`);
  assert.equal(entries.length, MAX_PROMPT_HISTORY);
  assert.equal(entries[0], `prompt-${MAX_PROMPT_HISTORY + 9}`);
  assert.equal(entries.at(-1), 'prompt-10');
});

test('malformed stored history is ignored', () => {
  assert.deepEqual(parsePromptHistory(null), []);
  assert.deepEqual(parsePromptHistory('not json'), []);
  assert.deepEqual(parsePromptHistory('{"a":1}'), []);
  assert.deepEqual(parsePromptHistory('["a", 2, "", "b"]'), ['a', 'b']);
});

test('history keys are scoped to one Agent', () => {
  assert.equal(promptHistoryKey('agent-a'), 'better-herdr-prompt-history:agent-a');
  assert.notEqual(promptHistoryKey('agent-a'), promptHistoryKey('agent-b'));
});
