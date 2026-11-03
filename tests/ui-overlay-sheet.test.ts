import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/ui/primitives/sheet.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function render(overrides: Record<string, unknown> = {}) {
  assert.equal(typeof compiled.exports.Sheet, 'function', 'Sheet must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.Sheet, {
    open: true,
    title: '新建项目',
    onClose: () => {},
    portal: false,
    mobile: false,
    ...overrides,
  }, createElement('p', null, '正文')));
}

test('a closed sheet renders nothing', () => {
  assert.equal(render({ open: false }), '', 'closed sheets unmount their surface');
});

test('desktop sheet keeps a trailing close X', () => {
  const html = render();
  assert.match(html, /class="ui-overlay ui-overlay--sheet"/, 'the sheet surface class is applied');
  assert.match(html, /role="dialog"/, 'sheets are dialogs');
  assert.match(html, /aria-modal="true"/, 'sheets are modal');
  assert.match(html, /aria-label="关闭对话框"/, 'the desktop X is labelled');
  assert.equal(html.includes('>完成<'), false, 'desktop sheets do not show Done');
  assert.equal(html.includes('>取消<'), false, 'desktop sheets do not show Cancel');
});

test('phone sheet shows a trailing Done and a drag handle', () => {
  const html = render({ mobile: true });
  assert.match(html, /class="ui-overlay-nav is-trailing"><button type="button" class="ui-overlay-nav-action is-trailing">完成<\/button>/, 'phone sheets put Done on the trailing edge');
  assert.match(html, /class="ui-overlay-grabber"/, 'phone sheets expose the drag handle');
  assert.equal(html.includes('aria-label="关闭对话框"'), false, 'phones do not also render the desktop X');
});

test('draggable={false} removes the drag handle but keeps the sheet', () => {
  const html = render({ mobile: true, draggable: false });
  assert.equal(html.includes('ui-overlay-grabber'), false, 'an explicit false disables dragging');
  assert.match(html, /ui-overlay--sheet/, 'the sheet itself still renders');
});

test('sheet forwards scrim/motion props without changing the surface contract', () => {
  const html = render({ contentClassName: 'custom-body', className: 'is-tall' });
  assert.match(html, /class="ui-overlay ui-overlay--sheet is-tall"/, 'surface className is passed through');
  assert.match(html, /class="ui-overlay-body custom-body"/, 'body className is passed through');
});

test('sheet forwards caller data-* and aria-* to the surface root', () => {
  const html = render({ 'data-testid': 'sheet-surface', 'aria-describedby': 'sheet-description' });
  assert.match(html, /data-testid="sheet-surface"/, 'data-testid survives the Sheet facade');
  assert.match(html, /aria-describedby="sheet-description"/, 'caller aria-describedby survives the Sheet facade');
});
