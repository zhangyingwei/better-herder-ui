import test from 'node:test';
import assert from 'node:assert/strict';
import { addAgent, addPanel, addSession, applyEvent, mergeMessage, rebaseSnapshot } from '../src/state.js';
import type { Snapshot, StateEvent } from '../shared/types.js';
test('replayed event is idempotent and independent messages retain ownership', () => {
  const state = { seq: 0, messages: [] } as unknown as Snapshot;
  const record = { id: 'm1', panelId: 'p1', agentId: 'a1', role: 'assistant' as const, blocks: [{ type: 'text' as const, text: 'Hi' }], createdAt: '' };
  const e = { seq: 1, type: 'upsert' as const, entity: 'messages' as const, record };
  const next = applyEvent(state, e);
  assert.equal(applyEvent(next, e), next);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].agentId, 'a1');
});

test('history pages arriving after the live tail are inserted chronologically', () => {
  const message = (id: string, createdAt: string) => ({ id, panelId: 'p1', agentId: 'a1', role: 'user' as const, blocks: [{ type: 'text' as const, text: id }], createdAt });
  const state = { seq: 1, messages: [message('newer', '2026-10-28T12:00:00.000Z')] } as unknown as Snapshot;
  const event = { seq: 2, type: 'upsert' as const, entity: 'messages' as const, record: message('older', '2026-10-28T11:00:00.000Z') };
  const next = applyEvent(state, event);
  assert.deepEqual(next.messages.map(item => item.id), ['older', 'newer']);
  assert.deepEqual(applyEvent(next, { ...event, seq: 3, record: message('newest', '2026-10-28T13:00:00.000Z') }).messages.map(item => item.id), ['older', 'newer', 'newest']);
});

test('a panes event replaces only pane metadata and respects the sequence', () => {
  const state = {
    seq: 4,
    messages: [{ id: 'm1' }],
    browserPanes: [{ id: 'old-browser' }],
    terminalPanes: [{ id: 'old-terminal' }],
    paneOrder: ['old-browser', 'old-terminal'],
    runtime: { name: 'Herdr' },
  } as unknown as Snapshot;
  const event = {
    seq: 5, type: 'panes' as const,
    browserPanes: [{ id: 'new-browser' }], terminalPanes: [{ id: 'new-terminal' }], paneOrder: ['new-browser', 'new-terminal'],
  } as unknown as StateEvent;

  const next = applyEvent(state, event);
  assert.deepEqual(next.browserPanes, [{ id: 'new-browser' }], 'panes replaces the browser pane list');
  assert.deepEqual(next.terminalPanes, [{ id: 'new-terminal' }], 'panes replaces the terminal pane list');
  assert.deepEqual(next.paneOrder, ['new-browser', 'new-terminal'], 'panes replaces the pane order');
  assert.deepEqual(next.messages, state.messages, 'panes leaves messages untouched');
  assert.deepEqual(next.runtime, state.runtime, 'panes leaves runtime untouched');
  assert.equal(next.seq, 5, 'applying the event advances the sequence');
  assert.equal(applyEvent(next, event), next, 'a replayed panes event is a no-op');
  assert.equal(applyEvent(next, { ...event, seq: 4 }), next, 'an out-of-order panes event is dropped');
});

test('a runtime event replaces only runtime and capabilities', () => {
  const state = {
    seq: 2,
    runtime: { name: 'Herdr', version: '1', status: 'ready', detail: '' },
    capabilities: [],
    projects: [{ id: 'project-1' }],
  } as unknown as Snapshot;
  const runtime = { name: 'Herdr', version: '2', status: 'ready', detail: 'updated' };
  const capabilities = [{ kind: 'claude' as const, name: 'Claude', available: true, models: [], reasoning: [], commands: [], supportsSubagents: false }];
  const event = { seq: 3, type: 'runtime' as const, runtime, capabilities } as StateEvent;

  const next = applyEvent(state, event);
  assert.deepEqual(next.runtime, runtime, 'runtime replaces the runtime info');
  assert.deepEqual(next.capabilities, capabilities, 'runtime replaces the capability list');
  assert.deepEqual(next.projects, state.projects, 'runtime leaves entities untouched');
  assert.equal(next.seq, 3, 'applying the event advances the sequence');
  assert.equal(applyEvent(next, event), next, 'a replayed runtime event is a no-op');
  assert.equal(applyEvent(next, { ...event, seq: 1 }), next, 'an out-of-order runtime event is dropped');
});

