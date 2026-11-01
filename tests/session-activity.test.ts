import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionActivity } from '../src/session-activity.js';
import type { Agent, Run } from '../shared/types.js';

const agent = (id: string, panelId: string, parentAgentId: string | null = null) => ({ id, panelId, parentAgentId } as Agent);
const run = (agentId: string, panelId: string, status: Run['status']) => ({ id: `${agentId}:${status}`, agentId, panelId, status } as Run);

test('a queued run waits for the reader instead of loading', () => {
  const agents = [agent('a1', 'p1')];
  assert.equal(sessionActivity([run('a1', 'p1', 'queued')], agents, 'p1'), 'waiting');
  assert.equal(sessionActivity([run('a1', 'p1', 'running')], agents, 'p1'), 'running');
  assert.equal(sessionActivity([], agents, 'p1'), 'idle');
});

test('a working Agent outranks a waiting sibling in the same session', () => {
  const agents = [agent('a1', 'p1'), agent('a2', 'p1')];
  const runs = [run('a1', 'p1', 'queued'), run('a2', 'p1', 'running')];
  assert.equal(sessionActivity(runs, agents, 'p1'), 'running');
});

test('subagent and deleted-agent runs never drive the row', () => {
  const agents = [agent('a1', 'p1'), agent('a1:subagent:x', 'p1', 'a1')];
  const runs = [run('a1:subagent:x', 'p1', 'running'), run('gone', 'p1', 'queued')];
  assert.equal(sessionActivity(runs, agents, 'p1'), 'idle');
});

test('another session never borrows this row activity', () => {
  const agents = [agent('a1', 'p1')];
  assert.equal(sessionActivity([run('a1', 'p1', 'running')], agents, 'p2'), 'idle');
});
