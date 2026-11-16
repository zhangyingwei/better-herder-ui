import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptParseInput } from '../types.js';
import { codexAdapter, setCodexTranscriptParser } from './index.js';

const rows = [{
  type: 'response_item',
  payload: {
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'call_index',
    arguments: JSON.stringify({ questions: [{ title: '继续吗？', options: ['继续', '停止'] }] }),
  },
}];

const input = { kind: 'codex', rows, input: {}, page: undefined } as unknown as TranscriptParseInput;

const approvalScreen = [
  'Action Required',
  'Reason: Run the tests.',
  'Command: npm test',
  '› 1. Yes, proceed (y)',
  '  2. No (esc)',
].join('\n');

test('the adapter exposes the Codex terminal and answer parsers', () => {
  assert.equal(codexAdapter.kind, 'codex');
  assert.equal(codexAdapter.terminal.detectPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false })?.kind, 'approval');
  assert.equal(codexAdapter.terminal.isNoise('• Queued follow-up inputs\n• Working (1s • esc to interrupt)'), true);
  const prompt = codexAdapter.terminal.detectPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'the terminal parser must return the approval');
  const execution = codexAdapter.answer.begin(prompt, { cancel: true });
  assert.deepEqual(execution.next({ before: approvalScreen, current: approvalScreen, sent: [], attempt: 0 }), { kind: 'key', value: 'esc' });
});

test('capabilities keep Codex models and reasoning without inventing commands', () => {
  const capability = codexAdapter.capabilities({
    available: true,
    models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, { name: 'ignored' }],
    reasoning: ['low', 'high'],
  });
  assert.equal(capability.kind, 'codex');
  assert.equal(capability.name, 'Codex');
  assert.equal(capability.available, true);
  assert.deepEqual(capability.models.map(model => model.id), ['gpt-6.1-sol']);
  assert.deepEqual(capability.reasoning, ['low', 'high']);
  assert.deepEqual(capability.commands, []);
  assert.equal(capability.supportsSubagents, true);
});

test('without a registered parser, parse reports unavailable but still extracts native prompts', (t) => {
  t.after(() => setCodexTranscriptParser(null));
  const parsed = codexAdapter.transcript.parse(input);
  assert.equal(parsed.transcript.source, 'unavailable');
  assert.match(parsed.transcript.reason ?? '', /尚未接入/);
  assert.equal(parsed.prompts.length, 1, 'native prompt extraction does not depend on the row parser');
  assert.equal(parsed.prompts[0].id, 'call_index');
  assert.deepEqual(codexAdapter.transcript.prompts(parsed), parsed.prompts);
});

test('a registered parser is used and native question rows keep their option labels', (t) => {
  t.after(() => setCodexTranscriptParser(null));
  setCodexTranscriptParser(() => ({
    transcript: { messages: [], source: 'native' },
    prompts: [
      { id: 'call_index', kind: 'question', title: 'from parse', questions: [], allowCancel: false, source: 'native', confidence: 'exact' },
      { id: 'call_other', kind: 'question', title: 'other prompt', questions: [], allowCancel: false, source: 'native', confidence: 'exact' },
    ],
  }));
  const parsed = codexAdapter.transcript.parse(input);
  assert.equal(parsed.transcript.source, 'native');
  assert.equal(parsed.prompts.length, 2, 'the shared call id is merged, the distinct prompt is kept');
  const prompted = parsed.prompts.find(prompt => prompt.id === 'call_index');
  assert.ok(prompted, 'the native call prompt is present');
  assert.deepEqual(prompted.questions[0].options.map(option => option.label), ['继续', '停止'], 'string options survive the merge');
  assert.equal(parsed.prompts.some(prompt => prompt.id === 'call_other'), true);
});

test('a throwing parser degrades to an unavailable transcript instead of crashing', (t) => {
  t.after(() => setCodexTranscriptParser(null));
  setCodexTranscriptParser(() => { throw new Error('bad rollout'); });
  const parsed = codexAdapter.transcript.parse(input);
  assert.equal(parsed.transcript.source, 'unavailable');
  assert.match(parsed.transcript.reason ?? '', /bad rollout/);
  assert.equal(parsed.prompts.length, 1, 'native prompts still parse');
});