test('an older client advances past an unknown event type without changing state', () => {
  const state = {
    seq: 7,
    messages: [{ id: 'm1' }],
    browserPanes: [{ id: 'b1' }],
    paneOrder: ['b1'],
  } as unknown as Snapshot;
  const next = applyEvent(state, { seq: 9, type: 'future-event' } as unknown as StateEvent);
  assert.equal(next.seq, 9, 'the unknown event only advances the sequence');
  assert.deepEqual({ ...next, seq: state.seq }, state, 'nothing else changes');
});

const historyMessage = (id: string, agentId: string, createdAt: string, text = id) =>
  ({ id, panelId: 'p1', agentId, role: 'user' as const, blocks: [{ type: 'text' as const, text }], createdAt });
const historyAgent = (id: string, identity: string | undefined, cursor = 10, hasMore = true) => ({
  id, panelId: 'p1', parentAgentId: null, kind: 'claude' as const, name: id, status: 'idle' as const, model: '', reasoning: '',
  ...(identity === undefined ? {} : { history: { cursor, hasMore, identity } }),
});

test('a reset keeps locally loaded history while the transcript identity matches', () => {
  const older = historyMessage('older', 'a1', '2026-10-28T10:00:00.000Z');
  const tailOld = historyMessage('tail-1', 'a1', '2026-10-28T11:00:00.000Z', 'stale tail');
  const previous = { seq: 5, messages: [older, tailOld], agents: [historyAgent('a1', 'identity-1', 3, true)] } as unknown as Snapshot;
  const tailNew = historyMessage('tail-1', 'a1', '2026-10-28T11:00:00.000Z', 'fresh tail');
  const newest = historyMessage('tail-2', 'a1', '2026-10-28T12:00:00.000Z');
  const next = { ...previous, seq: 9, messages: [tailNew, newest], agents: [historyAgent('a1', 'identity-1', 10, true)] } as unknown as Snapshot;

  const state = applyEvent(previous, { seq: 9, type: 'reset', snapshot: next });
  assert.deepEqual(state.messages.map(message => message.id), ['older', 'tail-1', 'tail-2'], 'older history is kept and sorted before the new tail');
  const mergedTail = state.messages.find(message => message.id === 'tail-1')!;
  assert.deepEqual(mergedTail.blocks, [...tailOld.blocks, ...tailNew.blocks], 'a shared id merges blocks instead of dropping the older copy');
  assert.equal(mergedTail.createdAt, tailNew.createdAt, 'the reset copy still supplies the metadata');
  assert.deepEqual(state.agents[0].history, { cursor: 3, hasMore: true, identity: 'identity-1' }, 'the local cursor survives the reset');
});

test('a reset after a session change or an Agent removal drops history and its cursor', () => {
  const previous = { seq: 5, messages: [historyMessage('older', 'a1', '2026-10-28T10:00:00.000Z')], agents: [historyAgent('a1', 'identity-1', 3, true)] } as unknown as Snapshot;
  const changed = { ...previous, seq: 9, messages: [], agents: [historyAgent('a1', 'identity-2', 20, false)] } as unknown as Snapshot;
  const afterChange = applyEvent(previous, { seq: 9, type: 'reset', snapshot: changed });
  assert.deepEqual(afterChange.messages, [], 'history from the previous session must not survive');
  assert.deepEqual(afterChange.agents[0].history, { cursor: 20, hasMore: false, identity: 'identity-2' }, 'the snapshot cursor wins after a session change');

  const gone = { ...previous, seq: 9, messages: [], agents: [] } as unknown as Snapshot;
  const afterRemoval = applyEvent(previous, { seq: 9, type: 'reset', snapshot: gone });
  assert.deepEqual(afterRemoval.messages, [], 'a removed Agent takes its history with it');
  assert.deepEqual(afterRemoval.agents, []);

  const noIdentity = { ...previous, seq: 9, messages: [], agents: [historyAgent('a1', undefined)] } as unknown as Snapshot;
  assert.deepEqual(rebaseSnapshot(previous, noIdentity).messages, [], 'a missing identity on either side keeps nothing');
});

