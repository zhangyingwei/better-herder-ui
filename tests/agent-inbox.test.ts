import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, Message, Panel, Project, Run, Session } from '../shared/types';
import { buildAgentInbox } from '../src/agent-inbox';

const NOW = Date.parse('2026-11-18T12:00:00Z');
const RECENT = '2026-11-18T11:00:00Z';
const project: Project = { id: 'p1', name: 'demo', path: '/work/demo', createdAt: '2026-01-01T00:00:00Z', browserUrl: '' };
const other: Project = { id: 'p2', name: 'other', path: '/work/other', createdAt: '2026-01-01T00:00:00Z', browserUrl: '' };
const session: Session = { id: 's1', projectId: 'p1', title: '主工作区', branch: 'main', createdAt: '2026-01-01T00:00:00Z', updatedAt: RECENT };
const session2: Session = { id: 's2', projectId: 'p2', title: 'other 工作区', branch: 'main', createdAt: '2026-01-01T00:00:00Z', updatedAt: RECENT };
const panel: Panel = { id: 't1', projectId: 'p1', sessionId: 's1', title: '打包发布', branch: 'master', createdAt: '2026-01-01T00:00:00Z', updatedAt: RECENT };
const panel2: Panel = { ...panel, id: 't2', title: '另一个对话' };

function agent(patch: Partial<Agent> & Pick<Agent, 'id' | 'panelId' | 'status'>): Agent {
  return { parentAgentId: null, kind: 'claude', name: patch.id, model: '', reasoning: '', ...patch };
}

function input(overrides: Partial<Parameters<typeof buildAgentInbox>[0]> = {}) {
  return {
    agents: [], panels: [panel, panel2], sessions: [session, session2], projects: [project, other],
    messages: [], runs: [], completionSeen: {}, attentionSeen: {}, now: NOW, ...overrides,
  };
}

test('groups top-level agents in the fixed waiting-running-unread-idle order', () => {
  const sections = buildAgentInbox(input({
    agents: [
      agent({ id: 'a-idle', panelId: 't1', status: 'idle' }),
      agent({ id: 'a-done', panelId: 't1', status: 'done' }),
      agent({ id: 'a-run', panelId: 't1', status: 'running' }),
      agent({ id: 'a-wait', panelId: 't1', status: 'queued' }),
    ],
  }));
  assert.deepEqual(sections.map(section => section.key), ['waiting', 'running', 'idle']);
  assert.deepEqual(sections.map(section => section.rows[0].agent.id), ['a-wait', 'a-run', 'a-idle']);
  assert.deepEqual(sections[2].rows.map(row => row.agent.id).sort(), ['a-done', 'a-idle']);
});

test('subagents and panels outside the visible set stay out of the list', () => {
  const sections = buildAgentInbox(input({
    agents: [
      agent({ id: 'parent', panelId: 't1', status: 'running' }),
      agent({ id: 'child', panelId: 't1', status: 'done', parentAgentId: 'parent' }),
      agent({ id: 'hidden', panelId: 'ghost', status: 'running' }),
    ],
  }));
  assert.deepEqual(sections.flatMap(section => section.rows.map(row => row.agent.id)), ['parent']);
});

test('a blocked agent stays in the waiting group after its wait was seen', () => {
  const blocked = agent({ id: 'a', panelId: 't1', status: 'queued', attentionSeq: 7 });
  const sections = buildAgentInbox(input({ agents: [blocked], attentionSeen: { a: 7 } }));
  assert.equal(sections[0].key, 'waiting');
  assert.equal(sections[0].rows[0].waiting, true);
});

