import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentPrompt, AnswerExecutionState } from '../types.js';
import { codexAnswer, codexVerify } from './answer.js';
import { codexNativePrompts, codexTerminalPrompt } from './prompt.js';

const approvalScreen = [
  '  [ ! ] Action Required',
  '',
  '  Reason: Run the test suite to verify the adapter.',
  '',
  '  Command: npm test',
  '',
  '  › 1. Yes, proceed (y)',
  "    2. Yes, and don't ask again for this command (p)",
  '    3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel',
].join('\n');

const approval = codexTerminalPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
assert.ok(approval, 'fixture approval screen must parse');

const noKeyScreen = [
  'Action Required',
  'Reason: Rebuild the server bundle.',
  'Command: npm run build',
  '› 1. Yes, proceed',
  '  2. No',
  'Press enter to confirm or esc to cancel',
].join('\n');
const noKeyApproval = codexTerminalPrompt(noKeyScreen, { agentStatus: 'queued', inputReady: false });
assert.ok(noKeyApproval, 'number-only approval screen must parse');

const nativePrompt: AgentPrompt = codexNativePrompts([{
  type: 'response_item',
  payload: {
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'call_1',
    arguments: JSON.stringify({ questions: [{ title: '卡顿主要发生在哪种访问方式？', options: ['电脑本机浏览器', '手机通过局域网访问', '电脑和手机都卡', '远程网络访问'] }] }),
  },
}])[0];
assert.ok(nativePrompt, 'fixture native prompt must parse');

const nativeScreen = [
  '• Working (2m 01s • esc to interrupt)',
  'Question 1/1',
  '卡顿主要发生在哪种访问方式？',
  '› 1. 电脑本机浏览器',
  '  2. 手机通过局域网访问',
  '  3. 电脑和手机都卡',
  '  4. 远程网络访问',
].join('\n');

const state = (current: string, sent: AnswerExecutionState['sent'] = [], before = current): AnswerExecutionState => ({ before, sent, attempt: 0, current });

const multiPrompt: AgentPrompt = codexNativePrompts([{
  type: 'response_item',
  payload: {
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'call_multi',
    arguments: JSON.stringify({ questions: [
      { title: 'Pick a path', options: ['Fast', 'Safe'] },
      { title: 'Pick a color', options: ['Red', 'Blue'] },
    ] }),
  },
}])[0];
assert.ok(multiPrompt, 'fixture multi-question prompt must parse');

const firstQuestionScreen = 'Question 1/2\nPick a path\n› 1. Fast\n  2. Safe';
const secondQuestionScreen = 'Question 2/2\nPick a color\n› 1. Red\n  2. Blue';

test('approval option uses the advertised direct key', () => {
  const execution = codexAnswer(approval, { option: 0 });
  assert.deepEqual(execution.next(state(approvalScreen)), { kind: 'key', value: 'y' });
  const second = codexAnswer(approval, { option: 1 });
  assert.deepEqual(second.next(state(approvalScreen)), { kind: 'key', value: 'p' });
  assert.equal(execution.expect.kind, 'prompt-gone');
  assert.equal(execution.expect.fingerprint, approval.id);
  assert.equal(execution.timeoutMs > 0, true);
  assert.equal(execution.maxSteps >= 1, true);
});

test('approval cancel sends esc', () => {
  const execution = codexAnswer(approval, { cancel: true });
  assert.deepEqual(execution.next(state(approvalScreen)), { kind: 'key', value: 'esc' });
});

test('approval without shortcuts selects by number and then confirms with enter', () => {
  const execution = codexAnswer(noKeyApproval, { option: 0 });
  assert.equal(execution.maxSteps, 2);
  const first = execution.next(state(noKeyScreen));
  assert.deepEqual(first, { kind: 'key', value: '1' });
  const second = execution.next(state(noKeyScreen, [first!]));
  assert.deepEqual(second, { kind: 'key', value: 'enter' });
  assert.equal(execution.next(state(noKeyScreen, [first!, second!])), undefined, 'the plan ends after two steps');
});

test('explicit key sequences are sent one step at a time', () => {
  const execution = codexAnswer(approval, { keys: ['y'] });
  assert.deepEqual(execution.next(state(approvalScreen)), { kind: 'key', value: 'y' });
  assert.equal(execution.next(state(approvalScreen, [{ kind: 'key', value: 'y' }])), undefined);
});

test('native question option selects with a digit then submits', () => {
  const execution = codexAnswer(nativePrompt, { option: 1 });
  const first = execution.next(state(nativeScreen));
  assert.deepEqual(first, { kind: 'key', value: '2' });
  const second = execution.next(state(nativeScreen, [first!]));
  assert.deepEqual(second, { kind: 'key', value: 'enter' });
});

