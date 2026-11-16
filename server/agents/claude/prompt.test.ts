import assert from 'node:assert/strict';
import test from 'node:test';
import type { InteractionQuestion, Message } from '../../../shared/types.js';
import { claudeIsNoise, claudeNativePrompts, claudeTerminalPrompt } from './prompt.js';

const questions: InteractionQuestion[] = [
  {
    header: 'Scope',
    question: 'Which files should change?',
    options: [
      { label: 'Only server', description: 'Keep the UI untouched' },
      { label: 'UI too' },
    ],
  },
  {
    header: 'Checks',
    question: 'Should tests run?',
    multiSelect: true,
    options: [{ label: 'Unit' }, { label: 'Integration' }],
  },
];

function message(id: string, blocks: Message['blocks'], agentId = 'agent-1'): Message {
  return { id, panelId: 'panel-1', agentId, role: 'assistant', blocks, createdAt: new Date(0).toISOString() };
}

const permissionScreen = [
  'Bash command',
  '  rm -rf dist',
  'Do you want to proceed?',
  '❯ 1. Yes',
  "  2. Yes, and don't ask again for rm commands in /repo",
  '  3. No, and tell Claude what to do differently (esc)',
].join('\n');

const trustScreen = [
  'Do you trust the files in this folder?',
  '  /repo',
  '',
  '❯ 1. Yes, proceed',
  '  2. No, exit',
].join('\n');

test('the latest unanswered AskUserQuestion becomes one native question prompt', () => {
  const prompts = claudeNativePrompts([message('m1', [{ type: 'interaction', id: 'call-1', questions, answered: false }])]);
  assert.equal(prompts.length, 1, 'one interaction should map to one prompt');
  const prompt = prompts[0];
  assert.equal(prompt.kind, 'question', 'a native interaction is a question');
  assert.equal(prompt.source, 'native', 'the source is native');
  assert.equal(prompt.confidence, 'exact', 'native questions are exact');
  assert.equal(prompt.id, 'call-1', 'the prompt keeps the native call id');
  assert.equal(prompt.title, 'Scope', 'the first header titles the card');
  assert.equal(prompt.allowCancel, true, 'native questions can be cancelled');
  assert.equal(prompt.promptId, undefined, 'native prompts do not invent a server prompt id');
  assert.deepEqual(prompt.questions[0], {
    header: 'Scope',
    question: 'Which files should change?',
    options: [
      { label: 'Only server', description: 'Keep the UI untouched' },
      { label: 'UI too' },
    ],
  }, 'the first question keeps header, options and descriptions');
  assert.equal(prompt.questions[1].multiSelect, true, 'multi-select survives the mapping');
  assert.equal(prompt.questions[1].custom, undefined, 'absent custom means free text stays available');
});

test('an answered interaction never revives', () => {
  const prompts = claudeNativePrompts([message('m1', [{ type: 'interaction', id: 'call-1', questions, answered: true }])]);
  assert.deepEqual(prompts, [], 'answered interactions are history');
});

test('only the newest message of each Agent can hold a pending prompt', () => {
  const prompts = claudeNativePrompts([
    message('old', [{ type: 'interaction', id: 'call-old', questions, answered: false }]),
    message('new', [{ type: 'text', text: 'Claude moved on' }]),
  ]);
  assert.deepEqual(prompts, [], 'a newer message without an interaction ends the old asking');
});

test('each Agent contributes its own latest interaction', () => {
  const prompts = claudeNativePrompts([
    message('a-old', [{ type: 'interaction', id: 'call-a1', questions, answered: false }], 'agent-a'),
    message('b-1', [{ type: 'interaction', id: 'call-b1', questions: [questions[0]], answered: false }], 'agent-b'),
    message('a-new', [{ type: 'interaction', id: 'call-a2', questions: [questions[0]], answered: false }], 'agent-a'),
  ]);
  assert.deepEqual(prompts.map(prompt => prompt.id).sort(), ['call-a2', 'call-b1'], 'older per-Agent call is dropped');
});

