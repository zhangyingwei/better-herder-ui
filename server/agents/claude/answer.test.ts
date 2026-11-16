import assert from 'node:assert/strict';
import test from 'node:test';
import type { InteractionQuestion, Message } from '../../../shared/types.js';
import { claudeAnswer, claudeChoiceSupported } from './answer.js';
import { claudeNativePrompts, claudeTerminalPrompt } from './prompt.js';
import type { AgentPrompt, AnswerExecutionState, AnswerStep } from '../types.js';

const permissionScreen = [
  'Bash command',
  '  rm -rf dist',
  'Do you want to proceed?',
  '❯ 1. Yes',
  "  2. Yes, and don't ask again for rm commands in /repo",
  '  3. No, and tell Claude what to do differently (esc)',
].join('\n');

/** A screen with the cursor on one numbered row. */
function menuScreen(head: string, rows: string[], current: number): string {
  return [head, ...rows.map((row, index) => `${index === current ? '❯' : ' '} ${index + 1}. ${row}`)].join('\n');
}

function state(current: string, sent: AnswerStep[] = [], before = permissionScreen): AnswerExecutionState {
  return { before, current, sent, attempt: 1 };
}

function nativePrompt(questions: InteractionQuestion[]): AgentPrompt {
  const message: Message = {
    id: 'm1', panelId: 'panel-1', agentId: 'agent-1', role: 'assistant', createdAt: new Date(0).toISOString(),
    blocks: [{ type: 'interaction', id: 'call-1', questions, answered: false }],
  };
  const prompts = claudeNativePrompts([message]);
  assert.equal(prompts.length, 1, 'the native fixture should produce one prompt');
  return prompts[0];
}

test('an option answer walks the cursor one step at a time and confirms once', () => {
  const prompt = claudeTerminalPrompt(permissionScreen);
  assert.ok(prompt, 'the permission golden must parse');
  const execution = claudeAnswer(prompt, { option: 1 });
  const first = execution.next(state(permissionScreen))!;
  assert.deepEqual(first, { kind: 'key', value: 'down' }, 'the plan moves one row at a time');
  const moved = menuScreen('Do you want to proceed?', ['Yes', "Yes, and don't ask again for rm commands in /repo", 'No, and tell Claude what to do differently (esc)'], 1);
  const second = execution.next(state(moved, [first]))!;
  assert.deepEqual(second, { kind: 'key', value: 'enter' }, 'the plan confirms only once the cursor is on target');
  assert.equal(execution.next(state(moved, [first, second])), undefined, 'a sent confirmation is not repeated');
  assert.equal(execution.expect.kind, 'prompt-gone', 'confirmation verifies the prompt disappearing');
  assert.equal(execution.expect.fingerprint?.length, 16, 'the expectation carries a stable fingerprint');
});

test('cancel is one Escape and then stops', () => {
  const prompt = claudeTerminalPrompt(permissionScreen);
  assert.ok(prompt, 'the permission golden must parse');
  const execution = claudeAnswer(prompt, { cancel: true });
  assert.deepEqual(execution.next(state(permissionScreen)), { kind: 'key', value: 'esc' }, 'cancel sends Escape');
  assert.equal(execution.next(state('composer', [{ kind: 'key', value: 'esc' }])), undefined, 'cancel never repeats');
});

