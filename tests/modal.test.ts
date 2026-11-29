import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/modal.ts', import.meta.url));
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

function classNames(patch: { mobile?: boolean; wide?: boolean; alert?: boolean; picker?: boolean; settings?: boolean; maximized?: boolean } = {}) {
  assert.equal(typeof compiled.exports.modalClassNames, 'function', 'modalClassNames must be exported');
  return compiled.exports.modalClassNames({ mobile: false, wide: false, alert: false, ...patch });
}

test('desktop keeps the single card presentation unless the dialog is wide', () => {
  assert.equal(classNames(), 'modal');
  assert.equal(classNames({ wide: true }), 'modal modal-wide');
  assert.equal(classNames({ alert: true }), 'modal');
});

test('desktop pickers get their own Finder-sized card instead of the full-screen wide modal', () => {
  assert.equal(classNames({ picker: true }), 'modal modal-picker');
  assert.equal(classNames({ picker: true, wide: true }), 'modal modal-picker');
});

test('desktop settings keeps the card but takes the wider settings size', () => {
  assert.equal(classNames({ settings: true }), 'modal modal-settings');
  assert.equal(classNames({ settings: true, wide: true }), 'modal modal-settings');
  assert.equal(classNames({ settings: true, picker: true }), 'modal modal-settings');
});

test('phones turn ordinary dialogs into bottom sheets, including the project picker', () => {
  assert.equal(classNames({ mobile: true }), 'modal modal-sheet');
  assert.equal(classNames({ mobile: true, picker: true }), 'modal modal-sheet');
});

test('phones keep wide dialogs full screen instead of nesting them in a sheet', () => {
  assert.equal(classNames({ mobile: true, wide: true }), 'modal modal-wide');
  assert.equal(classNames({ mobile: true, wide: true, settings: true }), 'modal modal-wide');
});

test('phones render destructive confirmations as alerts', () => {
  assert.equal(classNames({ mobile: true, alert: true }), 'modal modal-alert');
  assert.equal(classNames({ mobile: true, alert: true, wide: true }), 'modal modal-alert');
});

test('a maximized preview takes the desktop viewport, while phones stay full screen', () => {
  assert.equal(classNames({ wide: true, maximized: true }), 'modal modal-wide is-maximized',
    'a wide preview gains the maximize class');
  assert.equal(classNames({ mobile: true, wide: true, maximized: true }), 'modal modal-wide',
    'phones are already full screen and never get the desktop maximize class');
  assert.equal(classNames({ maximized: true }), 'modal',
    'a one-field dialog cannot be maximized');
  assert.equal(classNames({ picker: true, maximized: true }), 'modal modal-picker',
    'the picker keeps its Finder-sized card');
  assert.equal(classNames({ settings: true, maximized: true }), 'modal modal-settings',
    'settings keeps its own card size');
});

test('the maximize styles spend the viewport and keep one action cluster in the header', () => {
  const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');
  assert.match(css, /\.modal-wide\.is-maximized\{[^}]*width:calc\(100vw - 24px\)[^}]*height:calc\(100dvh - 24px\)/,
    'the maximized card fills the viewport with a small gutter');
  assert.match(css, /\.modal-wide\.is-maximized\{[^}]*max-width:none[^}]*max-height:none/,
    'the base card caps must not shrink the maximized window');
  assert.match(css, /\.modal-scrim:has\(\.modal-wide\.is-maximized\)\{padding:12px\}/,
    'the scrim makes room for the gutter instead of clipping the card');
  assert.match(css, /\.modal-head-actions\{[^}]*display:flex[^}]*align-items:center/,
    'maximize and close share one header cluster');
  assert.match(css, /\.modal-head-actions \.ui-overlay-close\{margin-left:0\}/,
    'the close button no longer pushes itself away inside the cluster');
});