test('a Claude permission dialog becomes an approval prompt with reason and command', () => {
  const prompt = claudeTerminalPrompt(permissionScreen);
  assert.ok(prompt, 'the permission golden must be detected');
  assert.equal(prompt.kind, 'approval', 'permission dialogs are approvals');
  assert.equal(prompt.source, 'terminal', 'approval comes from the terminal');
  assert.equal(prompt.confidence, 'parsed', 'terminal parsing is parsed confidence');
  assert.equal(prompt.title, 'Claude 请求执行命令', 'the Bash header titles the card');
  assert.match(prompt.context?.reason ?? '', /Do you want to proceed\?/, 'the question line is the reason');
  assert.match(prompt.context?.command ?? '', /rm -rf dist/, 'the command is extracted');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), [
    'Yes',
    "Yes, and don't ask again for rm commands in /repo",
    'No, and tell Claude what to do differently (esc)',
  ], 'all three choices are exposed in order');
  assert.equal(prompt.questions[0].options[2].key, 'esc', 'the printed Escape shortcut is kept');
  assert.equal(prompt.questions[0].custom, false, 'permission dialogs have no free-text row');
  assert.equal(prompt.allowCancel, true, 'a permission dialog can be dismissed');
  assert.equal(prompt.id.length, 16, 'the prompt gets a stable 16-hex id');
});

test('the startup trust gate becomes a trust prompt', () => {
  const prompt = claudeTerminalPrompt(trustScreen);
  assert.ok(prompt, 'the trust golden must be detected');
  assert.equal(prompt.kind, 'trust', 'the startup gate is a trust prompt');
  assert.equal(prompt.allowCancel, true, 'the gate advertises Esc to cancel');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), ['Yes, proceed', 'No, exit'], 'both trust rows are exposed');
});

test('the Claude 2.1.325 safety-check screen becomes an arrow-list trust prompt', () => {
  const screen = [
    ' Accessing workspace:',
    '',
    ' /private/tmp/claude-qa-fixture',
    '',
    ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
    " project, or work from your team). If not, take a moment to review what's in this folder first.",
    '',
    " Claude Code'll be able to read, edit, and execute files here.",
    '',
    ' Security guide',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ].join('\n');
  const prompt = claudeTerminalPrompt(screen);
  assert.ok(prompt, 'the real safety-check screen must be detected');
  assert.equal(prompt.kind, 'trust', 'the safety check is a trust gate');
  assert.equal(prompt.allowCancel, true, 'Esc to cancel is honored');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), ['No, exit', 'Yes, I trust this folder'],
    'options keep screen order so an index names the row the cursor lands on');
  assert.equal(prompt.context?.command, '/private/tmp/claude-qa-fixture', 'the workspace path is extracted');
  assert.match(prompt.context?.reason ?? '', /Quick safety check/, 'the safety question is the reason');
  assert.equal(claudeTerminalPrompt(screen.replace('❯ No, exit', '  No, exit')), null,
    'a trust list without a visible highlight stays a raw terminal card');
});

test('ordinary output and status lines are not prompts', () => {
  assert.equal(claudeTerminalPrompt('Here is the result of the command.\nAll tests passed.'), null, 'output is not a prompt');
  assert.equal(claudeTerminalPrompt('✻ Working… (esc to interrupt)'), null, 'the working spinner is not a prompt');
  assert.equal(claudeIsNoise('✻ Working… (esc to interrupt)'), true, 'the working spinner is noise');
  assert.equal(claudeIsNoise('⏵⏵ accept edits on (shift+tab to cycle)'), true, 'the footer is noise');
  assert.equal(claudeIsNoise('Here is the result of the command.\nAll tests passed.'), false, 'ordinary output is not noise');
  assert.equal(claudeIsNoise(permissionScreen), false, 'a permission dialog is never noise');
  assert.equal(claudeIsNoise(''), true, 'an empty screen is noise');
});

test('empty and malformed input stays null and never throws', () => {
  assert.equal(claudeTerminalPrompt(''), null, 'empty screen is not a prompt');
  assert.equal(claudeTerminalPrompt(undefined as unknown as string), null, 'undefined screen is not a prompt');
  assert.equal(claudeTerminalPrompt('Do you want to proceed?\n  1. Yes\n  2. No'), null,
    'a bare two-row question keeps the legacy raw-terminal card');
  assert.equal(claudeTerminalPrompt('Do you want to proceed?\n❯ 1. Yes\n  2. Yes, always'), null,
    'a dialog without a deny row is not trusted');
  assert.deepEqual(claudeNativePrompts(null as unknown as Message[]), [], 'null messages are an empty list');
  assert.deepEqual(claudeNativePrompts([{ nope: true } as unknown as Message]), [], 'malformed messages are ignored');
  assert.deepEqual(claudeNativePrompts([message('m', [{ type: 'interaction', id: '', questions, answered: false }])]), [],
    'an interaction without an id cannot be answered');
  assert.deepEqual(claudeNativePrompts([message('m', [null as unknown as Message['blocks'][number]])]), [],
    'a null block is ignored');
});
