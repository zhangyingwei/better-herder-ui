import test from 'node:test';
import assert from 'node:assert/strict';
import { EDGE_GESTURE_WIDTH, edgeSideAt, shouldCloseDrawer, shouldOpenDrawer } from '../src/edge-gestures.js';

test('edgeSideAt claims only the two edge strips', () => {
  assert.equal(edgeSideAt(0, 390), 'left');
  assert.equal(edgeSideAt(EDGE_GESTURE_WIDTH, 390), 'left');
  assert.equal(edgeSideAt(EDGE_GESTURE_WIDTH + 1, 390), null);
  assert.equal(edgeSideAt(389, 390), 'right');
  assert.equal(edgeSideAt(390 - EDGE_GESTURE_WIDTH, 390), 'right');
  assert.equal(edgeSideAt(390 - EDGE_GESTURE_WIDTH - 1, 390), null);
});

test('edgeSideAt rejects unusable geometry', () => {
  assert.equal(edgeSideAt(Number.NaN, 390), null);
  assert.equal(edgeSideAt(0, 0), null);
});

test('shouldOpenDrawer opens on distance or opening velocity', () => {
  assert.equal(shouldOpenDrawer(120, 360, 0), true);
  assert.equal(shouldOpenDrawer(50, 360, 0), false);
  assert.equal(shouldOpenDrawer(10, 360, 0.5), true);
  assert.equal(shouldOpenDrawer(10, 360, -0.5), false);
  assert.equal(shouldOpenDrawer(0, 0, 1), false);
});

test('shouldCloseDrawer closes on left distance or leftward velocity', () => {
  assert.equal(shouldCloseDrawer(120, 360, 0), true);
  assert.equal(shouldCloseDrawer(50, 360, 0), false);
  assert.equal(shouldCloseDrawer(10, 360, -0.5), true);
  assert.equal(shouldCloseDrawer(10, 360, 0.5), false);
  assert.equal(shouldCloseDrawer(0, 0, -1), false);
});
