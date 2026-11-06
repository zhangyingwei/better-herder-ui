import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent, Project } from '../shared/types';

const filename = fileURLToPath(new URL('../src/components/SubagentSwitcher.tsx', import.meta.url));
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

const project: Project = { id: 'project', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' };

function agent(id: string, name: string, status: Agent['status'] = 'running'): Agent {
  return { id, panelId: 'panel', parentAgentId: 'parent', kind: 'claude', name, status, model: '', reasoning: '' };
}

function render(subagents: Agent[], props: { onOpenPanel?: () => void; panelOpen?: boolean } = {}) {
  assert.equal(typeof compiled.exports.SubagentSwitcher, 'function', 'SubagentSwitcher must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.SubagentSwitcher, {
    subagents, messages: [], runs: [], project, onOpenFile: () => {}, ...props,
  }));
}

test('desktop entry reflects the tools panel instead of promising a modal sheet', () => {
  const html = render([agent('a', 'Explore')], { onOpenPanel: () => {}, panelOpen: true });
  assert.match(html, /aria-expanded="true"/, 'desktop entry follows the external panel');
  assert.doesNotMatch(html, /aria-haspopup="dialog"/, 'desktop entry opens a non-modal tools panel');
});

test('phone entry retains its sheet semantics', () => {
  const html = render([agent('a', 'Explore')]);
  assert.match(html, /aria-haspopup="dialog"/, 'phone entry opens a sheet');
  assert.match(html, /aria-expanded="false"/, 'phone sheet starts closed');
});

test('the header stack renders nothing without subagents', () => {
  assert.equal(render([]), '');
});

test('one subagent is enough to show the stack', () => {
  const html = render([agent('a', 'Explore the codebase')]);
  assert.match(html, /aria-label="查看子代理，共 1 个，1 个进行中"/);
  assert.equal((html.match(/class="subagent-avatar"/g) ?? []).length, 1);
  assert.match(html, />E</);
});

test('the stack shows three subagents in full and counts the rest', () => {
  const four = render([agent('a', 'A'), agent('b', 'B'), agent('c', 'C'), agent('d', 'D')]);
  assert.equal((four.match(/class="subagent-avatar"/g) ?? []).length, 2);
  assert.match(four, /class="subagent-avatar is-overflow"[^>]*>\+2</);
  assert.match(four, /共 4 个/);
});

test('the stack counts running subagents for its accessible label', () => {
  const html = render([agent('a', 'A', 'running'), agent('b', 'B', 'done'), agent('c', 'C', 'running')]);
  assert.match(html, /共 3 个，2 个进行中/);
  assert.equal((html.match(/is-running/g) ?? []).length, 2);
});
