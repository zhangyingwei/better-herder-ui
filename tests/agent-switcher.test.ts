import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent } from '../shared/types';

const filename = fileURLToPath(new URL('../src/components/AgentSwitcher.tsx', import.meta.url));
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

function agent(id: string, name: string, patch: Partial<Agent> = {}): Agent {
  return { id, panelId: 'panel', parentAgentId: null, kind: 'claude', name, status: 'idle', model: '', reasoning: '', ...patch };
}

function render(agents: Agent[], seen: { completion?: Record<string, number>; attention?: Record<string, number> } = {}, activeId = agents[0]?.id ?? '') {
  assert.equal(typeof compiled.exports.AgentSwitcher, 'function', 'AgentSwitcher must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.AgentSwitcher, {
    agents, activeId, completionSeen: seen.completion ?? {}, attentionSeen: seen.attention ?? {},
    onSelect: () => {}, onCloseAgent: () => {}, onClosePane: () => {},
  }));
}

function browser(id: string, title: string) {
  return { id, panelId: 'panel', title, url: `http://127.0.0.1:5175/${id}`, cdpPort: 9222, order: 0 };
}

function terminal(id: string, title: string) {
  return { id, panelId: 'panel', title, cwd: '/work', order: 0 };
}

function renderPanes(agents: Agent[], browsers: ReturnType<typeof browser>[], paneOrder: string[], activeId: string, terminals: ReturnType<typeof terminal>[] = [], closingId?: string) {
  assert.equal(typeof compiled.exports.AgentSwitcher, 'function', 'AgentSwitcher must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.AgentSwitcher, {
    agents, browsers, terminals, paneOrder, activeId, completionSeen: {}, attentionSeen: {}, closingId,
    onSelect: () => {}, onCloseAgent: () => {}, onClosePane: () => {},
  }));
}

test('one Agent needs no rail, so nothing renders', () => {
  assert.equal(render([agent('a', 'Claude')]), '');
});

