import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, BrowserPane, TerminalPane } from '../shared/types.js';
import { displayPaneUrl, isStalePaneId, mergePaneEntries, neighbourPaneId, paneTabsVisible, resolvePaneSelection } from '../src/panes.js';

function agent(id: string, name = id): Agent {
  return { id, panelId: 'tab', parentAgentId: null, kind: 'claude', name, status: 'idle', model: '', reasoning: '' };
}

function browser(id: string, title = id): BrowserPane {
  return { id, panelId: 'tab', title, url: `http://127.0.0.1:5175/${id}`, cdpPort: 9222, order: 0 };
}

function terminal(id: string, title = id): TerminalPane {
  return { id, panelId: 'tab', title, cwd: '/work', order: 0 };
}

test('Agents, browser panes and terminals interleave by Herdr pane order', () => {
  const entries = mergePaneEntries(
    [agent('w1Z:p2', 'Claude'), agent('w1Z:p5', 'Codex')],
    [browser('w1Z:p1', '团队空间'), browser('w1Z:p4', '文档')],
    [terminal('w1Z:p3', '~/Developer/app')],
    ['w1Z:p1', 'w1Z:p2', 'w1Z:p3', 'w1Z:p4', 'w1Z:p5'],
  );
  assert.deepEqual(entries.map(entry => entry.id), ['w1Z:p1', 'w1Z:p2', 'w1Z:p3', 'w1Z:p4', 'w1Z:p5']);
  assert.deepEqual(entries.map(entry => entry.kind), ['browser', 'agent', 'terminal', 'browser', 'agent']);
});

test('panes Herdr has not reported yet sort last', () => {
  const entries = mergePaneEntries(
    [agent('missing-a'), agent('w1Z:p2')],
    [browser('missing-b'), browser('w1Z:p3')],
    [terminal('missing-c')],
    ['w1Z:p3', 'w1Z:p2'],
  );
  assert.deepEqual(entries.map(entry => entry.id), ['w1Z:p3', 'w1Z:p2', 'missing-a', 'missing-b', 'missing-c']);
});

test('one pane needs no tab bar; two do', () => {
  const one = mergePaneEntries([agent('a')], [], [], ['a']);
  assert.equal(paneTabsVisible(one), false);
  const mixed = mergePaneEntries([agent('a')], [browser('b')], [], ['a', 'b']);
  assert.equal(paneTabsVisible(mixed), true);
  const terminalOnly = mergePaneEntries([], [], [terminal('t')], ['t']);
  assert.equal(paneTabsVisible(terminalOnly), false);
  assert.equal(paneTabsVisible([]), false);
});

test('the remembered pane wins, then the Agent, then a browser; terminals wait for a choice', () => {
  const entries = mergePaneEntries([agent('a', 'Claude'), agent('b', 'Codex')], [browser('p', '团队空间')], [terminal('t', '~/work')], ['p', 't', 'a', 'b']);
  assert.equal(resolvePaneSelection(entries, 'p', 'b')?.kind, 'browser');
  assert.equal(resolvePaneSelection(entries, 't', 'b')?.kind, 'terminal');
  assert.equal(resolvePaneSelection(entries, 'b', 'a')?.id, 'b');
  // A surviving non-Agent selection per tab is not this Agent's business.
  assert.equal(resolvePaneSelection(entries, undefined, 'b')?.id, 'b');
  assert.equal(resolvePaneSelection(entries, '', 'b')?.id, 'b');
  // An unknown remembered pane falls back to the Agent that was showing before.
  assert.equal(resolvePaneSelection(entries, 'gone', 'b')?.id, 'b');
  // A browser pane still becomes the view when there is no Agent.
  const browserOnly = mergePaneEntries([], [browser('p', '团队空间')], [], ['p']);
  assert.equal(resolvePaneSelection(browserOnly, undefined)?.kind, 'browser');
  const mixed = mergePaneEntries([], [browser('p', '团队空间')], [terminal('t', '~/work')], ['t', 'p']);
  assert.equal(resolvePaneSelection(mixed, undefined)?.kind, 'browser', 'the browser keeps the old fallback');
  // A tab holding only its shell shows the launch screen, not the terminal;
  // choosing the terminal then remembers it as the explicit pane.
  const terminalOnly = mergePaneEntries([], [], [terminal('t')], ['t']);
  assert.equal(resolvePaneSelection(terminalOnly, undefined), undefined);
  assert.equal(resolvePaneSelection(terminalOnly, 't')?.kind, 'terminal');
  assert.equal(resolvePaneSelection([], undefined), undefined);
});

test('a selection naming a vanished pane is stale', () => {
  const entries = mergePaneEntries([agent('a')], [], [terminal('t')], ['a', 't']);
  assert.equal(isStalePaneId(entries, 'p'), true);
  assert.equal(isStalePaneId(entries, 'a'), false);
  assert.equal(isStalePaneId(entries, 't'), false);
  assert.equal(isStalePaneId(entries, ''), false, 'an empty selection is "none", not stale');
  assert.equal(isStalePaneId(entries, undefined), false);
});

test('closing a pane picks the next pane, else the previous one', () => {
  const entries = mergePaneEntries([agent('a')], [browser('b')], [terminal('t')], ['b', 'a', 't']);
  assert.equal(neighbourPaneId(entries, 'b'), 'a', 'a middle pane hands focus forward');
  assert.equal(neighbourPaneId(entries, 'a'), 't');
  assert.equal(neighbourPaneId(entries, 't'), 'a', 'the last pane falls back to the previous one');
  assert.equal(neighbourPaneId(entries, 'gone'), undefined, 'an unknown pane has no neighbour');
  assert.equal(neighbourPaneId(entries.slice(0, 1), 'b'), undefined, 'the only pane has no neighbour');
});

test('the mirror bar drops the local scheme but keeps the rest', () => {
  assert.equal(displayPaneUrl('http://127.0.0.1:5175/groups/376348fa'), '127.0.0.1:5175/groups/376348fa');
  assert.equal(displayPaneUrl('https://example.test/a?b=1'), 'example.test/a?b=1');
  assert.equal(displayPaneUrl(''), '');
});
