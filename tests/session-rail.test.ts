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

function render(cards: ConversationCard[], activePanelId: string, creating = false) {
  assert.equal(typeof compiled.exports.SessionRail, 'function', 'SessionRail must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.SessionRail, {
    cards, activePanelId, creating, tablet: false,
    onSelectPanel: () => {}, onCreateConversation: () => {},
  }));
}

test('each conversation is a tab in the 44px strip, current one selected', () => {
  const html = render([
    card('t1', '重构登录', ['a1', 'a2'].map(id => agent(id, 't1')), 'a2'),
    card('t2', '修 CI', [agent('b1', 't2', { status: 'queued', attentionSeq: 2 })], 'b1'),
  ], 't1');
  assert.match(html, /class="conversation-tabs" role="tablist" aria-label="对话"/);
  assert.equal((html.match(/class="conv-tab(?: is-active)?"/g) ?? []).length, 2, 'one tab per conversation');
  assert.match(html, /role="tab" aria-selected="true"[^>]*class="conv-tab is-active"/);
  assert.match(html, /aria-label="重构登录，空闲，当前"/);
  assert.match(html, /class="conv-tab-name">重构登录</);
  assert.match(html, /aria-label="修 CI，等待你的回答"/);
  assert.doesNotMatch(html, /rail-card|rail-new-card/, 'the card rail is gone');
  assert.doesNotMatch(html, /长按可关闭/, 'closing moves to the topbar ⋯, not a hidden long press');
});

test('collapsed tabs still carry their full title for assistive tech', () => {
  const html = render([
    card('t1', '重构登录', [agent('a1', 't1')], 'a1'),
    card('t2', '排查 CI 失败的原因', [agent('b1', 't2')], 'b1'),
  ], 't1');
  // The visual title is hidden by CSS on inactive tabs; the aria-label keeps it readable.
  assert.match(html, /aria-label="排查 CI 失败的原因，空闲"/);
  assert.match(html, /class="conv-tab-name">排查 CI 失败的原因</, 'the name stays in the DOM for the expanded state transition');
});

test('the right end pins only the always-visible new conversation', () => {
  const html = render([card('t1', '重构登录', ['a1', 'a2'].map(id => agent(id, 't1')), 'a1')], 't1');
  assert.match(html, /class="conversation-tabs-actions"/);
  assert.match(html, /class="conv-new" aria-label="新建对话" title="新建对话"/);
  assert.doesNotMatch(html, /conv-pane-btn|conv-pane-chip|pane-sheet/, 'splits moved to the topbar avatar stack');
});

test('an empty conversation keeps the new-conversation entry and creating shows a spinner', () => {
  const empty = render([card('t1', '空白', [], '')], 't1');
  assert.match(empty, /class="conv-new" aria-label="新建对话"/);
  const creating = render([card('t1', '唯一', [agent('a1', 't1')], 'a1')], 't1', true);
  assert.match(creating, /class="conv-new" aria-label="新建对话" title="新建对话" aria-busy="true" disabled/);
  assert.match(creating, /正在新建对话/);
});
