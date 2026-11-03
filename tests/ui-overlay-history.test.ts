import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/use-history-dismiss.ts', import.meta.url));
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

const sort = (items: unknown[]) => {
  assert.equal(typeof compiled.exports.sortOrderedActivations, 'function', 'sortOrderedActivations must be exported');
  return compiled.exports.sortOrderedActivations(items);
};

test('ordered activations run parent before child', () => {
  const dialog = { order: 0, id: 'dialog' };
  const popover = { order: 1, id: 'popover' };
  const alert = { order: 2, id: 'alert' };
  assert.deepEqual(sort([alert, popover, dialog]).map((item: any) => item.id), ['dialog', 'popover', 'alert'], 'ascending order wins regardless of enqueue order');
});

test('equal orders keep enqueue order (stable sort)', () => {
  const first = { order: 1, id: 'first' };
  const second = { order: 1, id: 'second' };
  assert.deepEqual(sort([second, first]).map((item: any) => item.id), ['second', 'first'], 'equal depths keep effect order');
});

test('sorting does not mutate the pending queue', () => {
  const items = [{ order: 2, id: 'c' }, { order: 0, id: 'a' }, { order: 1, id: 'b' }];
  sort(items);
  assert.deepEqual(items.map(item => item.id), ['c', 'a', 'b'], 'the input array keeps its original order');
});
