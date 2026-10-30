import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAgentId, resolvePanelId } from '../src/selection.js';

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
