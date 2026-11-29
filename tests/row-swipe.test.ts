import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRowSwipeAxis } from '../src/row-swipe.js';

test('a horizontal drag claims the gesture', () => {
  assert.equal(resolveRowSwipeAxis(-40, 3), 'x', 'a left swipe is horizontal');
  assert.equal(resolveRowSwipeAxis(28, -2), 'x', 'a right drag is horizontal too');
});

test('a vertical drag leaves the list to scroll', () => {
  assert.equal(resolveRowSwipeAxis(2, -30), 'y', 'scrolling down stays with the list');
  assert.equal(resolveRowSwipeAxis(-3, 48), 'y', 'scrolling up stays with the list');
});

test('small movement stays undecided', () => {
  assert.equal(resolveRowSwipeAxis(4, -3), null, 'a few pixels are not an axis yet');
  assert.equal(resolveRowSwipeAxis(0, 0), null, 'a still finger has no axis');
});

test('a diagonal drag with a vertical lead keeps scrolling', () => {
  assert.equal(resolveRowSwipeAxis(-14, 12), 'y', 'vertical does not lose to a slight horizontal drift');
  assert.equal(resolveRowSwipeAxis(-10, 9), 'y', 'the horizontal must clearly win');
});

test('invalid measurements leave the gesture to the list', () => {
  assert.equal(resolveRowSwipeAxis(Number.NaN, 0), 'y', 'NaN never traps the list');
  assert.equal(resolveRowSwipeAxis(0, Number.POSITIVE_INFINITY), 'y', 'infinite travel is not a swipe');
});
