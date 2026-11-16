import assert from 'node:assert/strict';
import test from 'node:test';
import type { InteractionQuestion, Message } from '../../../shared/types.js';
import { claudeAdapter, createClaudeAdapter, setClaudeTranscriptParser } from './index.js';
import type { AgentPrompt, ParsedTranscript, TranscriptParseInput } from '../types.js';

const questions: InteractionQuestion[] = [{
  header: 'Scope',
  question: 'Which files should change?',
  options: [{ label: 'Only server' }, { label: 'UI too' }],
}];

const message: Message = {
  id: 'm1', panelId: 'panel-1', agentId: 'agent-1', role: 'assistant', createdAt: new Date(0).toISOString(),
  blocks: [{ type: 'interaction', id: 'call-1', questions, answered: false }],
};

const parsed: ParsedTranscript = { transcript: { messages: [message], source: 'native' }, prompts: [] };
const input: TranscriptParseInput = {
  kind: 'claude',
  rows: [],
  input: { kind: 'claude', session: { kind: 'id', value: 's' }, cwd: '/repo', agentId: 'agent-1', panelId: 'panel-1' },
};

test('the Claude adapter exposes prompt, terminal and answer behavior', () => {
  assert.equal(claudeAdapter.kind, 'claude', 'the adapter reports its Agent kind');
  const permission = [
    'Bash command',
    '  npm test',
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No, and tell Claude what to do differently (esc)',
  ].join('\n');
  const prompt = claudeAdapter.terminal.detectPrompt(permission, { agentStatus: 'running', inputReady: false });
  assert.equal(prompt?.kind, 'approval', 'terminal detection reaches the approval parser');
  assert.equal(claudeAdapter.terminal.detectPrompt('all good', { agentStatus: 'running', inputReady: true }), null,
    'ordinary output stays null');
  assert.equal(claudeAdapter.terminal.isNoise('✻ Working… (esc to interrupt)'), true, 'the working line is noise');
  assert.deepEqual(claudeAdapter.transcript.prompts(parsed).map(item => item.id), ['call-1'],
    'native interaction prompts are extracted from the parsed transcript');
  const execution = claudeAdapter.answer.begin(prompt!, { option: 0 });
  assert.equal(execution.expect.kind, 'prompt-gone', 'the adapter returns an answer execution');
});

test('the Claude adapter delegates row parsing to parse.ts and degrades malformed rows', () => {
  const rows = [
    { line: 1, data: { type: 'user', sessionId: 's', cwd: '/repo', message: { role: 'user', content: 'hello' } } },
    { line: 2, data: { type: 'assistant', sessionId: 's', cwd: '/repo', message: { role: 'assistant', id: 'a1', model: 'claude-test', content: [{ type: 'text', text: 'hi' }] } } },
  ];
  const result = claudeAdapter.transcript.parse({ ...input, rows });
  assert.equal(result.transcript.source, 'native', 'valid rows become a native transcript');
  assert.equal(result.transcript.messages.length, 2, 'both rows survive the envelope');
  assert.equal(result.transcript.model, 'claude-test', 'the model footer survives the envelope');

  const failed = claudeAdapter.transcript.parse({ ...input, rows: [] });
  assert.equal(failed.transcript.source, 'unavailable', 'rows without a valid session degrade instead of throwing');
  assert.deepEqual(failed.prompts, [], 'the fallback carries no invented prompts');
});

test('the Claude transcript parser is injectable by the adapter-core owner', () => {
  const replace: ParsedTranscript = {
    transcript: { messages: [], source: 'native', model: 'claude-test' },
    prompts: [{ id: 'p1', kind: 'question', title: 't', questions: [], allowCancel: true, source: 'native', confidence: 'exact' }],
  };
  try {
    setClaudeTranscriptParser(() => replace);
    assert.equal(claudeAdapter.transcript.parse(input), replace, 'the injected parser is used');
    setClaudeTranscriptParser(() => { throw new Error('boom'); });
    const failed = claudeAdapter.transcript.parse(input);
    assert.equal(failed.transcript.source, 'unavailable', 'a throwing parser degrades instead of propagating');
    const custom = createClaudeAdapter(() => replace);
    assert.equal(custom.transcript.parse(input), replace, 'the factory accepts a parser directly');
  } finally {
    setClaudeTranscriptParser(null);
  }
  assert.equal(claudeAdapter.transcript.parse(input).transcript.source, 'unavailable', 'null restores the fallback');
});

test('Claude capabilities never throw on unknown discovery input', () => {
  const capability = claudeAdapter.capabilities({ available: true, models: [{ id: 'opus', name: 'Opus' }, null, {}], reasoning: ['high', 3] as unknown as string[] });
  assert.equal(capability.kind, 'claude', 'the capability keeps the kind');
  assert.equal(capability.name, 'Claude Code', 'the capability names the CLI');
  assert.deepEqual(capability.models.map(model => model.id), ['opus'], 'only valid models survive');
  assert.deepEqual(capability.reasoning, ['high'], 'only string reasoning levels survive');
  assert.equal(capability.supportsSubagents, true, 'Claude supports subagents');
});

test('Claude prompt extraction tolerates a parsed transcript without prompts', () => {
  const prompts: AgentPrompt[] = claudeAdapter.transcript.prompts({ transcript: { messages: [], source: 'native' }, prompts: undefined as unknown as AgentPrompt[] });
  assert.deepEqual(prompts, [], 'a missing prompts list is not an error');
  assert.deepEqual(claudeAdapter.transcript.prompts(undefined as unknown as ParsedTranscript), [], 'a null parse result is an empty list');
});
