import assert from 'node:assert/strict';
import test from 'node:test';
import { matchQuestionIndex, normalizeLine, parseQuestionMenu, parseScreen, promptShape, shapeKey } from './question-menu.js';

const question = { question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] };

test('parses a highlighted single-select menu with a custom row and a bare Submit row', () => {
  const screen = 'Pick a path\n❯ 1. Fast\n  2. Safe\n  3. Type something.\n     Submit\n  4. Chat about this\n';
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 2, custom: 2, submit: 3 });
});

test('a cursor move changes current but not the prompt shape key', () => {
  const first = 'Pick a path\n❯ 1. Fast\n  2. Safe\n';
  const second = 'Pick a path\n  1. Fast\n❯ 2. Safe\n';
  assert.equal(parseQuestionMenu(first)?.current, 0);
  assert.equal(parseQuestionMenu(second)?.current, 1);
  assert.equal(shapeKey(promptShape(first, { questions: [question] })!), shapeKey(promptShape(second, { questions: [question] })!));
});

test('a checkbox toggle changes the row state but not the prompt shape key', () => {
  const first = 'Pick some\n❯ 1. [ ] A\n  2. [ ] B\n     Submit\n';
  const second = 'Pick some\n❯ 1. [✔] A\n  2. [ ] B\n     Submit\n';
  const before = promptShape(first, { questions: [{ question: 'Pick some', options: [{ label: 'A' }, { label: 'B' }] }] })!;
  const after = promptShape(second, { questions: [{ question: 'Pick some', options: [{ label: 'A' }, { label: 'B' }] }] })!;
  assert.deepEqual(before.rows.map(row => row.checked), [false, false]);
  assert.deepEqual(after.rows.map(row => row.checked), [true, false]);
  assert.equal(shapeKey(before), shapeKey(after));
});

test('changing an option label changes the prompt shape key', () => {
  const before = promptShape('Pick a path\n❯ 1. Fast\n  2. Safe\n', { questions: [question] })!;
  const after = promptShape('Pick a path\n❯ 1. Slow\n  2. Safe\n', { questions: [question] })!;
  assert.notEqual(shapeKey(before), shapeKey(after));
});

test('only the last contiguous numbered block anchors the menu', () => {
  const screen = 'Earlier list\n❯ 1. Old A\n  2. Old B\n\nPick a path\n❯ 1. Fast\n  2. Safe\n';
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 2 });
  assert.equal(promptShape(screen, { questions: [question] })!.labels.join(','), 'Fast,Safe');
});

test('normalizeLine strips cursor, numbering, checkbox and wrapping whitespace', () => {
  assert.equal(normalizeLine('  ❯ 3. [✔]   Type   something.  '), 'Type something.');
  assert.equal(normalizeLine('→ Trust'), 'Trust');
  assert.equal(normalizeLine('  2) Safe'), 'Safe');
});

test('a review screen is a distinct kind and keeps the submit row out of the labels', () => {
  const screen = 'Review your answers\n✔ Q1: Fast\n\n❯ 1. Submit answers\n';
  const shape = promptShape(screen, { questions: [question] })!;
  assert.equal(shape.kind, 'review');
  assert.equal(shape.submit, true);
  assert.deepEqual(shape.labels, []);
});

test('matches a multi-question prompt by question text', () => {
  const shape = promptShape('Pick a path\n❯ 1. Fast\n  2. Safe\n', { questions: [
    { question: 'Pick a color', options: [{ label: 'Red' }, { label: 'Blue' }] },
    question,
  ] })!;
  assert.equal(matchQuestionIndex(shape, [
    { question: 'Pick a color', options: [{ label: 'Red' }, { label: 'Blue' }] },
    question,
  ]), 1);
});

