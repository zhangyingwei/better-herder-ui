import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { TranscriptInput } from '../../transcripts.js';
import { TranscriptError, type RecordLine } from '../shared/transcript.js';
import { parseOmpTranscript } from './parse.js';

/** The fixtures name their own project so a header check is testable without a temp directory. */
const CWD = '/Users/fixture/omp-project';
const FIXTURE = new URL('../../fixtures/omp/', import.meta.url);

/** Decode one fixture the way the reader does; `__CWD__`/`__PARENT__` stay for path-dependent tests. */
function rows(name: string, replacements: Record<string, string> = {}): RecordLine[] {
  let raw = readFileSync(new URL(name, FIXTURE), 'utf8');
  for (const [from, to] of Object.entries(replacements)) raw = raw.split(from).join(to);
  return raw.trimEnd().split('\n').map((line, index) => ({ data: JSON.parse(line) as Record<string, unknown>, line: index + 1, offset: index }));
}

function inputOf(overrides: Partial<TranscriptInput> = {}): TranscriptInput {
  return {
    kind: 'omp', session: { kind: 'path', value: `${CWD}/2026-11-19T13-00-01-000Z_11111111-1111-4111-8111-111111111111.jsonl` },
    cwd: CWD, agentId: 'agent-1', panelId: 'panel-1', ...overrides,
  };
}

/** Every rejection is one short Chinese sentence; a log or a user string never reaches it. */
function rejects(records: RecordLine[], input = inputOf()): string {
  try {
    parseOmpTranscript(records, input);
  } catch (error) {
    assert.ok(error instanceof TranscriptError, 'a malformed log fails with TranscriptError');
    return error.message;
  }
  assert.fail('the malformed log was accepted');
}

test('a title record before the session header still yields the active branch', () => {
  const parsed = parseOmpTranscript(rows('session.jsonl'), inputOf());
  assert.deepEqual(parsed.messages.map(message => [message.id, message.role]), [['u1', 'user'], ['a1', 'assistant'], ['a2', 'assistant']]);
  assert.deepEqual(parsed.messages[1].blocks, [
    { type: 'thinking', text: '先读图片' },
    { type: 'text', text: '我来读一下。' },
    { type: 'tool', id: 'call_1', name: 'read', target: `${CWD}/shot.png`, status: 'done' },
    { type: 'image', path: `${CWD}/shot.png`, toolId: 'call_1' },
  ], 'the assistant blocks keep their order and the picture pairs through the shared collector');
  assert.deepEqual(parsed.messages[2].blocks, [{ type: 'text', text: '图片里是任务列表。' }]);
  assert.equal(parsed.model, 'magpie/deepseek/deepseek-flash', 'the OMP routing id is the model');
  assert.equal(parsed.reasoning, 'high', 'thinking_level_change sets the level');
  assert.deepEqual(parsed.prompts, [], 'OMP native logs carry no structured question');
  assert.equal(parsed.active, false, 'a trailing assistant answer closes the turn');
});