test('repeated resets keep locally loaded history exactly once', () => {
  const older = historyMessage('older', 'a1', '2026-10-28T10:00:00.000Z');
  const previous = { seq: 5, messages: [older], agents: [historyAgent('a1', 'identity-1', 3, true)] } as unknown as Snapshot;
  const tail = historyMessage('tail', 'a1', '2026-10-28T11:00:00.000Z');
  const next = { ...previous, seq: 9, messages: [tail], agents: [historyAgent('a1', 'identity-1', 10, true)] } as unknown as Snapshot;

  const once = rebaseSnapshot(previous, next);
  const twice = rebaseSnapshot(once, next);
  assert.deepEqual(twice.messages.map(message => message.id), ['older', 'tail'], 'the same history is not duplicated by a second reset');
  assert.equal(twice.messages.length, 2);
});

test('an agent upsert keeps the client cursor while the transcript identity matches', () => {
  const previous = { seq: 5, messages: [], agents: [historyAgent('a1', 'identity-1', 3, true)] } as unknown as Snapshot;
  const same = applyEvent(previous, { seq: 6, type: 'upsert', entity: 'agents', record: { ...historyAgent('a1', 'identity-1', 10, true), status: 'running' } } as StateEvent);
  assert.equal(same.agents[0].status, 'running', 'the upsert still updates the Agent');
  assert.deepEqual(same.agents[0].history, { cursor: 3, hasMore: true, identity: 'identity-1' }, 'a status upsert does not pull the client back to the native window');

  const changed = applyEvent(previous, { seq: 6, type: 'upsert', entity: 'agents', record: historyAgent('a1', 'identity-2', 20, false) } as StateEvent);
  assert.deepEqual(changed.agents[0].history, { cursor: 20, hasMore: false, identity: 'identity-2' }, 'a new session takes the incoming cursor');
});

const blockMessage = (id: string, blocks: Snapshot['messages'][number]['blocks'], extra: Partial<Snapshot['messages'][number]> = {}) =>
  ({ id, panelId: 'p1', agentId: 'a1', role: 'assistant' as const, blocks, createdAt: '2026-10-28T10:00:00.000Z', ...extra });

test('merging two parses of one message keeps older blocks and newer values', () => {
  const thinking = { type: 'thinking' as const, text: '很长的思考'.repeat(100), seconds: 3 };
  const running = { type: 'tool' as const, id: 'call-1', name: 'Bash', target: 'npm test', status: 'running' };
  const done = { ...running, status: 'done' };
  const text = { type: 'text' as const, text: '完成' };
  const older = blockMessage('m1', [thinking, running]);
  const newer = blockMessage('m1', [done, text], { createdAt: '2026-10-28T11:00:00.000Z', role: 'user' });

  const merged = mergeMessage(older, newer);
  assert.deepEqual(merged.blocks, [thinking, done, text], 'older prefix stays, the tool takes the newer status, newer-only blocks append');
  assert.equal(merged.blocks.filter(block => block.type === 'tool').length, 1, 'the tool block is not duplicated');
  assert.equal(merged.createdAt, newer.createdAt, 'newer metadata wins');
  assert.equal(merged.role, 'user', 'newer metadata wins for every field');
});

test('identical text and thinking blocks collapse to one copy', () => {
  const merged = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '相同的句子' }, { type: 'thinking', text: '同样的思考' }]),
    blockMessage('m1', [{ type: 'text', text: '相同的句子' }, { type: 'thinking', text: '同样的思考' }, { type: 'text', text: '新的补充' }]),
  );
  assert.deepEqual(merged.blocks.map(block => block.type === 'text' ? block.text : block.type), ['相同的句子', 'thinking', '新的补充'], 'identical blocks appear once and new text is appended');
});

