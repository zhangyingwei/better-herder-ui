import test from 'node:test';
import assert from 'node:assert/strict';
import { isScrimDismiss } from '../src/scrim';

const scrim = new EventTarget();
const layer = new EventTarget();

test('a scrim only dismisses when the press and the click both land on it', () => {
  assert.equal(isScrimDismiss(true, scrim, scrim), true);
  // Pressing inside the layer and releasing over the scrim must not close it.
  assert.equal(isScrimDismiss(false, scrim, scrim), false);
  // A click on the layer inside the scrim never dismisses it.
  assert.equal(isScrimDismiss(true, layer, scrim), false);
  assert.equal(isScrimDismiss(true, scrim, layer), false);
  assert.equal(isScrimDismiss(true, null, scrim), false);
});
