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
    onSelectPane: () => {}, onCreateSplit: () => {},
  }));
}

test('the topbar stack leads with the current pane and shows a tone dot per avatar', () => {
  const html = render(card('t1', '重构登录', [
    agent('p1', 't1'),
    agent('p2', 't1', { status: 'running' }),
  ], 'p2'));
  assert.match(html, /class="split-stack" aria-label="分屏：2 个，切换或新建"/);
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 2, 'one avatar per pane');
  const active = html.indexOf('split-avatar is-running is-active');
  const idle = html.indexOf('split-avatar is-idle');
  assert.ok(active >= 0, 'the current pane avatar is marked active and keeps its running tone');
  assert.ok(idle >= 0, 'an idle pane gets the idle tone');
  assert.ok(active < idle, 'the current pane leads the stack');
  assert.match(html, /title="p2 · 运行中"/);
});

test('panes beyond the third fold into +N', () => {
  const html = render(card('t1', '多分屏', ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => agent(id, 't1')), 'p1'));
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 3, 'at most three avatars stay legible');
  assert.match(html, /class="split-avatar-more" aria-hidden="true">\+2</);
});

test('an empty conversation offers the split placeholder as the entry', () => {
  const html = render(card('t1', '空白', [], ''));
  assert.match(html, /class="split-stack" aria-label="新建分屏"/);
  assert.match(html, /class="split-avatar is-add"/);
  assert.doesNotMatch(html, /pane-sheet/, 'the sheet opens on tap, not on the first render');
});

test('one pane shows one avatar and no overflow badge', () => {
  const html = render(card('t1', '唯一', [agent('p1', 't1')], 'p1'));
  assert.equal((html.match(/class="split-avatar /g) ?? []).length, 1, 'one pane means one avatar');
  assert.doesNotMatch(html, /split-avatar-more/, 'nothing is hidden');
});
