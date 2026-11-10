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

const filename = fileURLToPath(new URL('../src/components/SessionRail.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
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
    unread: agents.filter(item => item.completedSeq !== undefined).length,
    attention: agents.some(item => item.attentionSeq !== undefined),
    primaryAgent: agents[0],
  };
}

function render(cards: ConversationCard[], activePanelId: string, creating = false, canClose = true) {
  assert.equal(typeof compiled.exports.SessionRail, 'function', 'SessionRail must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.SessionRail, {
    cards, activePanelId, creating, canClose, tablet: false,
    completionSeen: {}, attentionSeen: {},
    onSelectPanel: () => {}, onSelectPane: () => {}, onCreateConversation: () => {},
    onCreateSplit: () => {}, onRequestClosePanel: () => {},
  }));
}

test('each conversation is a card with a separate title and facepile button', () => {
  const html = render([
    card('t1', '重构登录', ['a1', 'a2'].map(id => agent(id, 't1')), 'a2'),
    card('t2', '修 CI', [agent('b1', 't2', { status: 'queued', attentionSeq: 2 })], 'b1'),
  ], 't1');
  assert.match(html, /class="conversation-rail" role="tablist" aria-label="对话"/);
  assert.equal((html.match(/class="rail-card(?: is-active)?"/g) ?? []).length, 2, 'one card per conversation');
  assert.match(html, /role="tab" aria-selected="true"[^>]*aria-label="重构登录，空闲，当前。长按可关闭"/);
  assert.match(html, /aria-label="查看 重构登录 的 2 个分屏"/);
  assert.match(html, /aria-label="给 重构登录 新建分屏"/);
  assert.match(html, /rail-card is-active/);
  assert.doesNotMatch(html, /<button(?:(?!<\/button>)[\s\S])*<button/, 'the card is not one nested button');
});

test('the facepile leads with the current pane and folds the rest into +N', () => {
  const agents = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => agent(id, 't1'));
  const html = render([card('t1', '多分屏', agents, 'p6')], 't1');
  const p6 = html.indexOf('title="p6 · 空闲"');
  const p1 = html.indexOf('title="p1 · 空闲"');
  const p2 = html.indexOf('title="p2 · 空闲"');
  assert.ok(p6 >= 0 && p1 >= 0 && p2 >= 0, 'the visible chips are rendered');
  assert.ok(p6 < p1 && p1 < p2, 'the current pane sits first and the rest keep pane order');
  assert.match(html, /class="pane-more"[^>]*>\+2</, 'two hidden panes become +N');
  assert.equal((html.match(/class="pane-chip/g) ?? []).length, 4, 'at most four chips render');
});

test('the rail ends with an explicit new-conversation card and a disabled creating state', () => {
  const html = render([card('t1', '唯一', [agent('a1', 't1')], 'a1')], 't1', true);
  assert.match(html, /class="rail-new-card" aria-label="新建对话" title="新建对话" disabled/);
  assert.match(html, /正在新建对话/);
});

test('the last conversation does not advertise closing itself', () => {
  const html = render([card('t1', '唯一', [agent('a1', 't1')], 'a1')], 't1', false, false);
  assert.doesNotMatch(html, /长按可关闭/);
});
