import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-stack.ts', import.meta.url));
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

const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, close: () => {}, dismissible: true, trap: true, ...overrides,
});

test('push appends without mutating the old stack', () => {
  const stack = [entry('a')];
  const next = compiled.exports.pushOverlayEntry(stack, entry('b'));
  assert.equal(stack.length, 1, 'the input stack is not mutated');
  assert.deepEqual(next.map((item: any) => item.id), ['a', 'b'], 'the new entry is appended');
});

test('re-registering an existing id updates it in place', () => {
  const stack = [entry('a'), entry('b'), entry('c')];
  const updated = entry('b', { dismissible: false });
  const next = compiled.exports.pushOverlayEntry(stack, updated);
  assert.deepEqual(next.map((item: any) => item.id), ['a', 'b', 'c'], 're-registration must not move the entry to the top');
  assert.equal(next[1], updated, 'the new entry object replaces the old one');
  assert.equal(stack[1].dismissible, true, 'the input stack is not mutated');
});

test('a same-commit child is placed below its parent', () => {
  // Layout effects run child-first, so the child registers first.
  let stack = compiled.exports.pushOverlayEntry([], entry('child', { parentId: 'parent' }));
  assert.deepEqual(stack.map((item: any) => item.id), ['child'], 'the child registers first in isolation');
  stack = compiled.exports.pushOverlayEntry(stack, entry('parent'));
  assert.deepEqual(stack.map((item: any) => item.id), ['parent', 'child'], 'the parent is inserted below its child');
});

test('three same-frame levels end up parent → child → grandchild', () => {
  let stack: any[] = [];
  stack = compiled.exports.pushOverlayEntry(stack, entry('alert', { parentId: 'popover' }));
  stack = compiled.exports.pushOverlayEntry(stack, entry('popover', { parentId: 'dialog' }));
  stack = compiled.exports.pushOverlayEntry(stack, entry('dialog'));
  assert.deepEqual(stack.map((item: any) => item.id), ['dialog', 'popover', 'alert'], 'dialog→popover→alert order');
});

test('unrelated overlays keep their opening order', () => {
  let stack: any[] = [];
  for (const id of ['a', 'b', 'c']) stack = compiled.exports.pushOverlayEntry(stack, entry(id));
  assert.deepEqual(stack.map((item: any) => item.id), ['a', 'b', 'c'], 'sibling order is preserved');
});

test('a cyclic parent link cannot reorder and keeps the remaining order', () => {
  let stack: any[] = [];
  stack = compiled.exports.pushOverlayEntry(stack, entry('a', { parentId: 'b' }));
  stack = compiled.exports.pushOverlayEntry(stack, entry('b', { parentId: 'a' }));
  assert.deepEqual(stack.map((item: any) => item.id), ['a', 'b'], 'cycles fall back to the registration order');
});

test('Escape and topTrap land on the innermost overlay after reordering', () => {
  let stack: any[] = [];
  stack = compiled.exports.pushOverlayEntry(stack, entry('alert', { parentId: 'popover' }));
  stack = compiled.exports.pushOverlayEntry(stack, entry('popover', { parentId: 'dialog' }));
  stack = compiled.exports.pushOverlayEntry(stack, entry('dialog'));
  assert.equal(compiled.exports.escapeTarget(stack)?.id, 'alert', 'Esc targets the innermost layer');
  assert.equal(compiled.exports.topTrapEntry(stack)?.id, 'alert', 'the innermost layer owns Tab');
  assert.equal(compiled.exports.overlayIndex(stack, 'dialog'), 0, 'the parent is depth 0');
  assert.equal(compiled.exports.overlayIndex(stack, 'alert'), 2, 'the grandchild is the deepest layer');
});

test('pop removes only the matching id', () => {
  const stack = [entry('a'), entry('b')];
  const next = compiled.exports.popOverlayEntry(stack, 'a');
  assert.deepEqual(next.map((item: any) => item.id), ['b'], 'only the matching entry is removed');
  assert.equal(stack.length, 2, 'the input stack is not mutated');
  assert.equal(compiled.exports.popOverlayEntry(stack, 'missing').length, 2, 'an unknown id removes nothing');
});

test('overlayIndex reports the entry index and falls back to the stack length', () => {
  const stack = [entry('a'), entry('b'), entry('c')];
  assert.equal(compiled.exports.overlayIndex(stack, 'a'), 0, 'first entry is depth 0');
  assert.equal(compiled.exports.overlayIndex(stack, 'b'), 1, 'second entry is depth 1');
  assert.equal(compiled.exports.overlayIndex(stack, 'missing'), 3, 'unregistered ids report the stack length');
});

test('top is the last entry; escape targets the top', () => {
  const stack = [entry('a'), entry('b')];
  assert.equal(compiled.exports.topOverlayEntry(stack)?.id, 'b', 'top is the last entry');
  assert.equal(compiled.exports.escapeTarget(stack)?.id, 'b', 'Esc goes to the top entry');
  assert.equal(compiled.exports.topOverlayEntry([]), undefined, 'an empty stack has no top');
});

test('topTrap skips non-trapping layers above it', () => {
  const stack = [entry('a'), entry('b', { trap: false }), entry('c', { trap: false })];
  assert.equal(compiled.exports.topTrapEntry(stack)?.id, 'a', 'the top-most trapping entry owns Tab');
  assert.equal(compiled.exports.topTrapEntry([entry('a', { trap: false })]), undefined, 'no trapping entry returns undefined');
});

