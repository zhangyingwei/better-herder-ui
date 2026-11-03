import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-focus.ts', import.meta.url));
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

type Stub = { tagName: string; isConnected: boolean; getClientRects: () => unknown[] };

function element(tagName: string, visible = true): Stub {
  return { tagName, isConnected: true, getClientRects: () => (visible ? [{}] : []) };
}

function container(items: Stub[]): HTMLElement {
  return {
    tagName: 'DIV',
    isConnected: true,
    getClientRects: () => [{}],
    querySelectorAll: () => items,
    contains: (node: unknown) => items.includes(node as Stub),
  } as unknown as HTMLElement;
}

test('focusableElements filters out elements without layout boxes', () => {
  const visible = element('BUTTON');
  const hidden = element('BUTTON', false);
  const root = { querySelectorAll: () => [visible, hidden] } as unknown as ParentNode;
  const items = compiled.exports.focusableElements(root);
  assert.equal(items.length, 1, 'only the visible element is focusable');
  assert.equal(items[0], visible, 'the visible element is returned');
});

test('resolveInitialFocus honours the preferred element first', () => {
  const preferred = element('BUTTON');
  const root = container([element('INPUT'), element('BUTTON')]);
  const target = compiled.exports.resolveInitialFocus(root, 'auto', { mobile: true, alert: true, preferred });
  assert.equal(target, preferred, 'the explicit initialFocusRef wins over every mode');
});

test('resolveInitialFocus disconnects preferred elements from winning', () => {
  const preferred = { ...element('BUTTON'), isConnected: false };
  const root = container([element('INPUT')]);
  const target = compiled.exports.resolveInitialFocus(root, 'auto', { mobile: false, alert: false, preferred });
  assert.notEqual(target, preferred, 'a disconnected preferred element is ignored');
  assert.equal(target.tagName, 'INPUT', 'the next candidate is used instead');
});

test('resolveInitialFocus modes: none, self, first, input', () => {
  const button = element('BUTTON');
  const input = element('INPUT');
  const root = container([button, input]);
  assert.equal(compiled.exports.resolveInitialFocus(root, 'none', { mobile: false, alert: false }), null, 'none returns null');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'self', { mobile: false, alert: false }), root, 'self returns the container');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'first', { mobile: false, alert: false }), button, 'first returns the first focusable');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'input', { mobile: false, alert: false }), input, 'input finds the input even if it is not first');
});

test('auto focus: phones land on the container, desktop alerts and dialogs choose elements', () => {
  const button = element('BUTTON');
  const input = element('INPUT');
  const root = container([button, input]);
  assert.equal(compiled.exports.resolveInitialFocus(root, 'auto', { mobile: true, alert: false }), root, 'phone auto focuses the container');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'auto', { mobile: false, alert: true }), button, 'desktop alert focuses its first action');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'auto', { mobile: false, alert: false }), input, 'desktop dialog prefers the first input');
});

test('resolveInitialFocus falls back to the container when nothing is focusable', () => {
  const root = container([]);
  assert.equal(compiled.exports.resolveInitialFocus(root, 'first', { mobile: false, alert: false }), root, 'an empty dialog focuses the container');
  assert.equal(compiled.exports.resolveInitialFocus(root, 'input', { mobile: false, alert: false }), root, 'input mode falls back to the container');
});

test('nextTabTarget wraps from the last element to the first going forward', () => {
  const first = element('BUTTON');
  const last = element('BUTTON');
  const root = container([first, last]);
  assert.equal(compiled.exports.nextTabTarget([first, last], last, 'forward', root), first, 'Tab on the last element wraps to the first');
});

test('nextTabTarget wraps from the first element to the last going backward', () => {
  const first = element('BUTTON');
  const last = element('BUTTON');
  const root = container([first, last]);
  assert.equal(compiled.exports.nextTabTarget([first, last], first, 'backward', root), last, 'Shift+Tab on the first element wraps to the last');
});

test('nextTabTarget pulls focus back in when it escaped the container', () => {
  const first = element('BUTTON');
  const last = element('BUTTON');
  const root = container([first, last]);
  assert.equal(compiled.exports.nextTabTarget([first, last], element('A'), 'forward', root), first, 'focus outside the container goes to the first element');
  assert.equal(compiled.exports.nextTabTarget([first, last], element('A'), 'backward', root), last, 'backward focus outside goes to the last element');
  assert.equal(compiled.exports.nextTabTarget([first, last], root, 'forward', root), first, 'focus on the container itself goes to the first element');
});

test('nextTabTarget holds focus on an empty container', () => {
  const root = container([]);
  const outside = element('A');
  // A container with no focusable element must receive focus back, not let
  // Tab walk into the page behind the dialog.
  assert.equal(compiled.exports.nextTabTarget([], outside, 'forward', root), root, 'forward Tab returns the container when it is empty');
  assert.equal(compiled.exports.nextTabTarget([], root, 'backward', root), root, 'backward Tab returns the container when it is empty');
});

test('nextTabTarget leaves the middle of the list to the browser', () => {
  const first = element('BUTTON');
  const middle = element('BUTTON');
  const last = element('BUTTON');
  const root = container([first, middle, last]);
  assert.equal(compiled.exports.nextTabTarget([first, middle, last], middle, 'forward', root), null, 'middle elements need no manual move');
  assert.equal(compiled.exports.nextTabTarget([first, middle, last], middle, 'backward', root), null, 'middle elements need no manual move backward');
});