test('unread completions get their own group between running and idle', () => {
  const sections = buildAgentInbox(input({
    agents: [
      agent({ id: 'a-read', panelId: 't1', status: 'done', completedSeq: 5 }),
      agent({ id: 'a-unread', panelId: 't1', status: 'done', completedSeq: 9 }),
      agent({ id: 'a-run', panelId: 't1', status: 'running' }),
    ],
    completionSeen: { 'a-read': 5, 'a-unread': 8 },
  }));
  assert.deepEqual(sections.map(section => section.key), ['running', 'unread', 'idle']);
  assert.deepEqual(sections.map(section => section.label), ['进行中', '已完成', '空闲']);
  assert.deepEqual(sections[1].rows.map(row => row.agent.id), ['a-unread']);
  assert.deepEqual(sections[2].rows.map(row => row.agent.id), ['a-read']);
});

test('an unread completion is marked and a seen one is not', () => {
  const done = agent({ id: 'a', panelId: 't1', status: 'done', completedSeq: 12 });
  const unread = buildAgentInbox(input({ agents: [done], completionSeen: { a: 11 } }));
  const read = buildAgentInbox(input({ agents: [done], completionSeen: { a: 12 } }));
  assert.equal(unread[0].key, 'unread');
  assert.equal(unread[0].rows[0].unread, true);
  assert.equal(read[0].key, 'idle');
  assert.equal(read[0].rows[0].unread, false);
});

test('rows sort by their newest activity inside a group', () => {
  const older: Run = { id: 'r1', panelId: 't1', agentId: 'a1', status: 'done', steps: [], startedAt: '2026-11-18T10:00:00Z', requestId: 'q1', prompt: '', contexts: [], userMessageId: 'm1' };
  const recent: Message = { id: 'm2', panelId: 't2', agentId: 'a2', role: 'assistant', blocks: [], createdAt: '2026-11-18T11:30:00Z' };
  const sections = buildAgentInbox(input({
    agents: [agent({ id: 'a1', panelId: 't1', status: 'running' }), agent({ id: 'a2', panelId: 't2', status: 'running' })],
    runs: [older], messages: [recent],
  }));
  assert.deepEqual(sections[0].rows.map(row => row.agent.id), ['a2', 'a1']);
});

test('agents untouched for more than a day drop out, but waiting and running ones stay', () => {
  const oldPanel: Panel = { ...panel, id: 'old', updatedAt: '2026-11-16T12:00:00Z' };
  const freshPanel: Panel = { ...panel, id: 'fresh', updatedAt: '2026-11-18T11:00:00Z' };
  const sections = buildAgentInbox(input({
    panels: [oldPanel, freshPanel],
    agents: [
      agent({ id: 'a-old-done', panelId: 'old', status: 'done' }),
      agent({ id: 'a-old-run', panelId: 'old', status: 'running' }),
      agent({ id: 'a-fresh-idle', panelId: 'fresh', status: 'idle' }),
    ],
  }));
  const ids = sections.flatMap(section => section.rows.map(row => row.agent.id));
  assert.deepEqual(ids.sort(), ['a-fresh-idle', 'a-old-run']);
});

test('each row carries the project name, workspace, and a stable tint', () => {
  const sections = buildAgentInbox(input({
    agents: [agent({ id: 'a', panelId: 't2', status: 'idle' })],
  }));
  const row = sections[0].rows[0];
  assert.equal(row.projectName, 'demo');
  assert.equal(row.workspaceName, '主工作区');
  assert.ok(row.tone >= 1 && row.tone <= 3, 'tone must map to a tone-N class');
});

test('a split conversation reports how many top-level agents share the panel', () => {
  const sections = buildAgentInbox(input({
    agents: [agent({ id: 'a', panelId: 't1', status: 'running' }), agent({ id: 'b', panelId: 't1', status: 'done' })],
  }));
  const rows = sections.flatMap(section => section.rows);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.panelAgentCount === 2), 'both rows see the shared count');
  assert.deepEqual(rows.map(row => row.panelAgentIndex), [1, 2]);
});

test('an empty snapshot yields no sections', () => {
  assert.deepEqual(buildAgentInbox(input()), []);
});
