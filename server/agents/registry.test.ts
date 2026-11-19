import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { agentAdapter, allAdapters } from './index.js';
import { adapterFor, registeredKinds, resetAdapters } from './registry.js';
import type { AgentPrompt, TranscriptParseInput } from './types.js';
import { promptToPendingInput, terminalFallbackPrompt } from './shared/pending.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const CWD = resolve(process.cwd());
const TIME = '2026-10-28T01:00:00.000Z';

/** The adapter boundary receives decoded rows, the same `{ data, line }` records the reader emits. */
const decoded = (rows: object[]) => rows.map((data, index) => ({ data, line: index + 1, offset: index }));

function claudeInput(rows: object[]): TranscriptParseInput {
  return { kind: 'claude', rows: decoded(rows), input: { kind: 'claude', session: { kind: 'id', value: SESSION }, cwd: CWD, agentId: 'agent', panelId: 'panel' } };
}
function codexInput(rows: object[]): TranscriptParseInput {
  return { kind: 'codex', rows: decoded(rows), input: { kind: 'codex', session: { kind: 'id', value: SESSION }, cwd: CWD, agentId: 'agent', panelId: 'panel' } };
}

test('the registry exposes exactly the four supported Agent kinds', () => {
  assert.deepEqual(allAdapters().map(adapter => adapter.kind).sort(), ['claude', 'codex', 'omp', 'pi']);
  assert.deepEqual(registeredKinds().sort(), ['claude', 'codex', 'omp', 'pi']);
  for (const kind of ['claude', 'codex', 'omp', 'pi'] as const) {
    assert.equal(agentAdapter(kind)?.kind, kind, `${kind} resolves to its own adapter`);
    assert.equal(adapterFor(kind), agentAdapter(kind), 'both lookups return the registered adapter');
  }
});

test('an unknown kind yields undefined instead of guessing an adapter', () => {
  assert.equal(agentAdapter('generic'), undefined, 'generic is not an AgentKind');
  assert.equal(agentAdapter('other'), undefined);
  assert.equal(adapterFor('other' as never), undefined);
});

test('resetting the directory re-registers the defaults without IO', () => {
  resetAdapters();
  assert.equal(allAdapters().length, 4, 'defaults come back after a test clears the registry');
  assert.equal(agentAdapter('codex')?.kind, 'codex');
});

test('every adapter degrades empty or malformed rows to unavailable without throwing', () => {
  for (const kind of ['claude', 'codex', 'omp', 'pi'] as const) {
    const adapter = agentAdapter(kind)!;
    const input: TranscriptParseInput = { kind, rows: [], input: { kind, session: { kind: 'id', value: SESSION }, cwd: CWD, agentId: 'agent', panelId: 'panel' } };
    const parsed = adapter.transcript.parse(input);
    assert.equal(parsed.transcript.source, 'unavailable', `${kind} reports an unreadable transcript`);
    assert.ok(parsed.transcript.reason, `${kind} explains why`);
    assert.deepEqual(parsed.transcript.messages, [], `${kind} never invents messages`);
    assert.deepEqual(parsed.prompts, [], `${kind} never invents prompts`);
  }
});

test('Claude native prompts come from AskUserQuestion rows', () => {
  const adapter = agentAdapter('claude')!;
  const rows = [{
    type: 'assistant', sessionId: SESSION, cwd: CWD, timestamp: TIME, uuid: 'assistant-1',
    message: { id: 'assistant-1', role: 'assistant', content: [{
      type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion',
      input: { questions: [{ header: 'Route', question: 'Pick a path', options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }] }] },
    }] },
  }];
  const parsed = adapter.transcript.parse(claudeInput(rows));
  assert.equal(parsed.transcript.source, 'native');
  const [prompt] = parsed.prompts;
  assert.equal(prompt.id, 'ask-1');
  assert.equal(prompt.kind, 'question');
  assert.equal(prompt.source, 'native');
  assert.equal(prompt.confidence, 'exact');
  assert.equal(prompt.title, 'Pick a path');
  assert.deepEqual(prompt.questions, [{
    header: 'Route', question: 'Pick a path',
    options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }],
  }]);
  const block = parsed.transcript.messages[0]?.blocks[0];
  assert.ok(block && block.type === 'interaction', 'the message stream keeps the interaction block');
  assert.equal(block.answered, false);
});

test('Codex exposes request_user_input_async as a native prompt without a duplicate tool row', () => {
  const adapter = agentAdapter('codex')!;
  const rows = [
    { type: 'session_meta', timestamp: TIME, payload: { id: SESSION, cwd: CWD } },
    { type: 'response_item', timestamp: TIME, payload: {
      type: 'custom_tool_call', call_id: 'call-ask', name: 'request_user_input_async',
      input: JSON.stringify({ questions: [{ title: 'Pick one', options: [{ label: 'A' }, { label: 'B', description: 'Second' }] }] }),
    } },
  ];
  const parsed = adapter.transcript.parse(codexInput(rows));
  assert.equal(parsed.transcript.source, 'native');
  const prompt = parsed.prompts.find(item => item.id === 'call-ask');
  assert.ok(prompt, 'the native prompt is exposed');
  assert.equal(prompt.kind, 'question');
  assert.equal(prompt.title, 'Pick one');
  assert.deepEqual(prompt.questions[0]?.options, [{ label: 'A' }, { label: 'B', description: 'Second' }]);
  // The question is rendered as a card from `prompts`; a tool row would duplicate it.
  assert.deepEqual(parsed.transcript.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool'), [],
    'the message stream does not also carry the question call as a tool');
});