test('a cleanup only removes its own registration', () => {
  assert.equal(typeof compiled.exports.removeOverlayEntry, 'function', 'removeOverlayEntry must be exported');
  const oldEntry = entry('a');
  const newEntry = entry('a');
  const stack = [newEntry];
  const afterOldCleanup = compiled.exports.removeOverlayEntry(stack, oldEntry);
  assert.equal(afterOldCleanup.length, 1, 'the old cleanup must not delete the newer instance');
  assert.equal(afterOldCleanup[0], newEntry, 'the newer instance stays in the stack');
  assert.equal(compiled.exports.removeOverlayEntry(stack, newEntry).length, 0, 'the owning cleanup removes it');
});

test('new→old and old→new cleanups both keep the live instance', () => {
  const oldOff = compiled.exports.registerOverlay(entry('a'));
  const newOff = compiled.exports.registerOverlay(entry('a'));
  oldOff(); // old cleanup after the replacement
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['a'], 'the new instance survives an old cleanup');
  newOff();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'the new cleanup removes the live instance');

  const firstOff = compiled.exports.registerOverlay(entry('b'));
  const secondOff = compiled.exports.registerOverlay(entry('b'));
  secondOff(); // new cleanup before the old one
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'the new cleanup removes the live instance first');
  firstOff();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'the stale cleanup is a no-op afterwards');
});

test('a live property update keeps the stack position', () => {
  assert.equal(typeof compiled.exports.createOverlayRegistration, 'function', 'createOverlayRegistration must be exported');
  const bottom = compiled.exports.createOverlayRegistration(entry('bottom'));
  const top = compiled.exports.createOverlayRegistration(entry('top'));
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['bottom', 'top'], 'initial order');
  bottom.update({ dismissible: false });
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['bottom', 'top'], 'changing dismissible must not move the layer');
  top.update({ trap: false });
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['bottom', 'top'], 'changing trap must not move the layer');
  assert.equal(compiled.exports.escapeTarget(compiled.exports.currentOverlayStack())?.id, 'top', 'Esc still targets the visual top');
  assert.equal(compiled.exports.topTrapEntry(compiled.exports.currentOverlayStack())?.id, 'bottom', 'topTrap follows the updated trap flag');
  top.off();
  bottom.off();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'both registrations clean up');
});

test('same-parent siblings keep their order across property updates', () => {
  const root = compiled.exports.createOverlayRegistration(entry('root'));
  const b = compiled.exports.createOverlayRegistration(entry('b', { parentId: 'root' }));
  const a = compiled.exports.createOverlayRegistration(entry('a', { parentId: 'root' }));
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['root', 'b', 'a'], 'siblings stay in registration order');
  b.update({ dismissible: false });
  a.update({ trap: false });
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['root', 'b', 'a'], 'live updates never reorder siblings');
  a.off(); b.off(); root.off();
});

test('reverse cleanup order never removes a live registration', () => {
  const first = compiled.exports.createOverlayRegistration(entry('a'));
  const second = compiled.exports.createOverlayRegistration(entry('a'));
  second.off();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'new cleanup removes the live entry');
  first.off();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'the stale cleanup is a no-op');

  const oldFirst = compiled.exports.createOverlayRegistration(entry('b'));
  const oldSecond = compiled.exports.createOverlayRegistration(entry('b'));
  oldFirst.off();
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['b'], 'the new entry survives an old cleanup');
  oldSecond.off();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'the new cleanup removes it');
});

test('history ownership: covered layers only keep an entry under history layers', () => {
  assert.equal(typeof compiled.exports.entryHoldsHistory, 'function', 'entryHoldsHistory must be exported');
  const bottom = entry('bottom');
  const top = entry('top');
  assert.equal(compiled.exports.entryHoldsHistory([bottom, top], 'bottom', true), true, 'a formerly-top layer keeps its entry under a normal top');
  assert.equal(compiled.exports.entryHoldsHistory([bottom, top], 'bottom', false), false, 'a layer that was never top owns no entry');
  assert.equal(compiled.exports.entryHoldsHistory([bottom, top], 'top', false), true, 'the top may always own an entry');
  assert.equal(
    compiled.exports.entryHoldsHistory([bottom, entry('top', { history: false })], 'bottom', true),
    false,
    'a top that refuses Back must not leave a lower entry behind',
  );
  assert.equal(
    compiled.exports.entryHoldsHistory([bottom, entry('mid', { history: true }), entry('top', { history: false })], 'bottom', true),
    false,
    'any covered layer above that refuses Back releases the lower entry',
  );
  assert.equal(compiled.exports.entryHoldsHistory([bottom, top], 'missing', true), false, 'unregistered ids own nothing');
});

test('registerOverlay pushes and pops in the shared stack', () => {
  assert.equal(typeof compiled.exports.registerOverlay, 'function', 'registerOverlay must be exported');
  const offA = compiled.exports.registerOverlay(entry('a'));
  const offB = compiled.exports.registerOverlay(entry('b'));
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['a', 'b'], 'entries register in order');
  // A prop change re-registers the same id; it must keep its stack slot.
  const offA2 = compiled.exports.registerOverlay(entry('a', { dismissible: false }));
  assert.deepEqual(compiled.exports.currentOverlayStack().map((item: any) => item.id), ['a', 'b'], 'a re-registered id keeps its position');
  offA2();
  offA();
  offB();
  assert.equal(compiled.exports.currentOverlayStack().length, 0, 'unregistering every entry empties the stack');
});
