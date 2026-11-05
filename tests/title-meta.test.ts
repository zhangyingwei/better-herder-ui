import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/components/TitleMeta.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

const panel = (patch: Record<string, unknown> = {}) => ({
  id: 'panel', projectId: 'project', title: '面板 1', branch: 'weeco/button-color-tokens',
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z', ...patch,
} as any);

const worktree = (repoName?: string) => ({
  repoKey: 'repo-key', repoName: repoName ?? 'better-herder-ui', repoRoot: '/repo',
  checkoutPath: '/repo/worktree', isLinked: true,
});

const project = (patch: Record<string, unknown> = {}) => ({
  id: 'project', name: 'better-herder-ui', path: '/repo/worktree', createdAt: '', browserUrl: '',
  worktree: worktree(), ...patch,
} as any);

const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(compiled.exports.TitleMeta, props));

test('desktop worktree with a repo name shows the repo instead of the badge', () => {
  const html = render({ panel: panel(), project: project(), projectRepo: project({ id: 'main', path: '/repo' }), mobile: false });
  assert.match(html, /class="worktree-repo"/);
  assert.match(html, /class="title-meta-sep"/);
  assert.doesNotMatch(html, /worktree-badge/);
});

test('desktop worktree falls back to the badge when no repo name is available', () => {
  const html = render({ panel: panel(), project: project({ worktree: worktree('') }), mobile: false });
  assert.match(html, /class="worktree-badge"/);
  assert.doesNotMatch(html, /worktree-repo|title-meta-sep/);
});

test('phone keeps the badge because the repo line is hidden', () => {
  const html = render({ panel: panel(), project: project(), projectRepo: project({ id: 'main', path: '/repo' }), mobile: true });
  assert.match(html, /class="worktree-badge"/);
  assert.doesNotMatch(html, /worktree-repo|title-meta-sep/);
});

test('a plain project has no worktree metadata', () => {
  const html = render({ panel: panel(), project: project({ worktree: undefined }), mobile: false });
  assert.doesNotMatch(html, /worktree-badge|worktree-repo|title-meta-sep/);
});

test('work branches keep the green state; trunk branches stay quiet', () => {
  assert.match(render({ panel: panel(), project: project(), mobile: false }), /branch-label is-work/);
  assert.doesNotMatch(render({ panel: panel({ branch: 'main' }), project: project(), mobile: false }), /branch-label is-work/);
});

test('a missing branch reads as a quiet empty label', () => {
  const html = render({ panel: panel({ branch: '' }), project: project({ worktree: undefined }), mobile: false });
  assert.match(html, /branch-label is-empty/);
  assert.match(html, /未关联 Git 分支/);
});
