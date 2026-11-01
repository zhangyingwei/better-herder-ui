import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FileViewerProps } from '../src/components/FileViewer.js';

const filename = fileURLToPath(new URL('../src/components/FileViewer.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', './PdfPreview'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function props(patch: Partial<FileViewerProps> = {}): FileViewerProps {
  return {
    project: { id: 'project', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' },
    path: 'src/components/Tools.tsx',
    ...patch,
  };
}

function render(patch: Partial<FileViewerProps> = {}) {
  assert.equal(typeof compiled.exports.FileViewer, 'function', 'FileViewer must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.FileViewer, props(patch)));
}

test('a preview opened from the conversation offers the tree jump', () => {
  const html = render({ onRevealInTools: () => {} });
  assert.match(html, /aria-label="在文件面板中打开"/);
  assert.doesNotMatch(render(), /aria-label="在文件面板中打开"/, 'the handler is what offers the jump');
});

test('the rail preview never offers to jump into itself', () => {
  assert.doesNotMatch(render({ compact: true, onRevealInTools: () => {} }), /aria-label="在文件面板中打开"/);
  assert.doesNotMatch(render({ path: '', onRevealInTools: () => {} }), /aria-label="在文件面板中打开"/);
});