test('falls back to option labels when the question text is truncated', () => {
  const shape = promptShape('…\n❯ 1. Gamma\n  2. Delta\n', { questions: [
    { question: 'A long first question', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { question: 'A long second question', options: [{ label: 'Gamma' }, { label: 'Delta' }] },
  ] })!;
  assert.equal(matchQuestionIndex(shape, [
    { question: 'A long first question', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { question: 'A long second question', options: [{ label: 'Gamma' }, { label: 'Delta' }] },
  ]), 1);
});

test('does not guess a question index when two questions are identical', () => {
  const questions = [
    { question: 'Same', options: [{ label: 'Yes' }] },
    { question: 'Same', options: [{ label: 'Yes' }] },
  ];
  const shape = promptShape('Same\n❯ 1. Yes\n', { questions })!;
  assert.equal(matchQuestionIndex(shape, questions), undefined);
});

test('a trust screen has its own shape and match index', () => {
  const screen = 'Trust project folder?\n/workspace\n\n→ Trust\n  Trust parent folder\n  Do not trust\n';
  const shape = promptShape(screen, { callId: 'pi-trust' })!;
  assert.equal(shape.kind, 'trust');
  assert.equal(shape.head, 'Trust project folder?');
  assert.equal(matchQuestionIndex(shape, [{ question: 'Pi 需要信任这个项目目录才能开始', options: [{ label: '信任此目录' }] }]), 0);
});

test('the Claude safety check arrow rows are a trust shape', () => {
  const screen = [
    ' Accessing workspace:',
    ' /tmp/project',
    '',
    ' Quick safety check: Is this a project you created or one you trust?',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ].join('\n');
  const shape = promptShape(screen)!;
  assert.equal(shape.kind, 'trust');
  assert.match(shape.head, /Quick safety check/);
  assert.deepEqual(shape.labels, ['No, exit', 'Yes, I trust this folder']);
});

test('a plain blocked prompt without a cursor still has a content shape', () => {
  const shape = promptShape('Do you want to proceed?\n  1. Yes\n  2. No', { text: 'Do you want to proceed?\n  1. Yes\n  2. No' })!;
  assert.equal(shape.kind, 'text');
  assert.match(shape.head, /Do you want to proceed/);
});

test('a screen with no prompt evidence has no shape', () => {
  assert.equal(promptShape('$ npm test\nok\n', {}), null);
  assert.equal(promptShape('', undefined), null);
});

// ── Drafted custom rows (real Claude Code 2.1.311/2.1.312 captures) ──────────────────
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

test('the real single-select question keeps the custom row out of the options', () => {
  const parsed = parseScreen(wordsUntyped)!;
  assert.equal(parsed.custom, 2);
  assert.equal(parsed.drafted, false);
  assert.deepEqual(parsed.options.map(row => row.label), ['Patch', 'Rewrite']);
  assert.equal(parsed.submit, undefined);
  assert.deepEqual(parseQuestionMenu(wordsUntyped), { current: 0, count: 2, custom: 2 });
});

test('a typed draft is recognised as the custom row, not an option', () => {
  const parsed = parseScreen(wordsDrafted)!;
  assert.equal(parsed.custom, 2);
  assert.equal(parsed.drafted, true);
  assert.deepEqual(parsed.options.map(row => row.label), ['Patch', 'Rewrite']);
  assert.deepEqual(parseQuestionMenu(wordsDrafted), { current: 2, count: 2, custom: 2, drafted: true });
  // The asking must not change identity while the custom row holds a draft.
  const context = { questions: [{ question: 'Which fix do you want?', options: [{ label: 'Patch' }, { label: 'Rewrite' }] }] };
  assert.equal(shapeKey(promptShape(wordsUntyped, context)!), shapeKey(promptShape(wordsDrafted, context)!));
});

test('a checkbox draft before Chat about this is the custom row and keeps Submit reachable', () => {
  const screen = [
    'Pick some',
    '  1. [ ] A',
    '  2. [ ] B',
    '❯ 3. [✔] 草稿',
    '     Submit',
    '  4. Chat about this',
  ].join('\n');
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.custom, 2);
  assert.equal(parsed.drafted, true);
  assert.equal(parsed.submit, 3);
  assert.deepEqual(parsed.options.map(row => row.label), ['[ ] A', '[ ] B']);
  assert.deepEqual(parseQuestionMenu(screen), { current: 2, count: 2, custom: 2, submit: 3, drafted: true });
});

test('the real numbered review page parses as a submit-only menu', () => {
  const screen = [
    'Review your answers',
    '',
    ' ● Which device do you use?',
    '   → Phone',
    ' ● Which problems do you see?',
    '   → Card stays open',
    '',
    'Ready to submit your answers?',
    '',
    '❯ 1. Submit answers',
    '  2. Cancel',
  ].join('\n');
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 0, submit: 0 });
});

test('without a rule or a bare Submit row a numbered list is not a draft', () => {
  const noRule = ['Pick a path', '❯ 1. Fast', '  2. Safe', '  3. 我的回答', '  4. Chat about this'].join('\n');
  const parsed = parseScreen(noRule)!;
  assert.equal(parsed.drafted, false);
  assert.equal(parsed.custom, undefined);
  // A preview question's unnumbered Chat row never identifies a draft either.
  const preview = parseScreen('Preview?\n❯ 1. A\n  2. B\nChat about this\n')!;
  assert.equal(preview.drafted, false);
  assert.equal(preview.custom, undefined);
  assert.deepEqual(preview.options.map(row => row.label), ['A', 'B']);
});

