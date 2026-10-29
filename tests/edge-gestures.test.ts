import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldCloseDrawer } from '../src/edge-gestures.js';

test('shouldCloseDrawer closes on left distance or leftward velocity', () => {
  assert.equal(shouldCloseDrawer(120, 360, 0), true);
  assert.equal(shouldCloseDrawer(50, 360, 0), false);
  assert.equal(shouldCloseDrawer(10, 360, -0.5), true);
  assert.equal(shouldCloseDrawer(10, 360, 0.5), false);
  assert.equal(shouldCloseDrawer(0, 0, -1), false);
});
