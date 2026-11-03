import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-surface.tsx', import.meta.url));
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

function resolved(overrides: Record<string, unknown> = {}) {
  return {
    requested: 'dialog', kind: 'dialog', size: 'default', modal: true,
    scrim: 'dim', navAction: 'close', draggable: false,
    className: 'ui-overlay ui-overlay--dialog', ...overrides,
  };
}

function render(overrides: Record<string, unknown> = {}) {
  assert.equal(typeof compiled.exports.OverlaySurface, 'function', 'OverlaySurface must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.OverlaySurface, {
    resolved: resolved(),
    title: '新建项目',
    titleId: 'overlay-title',
    role: 'dialog',
    modal: true,
    header: true,
    draggable: false,
    ...overrides,
  }));
}

test('a dialog surface is labelled by its title and marked modal', () => {
  const html = render({ children: createElement('p', null, '正文') });
  assert.match(html, /role="dialog"/, 'surface is a dialog');
  assert.match(html, /aria-modal="true"/, 'modal overlays say so');
  assert.match(html, /aria-labelledby="overlay-title"/, 'the title names the dialog');
  assert.match(html, /tabindex="-1"/, 'the container is programmatically focusable');
  assert.match(html, /<h2 class="ui-overlay-title" id="overlay-title">新建项目<\/h2>/, 'the title is an h2 with the label id');
  assert.match(html, /ui-overlay-body[^>]*>.*正文/, 'children land in the body');
});

test('a non-modal popover omits aria-modal', () => {
  const html = render({ resolved: resolved({ requested: 'popover', kind: 'popover', modal: false, scrim: 'clear', navAction: 'close' }), role: 'dialog', modal: false });
  assert.equal(html.includes('aria-modal'), false, 'non-modal surfaces must not claim aria-modal');
  assert.match(html, /class="ui-overlay ui-overlay--popover"/, 'the popover class is applied');
});

test('an alert is described by its body and named by its title', () => {
  const html = render({
    resolved: resolved({ requested: 'alert', kind: 'alert', navAction: 'none' }),
    role: 'alertdialog',
    descriptionId: 'overlay-description',
    children: createElement('p', null, '这会删除目录'),
  });
  assert.match(html, /role="alertdialog"/, 'alerts are alertdialog');
  assert.match(html, /aria-describedby="overlay-description"/, 'the body is the describedby target');
  assert.match(html, /id="overlay-description"/, 'the body carries the description id');
  assert.match(html, /data-kind="alert"/, 'the alert kind is exposed for CSS');
});

test('navigation slots render on the requested side', () => {
  const html = render({
    navLeading: createElement('button', { type: 'button' }, '取消'),
    navTrailing: createElement('button', { type: 'button' }, '完成'),
  });
  assert.match(html, /class="ui-overlay-nav is-leading">.*取消.*<\/div>/, 'leading action renders before the trailing slot');
  assert.match(html, /class="ui-overlay-nav is-trailing">.*完成.*<\/div>/, 'trailing action renders on the trailing side');
  assert.ok(html.indexOf('is-leading') < html.indexOf('is-trailing'), 'leading markup comes first');
});

test('the grabber renders only when the surface is draggable', () => {
  const draggable = render({ draggable: true, dragHandleProps: { onPointerDown: () => {} } });
  assert.match(draggable, /class="ui-overlay-grabber"/, 'a draggable sheet exposes its drag handle');
  assert.match(draggable, /aria-hidden="true"/, 'the grabber is decorative');
  assert.match(draggable, /data-drag-handle=""/, 'the grabber is the drag origin');
  const fixed = render({ draggable: false });
  assert.equal(fixed.includes('ui-overlay-grabber'), false, 'a non-draggable surface has no grabber');
});

test('header=false removes the header and names the dialog with aria-label', () => {
  const html = render({ header: false, children: createElement('p', null, '正文') });
  assert.equal(html.includes('<header'), false, 'no header element is rendered');
  assert.equal(html.includes('ui-overlay-title'), false, 'no title is rendered');
  assert.equal(html.includes('aria-labelledby'), false, 'no dangling aria-labelledby pointing at a missing title');
  assert.match(html, /aria-label="新建项目"/, 'the title becomes the accessible name');
  assert.match(html, /ui-overlay-body/, 'the body survives');
});

test('the alert description and caller aria-describedby are both kept', () => {
  const html = render({
    resolved: resolved({ requested: 'alert', kind: 'alert', navAction: 'none' }),
    role: 'alertdialog',
    descriptionId: 'overlay-description',
    surfaceProps: { 'aria-describedby': 'caller-description' },
  });
  assert.match(html, /aria-describedby="overlay-description caller-description"/, 'both the message and the caller description are announced');
});

test('caller data-*, aria-* and style reach the surface root', () => {
  const html = render({
    surfaceProps: {
      'data-testid': 'dialog-surface',
      'aria-describedby': 'caller-description',
      'aria-live': 'polite',
    },
    style: { maxWidth: 321 },
  });
  assert.match(html, /data-testid="dialog-surface"/, 'data-testid is forwarded');
  assert.match(html, /aria-describedby="caller-description"/, 'caller aria-describedby is forwarded');
  assert.match(html, /aria-live="polite"/, 'other aria-* attributes are forwarded');
  assert.match(html, /style="[^"]*max-width:321px/, 'inline style reaches the root');
});

test('internal role/aria-modal/aria-labelledby/aria-label win over caller values', () => {
  const html = render({
    surfaceProps: {
      role: 'presentation',
      'aria-modal': 'false',
      'aria-labelledby': 'caller-title',
      'aria-label': 'caller label',
    },
  });
  assert.match(html, /role="dialog"/, 'the internal role wins');
  assert.match(html, /aria-modal="true"/, 'the internal aria-modal wins');
  assert.match(html, /aria-labelledby="overlay-title"/, 'the internal labelledby wins');
  assert.equal(html.includes('caller label'), false, 'the caller aria-label is dropped when a title element names the dialog');
  assert.equal(html.includes('caller-title'), false, 'the caller labelledby is dropped');
});

test('footer renders only when provided', () => {
  const withFooter = render({ footer: createElement('button', { type: 'button' }, '保存') });
  assert.match(withFooter, /class="ui-overlay-foot"><button type="button">保存<\/button><\/footer>/, 'footer content is wrapped');
  const without = render();
  assert.equal(without.includes('ui-overlay-foot'), false, 'no empty footer is rendered');
});

test('className, contentClassName and size classes are merged', () => {
  const html = render({
    resolved: resolved({ kind: 'sheet', size: 'settings' }),
    className: 'is-custom',
    contentClassName: 'custom-body',
  });
  assert.match(html, /class="ui-overlay ui-overlay--sheet ui-overlay--settings is-custom"/, 'kind, size and caller classes merge');
  assert.match(html, /class="ui-overlay-body custom-body"/, 'the body accepts a caller class');
  assert.match(html, /data-size="settings"/, 'the size is exposed for CSS');
});
