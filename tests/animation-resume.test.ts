import test from 'node:test';
import assert from 'node:assert/strict';
import { restartRunningAnimations } from '../src/animation-resume.js';

test('resuming commits the disabled indicator styles before lifting the attribute', () => {
  const dataset: Record<string, string | undefined> = {};
  const sawDisabled: boolean[] = [];
  const root = {
    dataset,
    getBoundingClientRect() {
      sawDisabled.push(Object.hasOwn(dataset, 'animationsRestart'));
      return {};
    },
  };

  restartRunningAnimations(root);

  assert.deepEqual(sawDisabled, [true], 'the layout read must happen while the attribute is still set');
  assert.equal(Object.hasOwn(dataset, 'animationsRestart'), false, 'the attribute is removed so the animation declarations start over');
});

test('a second resume restarts again instead of leaving stale state behind', () => {
  const dataset: Record<string, string | undefined> = {};
  const flushes: boolean[] = [];
  const root = {
    dataset,
    getBoundingClientRect() {
      flushes.push(Object.hasOwn(dataset, 'animationsRestart'));
      return {};
    },
  };

  restartRunningAnimations(root);
  restartRunningAnimations(root);

  assert.deepEqual(flushes, [true, true]);
  assert.equal(Object.hasOwn(dataset, 'animationsRestart'), false);
});
