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

/** The 119-column rule Claude draws above "Chat about this". */
const rule = '─'.repeat(119);
/** Verbatim menu tail of .weeco/tasks/fixtures/claude-question-words-2.1.311-120.txt. */
const wordsUntyped = [
  'Which fix do you want?',
  '',
  '❯ 1. Patch',
  '     Add the missing newline to the end of the last line.',
  '  2. Rewrite',
  '     Rewrite the file from scratch.',
  '  3. Type something.',
  rule,
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
/** The same screen after typing: the draft replaces "Type something.". */
const wordsDrafted = wordsUntyped
  .replace('❯ 1. Patch', '  1. Patch')
  .replace('  3. Type something.', '❯ 3. 我的回答');

function fixPrompt(): AgentPrompt {
  return nativePrompt([{
    header: 'Fix',
    question: 'Which fix do you want?',
    options: [{ label: 'Patch' }, { label: 'Rewrite' }],
  }]);
}

function multiPrompt(question: string, options: string[]): AgentPrompt {
  return nativePrompt([{
    header: 'Checks',
    question,
    multiSelect: true,
    options: options.map(label => ({ label })),
  }]);
}

function twoQuestionPrompt(): AgentPrompt {
  return nativePrompt([
    { header: 'Fruits', question: 'Pick fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] },
    { header: 'Fix', question: 'Which fix do you want?', multiSelect: true, options: [{ label: 'Patch' }, { label: 'Rewrite' }] },
  ]);
}

/** The 56-column rule Claude 2.1.332 draws below the custom row. */
const rule56 = '─'.repeat(56);
/** Verbatim menu of .weeco/tasks/fixtures/claude-2.1.332-multi-two-questions.txt. */
function multiNextScreen(cursor: number, question = 'Pick fruits?'): string {
  const rows = [
    { label: '[ ] Apple', description: 'Choose apple' },
    { label: '[ ] Pear', description: 'Choose pear' },
    { label: '[ ] Type something' },
  ];
  const lines = [question, ''];
  rows.forEach((row, index) => {
    lines.push(`${index === cursor ? '❯' : ' '} ${index + 1}. ${row.label}`);
    if (row.description) lines.push(`         ${row.description}`);
  });
  lines.push(`${cursor === 3 ? '❯' : ' '}    Next`, rule56, '  4. Chat about this', '');
  return lines.join('\n');
}
/** Verbatim menu of .weeco/tasks/fixtures/claude-2.1.332-drafted-multi-next.txt. */
function draftedNextScreen(cursor: 'draft' | 'next', question = 'Pick two?'): string {
  return [
    question,
    '',
    '  1. [ ] A',
    '         Choose A',
    '  2. [ ] B',
    '         Choose B',
    `${cursor === 'draft' ? '❯' : ' '} 3. [✔] 草稿M`,
    `${cursor === 'next' ? '❯' : ' '}    Next`,
    rule56,
    '  4. Chat about this',
  ].join('\n');
}
/** Q2 of the two-question flow: a complete multi-select menu with its own Next row. */
const secondMultiMenu = [
  'Which fix do you want?',
  '',
  '❯ 1. [ ] Patch',
  '         Apply a patch',
  '  2. [ ] Rewrite',
  '         Rewrite it',
  '  3. [ ] Type something',
  '     Next',
  rule56,
  '  4. Chat about this',
].join('\n');
/** Verbatim menu of .weeco/tasks/fixtures/claude-2.1.332-drafted-single.txt. */
const draftedSingleMenu = [
  'Which fix do you want?',
  '',
  '  1. Patch',
  '     Apply a patch',
  '  2. Rewrite',
  '     Rewrite it',
  '❯ 3. 自定义回答ABC',
  rule56,
  '  4. Chat about this',
].join('\n');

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
  const review = 'Review your answers\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel';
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

test('a retried custom answer clears the existing draft, types once and submits', () => {
  const execution = claudeAnswer(fixPrompt(), { text: '我的回答' });
  const clearLine = execution.next(state(wordsDrafted))!;
  assert.deepEqual(clearLine, { kind: 'key', value: 'ctrl+k' }, 'the old draft is emptied before typing');
  const clearAll = execution.next(state(wordsDrafted, [clearLine]))!;
  assert.deepEqual(clearAll, { kind: 'key', value: 'ctrl+u' }, 'the rest of the line is cleared once');
  // After both clears the row is the empty custom field again.
  const cleared = wordsDrafted.replace('❯ 3. 我的回答', '❯ 3. Type something.');
  const typed = execution.next(state(cleared, [clearLine, clearAll]))!;
  assert.deepEqual(typed, { kind: 'text', value: '我的回答' }, 'text is typed exactly once');
  const enter = execution.next(state(wordsDrafted, [clearLine, clearAll, typed]))!;
  assert.deepEqual(enter, { kind: 'key', value: 'enter' }, 'Enter submits only once the draft holds the text');
  assert.equal(execution.next(state(wordsDrafted, [clearLine, clearAll, typed, enter])), undefined,
    'the confirmation is not repeated');
});

test('a typed answer is not confirmed while the custom row still shows its placeholder', () => {
  const execution = claudeAnswer(fixPrompt(), { text: '我的回答' });
  const typed: AnswerStep = { kind: 'text', value: '我的回答' };
  const placeholder = wordsDrafted.replace('❯ 3. 我的回答', '❯ 3. Type something.');
  assert.equal(execution.next(state(placeholder, [typed])), undefined,
    'the text has not landed; an Enter would decline the question');
});

test('a typed answer is not confirmed on the next question', () => {
  const execution = claudeAnswer(fixPrompt(), { text: '我的回答' });
  const typed: AnswerStep = { kind: 'text', value: '我的回答' };
  const other = ['Which color do you want?', '', '❯ 1. Red', '  2. Blue', '  3. Type something.', rule, '  4. Chat about this'].join('\n');
  assert.equal(execution.next(state(other, [typed], wordsDrafted)), undefined,
    'the plan must not keep pressing keys on a different question');
});

test('a multi-select draft without a Submit row is never confirmed with Enter', () => {
  const prompt = multiPrompt('Which checks?', ['Unit', 'Integration']);
  const execution = claudeAnswer(prompt, { text: '草稿' });
  const typed: AnswerStep = { kind: 'text', value: '草稿' };
  const screen = ['Which checks?', '  1. [ ] Unit', '  2. [ ] Integration', '❯ 3. [✔] 草稿', rule, '  4. Chat about this'].join('\n');
  assert.equal(execution.next(state(screen, [typed])), undefined,
    'typing checks the custom row; Enter there would uncheck it');
});

test('a multi-select draft commits only on the proven Submit row', () => {
  const prompt = multiPrompt('Which checks?', ['Unit', 'Integration']);
  const execution = claudeAnswer(prompt, { text: '草稿' });
  const typed: AnswerStep = { kind: 'text', value: '草稿' };
  const draft = ['Which checks?', '  1. [ ] Unit', '  2. [ ] Integration', '❯ 3. [✔] 草稿', '     Submit', '  4. Chat about this'].join('\n');
  const down = execution.next(state(draft, [typed]))!;
  assert.deepEqual(down, { kind: 'key', value: 'down' }, 'the cursor walks from the checked draft to Submit');
  const onSubmit = ['Which checks?', '  1. [ ] Unit', '  2. [ ] Integration', '  3. [✔] 草稿', '❯    Submit', '  4. Chat about this'].join('\n');
  assert.deepEqual(execution.next(state(onSubmit, [typed, down])), { kind: 'key', value: 'enter' },
    'Enter follows only once the bare Submit row is highlighted');
});

test('Chat about this never receives the commit Enter', () => {
  const prompt = multiPrompt('Which checks?', ['Unit', 'Integration']);
  const typed: AnswerStep = { kind: 'text', value: '草稿' };
  // The bare Submit and the numbered Chat row share an index; only the highlight distinguishes them.
  const onChat = ['Which checks?', '  1. [ ] Unit', '  2. [ ] Integration', '  3. [✔] 草稿', '     Submit', '❯ 4. Chat about this'].join('\n');
  assert.equal(claudeAnswer(prompt, { text: '草稿' }).next(state(onChat, [typed])), undefined,
    'a draft must not be submitted from the chat row');
  assert.equal(claudeAnswer(prompt, { submit: true }).next(state(onChat)), undefined,
    'Submit must not confirm the chat row either');
});

test('a multi-select submit walks to the real Next row before Enter', () => {
  const execution = claudeAnswer(multiPrompt('Pick fruits?', ['Apple', 'Pear']), { submit: true });
  const sent: AnswerStep[] = [];
  for (const cursor of [1, 2, 3]) {
    const step = execution.next(state(multiNextScreen(cursor - 1), [...sent]))!;
    assert.deepEqual(step, { kind: 'key', value: 'down' }, `the cursor walks toward Next (cursor ${cursor})`);
    sent.push(step);
  }
  assert.deepEqual(execution.next(state(multiNextScreen(3), [...sent])), { kind: 'key', value: 'enter' },
    'Enter is sent only once the bare Next row is highlighted');
});

test('a multi-select submit reaches Next from a drafted row', () => {
  const execution = claudeAnswer(multiPrompt('Pick two?', ['A', 'B']), { submit: true });
  const down = execution.next(state(draftedNextScreen('draft')))!;
  assert.deepEqual(down, { kind: 'key', value: 'down' }, 'the draft row is above Next');
  assert.deepEqual(execution.next(state(draftedNextScreen('next'), [down])), { kind: 'key', value: 'enter' },
    'Next is the proven commit target');
});

test('a multi-select draft types once and commits through Next', () => {
  const execution = claudeAnswer(multiPrompt('Pick two?', ['A', 'B']), { text: '草稿M' });
  const typed: AnswerStep = { kind: 'text', value: '草稿M' };
  const down = execution.next(state(draftedNextScreen('draft'), [typed]))!;
  assert.deepEqual(down, { kind: 'key', value: 'down' }, 'typing checks the draft; the cursor then moves to Next');
  assert.deepEqual(execution.next(state(draftedNextScreen('next'), [typed, down])), { kind: 'key', value: 'enter' },
    'Enter on Next advances with the draft attached');
});

test('verify treats a Next advance to the next question as stale', () => {
  const execution = claudeAnswer(multiPrompt('Pick fruits?', ['Apple', 'Pear']), { submit: true });
  const secondQuestion = ['Pick one?', '', '❯ 1. X', '  2. Y'].join('\n');
  assert.equal(execution.verify(multiNextScreen(0), secondQuestion), 'stale',
    'Next moves to another question, not the end of the asking');
  assert.equal(execution.verify(multiNextScreen(0), draftedNextScreen('draft', 'Pick fruits?')), 'pending',
    'a same-question draft change stays pending');
});

test('a submit plan bound to Q1 stops on the complete Q2 menu', () => {
  const execution = claudeAnswer(twoQuestionPrompt(), { submit: true, question: 0 });
  assert.deepEqual(execution.next(state(multiNextScreen(0))), { kind: 'key', value: 'down' },
    'Q1 still walks toward Next');
  assert.equal(execution.next(state(secondMultiMenu)), undefined,
    'Q2 has its own Next, but this plan answers Q1 and must send nothing more');
});

test('an option plan bound to Q1 never moves on the Q2 menu', () => {
  const execution = claudeAnswer(twoQuestionPrompt(), { option: 1, question: 0 });
  assert.deepEqual(execution.next(state(multiNextScreen(0))), { kind: 'key', value: 'down' },
    'Q1 still walks to the second option');
  assert.equal(execution.next(state(secondMultiMenu)), undefined,
    'a different question head ends the plan');
});

test('Enter on Next ends the plan before it can walk the next question', () => {
  const execution = claudeAnswer(twoQuestionPrompt(), { submit: true, question: 0 });
  const sent: AnswerStep[] = [];
  for (const cursor of [1, 2, 3]) {
    const step = execution.next(state(multiNextScreen(cursor - 1), [...sent]))!;
    assert.deepEqual(step, { kind: 'key', value: 'down' });
    sent.push(step);
  }
  const enter = execution.next(state(multiNextScreen(3), [...sent]))!;
  assert.deepEqual(enter, { kind: 'key', value: 'enter' }, 'Enter advances from Q1');
  sent.push(enter);
  assert.equal(execution.next(state(secondMultiMenu, [...sent])), undefined,
    'the plan stops instead of pressing up/down on Q2');
  assert.equal(execution.verify(multiNextScreen(3), secondMultiMenu), 'stale',
    'the dispatcher can confirm the advance as a head change');
});

test('a review page still gets its second Enter with question binding', () => {
  const execution = claudeAnswer(twoQuestionPrompt(), { submit: true, question: 1 });
  const review = 'Review your answers\n\n ● Pick fruits?\n   → Pear\n ● Which fix do you want?\n   → Patch\n\n❯ 1. Submit answers\n  2. Cancel';
  assert.deepEqual(execution.next(state(review)), { kind: 'key', value: 'enter' },
    'the review page is the continuation of the same asking');
});

test('the unanswered warning review page never gets another Enter', () => {
  const execution = claudeAnswer(multiPrompt('Pick fruits?', ['Apple', 'Pear']), { submit: true });
  const warned = [
    'Review your answers',
    '⚠ Some questions are unanswered',
    '',
    '❯ 1. Submit answers',
    '  2. Cancel',
  ].join('\n');
  assert.equal(execution.next(state(warned)), undefined, 'the first Enter is refused');
  assert.equal(execution.next(state(warned, [{ kind: 'key', value: 'enter' }])), undefined,
    'a sent Enter is not followed by a confirming one');
  assert.equal(execution.next(state(warned, [
    { kind: 'key', value: 'down' }, { kind: 'key', value: 'down' }, { kind: 'key', value: 'enter' },
  ])), undefined, 'a submit walk that landed here still stops');
  const normal = [
    'Review your answers',
    '',
    ' ● Pick fruits?',
    '   → Pear',
    '',
    '❯ 1. Submit answers',
    '  2. Cancel',
  ].join('\n');
  assert.deepEqual(execution.next(state(normal)), { kind: 'key', value: 'enter' },
    'a review page without the warning still confirms');
});

test('a custom text plan bound to Q1 never types into the Q2 draft', () => {
  const execution = claudeAnswer(twoQuestionPrompt(), { text: 'Q1 回答', question: 0 });
  assert.equal(execution.next(state(draftedSingleMenu)), undefined,
    'the Q2 draft row must not receive ctrl+k/ctrl+u/text');
  assert.equal(execution.next(state(secondMultiMenu)), undefined,
    'the Q2 menu must not receive a movement key either');
});

test('a custom text plan on its own question still moves, clears and types', () => {
  const moving = claudeAnswer(multiPrompt('Pick fruits?', ['Apple', 'Pear']), { text: 'Q1 回答' });
  assert.deepEqual(moving.next(state(multiNextScreen(0))), { kind: 'key', value: 'down' },
    'movement on the same question');

  const retrying = claudeAnswer(multiPrompt('Pick two?', ['A', 'B']), { text: '草稿M' });
  const first = retrying.next(state(draftedNextScreen('draft')))!;
  assert.deepEqual(first, { kind: 'key', value: 'ctrl+k' }, 'the existing draft is cleared first');
  const second = retrying.next(state(draftedNextScreen('draft'), [first]))!;
  assert.deepEqual(second, { kind: 'key', value: 'ctrl+u' }, 'the rest of the row is cleared once');
  const third = retrying.next(state(draftedNextScreen('draft'), [first, second]))!;
  assert.deepEqual(third, { kind: 'text', value: '草稿M' }, 'text is typed on the proven question');
});

test('a review page with the cursor on Cancel moves to Submit before Enter', () => {
  const execution = claudeAnswer(multiPrompt('Which checks?', ['Unit', 'Integration']), { submit: true });
  // Claude 2.1.332: no "Ready to submit your answers?" line, only the heading.
  const reviewCancel = [
    'Review your answers',
    '',
    ' ● Pick fruits?',
    '   → Pear',
    ' ● Which fix do you want?',
    '   → 自定义回答ABC',
    '',
    '  1. Submit answers',
    '❯ 2. Cancel',
  ].join('\n');
  const up = execution.next(state(reviewCancel))!;
  assert.deepEqual(up, { kind: 'key', value: 'up' }, 'Cancel is never confirmed');
  const reviewSubmit = reviewCancel.replace('  1. Submit answers', '❯ 1. Submit answers').replace('❯ 2. Cancel', '  2. Cancel');
  assert.deepEqual(execution.next(state(reviewSubmit, [up])), { kind: 'key', value: 'enter' },
    'Enter follows only once the highlight is proven on Submit');
});

test('a bare action review row is a proven submit target but a heading alone is not', () => {
  const execution = claudeAnswer(multiPrompt('Which checks?', ['Unit', 'Integration']), { submit: true });
  const unnumbered = 'Review your answers\n\nReady to submit your answers?\n\n❯ Submit answers\n';
  assert.deepEqual(execution.next(state(unnumbered)), { kind: 'key', value: 'enter' },
    'a highlighted bare Submit is parsed as submit 0');
  const headingOnly = 'Review your answers\n\nReady to submit your answers?\n';
  assert.equal(execution.next(state(headingOnly)), undefined, 'the review heading alone never presses Enter');
});

test('an old Next row above the menu is never a submit target', () => {
  const execution = claudeAnswer(multiPrompt('Pick a path', ['Fast', 'Safe']), { submit: true });
  const screen = [
    '  Old A',
    '  Old B',
    '❯    Next',
    '',
    'Pick a path',
    '❯ 1. Fast',
    '  2. Safe',
  ].join('\n');
  assert.equal(execution.next(state(screen)), undefined,
    'the transcript action line must not receive an Enter');
});

test('verify treats a same-question draft as pending and a new question as stale', () => {
  const execution = claudeAnswer(fixPrompt(), { text: '我的回答' });
  assert.equal(execution.verify(wordsUntyped, wordsDrafted), 'pending',
    'typing into the custom row is still the same asking');
  const relabelled = wordsUntyped
    .replace('❯ 1. Patch', '❯ 1. Rewritten')
    .replace('  2. Rewrite', '  2. Other');
  assert.equal(execution.verify(wordsUntyped, relabelled), 'pending',
    'the same question with changed options is not a replacement');
  const midClear = ['Which fix do you want?', '', '  1. Patch', '  2. Rewrite'].join('\n');
  assert.equal(execution.verify(wordsUntyped, midClear), 'applied',
    'unhighlighted numbered output is not a live menu');
  assert.equal(execution.verify(wordsUntyped, 'All tests passed.\n1. First result\n2. Second result'), 'applied',
    'ordinary numbered output is not the asking');
  const other = ['Which color do you want?', '', '❯ 1. Red', '  2. Blue', '  3. Type something.', rule, '  4. Chat about this'].join('\n');
  assert.equal(execution.verify(wordsUntyped, other), 'stale', 'a different question replaces the asking');
});
