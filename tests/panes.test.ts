import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, BrowserPane } from '../shared/types.js';
import { displayPaneUrl, isStalePaneId, mergePaneEntries, paneTabsVisible, resolvePaneSelection } from '../src/panes.js';

function agent(id: string, name = id): Agent {
  return { id, panelId: 'tab', parentAgentId: null, kind: 'claude', name, status: 'idle', model: '', reasoning: '' };
}

function browser(id: string, title = id): BrowserPane {
  return { id, panelId: 'tab', title, url: `http://127.0.0.1:5175/${id}`, cdpPort: 9222, order: 0 };
}

test('Agents and browser panes interleave by Herdr pane order', () => {
  const entries = mergePaneEntries(
    [agent('w1Z:p2', 'Claude'), agent('w1Z:p5', 'Codex')],
    [browser('w1Z:p1', '团队空间'), browser('w1Z:p4', '文档')],
    ['w1Z:p1', 'w1Z:p2', 'w1Z:p3', 'w1Z:p4', 'w1Z:p5'],
  );
  assert.deepEqual(entries.map(entry => entry.id), ['w1Z:p1', 'w1Z:p2', 'w1Z:p4', 'w1Z:p5']);
  assert.deepEqual(entries.map(entry => entry.kind), ['browser', 'agent', 'browser', 'agent']);
});

test('panes Herdr has not reported yet sort last', () => {
  const entries = mergePaneEntries(
    [agent('missing-a'), agent('w1Z:p2')],
    [browser('missing-b'), browser('w1Z:p3')],
    ['w1Z:p3', 'w1Z:p2'],
  );
  assert.deepEqual(entries.map(entry => entry.id), ['w1Z:p3', 'w1Z:p2', 'missing-a', 'missing-b']);
});

test('one pane needs no tab bar; two do', () => {
  const one = mergePaneEntries([agent('a')], [], ['a']);
  assert.equal(paneTabsVisible(one), false);
  const mixed = mergePaneEntries([agent('a')], [browser('b')], ['a', 'b']);
  assert.equal(paneTabsVisible(mixed), true);
  assert.equal(paneTabsVisible([]), false);
});

test('the remembered pane wins, then the Agent, then the first usable pane', () => {
  const entries = mergePaneEntries([agent('a', 'Claude'), agent('b', 'Codex')], [browser('p', '团队空间')], ['p', 'a', 'b']);
  assert.equal(resolvePaneSelection(entries, 'p', 'b')?.kind, 'browser');
  assert.equal(resolvePaneSelection(entries, 'b', 'a')?.id, 'b');
  // A surviving browser selection per tab is not this Agent's business.
  assert.equal(resolvePaneSelection(entries, undefined, 'b')?.id, 'b');
  assert.equal(resolvePaneSelection(entries, '', 'b')?.id, 'b');
  // An unknown remembered pane falls back to the Agent that was showing before.
  assert.equal(resolvePaneSelection(entries, 'gone', 'b')?.id, 'b');
  // No Agent at all: the browser pane is the view, not a blank column.
  const browserOnly = mergePaneEntries([], [browser('p', '团队空间')], ['p']);
  assert.equal(resolvePaneSelection(browserOnly, undefined)?.kind, 'browser');
  assert.equal(resolvePaneSelection([], undefined), undefined);
});

test('a selection naming a vanished pane is stale', () => {
  const entries = mergePaneEntries([agent('a')], [], ['a']);
  assert.equal(isStalePaneId(entries, 'p'), true);
  assert.equal(isStalePaneId(entries, 'a'), false);
  assert.equal(isStalePaneId(entries, ''), false, 'an empty selection is "none", not stale');
  assert.equal(isStalePaneId(entries, undefined), false);
});

test('the mirror bar drops the local scheme but keeps the rest', () => {
  assert.equal(displayPaneUrl('http://127.0.0.1:5175/groups/376348fa'), '127.0.0.1:5175/groups/376348fa');
  assert.equal(displayPaneUrl('https://example.test/a?b=1'), 'example.test/a?b=1');
  assert.equal(displayPaneUrl(''), '');
});
