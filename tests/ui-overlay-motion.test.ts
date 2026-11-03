import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const filename = fileURLToPath(new URL('../src/ui/primitives/overlay-motion.ts', import.meta.url));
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

const motionFor = (kind: string, reduced: boolean) => {
  assert.equal(typeof compiled.exports.motionFor, 'function', 'motionFor must be exported');
  return compiled.exports.motionFor(kind, reduced);
};

test('reduced motion keeps opacity only and disables dragging', () => {
  for (const kind of ['dialog', 'sheet', 'fullscreen', 'alert', 'popover']) {
    const preset = motionFor(kind, true);
    assert.deepEqual(Object.keys(preset.initial), ['opacity'], `${kind}: only opacity animates in`);
    assert.deepEqual(Object.keys(preset.animate), ['opacity'], `${kind}: only opacity is the end state`);
    assert.deepEqual(Object.keys(preset.exit), ['opacity'], `${kind}: only opacity animates out`);
    assert.equal(preset.drag, false, `${kind}: dragging is off under reduced motion`);
  }
});

test('sheet motion rises from the bottom and allows drag', () => {
  const preset = motionFor('sheet', false);
  assert.equal(preset.initial.y, '100%', 'sheet enters from below the viewport');
  assert.equal(preset.exit.y, '100%', 'sheet exits downward');
  assert.equal(preset.drag, true, 'sheet motion allows dragging');
  assert.equal(preset.transition.duration, compiled.exports.SHEET_TWEEN.duration, 'sheet uses the sheet tween');
});

test('dialog motion is a small scale and lift, without drag', () => {
  const preset = motionFor('dialog', false);
  assert.equal(preset.initial.scale, 0.97, 'dialog starts slightly smaller');
  assert.equal(preset.initial.y, 10, 'dialog starts 10px lower');
  assert.equal(preset.exit.scale, 0.98, 'dialog exits at 0.98 scale');
  assert.equal(preset.drag, false, 'dialog does not drag');
  assert.equal(preset.transition.type, 'spring', 'dialog uses a spring');
});

test('fullscreen motion is a page push', () => {
  const preset = motionFor('fullscreen', false);
  assert.equal(preset.initial.y, '100%', 'fullscreen pushes in from below');
  assert.equal(preset.exit.y, '100%', 'fullscreen pushes out downward');
  assert.equal(preset.drag, false, 'fullscreen does not drag');
  assert.equal(preset.transition.duration, compiled.exports.PAGE_PUSH.duration, 'fullscreen uses the pane duration');
});

test('alert motion is a centred scale, without drag', () => {
  const preset = motionFor('alert', false);
  assert.equal(preset.initial.scale, 0.94, 'alert starts at 0.94 scale');
  assert.equal(preset.exit.scale, 0.98, 'alert exits at 0.98 scale');
  assert.equal(preset.drag, false, 'alert does not drag');
});

test('popover motion is a small lift, without drag', () => {
  const preset = motionFor('popover', false);
  assert.equal(preset.initial.y, -4, 'popover starts 4px above its resting place');
  assert.equal(preset.initial.scale, 0.97, 'popover starts slightly smaller');
  assert.equal(preset.drag, false, 'popover does not drag');
});

test('the shared end state resets transform channels explicitly', () => {
  const preset = motionFor('dialog', false);
  assert.equal(preset.animate.opacity, 1, 'fade in completes');
  assert.equal(preset.animate.x, 0, 'x resets');
  assert.equal(preset.animate.y, 0, 'y resets');
  assert.equal(preset.animate.scale, 1, 'scale resets');
});

test('scrim motion honours reduced motion', () => {
  const normal = compiled.exports.scrimFor(false);
  const reduced = compiled.exports.scrimFor(true);
  assert.deepEqual(Object.keys(normal.animate), ['opacity'], 'scrim only fades in');
  assert.equal(normal.transition.duration, compiled.exports.SCRIM.duration, 'normal scrim uses the base duration');
  assert.equal(reduced.transition.duration, compiled.exports.REDUCED.duration, 'reduced scrim uses the fast fade');
});