test('file, interaction and command blocks dedupe by their stable keys', () => {
  const older = blockMessage('m1', [
    { type: 'file', path: 'src/a.ts', added: 1, removed: 0 },
    { type: 'interaction', id: 'ask-1', questions: [{ question: "继续？", options: [] }], answered: false },
    { type: 'command', name: '/model', args: 'opus' },
  ]);
  const newer = blockMessage('m1', [
    { type: 'file', path: 'src/a.ts', added: 3, removed: 1 },
    { type: 'interaction', id: 'ask-1', questions: [{ question: "继续？", options: [] }], answered: true },
    { type: 'command', name: '/model', args: 'opus' },
    { type: 'file', path: 'src/b.ts', added: 2, removed: 0 },
  ]);
  const merged = mergeMessage(older, newer);
  assert.equal(merged.blocks.length, 4, 'stable keys replace in place instead of duplicating');
  assert.deepEqual(merged.blocks[0], { type: 'file', path: 'src/a.ts', added: 3, removed: 1 }, 'the newer file change wins');
  assert.equal((merged.blocks[1] as { answered?: boolean; type: string }).answered, true, 'the newer interaction wins');
  assert.deepEqual(merged.blocks[3], { type: 'file', path: 'src/b.ts', added: 2, removed: 0 }, 'a newer-only file block appends');
});

test('a slash command bubble gives way to the transcript command block', () => {
  const user = { role: 'user' as const };
  const merged = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '/weeco 开始实施吧，做好测试收口和闭环。' }], user),
    blockMessage('m1', [{ type: 'command', name: '/weeco', args: '开始实施吧，做好测试收口和闭环。' }], user),
  );
  assert.deepEqual(merged.blocks, [{ type: 'command', name: '/weeco', args: '开始实施吧，做好测试收口和闭环。' }], 'the same sentence is not kept twice');

  const noArgs = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '/compact' }], user),
    blockMessage('m1', [{ type: 'command', name: '/compact' }], user),
  );
  assert.deepEqual(noArgs.blocks, [{ type: 'command', name: '/compact' }], 'a bare command also replaces its text bubble');
});

test('an already duplicated command message heals on the next merge', () => {
  const user = { role: 'user' as const };
  const command = { type: 'command' as const, name: '/model', args: 'opus' };
  const healed = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '/model opus' }, command], user),
    blockMessage('m1', [command], user),
  );
  assert.deepEqual(healed.blocks, [command], 'the stale text copy is dropped');
});

test('a different command or a prose mention keeps its text block', () => {
  const different = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '/model sonnet' }]),
    blockMessage('m1', [{ type: 'command', name: '/model', args: 'opus' }]),
  );
  assert.deepEqual(different.blocks.map(block => block.type), ['text', 'command'], 'different arguments are different messages');

  const prose = mergeMessage(
    blockMessage('m1', [{ type: 'text', text: '请运行 /model opus' }]),
    blockMessage('m1', [{ type: 'command', name: '/model', args: 'opus' }]),
  );
  assert.deepEqual(prose.blocks.map(block => block.type), ['text', 'command'], 'prose that mentions a command is not a command');
});

test('a message upsert merges blocks instead of replacing a fuller copy', () => {
  const older = blockMessage('m1', [{ type: 'thinking', text: '推理' }, { type: 'tool', id: 'call-1', name: 'Bash', target: 'npm test', status: 'running' }]);
  const state = { seq: 1, messages: [older] } as unknown as Snapshot;
  const record = blockMessage('m1', [{ type: 'tool', id: 'call-1', name: 'Bash', target: 'npm test', status: 'done' }]);
  const next = applyEvent(state, { seq: 2, type: 'upsert', entity: 'messages', record } as StateEvent);
  assert.deepEqual(next.messages[0].blocks.map(block => block.type), ['thinking', 'tool'], 'the live upsert does not drop the older thinking block');
  assert.equal((next.messages[0].blocks[1] as { status?: string }).status, 'done', 'the newer tool status wins');
});

test('a reset whose message copy is shorter keeps the older blocks', () => {
  const older = blockMessage('m1', [{ type: 'thinking', text: '长思考' }, { type: 'tool', id: 'call-1', name: 'Read', target: 'src/a.ts', status: 'running' }]);
  const previous = { seq: 1, messages: [older], agents: [historyAgent('a1', 'identity-1')] } as unknown as Snapshot;
  const shorter = blockMessage('m1', [{ type: 'tool', id: 'call-1', name: 'Read', target: 'src/a.ts', status: 'done' }]);
  const next = { ...previous, seq: 5, messages: [shorter], agents: [historyAgent('a1', 'identity-1')] } as unknown as Snapshot;

  const state = rebaseSnapshot(previous, next);
  assert.deepEqual(state.messages[0].blocks.map(block => block.type), ['thinking', 'tool'], 'the shorter reset copy does not remove blocks already loaded');
  assert.equal((state.messages[0].blocks[1] as { status?: string }).status, 'done', 'the reset copy still wins for the block it carries');
});

