import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentCapability } from '../shared/types.js';

// esbuild's sync build keeps the component under test in the same process as the assertions.
function load(relative: string): Record<string, any> {
  const filename = fileURLToPath(new URL(`../${relative}`, import.meta.url));
  const compiled: { exports: Record<string, any> } = { exports: {} };
  if (!existsSync(filename)) return compiled.exports;
  const result = buildSync({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0]!.text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
  return compiled.exports;
}
const mark = load('src/components/AgentMark.tsx');
const split = load('src/components/SplitMenu.tsx');

function markHtml(kind: string, size?: number): string {
  assert.equal(typeof mark.AgentMark, 'function', 'AgentMark must be exported');
  return renderToStaticMarkup(createElement(mark.AgentMark, { kind, ...(size ? { size } : {}) }));
}

test('OMP uses its official π-and-connector mark, and the connector survives tab size', () => {
  const small = markHtml('omp');
  const large = markHtml('omp', 20);
  const pi = markHtml('pi');
  assert.match(small, /class="agent-mark is-omp"/);
  assert.match(small, /viewBox="0 0 24 24"/, 'tabs use the 24-unit redraw');
  assert.equal((small.match(/fill="currentColor"/g) ?? []).length, 3, 'the π strokes inherit the mark color');
  assert.equal((small.match(/fill="#f97316"/g) ?? []).length, 1, 'the enlarged connector keeps OMP’s orange visible at 12px');
  assert.doesNotMatch(small, /<path d=/, 'the official mark is drawn with rects, not a custom path');
  assert.match(large, /viewBox="0 0 120 90"/, 'pickers use the full official icon');
  assert.equal((large.match(/fill="#f97316"/g) ?? []).length, 3, 'the connector and its dots return at 20px');
  assert.doesNotMatch(pi, /#f97316/, 'Pi never borrows OMP’s orange connector');
});

test('the split menu offers OMP after Pi and respects capability availability', () => {
  assert.equal(typeof split.SplitMenu, 'function', 'SplitMenu must be exported');
  const capabilities: AgentCapability[] = [
    { kind: 'claude', name: 'Claude Code', available: true, models: [], reasoning: [''], commands: [], supportsSubagents: true },
    { kind: 'codex', name: 'Codex', available: true, models: [], reasoning: [''], commands: [], supportsSubagents: false },
    { kind: 'pi', name: 'Pi', available: true, models: [], reasoning: [''], commands: [], supportsSubagents: false },
    { kind: 'omp', name: 'OMP', available: true, models: [], reasoning: [''], commands: [], supportsSubagents: false },
  ];
  const render = (list: AgentCapability[]) => renderToStaticMarkup(createElement(split.SplitMenu, {
    dialog: true, popover: false, title: '克隆到新分屏', paneCount: 1, capabilities: list,
    onChoose: () => {}, onClose: () => {},
  }));
  const html = render(capabilities);
  const order = [...html.matchAll(/agent-choice-mark (claude|codex|pi|omp)/g)].map(match => match[1]);
  assert.deepEqual(order.slice(0, 4), ['claude', 'codex', 'pi', 'omp']);
  assert.match(html, /OMP/);
  // An installed-but-unavailable OMP keeps its row and shows the CLI's own reason.
  const unavailable = render(capabilities.map(cap => cap.kind === 'omp' ? { ...cap, available: false, reason: 'OMP 未安装或不在 PATH 中。' } : cap));
  assert.match(unavailable, /OMP 未安装或不在 PATH 中。/);
});

test('OMP colors are declared for the tab mark and the picker chip', () => {
  const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');
  assert.match(css, /\.agent-mark\.is-omp\s*\{\s*color:\s*#5e7f8c;?\s*\}/);
  assert.match(css, /\.agent-choice-mark\.omp\s*\{\s*background:\s*#edf1f2;\s*color:\s*#5e7f8c;?\s*\}/);
});
