import assert from 'node:assert/strict';
import test from 'node:test';
import { matchQuestionIndex, normalizeLine, parseQuestionMenu, promptShape, shapeKey } from './question-menu.js';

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