test('a custom text answer focuses the row, types once and submits', () => {
  const prompt = nativePrompt([{
    header: 'Scope',
    question: 'Which files should change?',
    options: [{ label: 'Only server' }, { label: 'UI too' }],
  }]);
  const execution = claudeAnswer(prompt, { text: 'server only' });
  const first = execution.next(state(menuScreen('Which files should change?', ['Only server', 'UI too', 'Type something.'], 0)))!;
  assert.deepEqual(first, { kind: 'key', value: 'down' }, 'the plan walks toward the custom row');
  const second = execution.next(state(menuScreen('Which files should change?', ['Only server', 'UI too', 'Type something.'], 1), [first]))!;
  assert.deepEqual(second, { kind: 'key', value: 'down' }, 'the custom row is two rows down');
  const onCustom = menuScreen('Which files should change?', ['Only server', 'UI too', 'Type something.'], 2);
  const typed = execution.next(state(onCustom, [first, second]))!;
  assert.deepEqual(typed, { kind: 'text', value: 'server only' }, 'text is typed only on the custom row');
  const afterTyping = menuScreen('Which files should change?', ['Only server', 'UI too', 'server only'], 2);
  assert.deepEqual(execution.next(state(afterTyping, [first, second, typed])), { kind: 'key', value: 'enter' }, 'Enter submits a single-select answer');
});

test('a multi-select submit walks to the Submit row and confirms the review screen', () => {
  const prompt = nativePrompt([{
    header: 'Checks',
    question: 'Which checks?',
    multiSelect: true,
    options: [{ label: 'Unit' }, { label: 'Integration' }],
  }]);
  const execution = claudeAnswer(prompt, { submit: true });
  const rows = ['[ ] Unit', '[ ] Integration', 'Type something.', 'Submit'];
  let screen = menuScreen('Which checks?', rows, 0);
  const sent: AnswerStep[] = [];
  for (const cursor of [1, 2, 3]) {
    const step = execution.next(state(screen, [...sent]));
    assert.deepEqual(step, { kind: 'key', value: 'down' }, `the plan walks toward Submit (cursor ${cursor})`);
    sent.push(step);
    screen = menuScreen('Which checks?', rows, cursor);
  }
  const enter = execution.next(state(screen, [...sent]))!;
  assert.deepEqual(enter, { kind: 'key', value: 'enter' }, 'Submit is confirmed with Enter');
  sent.push(enter);
  const review = 'Review your answers\n❯ Submit answers';
  const reviewEnter = execution.next(state(review, [...sent]))!;
  assert.deepEqual(reviewEnter, { kind: 'key', value: 'enter' }, 'the review screen needs a second Enter');
  sent.push(reviewEnter);
  assert.equal(execution.next(state(review, [...sent])), undefined, 'the plan stops after the review confirmation');
});

test('verify distinguishes applied, pending and a replaced prompt', () => {
  const prompt = claudeTerminalPrompt(permissionScreen);
  assert.ok(prompt, 'the permission golden must parse');
  const execution = claudeAnswer(prompt, { option: 0 });

  assert.equal(execution.verify(permissionScreen, 'All tests passed.\n✻ Worked for 3s'), 'applied',
    'a prompt that left the screen is applied');
  const cursorMoved = menuScreen('Do you want to proceed?', ['Yes', "Yes, and don't ask again for rm commands in /repo", 'No, and tell Claude what to do differently (esc)'], 1);
  assert.equal(execution.verify(permissionScreen, cursorMoved), 'pending',
    'moving the cursor is still the same asking');
  const other = [
    'Write command',
    '  src/foo.ts',
    'Do you want to make this edit to foo.ts?',
    '❯ 1. Yes',
    '  2. No',
  ].join('\n');
  assert.equal(execution.verify(permissionScreen, other), 'stale',
    'a different dialog replaces the asking');
  assert.equal(execution.verify(permissionScreen, ''), 'pending',
    'an empty after-frame is not proof that the prompt left');
  assert.equal(execution.verify('', ''), 'pending', 'an unfingerprintable screen stays pending');
});

