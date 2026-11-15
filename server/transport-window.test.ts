import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSnapshot, TRANSPORT_WINDOW, type WindowOffsets } from './transport-window.js';
import type { Agent, Message, Snapshot } from '../shared/types.js';

const message = (id: string, agentId: string, text = id): Message =>
  ({ id, panelId: 'panel', agentId, role: 'assistant', blocks: [{ type: 'text', text }], createdAt: '2026-01-01T00:00:00.000Z' });

const agent = (id: string, identity: string | undefined, kind: Agent['kind'] = 'claude', parentAgentId: string | null = null): Agent => ({
  id, panelId: 'panel', parentAgentId, kind, name: id, status: 'idle', model: '', reasoning: '',
  ...(identity === undefined ? {} : { history: { cursor: 7, hasMore: true, identity } }),
});

const snapshot = (agents: Agent[], messages: Message[]): Snapshot => ({
  projects: [], sessions: [], panels: [], agents, messages, runs: [], pending: [], backgroundTasks: [],
  browserPanes: [], terminalPanes: [], paneOrder: [], ui: {} as Snapshot['ui'], capabilities: [],
  runtime: { name: 'Herdr', version: '1', status: 'ready', detail: '' }, seq: 1,
});

const offsetsFor = (messages: Message[], identity: string) => new Map<string, WindowOffsets>([
  [messages[0].agentId, { identity, offsets: Object.fromEntries(messages.map((item, index) => [item.id, (index + 1) * 1000])) }],
]);

test('the message count cap keeps the newest suffix and moves the cursor', () => {
  const messages = Array.from({ length: 50 }, (_, index) => message(`m${index}`, 'a1'));
  const input = snapshot([agent('a1', 'id-1')], messages);
  const projected = projectSnapshot(input, offsetsFor(messages, 'id-1'), { messages: 10, bytes: Number.POSITIVE_INFINITY });

  assert.deepEqual(projected.messages.map(item => item.id), messages.slice(40).map(item => item.id), 'the newest ten messages remain');
  assert.deepEqual(projected.agents[0].history, { cursor: 41_000, hasMore: true, identity: 'id-1' }, 'the cursor is the oldest kept offset');
});

test('the byte cap keeps a suffix that fits and always keeps one message', () => {
  const messages = Array.from({ length: 8 }, (_, index) => message(`m${index}`, 'a1', `payload-${index}-${'x'.repeat(60)}`));
  const sizes = messages.map(item => Buffer.byteLength(JSON.stringify(item)));
  const byteLimit = sizes.slice(-3).reduce((sum, size) => sum + size, 0);
  const input = snapshot([agent('a1', 'id-1')], messages);
  const projected = projectSnapshot(input, offsetsFor(messages, 'id-1'), { messages: 100, bytes: byteLimit });
  assert.deepEqual(projected.messages.map(item => item.id), ['m5', 'm6', 'm7'], 'the newest suffix within the byte budget remains');
  assert.ok(projected.messages.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0) <= byteLimit);

  const tiny = projectSnapshot(input, offsetsFor(messages, 'id-1'), { messages: 100, bytes: 1 });
  assert.deepEqual(tiny.messages.map(item => item.id), ['m7'], 'one message stays even when it alone exceeds the byte limit');
});

test('synthetic messages stay in place without consuming the budget', () => {
  const messages = [
    message('m0', 'a1'), message('m1', 'a1'),
    message('pending:p1', 'a1', 'provisional'),
    message('m2', 'a1'), message('m3', 'a1'),
    { ...message('a1:terminal', 'a1', 'terminal fallback'), presentation: 'terminal' as const },
  ];
  const offsets = new Map([['a1', { identity: 'id-1', offsets: { m0: 1000, m1: 2000, m2: 3000, m3: 4000 } }]]);
  const projected = projectSnapshot(snapshot([agent('a1', 'id-1')], messages), offsets, { messages: 2, bytes: Number.POSITIVE_INFINITY });
  assert.deepEqual(projected.messages.map(item => item.id), ['pending:p1', 'm2', 'm3', 'a1:terminal'], 'synthetic messages are kept and order is preserved');
  assert.deepEqual(projected.agents[0].history, { cursor: 3000, hasMore: true, identity: 'id-1' }, 'synthetic messages do not move the cursor');
});

