import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/ui/primitives/fullscreen-page.tsx', import.meta.url));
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
  assert.equal(typeof compiled.exports.FullscreenPage, 'function', 'FullscreenPage must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.FullscreenPage, {
    open: true,
    title: '文件预览',
    onClose: () => {},
    portal: false,
    mobile: false,
    ...overrides,
  }, createElement('div', null, '内容')));
}

test('desktop fullscreen defaults to the wide card', () => {
  const html = render();
  assert.match(html, /class="ui-overlay ui-overlay--fullscreen ui-overlay--wide"/, 'wide is the default size class');
  assert.match(html, /role="dialog"/, 'fullscreen pages are dialogs');
  assert.match(html, /aria-label="关闭对话框"/, 'desktop keeps the corner close X');
  assert.match(html, /data-size="wide"/, 'the size is exposed for CSS');
});

test('settings picks the narrower settings card', () => {
  const html = render({ size: 'settings' });
  assert.match(html, /class="ui-overlay ui-overlay--fullscreen ui-overlay--settings"/, 'settings size class is applied');
  assert.equal(html.includes('ui-overlay--wide'), false, 'settings does not keep the wide class');
});

test('phones turn the page into a full-screen view with a trailing Done', () => {
  const html = render({ mobile: true });
  assert.match(html, /class="ui-overlay-nav is-trailing"><button type="button" class="ui-overlay-nav-action is-trailing">完成<\/button>/, 'phones show Done on the trailing edge');
  assert.equal(html.includes('aria-label="关闭对话框"'), false, 'phones do not show the desktop X');
  assert.equal(html.includes('ui-overlay-grabber'), false, 'full-screen pages do not drag');
});

test('navLeading and navTrailing replace the default actions', () => {
  const html = render({
    mobile: true,
    navLeading: createElement('button', { type: 'button' }, '取消'),
    navTrailing: createElement('button', { type: 'button' }, '添加'),
  });
  assert.match(html, /class="ui-overlay-nav is-leading"><button type="button">取消<\/button>/, 'the leading slot is caller-owned');
  assert.match(html, /class="ui-overlay-nav is-trailing"><button type="button">添加<\/button>/, 'the trailing slot is caller-owned');
  assert.equal(html.includes('>完成<'), false, 'a caller trailing action replaces Done');
});

test('navAction="none" drops the default action but keeps the header', () => {
  const html = render({ mobile: true, navAction: 'none' });
  assert.equal(html.includes('ui-overlay-nav-action'), false, 'no default navigation renders');
  assert.match(html, /ui-overlay-head/, 'the header stays');
});

test('a closed full-screen page renders nothing', () => {
  assert.equal(render({ open: false }), '', 'closed pages unmount');
});

test('full-screen pages forward caller data-* to the surface root', () => {
  const html = render({ 'data-testid': 'fullscreen-surface' });
  assert.match(html, /data-testid="fullscreen-surface"/, 'data-testid survives the FullscreenPage facade');
});
