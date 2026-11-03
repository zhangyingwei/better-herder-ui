import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project } from '../shared/types.js';
import type { ProjectPickerProps } from '../src/components/ProjectPicker.js';

const filename = fileURLToPath(new URL('../src/components/ProjectPicker.tsx', import.meta.url));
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

const project = (id: string, name: string, path: string): Project => ({ id, name, path, createdAt: '', browserUrl: '' });

function render(patch: Partial<ProjectPickerProps> = {}) {
  assert.equal(typeof compiled.exports.ProjectPicker, 'function', 'ProjectPicker must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.ProjectPicker, {
    busy: false,
    error: '',
    projects: [project('p1', 'working-project', '/Users/me/Developer/working-project')],
    activeProjectId: 'p1',
    onSubmit: () => {},
    onCancel: () => {},
    ...patch,
  }));
}

test('the default picker is click-first: browse is selected, the path field only appears on demand', () => {
  const html = render();
  assert.match(html, /最近使用/);
  assert.match(html, /working-project/);
  assert.match(html, /当前/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>浏览/);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>输入路径/);
  assert.doesNotMatch(html, /aria-label="文件夹路径"/);
  assert.doesNotMatch(html, /aria-label="新文件夹名称"/);
  assert.doesNotMatch(html, /项目名称/);
  assert.doesNotMatch(html, /本地路径/);
});

test('the commit button names the folder and waits for the listing', () => {
  const html = render();
  assert.match(html, /正在读取…/);
  assert.match(html, /picker-commit[^>]*disabled/);
});

test('picker errors surface without closing the dialog', () => {
  const html = render({ error: '项目路径不在允许访问的目录内' });
  assert.match(html, /项目路径不在允许访问的目录内/);
  assert.match(html, /role="alert"/);
});

test('the picker starts with no trust prompt; it only appears after a refusal', () => {
  const html = render();
  assert.doesNotMatch(html, /信任此目录/);
  assert.doesNotMatch(html, /正在信任/);
});

test('trust copy promises only what each action will do', () => {
  assert.equal(typeof compiled.exports.trustPromptCopy, 'function', 'trustPromptCopy must be exported');
  const project = compiled.exports.trustPromptCopy('project');
  const folder = compiled.exports.trustPromptCopy('folder');
  assert.match(project, /创建 Workspace/);
  assert.match(project, /读取这个项目内的文件/);
  assert.match(folder, /新建文件夹/);
  assert.doesNotMatch(folder, /Workspace/);
});

const home = { name: 'me', path: '/Users/me', trusted: false };
const trustedHome = { name: 'me', path: '/Users/me', trusted: true };
const developer = { name: 'Developer', path: '/Users/me/Developer', trusted: true };

test('a quick location anchors the breadcrumb even before it is trusted', () => {
  assert.equal(typeof compiled.exports.breadcrumbTrail, 'function', 'breadcrumbTrail must be exported');
  const trail = compiled.exports.breadcrumbTrail([home], '/Users/me/Developer/scratch');
  assert.deepEqual(trail, [
    { name: 'me', path: '/Users/me' },
    { name: 'Developer', path: '/Users/me/Developer' },
    { name: 'scratch', path: '/Users/me/Developer/scratch' },
  ]);
  assert.deepEqual(compiled.exports.breadcrumbTrail([home], '/Users/me').map((crumb: { name: string }) => crumb.name), ['me']);
});

test('the most specific location anchors the breadcrumb', () => {
  const trail = compiled.exports.breadcrumbTrail([home, developer], '/Users/me/Developer/scratch/src');
  assert.deepEqual(trail, [
    { name: 'Developer', path: '/Users/me/Developer' },
    { name: 'scratch', path: '/Users/me/Developer/scratch' },
    { name: 'src', path: '/Users/me/Developer/scratch/src' },
  ]);
  assert.deepEqual(compiled.exports.breadcrumbTrail([trustedHome], '/Users/me/Developer').map((crumb: { name: string }) => crumb.name), ['me', 'Developer']);
});

test('an untrusted Windows home shortcut also anchors the breadcrumb', () => {
  const trail = compiled.exports.breadcrumbTrail([{ name: 'me', path: 'C:\\Users\\me', trusted: false }], 'C:\\Users\\me\\project');
  assert.deepEqual(trail, [
    { name: 'me', path: 'C:\\Users\\me' },
    { name: 'project', path: 'C:\\Users\\me\\project' },
  ]);
});

test('only a trusted root allows creating in the current folder', () => {
  assert.equal(typeof compiled.exports.isTrustedLocation, 'function', 'isTrustedLocation must be exported');
  assert.equal(compiled.exports.isTrustedLocation([home, developer], '/Users/me/Developer/scratch'), true);
  assert.equal(compiled.exports.isTrustedLocation([home, developer], '/Users/me/Documents'), false);
  assert.equal(compiled.exports.isTrustedLocation([home], '/Users/me/Developer'), false);
});
