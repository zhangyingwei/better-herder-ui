import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent, Panel } from '../shared/types';
import { attentionAgents, attentionSummary, countProjectUnread, countUnread, isUnread, needsAttention } from '../src/unread';

function agent(overrides: Partial<Agent> = {}): Agent {
  return { id: 'a1', panelId: 'p1', parentAgentId: null, kind: 'claude', name: 'Claude', status: 'done', model: '', reasoning: '', ...overrides };
}
function panel(id: string, projectId = 'proj1'): Panel {
  return { id, projectId, sessionId: projectId, title: id, branch: '', createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z' };
}

test('isUnread compares the seen watermark with the completion sequence', () => {
  assert.equal(isUnread(agent({ completedSeq: 5 }), {}), true);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 4 }), true);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 5 }), false);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 6 }), false);
  assert.equal(isUnread(agent(), { a1: 0 }), false);
});

test('needsAttention compares the seen watermark with the attention sequence', () => {
  assert.equal(needsAttention(agent({ status: 'queued', attentionSeq: 9 }), {}), true);
  assert.equal(needsAttention(agent({ status: 'queued', attentionSeq: 9 }), { a1: 9 }), false);
  assert.equal(needsAttention(agent({ status: 'done', completedSeq: 3 }), {}), false);
});

test('countUnread ignores child agents and other panels', () => {
  const agents = [
    agent({ id: 'a1', completedSeq: 2 }),
    agent({ id: 'a2', completedSeq: 2 }),
    agent({ id: 'a3', panelId: 'p2', completedSeq: 2 }),
    agent({ id: 'child', parentAgentId: 'a1', completedSeq: 2 }),
  ];
  assert.equal(countUnread(agents, 'p1', {}), 2);
  assert.equal(countUnread(agents, 'p1', { a1: 2 }), 1);
  assert.equal(countUnread(agents, 'p2', {}), 1);
});

test('countProjectUnread counts agents in every panel of the project', () => {
  const agents = [agent({ id: 'a1', panelId: 'p1', completedSeq: 2 }), agent({ id: 'a2', panelId: 'p2', completedSeq: 2 }), agent({ id: 'a3', panelId: 'p3', completedSeq: 2 })];
  const panels = [panel('p1', 'proj1'), panel('p2', 'proj1'), panel('p3', 'proj2')];
  assert.equal(countProjectUnread(agents, panels, 'proj1', {}), 2);
  assert.equal(countProjectUnread(agents, panels, 'proj2', {}), 1);
});

test('attentionAgents returns top-level waiting agents, oldest wait first', () => {
  const agents = [
    agent({ id: 'late', status: 'queued', attentionSeq: 20 }),
    agent({ id: 'early', status: 'queued', attentionSeq: 10 }),
    agent({ id: 'seen', status: 'queued', attentionSeq: 5 }),
    agent({ id: 'child', parentAgentId: 'early', status: 'queued', attentionSeq: 1 }),
  ];
  assert.deepEqual(attentionAgents(agents, { seen: 5 }).map(item => item.id), ['early', 'late']);
});

test('attentionSummary prefers the question, then the first text line, and truncates', () => {
  assert.equal(attentionSummary(agent({ pendingInput: { questions: [{ question: '允许运行 rm -rf build？', options: [] }] } })), '允许运行 rm -rf build？');
  assert.equal(attentionSummary(agent({ pendingInput: { text: '\n  Approve this command?  \nmore' } })), 'Approve this command?');
  assert.equal(attentionSummary(agent()), '等待你的确认');
  assert.equal(attentionSummary(agent({ pendingInput: { text: 'x'.repeat(80) } })).length, 60);
});
