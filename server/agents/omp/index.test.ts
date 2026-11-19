import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TranscriptParseInput } from '../types.js';
import type { AgentPrompt } from '../types.js';
import { ompAdapter } from './index.js';

const CWD = '/Users/fixture/omp-project';
const FIXTURE = new URL('../../fixtures/omp/', import.meta.url);

function decoded(name: string) {
  const raw = readFileSync(new URL(name, FIXTURE), 'utf8');
  return raw.trimEnd().split('\n').map((line, index) => ({ data: JSON.parse(line) as Record<string, unknown>, line: index + 1, offset: index }));
}

function inputOf(rows: unknown[] = []): TranscriptParseInput {
  return {
    kind: 'omp', rows, input: { kind: 'omp', session: { kind: 'path', value: `${CWD}/session.jsonl` }, cwd: CWD, agentId: 'agent-1', panelId: 'panel-1' },
  };
}

const trustScreen = ['Trust project folder?', '/workspace', '', '→ Trust', '  Do not trust'].join('\n');

test('the OMP adapter reports its own kind, name and capabilities', () => {
  assert.equal(ompAdapter.kind, 'omp');
  const capability = ompAdapter.capabilities({ available: true, models: [{ id: 'magpie/deepseek/deepseek-flash', name: 'deepseek-flash' }, { id: '' }], reasoning: ['high', 7] as unknown as string[] });
  assert.equal(capability.name, 'OMP');
  assert.equal(capability.kind, 'omp');
  assert.equal(capability.available, true);
  assert.deepEqual(capability.models, [{ id: 'magpie/deepseek/deepseek-flash', name: 'deepseek-flash' }], 'an incomplete model row is dropped');
  assert.deepEqual(capability.reasoning, ['high'], 'only string levels survive');
  assert.deepEqual(capability.commands, [], 'OMP slash commands are not transcribed here');
  assert.equal(capability.supportsSubagents, false, 'subagents are read from the transcript reader, not the runtime');
  assert.equal(ompAdapter.capabilities({ available: false, models: [], reasoning: [] }).available, false);
});

test('the adapter wraps parsed rows in the transcript envelope, active included', () => {
  const native = ompAdapter.transcript.parse(inputOf(decoded('session.jsonl')));
  assert.equal(native.transcript.source, 'native');
  assert.equal(native.transcript.active, false, 'a closed turn is reported as closed');
  assert.equal(native.transcript.model, 'magpie/deepseek/deepseek-flash');
  assert.equal(native.transcript.reasoning, 'high');
  assert.deepEqual(native.transcript.children, []);
  assert.deepEqual(native.prompts, []);
  assert.deepEqual(ompAdapter.transcript.prompts(native), [], 'OMP never invents a question card');

  const open = ompAdapter.transcript.parse(inputOf(decoded('active-user.jsonl')));
  assert.equal(open.transcript.active, true, 'an open turn is reported as open');
});

test('a malformed log degrades to unavailable instead of throwing', () => {
  for (const rows of [[], [{ data: { type: 'title', title: 'x' }, line: 1 }], [{ data: { type: 'session', id: '', version: 3 }, line: 1 }]]) {
    const parsed = ompAdapter.transcript.parse(inputOf(rows));
    assert.equal(parsed.transcript.source, 'unavailable');
    assert.equal(parsed.transcript.reason, '无法解析 OMP 原生会话日志');
    assert.deepEqual(parsed.transcript.messages, []);
    assert.deepEqual(parsed.prompts, []);
  }
  assert.deepEqual(ompAdapter.transcript.prompts(undefined as never), [], 'a missing envelope is still no prompts');
});

test('the terminal side is deliberately generic and the answer reuses the Pi planner', () => {
  const context = { agentStatus: 'idle' as const, inputReady: false };
  assert.equal(ompAdapter.terminal.detectPrompt('Allow tool: bash\n  1. Yes\n  2. No', context), null, 'OMP approval text is not guessed');
  assert.equal(ompAdapter.terminal.isNoise('some status line'), false, 'no OMP screen is claimed as noise');

  const trust: AgentPrompt = {
    id: 'trust', kind: 'trust', title: '信任此目录', allowCancel: false, source: 'terminal', confidence: 'parsed',
    questions: [{ header: 'Pi', question: '信任此目录？', custom: false, options: [{ label: '信任此目录' }] }],
  };
  const execution = ompAdapter.answer.begin(trust, { option: 0 });
  assert.deepEqual(execution.next({ before: trustScreen, current: trustScreen, sent: [], attempt: 1 }),
    { kind: 'key', value: 'enter' }, 'a fallback prompt is answered by the shared Pi planner');
  assert.equal(execution.maxSteps, 12);
});