// ── Claude Code 2.1.332: the multi-question push row is a bare Next ─────────────────
/** The 56-column rule Claude 2.1.332 draws below the custom row. */
const rule56 = '─'.repeat(56);
/** Verbatim menu of .weeco/tasks/fixtures/claude-2.1.332-multi-two-questions.txt. */
const nextUntyped = [
  'Pick fruits?',
  '',
  '❯ 1. [ ] Apple',
  '         Choose apple',
  '  2. [ ] Pear',
  '         Choose pear',
  '  3. [ ] Type something',
  '     Next',
  rule56,
  '  4. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
].join('\n');
/** Verbatim menu of .weeco/tasks/fixtures/claude-2.1.332-multi-single-question.txt. */
const singleSubmitUntyped = [
  'Space or Enter?',
  '',
  '❯ 1. [ ] Alpha',
  '         Choose Alpha',
  '  2. [ ] Beta',
  '         Choose Beta',
  '  3. [ ] Type something',
  '     Submit',
  rule56,
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');

test('the real multi-question Next row is exposed as the submit target', () => {
  const parsed = parseScreen(nextUntyped)!;
  assert.equal(parsed.submit, 3);
  assert.equal(parsed.submitSelected, false);
  assert.equal(parsed.drafted, false);
  assert.deepEqual(parsed.options.map(row => row.label), ['[ ] Apple', '[ ] Pear']);
  assert.deepEqual(parseQuestionMenu(nextUntyped), { current: 0, count: 2, custom: 2, submit: 3 });
});

test('the single-question Submit row keeps the same submit target', () => {
  const parsed = parseScreen(singleSubmitUntyped)!;
  assert.equal(parsed.submit, 3);
  assert.deepEqual(parsed.options.map(row => row.label), ['[ ] Alpha', '[ ] Beta']);
  assert.deepEqual(parseQuestionMenu(singleSubmitUntyped), { current: 0, count: 2, custom: 2, submit: 3 });
});

test('a highlighted bare Next is a selected action row, not an option', () => {
  const onNext = nextUntyped
    .replace('❯ 1. [ ] Apple', '  1. [ ] Apple')
    .replace('     Next', '❯    Next');
  const parsed = parseScreen(onNext)!;
  assert.equal(parsed.submitSelected, true);
  assert.equal(parsed.current, 3);
  assert.deepEqual(parseQuestionMenu(onNext), { current: 3, count: 2, custom: 2, submit: 3 });
});

test('a numbered Next is an option, never the submit row', () => {
  const screen = 'Pick one?\n  1. Next\n❯ 2. Other\n';
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.submit, undefined);
  assert.deepEqual(parsed.options.map(row => row.label), ['Next', 'Other']);
  assert.deepEqual(parseQuestionMenu(screen), { current: 1, count: 2 });
});

test('the real 2.1.332 drafted multi-select keeps Next as the submit target', () => {
  const screen = [
    'Pick two?',
    '',
    '  1. [ ] A',
    '         Choose A',
    '  2. [ ] B',
    '         Choose B',
    '❯ 3. [✔] 草稿M',
    '     Next',
    rule56,
    '  4. Chat about this',
  ].join('\n');
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.custom, 2);
  assert.equal(parsed.drafted, true);
  assert.equal(parsed.submit, 3);
  assert.deepEqual(parsed.options.map(row => row.label), ['[ ] A', '[ ] B']);
  // A bare Next is enough evidence even without the rule line.
  const noRule = ['Pick two?', '  1. [ ] A', '  2. [ ] B', '❯ 3. [✔] 草稿M', '     Next', '  4. Chat about this'].join('\n');
  assert.equal(parseScreen(noRule)!.drafted, true);
});

test('the real 2.1.332 review page has no "Ready to submit" line and stays submit-only', () => {
  const screen = [
    'Review your answers',
    '',
    ' ● Pick fruits?',
    '   → Pear',
    ' ● Which fix do you want?',
    '   → 自定义回答ABC',
    '',
    '❯ 1. Submit answers',
    '  2. Cancel',
  ].join('\n');
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 0, submit: 0 });
});

// ── Old action rows in the transcript must not become the current menu ───────────────
test('an old Next row above the menu never becomes the current submit row', () => {
  const screen = [
    '  Old A',
    '  Old B',
    '❯    Next',
    '',
    'Pick a path',
    '❯ 1. Fast',
    '  2. Safe',
    '  3. Type something.',
  ].join('\n');
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.submit, undefined);
  assert.equal(parsed.submitSelected, false);
  assert.equal(parsed.active, true, 'the current numbered highlight still makes the menu active');
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 2, custom: 2 });
  assert.equal(promptShape(screen, { questions: [question] })!.submit, false);
});

test('an old Submit row above the menu is ignored the same way', () => {
  const screen = [
    '  Old A',
    '  Old B',
    '❯    Submit',
    '',
    'Pick a path',
    '❯ 1. Fast',
    '  2. Safe',
    '  3. Type something.',
  ].join('\n');
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.submit, undefined);
  assert.equal(parsed.submitSelected, false);
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 2, custom: 2 });
  assert.equal(promptShape(screen, { questions: [question] })!.submit, false);
});

test('only the action row below the current block counts when both exist', () => {
  const screen = [
    '  Old A',
    '❯    Next',
    '',
    'Pick some',
    '❯ 1. [ ] A',
    '  2. [ ] B',
    '  3. [ ] Type something',
    '     Submit',
    '  4. Chat about this',
  ].join('\n');
  const parsed = parseScreen(screen)!;
  assert.equal(parsed.submit, 3);
  assert.equal(parsed.submitSelected, false);
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 2, custom: 2, submit: 3 });
});

test('an unnumbered action-only review page still exposes submit 0', () => {
  const screen = 'Review your answers\n\nReady to submit your answers?\n\n❯ Submit answers\n';
  assert.deepEqual(parseQuestionMenu(screen), { current: 0, count: 0, submit: 0 });
});
