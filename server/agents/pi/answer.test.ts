import assert from 'node:assert/strict';
import test from 'node:test';
import { piAnswer, piChoiceSupported } from './answer.js';
import { piTerminalPrompt, piTrustPrompt } from './prompt.js';
import type { AgentPrompt, AnswerExecutionState, AnswerStep } from '../types.js';

const trustScreen = [
  'Trust project folder?',
  '/workspace',
  '',
  '→ Trust',
  '  Trust parent folder',
  '  Do not trust',
].join('\n');

const readyScreen = 'π ready\nType your prompt to continue.';

function state(current: string, sent: AnswerStep[] = [], before = trustScreen): AnswerExecutionState {
  return { before, current, sent, attempt: 1 };
}

function trustPrompt(): AgentPrompt {
  const prompt = piTrustPrompt(trustScreen);
  assert.ok(prompt, 'the trust fixture must parse');
  return prompt;
}

test('Pi trust confirms the default row with exactly one Enter', () => {
  const prompt = trustPrompt();
  const execution = piAnswer(prompt, { option: 0 });
  assert.deepEqual(execution.next(state(trustScreen)), { kind: 'key', value: 'enter' }, 'the default row takes one Enter');
  assert.equal(execution.next(state('Trust project folder?\n→ Do not trust\n  Trust\n')), undefined,
    'a cursor moved off the default Trust row sends nothing');
  assert.equal(execution.next(state(trustScreen, [{ kind: 'key', value: 'enter' }])), undefined, 'the confirmation is never repeated');
  assert.equal(execution.expect.fingerprint?.length, 16, 'the expectation carries a stable fingerprint');
});

test('Pi trust accepts keys: [enter] and nothing else', () => {
  const prompt = trustPrompt();
  const enter = piAnswer(prompt, { keys: ['enter'] });
  assert.deepEqual(enter.next(state(trustScreen)), { kind: 'key', value: 'enter' }, 'the Enter key is accepted');
  assert.equal(piChoiceSupported(prompt, { keys: ['y'] }), false, 'y is not a trust confirmation');
  assert.equal(piChoiceSupported(prompt, { option: 1 }), false, 'a non-default row is rejected');
  assert.equal(piChoiceSupported(prompt, { option: 0, question: 0 }), true, 'option 0 is accepted');
  assert.equal(piAnswer(prompt, { option: 1 }).next(state(trustScreen)), undefined, 'a non-default option sends nothing');
  assert.equal(piChoiceSupported(prompt, { text: 'yes' }), false, 'typed text cannot answer trust');
  assert.equal(piChoiceSupported(prompt, { toggle: 0 }), false, 'trust has no checkboxes');
});

test('Pi trust cancel keeps the existing Escape behavior', () => {
  const prompt = trustPrompt();
  const execution = piAnswer(prompt, { cancel: true });
  assert.deepEqual(execution.next(state(trustScreen)), { kind: 'key', value: 'esc' }, 'cancel sends Escape');
  assert.equal(execution.next(state(readyScreen, [{ kind: 'key', value: 'esc' }])), undefined, 'cancel never repeats');
});

test('Pi approval moves the cursor one row at a time', () => {
  const screen = 'Allow this command?\n❯ 1. Yes\n  2. No';
  const prompt = piTerminalPrompt(screen);
  assert.ok(prompt, 'the approval fixture must parse');
  const execution = piAnswer(prompt, { option: 1 });
  const first = execution.next(state(screen, [], screen));
  assert.deepEqual(first, { kind: 'key', value: 'down' }, 'the plan moves one row at a time');
  const moved = 'Allow this command?\n  1. Yes\n❯ 2. No';
  const second = execution.next(state(moved, [first!], screen));
  assert.deepEqual(second, { kind: 'key', value: 'enter' }, 'Enter confirms only on the target row');
  assert.equal(execution.next(state(moved, [first!, second!], screen)), undefined, 'the confirmation is not repeated');
});

test('Pi verify distinguishes applied, pending and a replaced prompt', () => {
  const prompt = trustPrompt();
  const execution = piAnswer(prompt, { option: 0 });
  assert.equal(execution.verify(trustScreen, readyScreen), 'applied', 'a trust gate that left is applied');
  assert.equal(execution.verify(trustScreen, trustScreen.replace('→ Trust', '→ Trust ')), 'pending',
    'the same asking with a redraw is still pending');
  const approval = 'Allow this command?\n❯ 1. Yes\n  2. No';
  assert.equal(execution.verify(trustScreen, approval), 'stale', 'a different prompt replaces the asking');
  assert.equal(execution.verify(trustScreen, ''), 'pending', 'an empty after-frame is not proof that the prompt left');
  assert.equal(execution.verify('', ''), 'pending', 'an unfingerprintable screen stays pending');
});

test('Pi malformed input never produces a key or an exception', () => {
  assert.equal(piAnswer(null as unknown as AgentPrompt, { option: 0 }).next(state(trustScreen)), undefined,
    'a null prompt sends nothing');
  const prompt = trustPrompt();
  assert.equal(piAnswer(prompt, { option: 0 }).next(undefined as unknown as AnswerExecutionState), undefined,
    'a null state sends nothing');
  assert.equal(piAnswer(prompt, {} as never).next(state(trustScreen)), undefined, 'an empty choice sends nothing');
});