test('a message that does not fit ends the window instead of leaving a hole', () => {
  // Newest first: m4 (100 B), m3 (700 B), m2 (700 B), m1 (100 B), m0 (100 B).
  const sizes = [100, 100, 700, 700, 100];
  const messages = sizes.map((size, index) => message(`m${index}`, 'a1', `m${index}-${'x'.repeat(size)}`));
  const bytes = messages.map(item => Buffer.byteLength(JSON.stringify(item)));
  const limit = bytes[4] + bytes[3]; // m4 + m3 fit; m2 must stop the walk.
  const offsets = new Map([['a1', { identity: 'id-1', offsets: Object.fromEntries(messages.map((item, index) => [item.id, (index + 1) * 1000])) }]]);
  const projected = projectSnapshot(snapshot([agent('a1', 'id-1')], messages), offsets, { messages: 100, bytes: limit });

  assert.deepEqual(projected.messages.map(item => item.id), ['m3', 'm4'], 'the kept messages are one contiguous newest suffix');
  assert.deepEqual(projected.agents[0].history, { cursor: 4000, hasMore: true, identity: 'id-1' });
  // Paging before the cursor returns every older message, so the window plus pages has no hole.
  const older = messages.filter(item => offsets.get('a1')!.offsets[item.id] < 4000).map(item => item.id);
  assert.deepEqual([...projected.messages.map(item => item.id), ...older].sort(), messages.map(item => item.id).sort(), 'window plus pages covers every message without a gap');
});

test('subagent windows are bounded without inventing a history field', () => {
  const messages = Array.from({ length: 12 }, (_, index) => message(`c${index}`, 'child-1'));
  const offsets = new Map([['child-1', { identity: 'parent:subagent:child-1:stamp-1', offsets: Object.fromEntries(messages.map((item, index) => [item.id, (index + 1) * 1000])) }]]);
  const input = snapshot([agent('child-1', undefined, 'claude', 'parent')], messages);
  const projected = projectSnapshot(input, offsets, TRANSPORT_WINDOW, { messages: 3, bytes: Number.POSITIVE_INFINITY });

  assert.deepEqual(projected.messages.map(item => item.id), ['c9', 'c10', 'c11'], 'the subagent keeps its newest suffix');
  assert.equal(projected.agents[0].history, undefined, 'a subagent never gains a paging cursor');
  assert.equal(input.messages.length, 12, 'the input snapshot is unchanged');
});

test('top-level and subagent windows use their own limits', () => {
  const top = Array.from({ length: 6 }, (_, index) => message(`t${index}`, 'top'));
  const child = Array.from({ length: 6 }, (_, index) => message(`c${index}`, 'child'));
  const offsets = new Map([
    ['top', { identity: 'id-top', offsets: Object.fromEntries(top.map((item, index) => [item.id, (index + 1) * 1000])) }],
    ['child', { identity: 'id-child', offsets: Object.fromEntries(child.map((item, index) => [item.id, (index + 1) * 1000])) }],
  ]);
  const input = snapshot([agent('top', 'id-top'), agent('child', undefined, 'claude', 'top')], [...top, ...child]);
  const projected = projectSnapshot(input, offsets, { messages: 5, bytes: Number.POSITIVE_INFINITY }, { messages: 2, bytes: Number.POSITIVE_INFINITY });
  assert.deepEqual(projected.messages.filter(item => item.agentId === 'top').map(item => item.id), ['t1', 't2', 't3', 't4', 't5'], 'the top-level window uses its own count');
  assert.deepEqual(projected.messages.filter(item => item.agentId === 'child').map(item => item.id), ['c4', 'c5'], 'the subagent window uses its own count');
});

test('Codex and identity mismatches are never trimmed', () => {
  const messages = Array.from({ length: 5 }, (_, index) => message(`m${index}`, 'a1'));
  const codex = snapshot([agent('a1', 'id-1', 'codex')], messages);
  assert.equal(projectSnapshot(codex, offsetsFor(messages, 'id-1'), { messages: 1, bytes: 1 }), codex, 'Codex keeps its full transcript');

  const mismatch = snapshot([agent('a1', 'id-new')], messages);
  assert.equal(projectSnapshot(mismatch, offsetsFor(messages, 'id-old'), { messages: 1, bytes: 1 }), mismatch, 'a stale identity is never cut');

  const childWithoutOffsets = snapshot([agent('child', undefined, 'claude', 'parent')], messages);
  assert.equal(projectSnapshot(childWithoutOffsets, new Map(), { messages: 1, bytes: 1 }), childWithoutOffsets, 'a subagent without offsets is untouched');
});

test('an Agent without offsets cannot advertise a cursor and is left alone', () => {
  const messages = [message('m0', 'a1'), message('m1', 'a1')];
  const input = snapshot([agent('a1', 'id-1')], messages);
  const empty = new Map([['a1', { identity: 'id-1', offsets: {} }]]);
  assert.equal(projectSnapshot(input, empty, { messages: 1, bytes: 1 }), input);
  const noAgent = snapshot([agent('a1', undefined)], messages);
  assert.equal(projectSnapshot(noAgent, offsetsFor(messages, 'id-1'), { messages: 1, bytes: 1 }), noAgent);
});

