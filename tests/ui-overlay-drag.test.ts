import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-drag.ts', import.meta.url));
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

const shouldDismiss = (offsetY: number, velocityY: number) => compiled.exports.shouldDismissSheet(offsetY, velocityY);

test('an upward drag never dismisses', () => {
  assert.equal(shouldDismiss(-200, -800), false, 'upward offset and velocity keep the sheet');
  assert.equal(shouldDismiss(0, 0), false, 'a still sheet stays open');
});

test('distance threshold is strictly greater than 90px', () => {
  assert.equal(shouldDismiss(90, 0), false, 'exactly 90px is not enough');
  assert.equal(shouldDismiss(91, 0), true, '91px dismisses');
  assert.equal(shouldDismiss(400, 0), true, 'a long drag dismisses');
});

test('velocity threshold is strictly greater than 600px/s', () => {
  assert.equal(shouldDismiss(0, 600), false, 'exactly 600px/s is not enough');
  assert.equal(shouldDismiss(0, 601), true, 'a fast flick dismisses even with little travel');
  assert.equal(shouldDismiss(40, 900), true, 'velocity alone can dismiss');
});

test('thresholds are exposed for the portal/CSS contract', () => {
  assert.equal(compiled.exports.SHEET_DISMISS_DISTANCE, 90, 'distance threshold matches the old Modal');
  assert.equal(compiled.exports.SHEET_DISMISS_VELOCITY, 600, 'velocity threshold matches the old Modal');
});
