import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTabSwipe } from '../src/tab-swipe.js';

test('a long horizontal swipe moves to the neighbouring conversation', () => {
  assert.equal(resolveTabSwipe({ dx: -80, dy: 6, velocity: -0.2 }), 'next', 'swiping left goes to the next tab');
  assert.equal(resolveTabSwipe({ dx: 80, dy: -4, velocity: 0.2 }), 'prev', 'swiping right goes to the previous tab');
});

test('a short but quick flick also switches', () => {
  assert.equal(resolveTabSwipe({ dx: -30, dy: 2, velocity: -0.6 }), 'next');
  assert.equal(resolveTabSwipe({ dx: 24, dy: 1, velocity: 0.5 }), 'prev');
});

test('a short slow drag stays on the same conversation', () => {
  assert.equal(resolveTabSwipe({ dx: -30, dy: 2, velocity: -0.1 }), null);
  assert.equal(resolveTabSwipe({ dx: 40, dy: 0, velocity: 0.2 }), null);
});

test('vertical scrolling and diagonal drags never switch', () => {
  assert.equal(resolveTabSwipe({ dx: 10, dy: -80, velocity: 0 }), null);
  assert.equal(resolveTabSwipe({ dx: 60, dy: 55, velocity: 0.5 }), null, 'a diagonal gesture keeps the page');
});

test('invalid measurements stay inert', () => {
  assert.equal(resolveTabSwipe({ dx: Number.NaN, dy: 0, velocity: 0 }), null);
  assert.equal(resolveTabSwipe({ dx: 80, dy: 0, velocity: Number.NaN }), 'prev', 'distance alone still decides');
});