test('projection never mutates its input', () => {
  const messages = Array.from({ length: 6 }, (_, index) => message(`m${index}`, 'a1'));
  const input = snapshot([agent('a1', 'id-1')], messages);
  const before = structuredClone(input);
  projectSnapshot(input, offsetsFor(messages, 'id-1'), { messages: 2, bytes: Number.POSITIVE_INFINITY });
  assert.deepEqual(input, before, 'the input snapshot is unchanged');
});

test('a real-sized transcript shrinks by an order of magnitude', () => {
  const messages = Array.from({ length: 3000 }, (_, index) => message(`m${index}`, 'a1', `第 ${index} 条消息 ${'内容'.repeat(120)}`));
  const input = snapshot([agent('a1', 'id-1')], messages);
  const projected = projectSnapshot(input, offsetsFor(messages, 'id-1'), TRANSPORT_WINDOW);
  assert.ok(projected.messages.length <= TRANSPORT_WINDOW.messages, 'the count stays within the window');
  const wire = Buffer.byteLength(JSON.stringify(projected.messages));
  assert.ok(wire <= TRANSPORT_WINDOW.bytes, `the projected messages fit the byte window (${wire} B)`);
  const full = Buffer.byteLength(JSON.stringify(messages));
  assert.ok(wire * 10 < full, `the transport payload shrinks substantially (${wire} B vs ${full} B)`);
});

test('a message order that disagrees with offsets disables trimming', () => {
  const messages = Array.from({ length: 5 }, (_, index) => message(`m${index}`, 'a1'));
  // The array walks newest first, but its records are reversed in the file.
  const offsets = new Map([['a1', { identity: 'id-1', offsets: { m0: 4000, m1: 3000, m2: 2000, m3: 1000, m4: 0 } }]]);
  const input = snapshot([agent('a1', 'id-1')], messages);
  assert.equal(projectSnapshot(input, offsets, { messages: 2, bytes: Number.POSITIVE_INFINITY }), input, 'an offset order that disagrees with the array keeps every message');
});

test('user anchors survive even when their messages are trimmed', () => {
  const messages = Array.from({ length: 40 }, (_, index) => ({
    ...message(`m${index}`, 'a1'),
    role: index % 4 === 0 ? 'user' as const : 'assistant' as const,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
  const input = snapshot([agent('a1', 'id-1')], messages);
  const projected = projectSnapshot(input, offsetsFor(messages, 'id-1'), { messages: 10, bytes: Number.POSITIVE_INFINITY });
  const anchors = projected.agents[0].history?.anchors ?? [];
  assert.deepEqual(anchors.map(anchor => anchor.id), messages.filter(item => item.role === 'user').map(item => item.id), 'every prompt keeps an anchor');
  assert.ok(!projected.messages.some(item => item.id === 'm0'), 'the first prompt is outside the message window');
  assert.equal(anchors.find(anchor => anchor.id === 'm0')?.text, 'm0', 'its anchor still carries the quote');
});

test('a teammate envelope becomes its sender in the rail quote', () => {
  const envelope = 'Another Claude session sent a message:\n<teammate-message teammate_id="go-agent-research" color="blue" summary="调研完成">\n调研结果全文\n</teammate-message>';
  const prompt: Message = { ...message('m0', 'a1'), role: 'user', blocks: [{ type: 'text', text: envelope }] };
  const input = snapshot([agent('a1', 'id-1')], [prompt]);
  const projected = projectSnapshot(input, offsetsFor(input.messages, 'id-1'), { messages: 100, bytes: Number.POSITIVE_INFINITY });
  assert.equal(projected.agents[0].history?.anchors?.[0].text, '来自 go-agent-research 的消息', 'the rail names the sender, not the transport');
});

test('untrimmed Agents still expose anchors and non-Claude/child Agents do not', () => {
  const messages = Array.from({ length: 4 }, (_, index) => ({
    ...message(`m${index}`, 'a1'),
    role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
  }));
  const untrimmed = projectSnapshot(snapshot([agent('a1', 'id-1')], messages), offsetsFor(messages, 'id-1'), { messages: 100, bytes: Number.POSITIVE_INFINITY });
  assert.deepEqual(untrimmed.agents[0].history?.anchors?.map(anchor => anchor.id), ['m0', 'm2'], 'a small session still carries anchors');

  const codex = projectSnapshot(snapshot([agent('a1', 'id-1', 'codex')], messages), offsetsFor(messages, 'id-1'), { messages: 1, bytes: 1 });
  assert.equal(codex.agents[0].history?.anchors, undefined, 'Codex has no rail anchors');

  const child = projectSnapshot(snapshot([agent('child', undefined, 'claude', 'parent')], messages), new Map(), { messages: 1, bytes: 1 });
  assert.equal(child.agents[0].history?.anchors, undefined, 'a subagent has no rail anchors');
});
