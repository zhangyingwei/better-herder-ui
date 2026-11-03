import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/ui/primitives/alert-dialog.tsx', import.meta.url));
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

const actions = [
  { label: '取消', tone: 'cancel', onSelect: () => {} },
  { label: '删除', tone: 'destructive', onSelect: () => {} },
];

function render(overrides: Record<string, unknown> = {}) {
  assert.equal(typeof compiled.exports.AlertDialog, 'function', 'AlertDialog must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.AlertDialog, {
    open: true,
    title: '删除项目？',
    message: '这会从列表移除项目，不会删除磁盘文件。',
    actions,
    onClose: () => {},
    portal: false,
    mobile: false,
    ...overrides,
  }));
}

test('an alert is an alertdialog described by its message', () => {
  const html = render();
  assert.match(html, /role="alertdialog"/, 'alerts use the alertdialog role');
  assert.match(html, /aria-modal="true"/, 'alerts are modal');
  assert.match(html, /aria-labelledby="ui-overlay-title-/, 'the title names the alert');
  assert.match(html, /aria-describedby="ui-overlay-description-/, 'the message describes the alert');
  assert.match(html, /删除项目？/, 'the title renders');
  assert.match(html, /这会从列表移除项目，不会删除磁盘文件。/, 'the message renders in the body');
});

test('alerts never render a close X or header navigation', () => {
  const html = render();
  assert.equal(html.includes('aria-label="关闭对话框"'), false, 'alerts have no close X');
  assert.equal(html.includes('ui-overlay-nav-action'), false, 'alerts have no header navigation');
  assert.match(html, /data-nav="none"/, 'the alert navigation slot is explicitly none');
});

test('actions keep the caller DOM order and pick the right tones', () => {
  const html = render();
  const cancelAt = html.indexOf('>取消</span>');
  const destructiveAt = html.indexOf('>删除</span>');
  assert.ok(cancelAt >= 0, 'the cancel action renders');
  assert.ok(destructiveAt >= 0, 'the destructive action renders');
  assert.ok(cancelAt < destructiveAt, 'DOM order stays [cancel, destructive] for the phone column-reverse layout');
  assert.match(html, /ui-button--secondary/, 'cancel maps to the secondary button');
  assert.match(html, /ui-button--danger/, 'destructive maps to the danger button');
  assert.ok(html.indexOf('ui-button--secondary') < html.indexOf('ui-button--danger'), 'cancel keeps the first button slot');
});

test('a plain action falls back to the primary tone', () => {
  const html = render({ actions: [{ label: '好', onSelect: () => {} }] });
  assert.match(html, /ui-button--primary/, 'an untagged action is primary');
  assert.match(html, />好</, 'the action label renders');
});

test('busy actions are disabled and announce aria-busy', () => {
  const html = render({ actions: [
    { label: '取消', tone: 'cancel', onSelect: () => {} },
    { label: '删除中…', tone: 'destructive', onSelect: () => {}, busy: true },
  ] });
  assert.match(html, /aria-busy="true"/, 'a busy action announces its state');
  assert.match(html, /disabled=""/, 'a busy action cannot be clicked');
  assert.match(html, /ui-spinner/, 'the button primitive shows its spinner');
});

test('disabled actions are disabled without claiming to be busy', () => {
  const html = render({ actions: [{ label: '删除', tone: 'destructive', onSelect: () => {}, disabled: true }] });
  assert.match(html, /disabled=""/, 'a disabled action cannot be clicked');
  assert.equal(html.includes('aria-busy'), false, 'a merely disabled action is not busy');
});

test('phones keep the same markup; the stacking is a CSS concern', () => {
  const desktop = render();
  const phone = render({ mobile: true });
  const strip = (html: string) => html.replace(/_R_[^"]+_/g, 'id');
  assert.equal(strip(desktop).replace(/ style="[^"]*"/g, ''), strip(phone).replace(/ style="[^"]*"/g, ''), 'alert markup does not fork by viewport');
});
