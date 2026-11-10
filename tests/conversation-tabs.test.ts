import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent, Panel } from '../shared/types.js';

const filename = fileURLToPath(new URL('../src/components/ConversationTabs.tsx', import.meta.url));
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

function render(panels: Panel[], agents: Agent[], activeId: string, creating = false, runs: any[] = []) {
  assert.equal(typeof compiled.exports.ConversationTabs, 'function', 'ConversationTabs must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.ConversationTabs, {
    panels, agents, runs, activeId, completionSeen: {}, attentionSeen: {}, creating,
    onSelect: () => {}, onCreate: () => {},
  }));
}

test('the conversation row lists every conversation and pins the create button at its end', () => {
  const html = render([panel('t1', '重构登录'), panel('t2', '修 CI')], [agent('a1', 't1', { status: 'running' })], 't1', false, [{ id: 'r1', panelId: 't1', agentId: 'a1', status: 'running' }]);
  assert.match(html, /role="tablist" aria-label="对话"/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 2, 'one tab per conversation');
  assert.match(html, /aria-selected="true"[^>]*aria-label="重构登录，进行中，当前"/);
  assert.match(html, /aria-label="修 CI，空闲"/);
  assert.match(html, /class="tab-add" aria-label="新建对话"/, 'the create button lives at the row end');
  assert.ok(html.indexOf('重构登录') < html.indexOf('修 CI'), 'tabs keep conversation order');
});

test('a waiting conversation outranks its running state in the tab copy', () => {
  const html = render([panel('t1', '等待审批')], [agent('a1', 't1', { status: 'queued', attentionSeq: 2 })], 't1');
  assert.match(html, /aria-label="等待审批，等待你的回答，当前"/);
  assert.match(html, /attention-dot/);
});

test('creating a conversation shows an in-row spinner and disables the add button', () => {
  const html = render([panel('t1')], [], 't1', true);
  assert.match(html, /class="tab-add" aria-label="新建对话"[^>]*disabled/);
  assert.match(html, /tab-creating" role="status" aria-label="正在新建对话"/);
});

test('a conversation tab is one button, so no close control nests inside a switch', () => {
  const html = render([panel('t1'), panel('t2')], [], 't1');
  assert.equal((html.match(/class="conversation-tab"/g) ?? []).length, 1, 'one inactive tab');
  assert.equal((html.match(/class="conversation-tab is-active"/g) ?? []).length, 1, 'one active tab');
  assert.doesNotMatch(html, /<button(?:(?!<\/button>)[\s\S])*<button/, 'no button nests inside another');
});
