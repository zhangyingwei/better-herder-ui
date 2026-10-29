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

test('the default picker is click-first: no path input, no project-name field', () => {
  const html = render();
  assert.match(html, /最近使用/);
  assert.match(html, /working-project/);
  assert.match(html, /当前/);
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