test('merging never mutates its inputs', () => {
  const older = blockMessage('m1', [{ type: 'thinking', text: '旧' }, { type: 'tool', id: 'call-1', name: 'Bash', target: 'x', status: 'running' }]);
  const newer = blockMessage('m1', [{ type: 'tool', id: 'call-1', name: 'Bash', target: 'x', status: 'done' }]);
  const olderCopy = structuredClone(older), newerCopy = structuredClone(newer);
  mergeMessage(older, newer);
  assert.deepEqual(older, olderCopy, 'the older message is untouched');
  assert.deepEqual(newer, newerCopy, 'the newer message is untouched');
});

test('a terminal fallback is replaced, not merged, when its screen text changes', () => {
  const frame = (text: string) => blockMessage('a1:terminal', [{ type: 'text' as const, text }], { presentation: 'terminal' as const, role: 'system' as const });
  const state = { seq: 1, messages: [frame('旧终端内容')], agents: [] } as unknown as Snapshot;
  const next = applyEvent(state, { seq: 2, type: 'upsert', entity: 'messages', record: frame('新终端内容') } as StateEvent);
  assert.deepEqual(next.messages[0].blocks, [{ type: 'text', text: '新终端内容' }], 'the new screen replaces the old one instead of stacking text');

  const reset = rebaseSnapshot(state, { ...state, seq: 3, messages: [frame('重置后的终端')] } as unknown as Snapshot);
  assert.deepEqual(reset.messages[0].blocks, [{ type: 'text', text: '重置后的终端' }], 'a reset also replaces the terminal frame');
});

test('a live session switch drops the old session messages for that Agent only', () => {
  const viewOld = historyMessage('view-old', 'a1', '2026-10-28T10:00:00.000Z');
  const pagedOld = historyMessage('paged-old', 'a1', '2026-10-28T09:00:00.000Z');
  const terminalOld = { ...historyMessage('a1:terminal', 'a1', '2026-10-28T08:00:00.000Z', '旧终端'), presentation: 'terminal' as const, role: 'system' as const };
  const other = historyMessage('other-message', 'a2', '2026-10-28T09:30:00.000Z');
  const state = { seq: 1, messages: [pagedOld, terminalOld, other, viewOld], agents: [historyAgent('a1', 'session-1', 5, true), historyAgent('a2', 'identity-2')] } as unknown as Snapshot;

  const switched = applyEvent(state, { seq: 2, type: 'upsert', entity: 'agents', record: historyAgent('a1', 'session-2', 10, true) } as StateEvent);
  assert.deepEqual(switched.messages.map(message => message.id), ['other-message'], 'only the switched Agent loses its window, paged and terminal messages');
  assert.deepEqual(switched.agents.find(agent => agent.id === 'a1')!.history, { cursor: 10, hasMore: true, identity: 'session-2' }, 'the new session cursor applies');

  const refilled = applyEvent(switched, { seq: 3, type: 'upsert', entity: 'messages', record: historyMessage('new-view', 'a1', '2026-10-28T11:00:00.000Z') } as StateEvent);
  assert.deepEqual(refilled.messages.map(message => message.id), ['other-message', 'new-view'], 'this publish message upserts refill the new window');
});

test('a same-identity status upsert keeps messages and the local cursor', () => {
  const state = {
    seq: 1,
    messages: [historyMessage('view-old', 'a1', '2026-10-28T10:00:00.000Z'), historyMessage('paged-old', 'a1', '2026-10-28T09:00:00.000Z')],
    agents: [historyAgent('a1', 'session-1', 3, true)],
  } as unknown as Snapshot;

  const next = applyEvent(state, { seq: 2, type: 'upsert', entity: 'agents', record: { ...historyAgent('a1', 'session-1', 10, true), status: 'running' } } as StateEvent);
  assert.deepEqual(next.messages, state.messages, 'the messages stay');
  assert.deepEqual(next.agents[0].history, { cursor: 3, hasMore: true, identity: 'session-1' }, 'the deeper local cursor survives');
  assert.equal(next.agents[0].status, 'running', 'the status still updates');
});

