import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const requireFromHere = createRequire(import.meta.url);

async function load(relative: string) {
  const result: { exports: Record<string, any> } = { exports: {} };
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  if (!existsSync(filename)) return result.exports;
  const bundled = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(requireFromHere, result, result.exports);
  return result.exports;
}

const overlayModule = await load('../src/ui/primitives/overlay.tsx');
const alertModule = await load('../src/ui/primitives/alert-dialog.tsx');

const common = {
  open: true,
  title: '透传测试',
  onClose: () => {},
  portal: false,
  mobile: false,
};

test('Overlay forwards data-*, caller aria-* and style to the surface root', () => {
  assert.equal(typeof overlayModule.Overlay, 'function', 'Overlay must be exported');
  const html = renderToStaticMarkup(createElement(overlayModule.Overlay, {
    ...common,
    'data-testid': 'overlay-surface',
    'aria-describedby': 'caller-description',
    style: { maxWidth: 321 },
  }, createElement('p', null, '正文')));
  assert.match(html, /data-testid="overlay-surface"/, 'data-testid is forwarded to the surface');
  assert.match(html, /aria-describedby="caller-description"/, 'caller aria-describedby is forwarded');
  assert.match(html, /style="[^"]*max-width:321px/, 'caller style reaches the surface inline style');
  assert.match(html, /role="dialog"/, 'the internal role is still applied');
  assert.match(html, /aria-modal="true"/, 'the internal aria-modal is still applied');
  assert.match(html, /aria-labelledby="ui-overlay-title-/, 'the internal title reference is still applied');
});

test('Overlay accepts an explicit role but keeps its internal ARIA strategy', () => {
  const html = renderToStaticMarkup(createElement(overlayModule.Overlay, {
    ...common,
    role: 'region',
    'aria-modal': 'false',
    'aria-labelledby': 'caller-title',
    'aria-label': 'caller label',
  }, createElement('p', null, '正文')));
  assert.match(html, /role="region"/, 'an explicit caller role wins over the default');
  assert.match(html, /aria-modal="true"/, 'caller aria-modal does not win');
  assert.match(html, /aria-labelledby="ui-overlay-title-/, 'caller labelledby does not win');
  assert.equal(html.includes('caller label'), false, 'caller aria-label does not win');
});

test('Overlay defaults its role to dialog and AlertDialog keeps alertdialog', () => {
  const dialog = renderToStaticMarkup(createElement(overlayModule.Overlay, {
    ...common,
  }, createElement('p', null, '正文')));
  assert.match(dialog, /role="dialog"/, 'without a role, dialog is the default');
  const alert = renderToStaticMarkup(createElement(alertModule.AlertDialog, {
    ...common,
    message: '正文',
    actions: [{ label: '取消', tone: 'cancel', onSelect: () => {} }],
  }));
  assert.match(alert, /role="alertdialog"/, 'alerts keep the alertdialog role');
});

test('AlertDialog forwards data-*, caller aria-describedby and style to the surface root', () => {
  assert.equal(typeof alertModule.AlertDialog, 'function', 'AlertDialog must be exported');
  const html = renderToStaticMarkup(createElement(alertModule.AlertDialog, {
    ...common,
    message: '正文',
    actions: [
      { label: '取消', tone: 'cancel', onSelect: () => {} },
      { label: '删除', tone: 'destructive', onSelect: () => {} },
    ],
    'data-testid': 'alert-surface',
    'data-state': 'confirm',
    'aria-describedby': 'caller-description',
    style: { maxWidth: 333 },
  }));
  assert.match(html, /data-testid="alert-surface"/, 'data-testid is forwarded through AlertDialog');
  assert.match(html, /data-state="confirm"/, 'other data-* attributes are forwarded');
  assert.match(html, /style="[^"]*max-width:333px/, 'the caller style reaches the surface');
  assert.match(html, /aria-describedby="ui-overlay-description-[^"]* caller-description"/, 'the message id and caller description are both kept');
  assert.match(html, /role="alertdialog"/, 'the alert role is preserved');
  assert.match(html, /aria-modal="true"/, 'the alert stays modal');
});
