import assert from 'node:assert/strict';
import test from 'node:test';
import { piIsNoise, piTerminalPrompt, piTrustPrompt } from './prompt.js';

const trustScreen = [
  'Trust project folder?',
  '/workspace',
  '',
  '→ Trust',
  '  Trust parent folder',
  '  Do not trust',
  '',
  '↑↓ navigate  enter select',
].join('\n');

const movedCursor = [
  'Trust project folder?',
  '/workspace',
  '',
  '  Trust',
  '  Trust parent folder',
  '→ Do not trust',
].join('\n');

test('Pi trust with the default row selected becomes one trust prompt', () => {
  const prompt = piTrustPrompt(trustScreen);
  assert.ok(prompt, 'the default trust row must be detected');
  assert.equal(prompt.kind, 'trust', 'the gate is a trust prompt');
  assert.equal(prompt.source, 'terminal', 'Pi trust comes from the terminal');
  assert.equal(prompt.confidence, 'parsed', 'terminal parsing is parsed confidence');
  assert.equal(prompt.allowCancel, true, 'Pi trust keeps the existing cancel behavior');
  assert.equal(prompt.context?.command, '/workspace', 'the project path is kept as context');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), ['信任此目录'], 'only the default Trust row is offered');
  assert.equal(prompt.questions[0].question, 'Pi 需要信任这个项目目录才能开始', 'the existing wording is preserved');
  assert.equal(prompt.questions[0].header, 'Pi', 'the existing header is preserved');
});

test('Pi trust without the default row never becomes an answerable prompt', () => {
  assert.equal(piTrustPrompt(movedCursor), null, 'a moved cursor must fall back to Herdr');
  assert.equal(piTrustPrompt('Trust project folder?\n  Trust\n  Do not trust'), null, 'a menu without a selected row is not answerable');
  assert.equal(piTrustPrompt('Trust project folder?\n→ Trust parent folder\n  Do not trust'), null, 'a different default row is not Trust');
});

test('other Pi screens are not trust prompts', () => {
  assert.equal(piTrustPrompt('π ready\nType your prompt to continue.'), null, 'the welcome screen is not a prompt');
  assert.equal(piTerminalPrompt('Here is the output.\nDone.'), null, 'ordinary output is not a prompt');
  assert.equal(piTerminalPrompt(''), null, 'an empty screen is not a prompt');
  assert.equal(piTrustPrompt(undefined as unknown as string), null, 'undefined input never throws');
});

test('a recognizable Pi approval dialog becomes an approval prompt', () => {
  const prompt = piTerminalPrompt('Allow this command?\n❯ 1. Yes\n  2. No');
  assert.ok(prompt, 'an allow/deny dialog must parse');
  assert.equal(prompt.kind, 'approval', 'the dialog is an approval');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), ['Yes', 'No'], 'both rows are exposed');
});

test('Pi status lines are noise and output is not', () => {
  assert.equal(piIsNoise('π ready\nenter to send'), true, 'the welcome/status screen is noise');
  assert.equal(piIsNoise('Here is the output.\nDone.'), false, 'ordinary output is not noise');
  assert.equal(piIsNoise(trustScreen), false, 'a trust menu is never noise');
  assert.equal(piIsNoise(''), true, 'an empty screen is noise');
});