test('an identity that disappears also clears the old messages', () => {
  const state = {
    seq: 1,
    messages: [historyMessage('paged-old', 'a1', '2026-10-28T09:00:00.000Z'), historyMessage('other-message', 'a2', '2026-10-28T09:30:00.000Z')],
    agents: [historyAgent('a1', 'session-1'), historyAgent('a2', undefined)],
  } as unknown as Snapshot;

  const next = applyEvent(state, { seq: 2, type: 'upsert', entity: 'agents', record: historyAgent('a1', undefined) } as StateEvent);
  assert.deepEqual(next.messages.map(message => message.id), ['other-message'], 'an Agent that lost its transcript identity drops its old session too');
});

test('Agents without identities and subagents keep their messages on upsert', () => {
  const terminal = { ...historyMessage('a1:terminal', 'a1', '2026-10-28T08:00:00.000Z'), presentation: 'terminal' as const, role: 'system' as const };
  const childMessage = historyMessage('child-message', 'parent:subagent:s1', '2026-10-28T08:30:00.000Z');
  const child = { ...historyAgent('parent:subagent:s1', undefined), parentAgentId: 'parent' };
  const state = { seq: 1, messages: [terminal, childMessage], agents: [historyAgent('a1', undefined), child] } as unknown as Snapshot;

  const next = applyEvent(state, { seq: 2, type: 'upsert', entity: 'agents', record: { ...historyAgent('a1', undefined), status: 'running' } } as StateEvent);
  assert.deepEqual(next.messages, state.messages, 'a non-Claude Agent upsert keeps its terminal messages');
  const childNext = applyEvent(next, { seq: 3, type: 'upsert', entity: 'agents', record: { ...child, status: 'done' } } as StateEvent);
  assert.deepEqual(childNext.messages, state.messages, 'a subagent upsert keeps its messages');
});

test('replaying the session-switch sequence is deterministic and idempotent', () => {
  const base = () => ({
    seq: 1,
    messages: [historyMessage('view-old', 'a1', '2026-10-28T10:00:00.000Z'), historyMessage('other-message', 'a2', '2026-10-28T09:30:00.000Z')],
    agents: [historyAgent('a1', 'session-1', 5, true), historyAgent('a2', 'identity-2')],
  } as unknown as Snapshot);
  const events = [
    { seq: 2, type: 'upsert', entity: 'agents', record: historyAgent('a1', 'session-2', 10, true) },
    { seq: 3, type: 'upsert', entity: 'messages', record: historyMessage('new-view', 'a1', '2026-10-28T11:00:00.000Z') },
  ] as StateEvent[];

  const first = events.reduce((state, event) => applyEvent(state, event), base());
  const second = events.reduce((state, event) => applyEvent(state, event), base());
  assert.deepEqual(first, second, 'the same event order always produces the same state');
  assert.equal(events.reduce((state, event) => applyEvent(state, event), first), first, 'replaying settled events is a no-op');
});

test('a locally created panel shows up before the snapshot confirms it', () => {
  const state = { seq: 4, panels: [{ id: 'p1' }] } as unknown as Snapshot;
  const created = { id: 'p2', projectId: 'w1', sessionId: 'w1', title: '面板 2', branch: '', createdAt: '', updatedAt: '' };
  const next = addPanel(state, created);
  assert.deepEqual(next.panels.map(item => item.id), ['p1', 'p2']);
  assert.equal(next.seq, 4);
  assert.equal(addPanel(next, created), next, 'the same panel must not be duplicated by a later reset');
});

const sessionRecord = (id: string, projectId = 'p1') => ({ id, projectId, title: id, branch: 'main', createdAt: '', updatedAt: '' });

test('sessions arrive through upserts, removals and resets', () => {
  const base = { seq: 1, sessions: [sessionRecord('s1')], panels: [], messages: [], agents: [] } as unknown as Snapshot;
  const added = applyEvent(base, { seq: 2, type: 'upsert', entity: 'sessions', record: sessionRecord('s2') } as StateEvent);
  assert.deepEqual(added.sessions.map(session => session.id), ['s1', 's2'], 'a session upsert appends');
  const renamed = applyEvent(added, { seq: 3, type: 'upsert', entity: 'sessions', record: { ...sessionRecord('s2'), title: '新名字' } } as StateEvent);
  assert.equal(renamed.sessions.find(session => session.id === 's2')!.title, '新名字', 'a repeated id replaces in place');
  const removed = applyEvent(renamed, { seq: 4, type: 'remove', entity: 'sessions', id: 's1' } as StateEvent);
  assert.deepEqual(removed.sessions.map(session => session.id), ['s2'], 'a removed session leaves the snapshot');
  assert.equal(applyEvent(removed, { seq: 4, type: 'upsert', entity: 'sessions', record: sessionRecord('s2') } as StateEvent), removed, 'a replayed event is ignored');
});

