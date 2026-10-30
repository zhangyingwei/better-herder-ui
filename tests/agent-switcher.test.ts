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
    onSelect: () => {}, onCloseAgent: () => {},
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
