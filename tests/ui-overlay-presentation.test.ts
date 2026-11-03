import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-presentation.ts', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function resolve(input: Record<string, unknown> = {}) {
  assert.equal(typeof compiled.exports.resolveOverlay, 'function', 'resolveOverlay must be exported');
  return compiled.exports.resolveOverlay(input);
}

test('desktop dialog stays a centred modal card with a close X', () => {
  const resolved = resolve({ presentation: 'dialog', mobile: false });
  assert.equal(resolved.kind, 'dialog', 'desktop dialog keeps the dialog kind');
  assert.equal(resolved.requested, 'dialog', 'the requested presentation is preserved');
  assert.equal(resolved.modal, true, 'desktop dialog is modal');
  assert.equal(resolved.scrim, 'dim', 'desktop dialog dims the page');
  assert.equal(resolved.navAction, 'close', 'desktop dialog closes through the X');
  assert.equal(resolved.draggable, false, 'desktop dialog does not drag');
  assert.equal(resolved.size, 'default', 'dialog defaults to the default size');
  assert.equal(resolved.className, 'ui-overlay ui-overlay--dialog', 'dialog class list');
});

test('phone dialog becomes a draggable bottom sheet with a leading cancel', () => {
  const resolved = resolve({ presentation: 'dialog', mobile: true });
  assert.equal(resolved.kind, 'sheet', 'phone dialog resolves to the sheet kind');
  assert.equal(resolved.requested, 'dialog', 'requested presentation stays dialog for data attributes');
  assert.equal(resolved.modal, true, 'phone sheet is modal');
  assert.equal(resolved.navAction, 'cancel', 'phone dialog puts Cancel on the leading edge');
  assert.equal(resolved.draggable, true, 'phone dialog can be pulled down');
  assert.equal(resolved.className, 'ui-overlay ui-overlay--sheet', 'phone dialog uses the sheet class');
});

test('sheet defaults: desktop keeps a close X, phone shows Done, both drag', () => {
  const desktop = resolve({ presentation: 'sheet', mobile: false });
  assert.equal(desktop.kind, 'sheet', 'desktop sheet keeps the sheet kind');
  assert.equal(desktop.navAction, 'close', 'desktop sheet closes through the X');
  assert.equal(desktop.draggable, true, 'desktop sheet is draggable');
  assert.equal(desktop.modal, true, 'desktop sheet is modal');
  assert.equal(desktop.scrim, 'dim', 'desktop sheet dims the page');

  const phone = resolve({ presentation: 'sheet', mobile: true });
  assert.equal(phone.kind, 'sheet', 'phone sheet keeps the sheet kind');
  assert.equal(phone.navAction, 'done', 'phone sheet shows Done on the trailing edge');
  assert.equal(phone.draggable, true, 'phone sheet is draggable');
});

test('fullscreen defaults to the wide card and Done on phones', () => {
  const desktop = resolve({ presentation: 'fullscreen', mobile: false });
  assert.equal(desktop.kind, 'fullscreen', 'desktop fullscreen keeps the kind');
  assert.equal(desktop.size, 'wide', 'fullscreen defaults to the wide size');
  assert.equal(desktop.className, 'ui-overlay ui-overlay--fullscreen ui-overlay--wide', 'fullscreen class list');
  assert.equal(desktop.navAction, 'close', 'desktop fullscreen closes through the X');
  assert.equal(desktop.draggable, false, 'fullscreen is not draggable');

  const phone = resolve({ presentation: 'fullscreen', mobile: true });
  assert.equal(phone.navAction, 'done', 'phone fullscreen shows Done');
  assert.equal(phone.draggable, false, 'phone fullscreen does not drag');

  const settings = resolve({ presentation: 'fullscreen', mobile: false, size: 'settings' });
  assert.equal(settings.size, 'settings', 'settings size is preserved');
  assert.equal(settings.className, 'ui-overlay ui-overlay--fullscreen ui-overlay--settings', 'settings class list');
});

test('alert has no navigation and never drags', () => {
  for (const mobile of [false, true]) {
    const resolved = resolve({ presentation: 'alert', mobile });
    assert.equal(resolved.kind, 'alert', 'alert keeps the alert kind on both viewports');
    assert.equal(resolved.navAction, 'none', 'alert has no close/cancel/done action');
    assert.equal(resolved.draggable, false, 'alert never drags');
    assert.equal(resolved.modal, true, 'alert is modal');
    assert.equal(resolved.scrim, 'dim', 'alert dims the page');
  }
});

test('desktop popover is the only non-modal, clear-scrim surface', () => {
  const resolved = resolve({ presentation: 'popover', mobile: false });
  assert.equal(resolved.kind, 'popover', 'desktop popover keeps the popover kind');
  assert.equal(resolved.modal, false, 'desktop popover does not claim aria-modal');
  assert.equal(resolved.scrim, 'clear', 'desktop popover uses the transparent scrim');
  assert.equal(resolved.navAction, 'close', 'desktop popover has a close X');
  assert.equal(resolved.draggable, false, 'desktop popover does not drag');
});

test('phone popover resolves to a sheet, not a floating layer', () => {
  const resolved = resolve({ presentation: 'popover', mobile: true });
  assert.equal(resolved.kind, 'sheet', 'phone popover resolves to the sheet kind');
  assert.equal(resolved.modal, true, 'phone popover sheet is modal');
  assert.equal(resolved.scrim, 'dim', 'phone popover sheet dims the page');
  assert.equal(resolved.navAction, 'done', 'phone popover sheet shows Done');
  assert.equal(resolved.draggable, false, 'phone popover keeps the old non-draggable behaviour');
});

test('an explicit draggable prop overrides the presentation default', () => {
  const locked = resolve({ presentation: 'sheet', mobile: true, draggable: false });
  assert.equal(locked.draggable, false, 'draggable=false wins over the sheet default');
  const dialog = resolve({ presentation: 'dialog', mobile: false, draggable: true });
  assert.equal(dialog.draggable, true, 'draggable=true wins over the dialog default');
});

test('size slots are carried through for dialogs and pickers', () => {
  const picker = resolve({ presentation: 'dialog', mobile: false, size: 'picker' });
  assert.equal(picker.size, 'picker', 'picker size is preserved');
  assert.equal(picker.className, 'ui-overlay ui-overlay--dialog ui-overlay--picker', 'picker class list');
});

test('stacking ranks order fullscreen below sheet below popover below dialog below alert', () => {
  const ranks = compiled.exports.OVERLAY_RANK;
  assert.equal(ranks.fullscreen, 0, 'fullscreen is the lowest rank');
  assert.equal(ranks.sheet, 1, 'sheet sits above fullscreen');
  assert.equal(ranks.popover, 2, 'popover sits above sheet');
  assert.equal(ranks.dialog, 3, 'dialog sits above popover');
  assert.equal(ranks.alert, 4, 'alert sits above dialog');
});