test('the Codex queued follow-up footer is noise, not a prompt', () => {
  const terminal = agentAdapter('codex')!.terminal;
  const screen = [
    '• Working (20m 30s • esc to interrupt)',
    '',
    '• Queued follow-up inputs',
    '  ? 1 question',
    '    ⇧← to answer',
  ].join('\n');
  assert.equal(terminal.isNoise(screen), true);
  assert.equal(terminal.isNoise('Do you want to proceed?\n  1. Yes\n  2. No'), false);
  assert.equal(terminal.detectPrompt(screen, { agentStatus: 'queued', inputReady: false }), null);
});

test('Pi trust detection separates answerable, blocking and ordinary screens', () => {
  const terminal = agentAdapter('pi')!.terminal;
  const question = { agentStatus: 'idle' as const, inputReady: false };
  const answerable = terminal.detectPrompt('Trust project folder?\n→ Trust\n  Do not trust\n', question);
  assert.ok(answerable, 'the default Trust row is an answerable prompt');
  assert.equal(answerable.kind, 'trust');
  assert.deepEqual(answerable.questions[0]?.options.map(option => option.label), ['信任此目录']);

  assert.equal(terminal.detectPrompt('Trust project folder?\n  Trust\n  Do not trust\n', question), null, 'a menu without a selected row is not answerable');
  assert.equal(terminal.blocksInput?.('Trust project folder?\n  Trust\n  Do not trust\n'), true, 'but it still blocks input');
  assert.equal(terminal.blocksInput?.('π ready\nType your prompt to continue.'), false);
  assert.equal(terminal.detectPrompt('π ready\nType your prompt to continue.', question), null);
});

test('promptToPendingInput labels cards and exposes the normalized prompt', () => {
  const question: AgentPrompt = {
    id: 'ask', kind: 'question', title: 'Pick', allowCancel: true, source: 'native', confidence: 'exact',
    questions: [{ question: 'Pick one', options: [{ label: 'Yes', key: 'y' }] }],
  };
  assert.deepEqual(promptToPendingInput(question), {
    callId: 'ask',
    kind: 'question',
    questions: [{ question: 'Pick one', options: [{ label: 'Yes', key: 'y' }] }],
    prompt: question,
  });

  const approval: AgentPrompt = {
    id: 'approve', kind: 'approval', title: 'Run command', allowCancel: true, source: 'terminal', confidence: 'parsed',
    context: { reason: 'Needs network', command: 'curl https://example.test' },
    questions: [{ question: 'Run?', options: [{ label: 'Yes', key: 'y' }] }],
  };
  assert.deepEqual(promptToPendingInput(approval), {
    callId: 'approve',
    questions: [{ question: 'Run?', options: [{ label: 'Yes', key: 'y' }] }],
    kind: 'approval',
    context: { reason: 'Needs network', command: 'curl https://example.test' },
    prompt: approval,
  });

  const trust: AgentPrompt = {
    id: 'trust-fingerprint', kind: 'trust', title: 'Pi 需要信任这个项目目录', allowCancel: false, source: 'terminal', confidence: 'parsed',
    questions: [{ header: 'Pi', question: '信任此目录？', custom: false, options: [{ label: '信任此目录' }] }],
  };
  assert.deepEqual(promptToPendingInput(trust, {}, { callId: 'pi-trust' }), {
    callId: 'pi-trust',
    questions: [{ header: 'Pi', question: '信任此目录？', custom: false, options: [{ label: '信任此目录' }] }],
    kind: 'trust',
    prompt: trust,
  });

  const fallback = terminalFallbackPrompt('Do you want to proceed?\n  1. Yes');
  assert.deepEqual(promptToPendingInput(fallback), {
    kind: 'terminal',
    text: 'Do you want to proceed?\n  1. Yes',
    prompt: fallback,
  });

  // Every structured kind names its card; a question no longer relies on "kind absent" meaning question.
  for (const [promptKind, cardKind] of [['question', 'question'], ['plan', 'question'], ['approval', 'approval'], ['trust', 'trust'], ['unknown', 'terminal']] as const) {
    assert.equal(promptToPendingInput({ ...question, kind: promptKind }).kind, cardKind, `${promptKind} becomes an explicit ${cardKind} card`);
  }

  // Identity fields are added only when the caller resolved the current screen.
  assert.deepEqual(promptToPendingInput(question, { promptId: 'p1', contentKey: 'c1', questionIndex: 0 }), {
    callId: 'ask',
    kind: 'question',
    questions: [{ question: 'Pick one', options: [{ label: 'Yes', key: 'y' }] }],
    promptId: 'p1', verified: true, contentKey: 'c1', questionIndex: 0,
    prompt: question,
  });
});