test('every Agent gets a card with its full name', () => {
  const html = render([agent('a', '项目菜单弹窗尺寸'), agent('b', '手机端关闭按钮设计', { kind: 'codex' })]);
  assert.match(html, /role="tablist"/);
  assert.equal((html.match(/class="agent-card(?: is-active)?"/g) ?? []).length, 2);
  assert.match(html, /项目菜单弹窗尺寸/);
  assert.match(html, /手机端关闭按钮设计/);
  // The card owns the switch; closing sits behind a long press instead.
  assert.doesNotMatch(html, /关闭 <|aria-label="关闭 /);
});

test('the active card is the selected tab', () => {
  const agents = [agent('a', 'A'), agent('b', 'B')];
  const html = render(agents, {}, 'b');
  const cards = html.split('<button').filter(part => part.includes('class="agent-card'));
  assert.equal(cards.length, 2);
  assert.match(cards[0], /aria-selected="false"/);
  assert.match(cards[1], /aria-selected="true"/);
  assert.doesNotMatch(cards[0], /is-active/);
  assert.match(cards[1], /agent-card is-active/);
});

test('each card carries the Agent kind mark', () => {
  const html = render([agent('a', 'A', { kind: 'claude' }), agent('b', 'B', { kind: 'codex' }), agent('c', 'C', { kind: 'pi' })]);
  assert.match(html, /class="agent-mark is-claude"/);
  assert.match(html, /class="agent-mark is-codex"/);
  assert.match(html, /class="agent-mark is-pi"/);
  assert.match(html, /Claude Code，A，/);
});

test('each card states what the Agent is doing', () => {
  const agents = [agent('a', 'A', { status: 'running' }), agent('b', 'B', { status: 'running', attentionSeq: 3 }), agent('c', 'C', { status: 'done', completedSeq: 2 }), agent('d', 'D', { status: 'idle' })];
  const html = render(agents);
  assert.match(html, /进行中/);
  assert.match(html, /等待你的回答/);
  assert.match(html, /已完成 · 未读/);
  assert.match(html, /就绪/);
});

test('seen watermarks clear the waiting and unread wording', () => {
  const agents = [agent('a', 'A'), agent('b', 'B', { status: 'running', attentionSeq: 3, completedSeq: 2 })];
  const before = render(agents);
  assert.match(before, /等待你的回答/);
  assert.match(before, /is-attention/);
  const after = render(agents, { attention: { b: 3 }, completion: { b: 2 } });
  assert.doesNotMatch(after, /等待你的回答/);
  assert.doesNotMatch(after, /已完成 · 未读/);
});

test('browser panes share the rail in Herdr pane order', () => {
  const html = renderPanes(
    [agent('w1Z:p2', 'Claude'), agent('w1Z:p4', 'Codex')],
    [browser('w1Z:p1', '团队空间'), browser('w1Z:p3', '文档')],
    ['w1Z:p1', 'w1Z:p2', 'w1Z:p3', 'w1Z:p4'],
    'w1Z:p1',
  );
  assert.equal((html.match(/class="agent-card(?: is-active)?"/g) ?? []).length, 4);
  const order = ['团队空间', 'Claude', '文档', 'Codex'].map(name => html.indexOf(name));
  assert.deepEqual([...order].sort((left, right) => left - right), order, 'cards follow paneOrder, not Agents-first');
  assert.match(html, /浏览器，团队空间，只读，当前/);
  assert.match(html, /agent-card-dot is-browser/);
  assert.match(html, /ui-icon/, 'the browser card carries the globe icon');
});

test('browser and terminal cards advertise the long-press close menu too', () => {
  const html = renderPanes([agent('a', 'Claude')], [browser('p', '团队空间')], ['p', 't', 'a'], 'a', [terminal('t', '终端')]);
  const cards = html.split('<button').filter(part => part.includes('class="agent-card'));
  assert.equal(cards.length, 3);
  const browserCard = cards.find(card => card.includes('团队空间'));
  const terminalCard = cards.find(card => card.includes('终端'));
  const agentCard = cards.find(card => card.includes('Claude'));
  assert.ok(browserCard, 'the browser card is rendered');
  assert.ok(terminalCard, 'the terminal card is rendered');
  assert.ok(agentCard, 'the Agent card is rendered');
  assert.match(browserCard!, /长按可关闭/);
  assert.match(terminalCard!, /长按可关闭/);
  assert.match(agentCard!, /长按可关闭/);
});

test('two browsers alone still get a rail', () => {
  const html = renderPanes([], [browser('p1', '甲'), browser('p2', '乙')], ['p1', 'p2'], 'p2');
  assert.equal((html.match(/class="agent-card(?: is-active)?"/g) ?? []).length, 2);
  assert.match(html, /agent-card is-active[^>]*aria-label="浏览器，乙，只读，当前。长按可关闭"/);
});

test('a closing pane keeps its card, blocked and spinning until the snapshot drops it', () => {
  const html = renderPanes([agent('a', 'Claude')], [browser('p', '团队空间')], ['p', 't', 'a'], 'a', [terminal('t', '终端')], 't');
  const cards = html.split('<button').filter(part => part.includes('class="agent-card'));
  assert.equal(cards.length, 3, 'the closing card is not removed early');
  const closing = cards.find(card => card.includes('终端') && card.includes('is-closing'));
  assert.ok(closing, 'the closing terminal card is rendered');
  assert.match(closing!, /agent-card is-closing"/);
  assert.match(closing!, /aria-busy="true"/);
  assert.match(closing!, /disabled=""/, 'the closing card cannot be tapped');
  assert.match(closing!, /aria-label="终端，终端，正在关闭"/);
  assert.match(closing!, /role="status" aria-label="正在关闭"/);
  assert.match(closing!, /正在关闭…/);
  assert.doesNotMatch(closing!, /长按可关闭/);
  assert.match(html, /aria-label="浏览器，团队空间，只读。长按可关闭"/, 'other cards still switch normally');
});