test('native question accepts free text and cancel', () => {
  const typed = codexAnswer(nativePrompt, { text: '电脑本机浏览器' });
  const first = typed.next(state(nativeScreen));
  assert.deepEqual(first, { kind: 'text', value: '电脑本机浏览器' });
  assert.deepEqual(typed.next(state(nativeScreen, [first!])), { kind: 'key', value: 'enter' });
  const cancelled = codexAnswer(nativePrompt, { cancel: true });
  assert.deepEqual(cancelled.next(state(nativeScreen)), { kind: 'key', value: 'esc' });
});

test('a multi-question native plan never sends Enter into the next question', () => {
  const first = codexAnswer(multiPrompt, { option: 0, question: 0 });
  // Step 0 also needs the screen to show this question, not merely another one.
  assert.equal(first.next(state(secondQuestionScreen)), undefined, 'the first question is not on screen');
  const digit = first.next(state(firstQuestionScreen));
  assert.deepEqual(digit, { kind: 'key', value: '1' });
  assert.equal(first.next(state(secondQuestionScreen, [digit!])), undefined,
    'after Codex advances to question 2, the pending Enter is suppressed');
  assert.deepEqual(first.next(state(firstQuestionScreen, [digit!])), { kind: 'key', value: 'enter' },
    'the same question still on screen accepts its confirmation');
});

test('a multi-question plan refuses a screen that is not an active menu', () => {
  const execution = codexAnswer(multiPrompt, { option: 0, question: 0 });
  assert.equal(execution.next(state('Pick a path\n  1. Fast\n  2. Safe')), undefined,
    'numbered rows without a highlighted row are not an answerable question UI');
});

test('shared option labels never identify the wrong question', () => {
  const shared: AgentPrompt = codexNativePrompts([{
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'request_user_input_async',
      call_id: 'call_shared',
      arguments: JSON.stringify({ questions: [
        { title: 'First question', options: ['Allow this command', 'Deny and explain'] },
        { title: 'Second question', options: ['Allow this command', 'Deny and explain'] },
      ] }),
    },
  }])[0];
  assert.ok(shared, 'shared-label fixture must parse');
  // The head identifies question 2, but its labels are also question 1's labels. The
  // question-1 plan must not send a key into question 2.
  const second = 'Second question\n› 1. Allow this command\n  2. Deny and explain';
  assert.equal(codexAnswer(shared, { option: 0, question: 0 }).next(state(second)), undefined);
  assert.deepEqual(codexAnswer(shared, { option: 0, question: 1 }).next(state(second)), { kind: 'key', value: '1' },
    'the unique head still identifies question 2');
});

test('an ambiguous multi-question screen sends nothing', () => {
  const ambiguous: AgentPrompt = codexNativePrompts([{
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'request_user_input_async',
      call_id: 'call_ambiguous',
      arguments: JSON.stringify({ questions: [
        { title: 'Which deployment target should this session use?', options: ['One', 'Two'] },
        { title: 'Which deployment target should this session use for the final run?', options: ['One', 'Two'] },
      ] }),
    },
  }])[0];
  assert.ok(ambiguous, 'ambiguous fixture must parse');
  const screen = 'Which deployment target\n› 1. One\n  2. Two';
  assert.equal(codexAnswer(ambiguous, { option: 0, question: 0 }).next(state(screen)), undefined);
  assert.equal(codexAnswer(ambiguous, { option: 0, question: 1 }).next(state(screen)), undefined);
});

test('quoted question text above an unrelated menu does not attach the old prompt', () => {
  const screen = [
    'You asked: Pick a path',
    'Here is the summary of the previous answer.',
    'Select an action',
    '› 1. Proceed',
    '  2. Cancel',
  ].join('\n');
  assert.equal(codexAnswer(nativePrompt, { option: 0 }).next(state(screen)), undefined,
    'the menu head is Select an action; the old question text is only output above it');
});

test('a wrapped question still matches through its final visible line', () => {
  const wrapped: AgentPrompt = codexNativePrompts([{
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'request_user_input_async',
      call_id: 'call_wrapped',
      arguments: JSON.stringify({ questions: [{
        title: 'This is a long question that wraps across the terminal and ends with a final choice?',
        options: ['One', 'Two'],
      }] }),
    },
  }])[0];
  assert.ok(wrapped, 'wrapped fixture must parse');
  const screen = [
    'This is a long question that wraps across the',
    'terminal and ends with a final choice?',
    '› 1. One',
    '  2. Two',
  ].join('\n');
  assert.deepEqual(codexAnswer(wrapped, { option: 0 }).next(state(screen)), { kind: 'key', value: '1' });
});