test('an impossible choice never produces a key', () => {
  const prompt = claudeTerminalPrompt(permissionScreen);
  assert.ok(prompt, 'the permission golden must parse');
  assert.equal(claudeChoiceSupported(prompt, { option: 9 }), false, 'an out-of-range option is rejected');
  assert.equal(claudeChoiceSupported(prompt, { toggle: 0 }), false, 'an approval has no checkboxes');
  assert.equal(claudeChoiceSupported(prompt, { text: 'yes' }), false, 'an approval has no free-text row');
  assert.equal(claudeAnswer(prompt, { option: 9 }).next(state(permissionScreen)), undefined,
    'an impossible option sends nothing');
  const preview = nativePrompt([{
    question: 'Preview?',
    custom: false,
    options: [{ label: 'A' }, { label: 'B' }],
  }]);
  assert.equal(claudeChoiceSupported(preview, { text: 'free' }), false, 'a preview question refuses text');
  assert.equal(claudeAnswer(preview, { text: 'free' }).next(state('Preview?\n❯ 1. A\n  2. B')), undefined,
    'a preview question sends no text');
  assert.equal(claudeAnswer(null as unknown as AgentPrompt, { option: 0 }).next(state(permissionScreen)), undefined,
    'a null prompt sends nothing');
  assert.equal(claudeAnswer(prompt, { option: 0 }).next(undefined as unknown as AnswerExecutionState), undefined,
    'a null state sends nothing');
});

const realTrustScreen = [
  ' Accessing workspace:',
  '',
  ' /private/tmp/claude-qa-fixture',
  '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
  " project, or work from your team). If not, take a moment to review what's in this folder first.",
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n');

test('the real safety-check gate moves off the default No before trusting', () => {
  const prompt = claudeTerminalPrompt(realTrustScreen);
  assert.ok(prompt, 'the real safety-check screen must parse');
  const execution = claudeAnswer(prompt, { option: 1 });
  assert.deepEqual(execution.next(state(realTrustScreen, [], realTrustScreen)), { kind: 'key', value: 'down' },
    'the default row is No, so trusting must move down first');
  assert.notDeepEqual(execution.next(state(realTrustScreen, [], realTrustScreen)), { kind: 'key', value: 'enter' },
    'Enter is never the first key on the trust gate');
  const yesScreen = realTrustScreen.replace(' ❯ No, exit\n   Yes, I trust this folder', '   No, exit\n ❯ Yes, I trust this folder');
  assert.deepEqual(execution.next(state(yesScreen, [{ kind: 'key', value: 'down' }], realTrustScreen)),
    { kind: 'key', value: 'enter' }, 'Enter is sent only after the highlight is proven on Yes');
  assert.equal(execution.next(state(yesScreen, [{ kind: 'key', value: 'down' }, { kind: 'key', value: 'enter' }], realTrustScreen)),
    undefined, 'the confirmation is not repeated');
});

test('a trust list without a visible highlight never sends a key', () => {
  const screen = realTrustScreen.replace(' ❯ No, exit', '   No, exit');
  assert.equal(claudeTerminalPrompt(screen), null, 'the raw card is the fallback');
  const prompt = claudeTerminalPrompt(realTrustScreen);
  assert.ok(prompt, 'the trust fixture parses');
  const execution = claudeAnswer(prompt, { option: 1 });
  assert.equal(execution.next(state(screen, [], screen)), undefined,
    'without a proven cursor the plan sends nothing');
});

test('the real safety-check gate verifies applied, pending and replaced', () => {
  const prompt = claudeTerminalPrompt(realTrustScreen);
  assert.ok(prompt, 'the trust fixture parses');
  const execution = claudeAnswer(prompt, { option: 1 });
  assert.equal(execution.verify(realTrustScreen, 'Claude is ready.\n>'), 'applied', 'a gate that left is applied');
  assert.equal(execution.verify(realTrustScreen, realTrustScreen), 'pending', 'the same gate is pending');
  const yesScreen = realTrustScreen.replace(' ❯ No, exit\n   Yes, I trust this folder', '   No, exit\n ❯ Yes, I trust this folder');
  assert.equal(execution.verify(realTrustScreen, yesScreen), 'pending', 'moving the highlight is the same asking');
  assert.equal(execution.verify(realTrustScreen, ''), 'pending', 'an empty after-frame is pending');
  assert.equal(execution.verify(realTrustScreen, permissionScreen), 'stale', 'a different dialog replaces the gate');
});