test('a reset keeps the sessions it carries and an older transport cannot erase them', () => {
  const previous = { seq: 5, sessions: [sessionRecord('s1')], messages: [], agents: [] } as unknown as Snapshot;
  const next = { ...previous, seq: 9, sessions: [sessionRecord('s1'), sessionRecord('s2')] } as unknown as Snapshot;
  assert.deepEqual(rebaseSnapshot(previous, next).sessions.map(session => session.id), ['s1', 's2'], 'the reset copy replaces the list');

  const older = { ...previous, seq: 9 } as Snapshot;
  delete (older as { sessions?: unknown }).sessions;
  const kept = rebaseSnapshot(previous, older);
  assert.deepEqual(kept.sessions?.map(session => session.id), ['s1'], 'a reset without sessions keeps the known hierarchy');
});

test('a locally created session and its root panel join the snapshot once', () => {
  const state = { seq: 4, sessions: [], panels: [], agents: [] } as unknown as Snapshot;
  const session = sessionRecord('s1');
  const once = addSession(state, session);
  assert.deepEqual(once.sessions.map(item => item.id), ['s1']);
  assert.equal(addSession(once, session), once, 'the same session must not be inserted twice');
  assert.deepEqual(addPanel(once, { id: 't1', projectId: 'p1', sessionId: 's1', title: '对话', branch: '', createdAt: '', updatedAt: '' }).panels.map(item => item.id), ['t1']);
});

test('an optimistically created split Agent appears once', () => {
  const state = { seq: 1, agents: [], messages: [] } as unknown as Snapshot;
  const agent = historyAgent('a2', undefined);
  const once = addAgent(state, agent);
  assert.deepEqual(once.agents.map(item => item.id), ['a2']);
  assert.equal(addAgent(once, agent), once, 'a later snapshot copy replaces, not duplicates');
});

test('rail anchors survive resets and same-identity upserts, and follow a new session', () => {
  const anchored = (identity: string, anchors: { id: string; text: string; createdAt: string }[], cursor = 5) => ({
    ...historyAgent('a1', identity, cursor, true),
    history: { cursor, hasMore: true, identity, anchors },
  });
  const older = { id: 'u1', text: '第一条', createdAt: '2026-10-28T10:00:00.000Z' };
  const newer = { id: 'u2', text: '第二条', createdAt: '2026-10-28T11:00:00.000Z' };
  const third = { id: 'u3', text: '新会话', createdAt: '2026-10-28T12:00:00.000Z' };
  const previous = { seq: 5, messages: [], agents: [anchored('session-1', [older])] } as unknown as Snapshot;

  const upsert = { seq: 6, type: 'upsert', entity: 'agents', record: { ...historyAgent('a1', 'session-1', 20, true), status: 'running' } } as StateEvent;
  assert.deepEqual(applyEvent(previous, upsert).agents[0].history?.anchors, [older], 'an upsert without anchors keeps the ones already known');

  const nextState = { ...previous, seq: 7, agents: [anchored('session-1', [newer], 30)] } as unknown as Snapshot;
  const merged = applyEvent(previous, { seq: 7, type: 'reset', snapshot: nextState } as StateEvent);
  assert.deepEqual(merged.agents[0].history?.anchors?.map(anchor => anchor.id), ['u1', 'u2'], 'a reset merges both anchor lists');
  assert.equal(merged.agents[0].history?.cursor, 5, 'the deeper local cursor is kept');

  const switched = { ...previous, seq: 8, agents: [anchored('session-2', [third])] } as unknown as Snapshot;
  const afterSwitch = applyEvent(previous, { seq: 8, type: 'reset', snapshot: switched } as StateEvent);
  assert.deepEqual(afterSwitch.agents[0].history?.anchors, [third], 'a new transcript takes only its own anchors');
});
