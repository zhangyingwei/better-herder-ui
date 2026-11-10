import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent, BrowserPane, TerminalPane } from '../shared/types.js';
import { mergePaneEntries } from '../src/panes.js';

const filename = fileURLToPath(new URL('../src/components/PaneTabs.tsx', import.meta.url));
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

function agent(id: string, name: string): Agent {
  return { id, panelId: 'tab', parentAgentId: null, kind: 'claude', name, status: 'idle', model: '', reasoning: '' };
}

function browser(id: string, title: string): BrowserPane {
  return { id, panelId: 'tab', title, url: 'http://127.0.0.1:5175/', cdpPort: 9222, order: 0 };
}

function terminal(id: string, title: string): TerminalPane {
  return { id, panelId: 'tab', title, cwd: '/work', order: 0 };
}

function render(panes: ReturnType<typeof mergePaneEntries>, activeId: string) {
  assert.equal(typeof compiled.exports.PaneTabs, 'function', 'PaneTabs must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.PaneTabs, {
    panes, activeId, completionSeen: {}, attentionSeen: {}, onSelect: () => {}, onCloseAgent: () => {},
  }));
}

/** The tab containers, not the `.agent-tabs` wrapper that shares the prefix. */
function tabParts(html: string): string[] {
  return html.split('<div class="agent-tab').slice(1).filter(part => !part.startsWith('s"'));
}

test('desktop tabs interleave the browser pane where Herdr puts it', () => {
  const panes = mergePaneEntries([agent('a', 'Claude')], [browser('p', '团队空间')], [], ['p', 'a']);
  const html = render(panes, 'p');
  assert.match(html, /role="tablist" aria-label="分屏"/);
  assert.ok(html.indexOf('团队空间') < html.indexOf('Claude'), 'the browser tab keeps pane order');
  assert.match(html, /aria-label="浏览器：团队空间，只读镜像"/);
  assert.match(html, /class="readonly-chip">只读/);
  assert.match(html, /aria-selected="true"[^>]*class="agent-tab-switch"[^>]*>[\s\S]*团队空间/);
});

test('a browser tab has no close button; an Agent tab keeps one', () => {
  const panes = mergePaneEntries([agent('a', 'Claude')], [browser('p', '团队空间')], [], ['p', 'a']);
  const html = render(panes, 'a');
  const tabs = tabParts(html);
  assert.equal(tabs.length, 2);
  assert.equal((html.match(/class="agent-tab-close"/g) ?? []).length, 1, 'only the Agent tab can be closed');
  assert.match(html, /aria-label="关闭 Claude 标签页"/);
  assert.doesNotMatch(html, /关闭 团队空间/);
  assert.match(tabs[0], /团队空间/);
});

test('the active tab follows the selected pane id', () => {
  const panes = mergePaneEntries([agent('a', 'Claude')], [browser('p', '团队空间')], [], ['a', 'p']);
  const html = render(panes, 'p');
  const tabs = tabParts(html);
  assert.match(tabs[0], /^"/, 'the Agent tab is not active');
  assert.match(tabs[1], /^ active"/, 'the browser tab is active');
  assert.match(tabs[1], /团队空间/);
});

test('a terminal tab renders with the prompt icon and no close button', () => {
  const panes = mergePaneEntries([agent('a', 'Claude')], [], [terminal('t', '~/Developer/app')], ['t', 'a']);
  const html = render(panes, 't');
  const tabs = tabParts(html);
  assert.equal(tabs.length, 2);
  assert.match(tabs[0], /aria-label="终端：~\/Developer\/app"/);
  assert.match(tabs[0], /aria-selected="true"/);
  assert.doesNotMatch(html, /关闭 ~\/Developer\/app/);
});