test('a wrapped question ending in a one-character line still matches', () => {
  const wrapped: AgentPrompt = codexNativePrompts([{
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'request_user_input_async',
      call_id: 'call_short_tail',
      arguments: JSON.stringify({ questions: [{
        title: '我需要确认你是否同意由我继续负责外部整合与最终验收？',
        options: ['One', 'Two'],
      }] }),
    },
  }])[0];
  assert.ok(wrapped, 'short-tail fixture must parse');
  const screen = [
    '我需要确认你是否同意由我继续负责外',
    '部整合与最终验收',
    '？',
    '› 1. One',
    '  2. Two',
  ].join('\n');
  assert.deepEqual(codexAnswer(wrapped, { option: 0 }).next(state(screen)), { kind: 'key', value: '1' });
});

test('a counter or numeric head is not question evidence', () => {
  const numeric: AgentPrompt = codexNativePrompts([{
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'request_user_input_async',
      call_id: 'call_numeric',
      arguments: JSON.stringify({ questions: [{ title: 'Choose option 1 or 2?', options: ['One', 'Two'] }] }),
    },
  }])[0];
  assert.ok(numeric, 'numeric fixture must parse');
  assert.equal(codexAnswer(numeric, { option: 0 }).next(state('Question 1/1\n› 1. One\n  2. Two')), undefined);
  assert.equal(codexAnswer(numeric, { option: 0 }).next(state('1\n› 1. One\n  2. Two')), undefined);
});

test('a word from the question is not enough to identify it', () => {
  for (const [title, head] of [
    ['Continue with the deployment?', 'Continue'],
    ['Go ahead with the deployment?', 'Go'],
    ['OK to continue with the deployment?', 'OK'],
  ]) {
    const prompt: AgentPrompt = codexNativePrompts([{
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'request_user_input_async',
        call_id: `call_${head}`,
        arguments: JSON.stringify({ questions: [{ title, options: ['One', 'Two'] }] }),
      },
    }])[0];
    assert.ok(prompt, 'word-head fixture must parse');
    const screen = `${head}\n› 1. One\n  2. Two`;
    assert.equal(codexAnswer(prompt, { option: 0 }).next(state(screen)), undefined,
      `head "${head}" is only a word from the question, not its prompt line`);
  }
});

test('next stops sending once the screen no longer shows the prompt', () => {
  const execution = codexAnswer(noKeyApproval, { option: 0 });
  assert.equal(execution.next(state('• Working (1s • esc to interrupt)')), undefined, 'a vanished prompt must not get blind keys');
});

test('an out-of-range option never throws and has no step', () => {
  assert.equal(codexAnswer(approval, { option: 9 }).next(state(approvalScreen)), undefined);
  assert.equal(codexAnswer({ ...nativePrompt, questions: [] }, { option: 0 }).next(state(nativeScreen)), undefined);
});

test('verify reports applied, pending and stale from before/after screens', () => {
  assert.equal(codexVerify(approval, approvalScreen, approvalScreen), 'pending', 'the same fingerprint is still waiting');
  assert.equal(codexVerify(approval, approvalScreen, '• Working (1s • esc to interrupt)'), 'applied', 'the prompt is gone');
  const otherScreen = approvalScreen.replace('npm test', 'npm run build');
  assert.equal(codexVerify(approval, approvalScreen, otherScreen), 'stale', 'another approval replaced it');
  assert.equal(codexVerify(approval, approvalScreen, ''), 'pending', 'a blank/unavailable frame cannot confirm an answer');
  assert.equal(codexVerify(approval, approvalScreen, '   \n '), 'pending');
  assert.equal(codexVerify(nativePrompt, nativeScreen, nativeScreen), 'pending');
  assert.equal(codexVerify(nativePrompt, nativeScreen, 'done'), 'applied');
});

test('verify treats a different approval as stale even between two prompts', () => {
  const first = codexTerminalPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
  const second = codexTerminalPrompt(otherApprovalScreen(), { agentStatus: 'queued', inputReady: false });
  assert.ok(first, 'first fixture parses');
  assert.ok(second, 'second fixture parses');
  assert.equal(codexVerify(first, approvalScreen, otherApprovalScreen()), 'stale');
  assert.equal(codexVerify(second, otherApprovalScreen(), approvalScreen), 'stale');
});

function otherApprovalScreen(): string {
  return approvalScreen.replace('Run the test suite to verify the adapter.', 'Delete the build directory.').replace('npm test', 'rm -rf build');
}