test('a lone dot placeholder on a tool-only turn is not rendered as answer text', () => {
  const session = '33333333-3333-4333-8333-333333333333';
  const records: RecordLine[] = [
    { data: { type: 'session', version: 3, id: session, timestamp: '2026-11-19T13:00:01.000Z', cwd: CWD }, line: 1, offset: 0 },
    { data: { type: 'message', id: 'u1', parentId: null, timestamp: '2026-11-19T13:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: '.' }] } }, line: 2, offset: 100 },
    { data: { type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-11-19T13:00:03.000Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '先读文件' }, { type: 'text', text: '.' }, { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: `${CWD}/shot.png` } }] } }, line: 3, offset: 200 },
    { data: { type: 'message', id: 'r1', parentId: 'a1', timestamp: '2026-11-19T13:00:03.500Z', message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', content: [{ type: 'text', text: 'ok' }], isError: false } }, line: 4, offset: 300 },
    { data: { type: 'message', id: 'a2', parentId: 'r1', timestamp: '2026-11-19T13:00:04.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '完成' }] } }, line: 5, offset: 400 },
  ];
  const parsed = parseOmpTranscript(records, inputOf({ session: { kind: 'id', value: session } }));
  assert.deepEqual(parsed.messages.map(message => [message.id, message.role]), [['u1', 'user'], ['a1', 'assistant'], ['a2', 'assistant']]);
  assert.deepEqual(parsed.messages[1].blocks, [
    { type: 'thinking', text: '先读文件' },
    { type: 'tool', id: 'call_1', name: 'read', target: `${CWD}/shot.png`, status: 'done' },
    { type: 'image', path: `${CWD}/shot.png`, toolId: 'call_1' },
  ], 'the placeholder is gone and the step stays process-only');
  assert.deepEqual(parsed.messages[0].blocks, [{ type: 'text', text: '.' }], 'a dot the person typed is kept');
});

test('Pi-shaped model_change is read as well as the OMP routing id', () => {
  const parsed = parseOmpTranscript(rows('pi-model-change.jsonl'), inputOf({ session: { kind: 'id', value: '22222222-2222-4222-8222-222222222222' } }));
  assert.equal(parsed.model, 'magpie/deepseek/deepseek-flash');
  assert.equal(parsed.reasoning, 'low');
  assert.deepEqual(parsed.messages.map(message => message.role), ['user', 'assistant']);
});

test('only the parent chain of the last entry is projected', () => {
  const parsed = parseOmpTranscript(rows('branch.jsonl'), inputOf());
  assert.deepEqual(parsed.messages.map(message => message.id), ['u1', 'u2', 'a2']);
  assert.ok(!JSON.stringify(parsed.messages).includes('ABANDONED_BRANCH'), 'the abandoned branch is dropped');
  assert.ok(!JSON.stringify(parsed.messages).includes('call_x'), 'its unanswered tool call is dropped too');
  assert.equal(parsed.active, false, 'a pending call on another branch does not keep this turn open');
});

test('active is derived from the four turn-open shapes and nothing else', () => {
  const cases: [string, boolean][] = [
    ['active-user.jsonl', true],
    ['active-tool-result.jsonl', true],
    ['active-unpaired-call.jsonl', true],
    ['active-tool-execution.jsonl', true],
    ['session.jsonl', false],
    ['branch.jsonl', false],
  ];
  for (const [name, expected] of cases) {
    assert.equal(parseOmpTranscript(rows(name), inputOf()).active, expected, `${name} is ${expected ? 'open' : 'closed'}`);
  }
});

test('a paired tool call no longer keeps the turn open', () => {
  const parsed = parseOmpTranscript(rows('active-tool-result.jsonl'), inputOf());
  const tools = parsed.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool');
  assert.deepEqual(tools.map(block => [block.name, block.target, block.status]), [['bash', 'ls', 'done']]);
  // The result row is the leaf, so this turn is still open; once an answer follows it closes.
  const closed = parseOmpTranscript([
    ...rows('active-tool-result.jsonl'),
    { data: { type: 'message', id: 'a2', parentId: 'r1', timestamp: '2026-11-19T13:30:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '好了' }] } }, line: 9, offset: 900 },
  ], inputOf());
  assert.equal(closed.active, false);
});

test('OMP tools that only carry an intent (`arguments.i`) still get a card target', () => {
  const parsed = parseOmpTranscript(rows('intent.jsonl'), inputOf());
  const tools = parsed.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool');
  assert.deepEqual(tools.map(block => [block.name, block.target, block.status]), [
    ['task', 'Delegating the transcript renderer', 'done'],
    ['todo', 'Tracking the three phases', 'done'],
    // A call that already has a shared target field keeps it; the intent never overrides it.
    ['bash', 'ls -la', 'done'],
    ['ask', 'Confirming the release route', 'done'],
  ]);
});

test('a trailing metadata row does not close an open turn', () => {
  const header = { data: { type: 'session', id: '11111111-1111-4111-8111-111111111111', version: 3, cwd: CWD }, line: 1, offset: 0 };
  const row = (type: string, id: string, parentId: string | null, data: object = {}) => ({ data: { type, id, parentId, timestamp: '2026-11-19T13:00:00.000Z', ...data }, line: 2, offset: 100 });
  const user = row('message', 'u1', null, { message: { role: 'user', content: '跑一下' } });
  const answer = row('message', 'a1', 'u1', { message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] } });
  const pending = row('message', 'a2', 'u1', { message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'sleep 1' } }] } });

  assert.equal(parseOmpTranscript([header, user, answer, row('model_usage', 'x1', 'a1')], inputOf()).active, false,
    'a finished answer stays finished when usage is written afterwards');
  assert.equal(parseOmpTranscript([header, user, pending, row('title_change', 'x2', 'a2')], inputOf()).active, true,
    'an unanswered tool call survives a trailing title change');
  assert.equal(parseOmpTranscript([header, user, row('model_usage', 'x3', 'u1')], inputOf()).active, true,
    'a running turn is not hidden by the usage row OMP writes mid-turn');
  assert.equal(parseOmpTranscript([header, row('model_change', 'm0', null, { model: 'magpie/deepseek/deepseek-flash' }), row('custom', 'c1', 'm0', { customType: 'date-cwd-reminder' })], inputOf()).active, false,
    'a branch with no message and no tool start is not an open turn');

  // `session_exit` is a terminal marker, not incidental metadata: an aborted turn is over.
  const result = row('message', 'r1', 'a2', { message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'bash', content: [{ type: 'text', text: 'a.ts' }] } });
  assert.equal(parseOmpTranscript([header, user, pending, result, row('custom', 'x4', 'r1', { customType: 'session_exit', data: { reason: 'dispose', kind: 'normal' } })], inputOf()).active, false,
    'an exited session never reports a running turn');
});

