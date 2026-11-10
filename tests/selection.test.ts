import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAgentId, resolvePanelId, resolveSessionId, siblingPanelId, siblingSessionId } from '../src/selection.js';

const panels = [{ id: 't1' }, { id: 't2' }, { id: 't3' }];

test('a view keeps its own selection when another client moves the shared one', () => {
  assert.equal(resolvePanelId(panels, 't1', 't3'), 't1', 'local choice wins over a newer shared value');
  assert.equal(resolvePanelId(panels, 't2', undefined), 't2', 'local choice survives a missing shared value');
});

test('a view falls back to the shared default, then to the first panel', () => {
  assert.equal(resolvePanelId(panels, '', 't3'), 't3', 'before the view chooses, the shared value seeds it');
  assert.equal(resolvePanelId(panels, 'gone', 't3'), 't3', 'a closed panel falls back to the shared value');
  assert.equal(resolvePanelId(panels, 'gone', 'also-gone'), 't1', 'two dead ids fall back to the first panel');
  assert.equal(resolvePanelId([], 't1', 't2'), '', 'no panels resolves to nothing');
});

test('Agent tabs follow the same precedence', () => {
  const agents = [{ id: 'p1' }, { id: 'p2' }];
  assert.equal(resolveAgentId(agents, 'p2', 'p1'), 'p2', 'local Agent tab wins');
  assert.equal(resolveAgentId(agents, undefined, 'p1'), 'p1', 'the shared value seeds a panel not chosen here');
  assert.equal(resolveAgentId(agents, 'closed', 'p2'), 'p2', 'a closed Agent falls back to the shared value');
  assert.equal(resolveAgentId(agents, 'closed', 'also-closed'), 'p1', 'two dead ids fall back to the first Agent');
  assert.equal(resolveAgentId([], 'p1', 'p2'), '', 'an empty panel resolves to nothing');
});

test('closing the shown panel falls back inside its own session first', () => {
  const ordered = [
    { id: 'a1', projectId: 'a', sessionId: 's1' },
    { id: 'b1', projectId: 'a', sessionId: 's2' },
    { id: 'a2', projectId: 'a', sessionId: 's1' },
    { id: 'x1', projectId: 'x', sessionId: 's9' },
    { id: 'a3', projectId: 'a', sessionId: 's1' },
  ];
  assert.equal(siblingPanelId(ordered, 'a3'), 'a2', 'the previous conversation in the same session wins');
  assert.equal(siblingPanelId(ordered, 'a1'), 'a2', 'the first conversation uses the next sibling in its session');
  assert.equal(siblingPanelId(ordered, 'a2'), 'a1', 'another session in the same project is not a sibling');
});

test('the project is only a fallback when the session has no other conversation', () => {
  const ordered = [
    { id: 'a1', projectId: 'a', sessionId: 's1' },
    { id: 'b1', projectId: 'b', sessionId: 's2' },
    { id: 'a2', projectId: 'a', sessionId: 's3' },
    { id: 'a3', projectId: 'a', sessionId: 's3' },
  ];
  assert.equal(siblingPanelId(ordered, 'a1'), 'a2', 'a project sibling is better than jumping to another project');
  assert.equal(siblingPanelId(ordered, 'b1'), '', 'a project without another conversation has no fallback');
  assert.equal(siblingPanelId(ordered, 'closed'), '', 'an unknown panel has no sibling');
});

test('conversations from an older transport without sessionId keep project grouping', () => {
  const ordered = [
    { id: 'a1', projectId: 'a' },
    { id: 'b1', projectId: 'b' },
    { id: 'a2', projectId: 'a' },
  ];
  assert.equal(siblingPanelId(ordered, 'a1'), 'a2');
  assert.equal(siblingPanelId(ordered, 'b1'), '');
});

test('the shown session is the view choice, then the conversation, then the shared default', () => {
  const sessions = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
  assert.equal(resolveSessionId(sessions, 's1', 's2', 's3'), 's1', 'a local session choice wins');
  assert.equal(resolveSessionId(sessions, 'gone', 's2', 's3'), 's2', 'the conversation being read supplies the session');
  assert.equal(resolveSessionId(sessions, '', undefined, 's3'), 's3', 'with no panel the shared value seeds it');
  assert.equal(resolveSessionId(sessions, 'gone', 'also-gone', undefined), 's1', 'dead ids fall back to the first session');
  assert.equal(resolveSessionId([], 's1', 's2', 's3'), '', 'no sessions resolves to nothing');
});

test('closing a session stays in its project before leaving it', () => {
  const sessions = [
    { id: 's1', projectId: 'a' },
    { id: 's2', projectId: 'b' },
    { id: 's3', projectId: 'a' },
    { id: 's4', projectId: 'a' },
  ];
  assert.equal(siblingSessionId(sessions, 's4'), 's3', 'the previous session in the same project wins');
  assert.equal(siblingSessionId(sessions, 's1'), 's3', 'the first session uses the next project sibling');
  assert.equal(siblingSessionId([{ id: 'only', projectId: 'a' }, { id: 'other', projectId: 'b' }], 'only'), 'other', 'a project with one session hands over to the neighbour');
  assert.equal(siblingSessionId(sessions, 'closed'), '', 'an unknown session has no sibling');
});
