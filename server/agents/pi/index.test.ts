import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiAdapter, piAdapter, setPiTranscriptParser } from './index.js';
import type { ParsedTranscript, TranscriptParseInput } from '../types.js';

const trustScreen = [
  'Trust project folder?',
  '/workspace',
  '',
  '→ Trust',
  '  Trust parent folder',
  '  Do not trust',
].join('\n');

const input: TranscriptParseInput = {
  kind: 'pi',
  rows: [],
  input: { kind: 'pi', session: { kind: 'id', value: 'pi-session' }, cwd: '/workspace', agentId: 'agent-1', panelId: 'panel-1' },
};

test('the Pi adapter detects the default trust row and its answer', () => {
  assert.equal(piAdapter.kind, 'pi', 'the adapter reports its Agent kind');
  const prompt = piAdapter.terminal.detectPrompt(trustScreen, { agentStatus: 'idle', inputReady: false });
  assert.equal(prompt?.kind, 'trust', 'terminal detection reaches the trust parser');
  assert.equal(piAdapter.terminal.detectPrompt('Trust project folder?\n  Trust\n→ Do not trust', { agentStatus: 'idle', inputReady: false }), null,
    'a moved cursor is not answerable');
  assert.equal(piAdapter.terminal.isNoise('π ready\nenter to send'), true, 'the status screen is noise');
  const execution = piAdapter.answer.begin(prompt!, { option: 0 });
  assert.deepEqual(execution.next({ before: trustScreen, current: trustScreen, sent: [], attempt: 1 }),
    { kind: 'key', value: 'enter' }, 'the adapter answers trust with one Enter');
});

test('the Pi adapter delegates row parsing to parse.ts and degrades malformed rows', () => {
  const rows = [
    { line: 1, data: { type: 'session', id: 'pi-session', cwd: '/workspace', version: 2, timestamp: '2026-01-01T00:00:00.000Z' } },
    { line: 2, data: { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'hello' } } },
  ];
  const result = piAdapter.transcript.parse({ ...input, rows });
  assert.equal(result.transcript.source, 'native', 'valid rows become a native transcript');
  assert.equal(result.transcript.messages.length, 1, 'the message survives the envelope');
  assert.deepEqual(piAdapter.transcript.prompts(result), [], 'Pi has no native structured prompts');

  const failed = piAdapter.transcript.parse({ ...input, rows: [] });
  assert.equal(failed.transcript.source, 'unavailable', 'rows without a session header degrade instead of throwing');
});

test('the Pi transcript parser is injectable by the adapter-core owner', () => {
  const replace: ParsedTranscript = { transcript: { messages: [], source: 'native', model: 'pi-test' }, prompts: [] };
  try {
    setPiTranscriptParser(() => replace);
    assert.equal(piAdapter.transcript.parse(input), replace, 'the injected parser is used');
    setPiTranscriptParser(() => { throw new Error('boom'); });
    assert.equal(piAdapter.transcript.parse(input).transcript.source, 'unavailable', 'a throwing parser degrades safely');
    assert.equal(createPiAdapter(() => replace).transcript.parse(input), replace, 'the factory accepts a parser directly');
  } finally {
    setPiTranscriptParser(null);
  }
  assert.equal(piAdapter.transcript.parse(input).transcript.source, 'unavailable', 'null restores the fallback');
});

test('Pi capabilities never throw on unknown discovery input', () => {
  const capability = piAdapter.capabilities({ available: false, models: [{ id: 'm', name: 'Model' }], reasoning: ['low'] });
  assert.equal(capability.name, 'Pi', 'the capability names the CLI');
  assert.equal(capability.available, false, 'availability is reported');
  assert.equal(capability.supportsSubagents, false, 'Pi does not infer subagents');
  assert.deepEqual(capability.reasoning, ['low'], 'reasoning levels survive');
});
