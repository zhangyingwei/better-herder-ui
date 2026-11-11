import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent, Panel } from '../shared/types.js';
import { paneTone, type ConversationCard } from '../src/conversations.js';
import { mergePaneEntries } from '../src/panes.js';

const filename = fileURLToPath(new URL('../src/components/SplitStack.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function panel(id: string, title = id): Panel {
  return { id, projectId: 'p', sessionId: 's', title, branch: 'main', createdAt: '', updatedAt: '' };
}
function agent(id: string, panelId: string, patch: Partial<Agent> = {}): Agent {
  return { id, panelId, parentAgentId: null, kind: 'claude', name: id, status: 'idle', model: '', reasoning: '', ...patch };
}
function card(id: string, title: string, agents: Agent[], activePaneId: string): ConversationCard {
  const entries = mergePaneEntries(agents, [], [], agents.map(item => item.id));
  const selected = entries.find(entry => entry.id === activePaneId) ?? entries[0];
  const facepile = selected ? [selected, ...entries.filter(entry => entry.id !== selected.id)] : entries;
  const tones = entries.map(entry => paneTone(entry, {}, {}));
  const rank = { attention: 4, running: 3, unread: 2, error: 1, idle: 0 };
  const tone = tones.reduce((worst, next) => rank[next] > rank[worst] ? next : worst, 'idle' as ConversationCard['tone']);
  return {
    panel: panel(id, title), entries, activePaneId: selected?.id ?? '', activeEntry: selected,
    facepile: facepile.slice(0, 4), overflow: Math.max(0, facepile.length - 4),
    activity: 'idle', tone,
    unread: 0, attention: false, primaryAgent: agents[0],
  };
}

function render(target: ConversationCard) {
  assert.equal(typeof compiled.exports.SplitStack, 'function', 'SplitStack must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.SplitStack, {
    card: target, tablet: false, completionSeen: {}, attentionSeen: {},
    onSelectPane: () => {}, onCreateSplit: () => {}, onCloseAgent: () => {}, onClosePane: () => {},
  }));
}

test('the floating switcher keeps every pane in Herdr order and marks the current one', () => {
  const html = render(card('t1', '重构登录', [
    agent('p1', 't1'),
    agent('p2', 't1', { status: 'running' }),
  ], 'p2'));
  assert.match(html, /class="split-stack" role="toolbar" aria-label="分屏"/);
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 2, 'one avatar per pane');
  const active = html.indexOf('split-avatar is-running is-active');
  const idle = html.indexOf('split-avatar is-idle');
  assert.ok(active >= 0, 'the current pane avatar is marked active and keeps its running tone');
  assert.ok(idle >= 0, 'an idle pane keeps its idle tone');
  assert.ok(idle < active, 'avatars keep Herdr order instead of moving the active pane first');
  assert.match(html, /aria-label="p2，运行中，当前分屏"/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, /title="p2 · 运行中"/);
  assert.match(html, /class="split-add"/, 'the trailing + is the add/manage entry');
  assert.match(html, /aria-label="新建或管理分屏"/);
});

test('every pane gets its own avatar; nothing folds into a count', () => {
  const html = render(card('t1', '多分屏', ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => agent(id, 't1')), 'p1'));
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 5, 'all five panes stay visible');
  assert.doesNotMatch(html, /split-avatar-more/, 'there is no +N overflow badge any more');
});

test('an empty conversation offers only the add/manage entry', () => {
  const html = render(card('t1', '空白', [], ''));
  assert.match(html, /class="split-stack" role="toolbar" aria-label="分屏"/);
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 0, 'there is no pane avatar to show');
  assert.match(html, /class="split-add"/);
  assert.doesNotMatch(html, /pane-sheet/, 'the sheet opens on tap, not on the first render');
});

test('one pane shows one avatar and the add entry', () => {
  const html = render(card('t1', '唯一', [agent('p1', 't1')], 'p1'));
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 1, 'one pane means one avatar');
  assert.match(html, /class="split-add"/);
  assert.doesNotMatch(html, /split-avatar-more/, 'nothing is hidden');
});