test('foreign cwd, foreign id and unsupported versions are rejected', () => {
  const records = rows('session.jsonl');
  assert.match(rejects(records, inputOf({ cwd: '/Users/fixture/other-project' })), /会话头/);
  assert.match(rejects(records, inputOf({ session: { kind: 'id', value: '99999999-9999-4999-8999-999999999999' } })), /会话头/);
  const unsupported = records.map(row => row.data.type === 'session' ? { ...row, data: { ...row.data, version: 4 } } : row);
  assert.match(rejects(unsupported), /会话头/);
  assert.match(rejects(records.map(row => row.data.type === 'session' ? { ...row, data: { ...row.data, id: '' } } : row)), /会话头/);
});

test('a log without a session header, or without anything recognizable, fails', () => {
  assert.match(rejects(rows('session.jsonl').slice(0, 1)), /缺少会话头/, 'a lone title record is not a session');
  assert.match(rejects([
    { data: { type: 'session', id: '11111111-1111-4111-8111-111111111111', version: 3, cwd: CWD }, line: 1, offset: 0 },
    { data: { type: 'mystery', id: 'x', parentId: null }, line: 2, offset: 100 },
  ]), /无法识别/);
});

test('duplicate ids, a missing parent and a cycle never merge branches', () => {
  const header = { data: { type: 'session', id: '11111111-1111-4111-8111-111111111111', version: 3, cwd: CWD }, line: 1, offset: 0 };
  const entry = (id: string, parentId: string | null) => ({ data: { type: 'message', id, parentId, message: { role: 'user', content: 'x' } }, line: 2, offset: 100 });
  assert.match(rejects([header, entry('dup', null), entry('dup', null)]), /分支链/);
  assert.match(rejects([header, entry('orphan', 'missing')]), /分支链/);
  assert.match(rejects([header, entry('a', 'b'), entry('b', 'a')]), /分支链/);
});

test('a subagent file is parsed through its own path without the parent id', () => {
  const parsed = parseOmpTranscript(rows('subagent.jsonl', { __CWD__: CWD, __PARENT__: `${CWD}/2026-11-19T13-00-01-000Z_11111111-1111-4111-8111-111111111111.jsonl` }),
    inputOf({ session: { kind: 'path', value: `${CWD}/2026-11-19T13-00-01-000Z_11111111-1111-4111-8111-111111111111/Subagent.jsonl` } }));
  assert.deepEqual(parsed.messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(parsed.active, false);
  assert.equal(parsed.reasoning, 'medium');
});

test('a symlinked cwd spelling still matches the canonical Agent cwd', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-omp-parse-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const real = join(base, 'project');
  const link = join(base, 'linked-project');
  mkdirSync(real);
  try { symlinkSync(real, link, 'dir'); } catch { t.skip('symlinks are not available'); return; }
  // OMP records the logical path the terminal was started with; Herdr reports the real one.
  const parsed = parseOmpTranscript(rows('session.jsonl', { [CWD]: link }), inputOf({ cwd: real }));
  assert.deepEqual(parsed.messages.map(message => message.role), ['user', 'assistant', 'assistant']);
  assert.equal(parsed.model, 'magpie/deepseek/deepseek-flash');
});
