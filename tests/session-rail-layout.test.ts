import test from 'node:test';
import assert from 'node:assert/strict';
import { RAIL_TAB, railTabsCompact } from '../src/session-rail-layout.js';

test('the plain layout is kept while every tab fits', () => {
  // 390pt phone: the scroll row has roughly 338pt after the + button and padding.
  assert.equal(railTabsCompact({ count: 1, available: 338, tablet: false }), false);
  assert.equal(railTabsCompact({ count: 2, available: 338, tablet: false }), false, '168 + 100 fits');
  assert.equal(railTabsCompact({ count: 3, available: 368, tablet: false }), false, 'exactly enough stays plain');
});

test('the overflow layout starts only when the plain widths no longer fit', () => {
  assert.equal(railTabsCompact({ count: 3, available: 338, tablet: false }), true, '168 + 2 x 100 does not fit');
  assert.equal(railTabsCompact({ count: 4, available: 338, tablet: false }), true);
  assert.equal(railTabsCompact({ count: 4, available: 478, tablet: false }), false, 'a wider phone keeps all titles');
});

test('iPad portrait uses its wider tab sizes and fits more before collapsing', () => {
  assert.equal(railTabsCompact({ count: 4, available: 768, tablet: true }), false, '190 + 3 x 128 fits');
  assert.equal(railTabsCompact({ count: 6, available: 768, tablet: true }), true);
  assert.equal(railTabsCompact({ count: 5, available: 768, tablet: true }), false);
});

test('a row that has not been measured yet never collapses', () => {
  assert.equal(railTabsCompact({ count: 8, available: 0, tablet: false }), false);
});

test('the exported sizes mirror the stylesheet', () => {
  assert.deepEqual(RAIL_TAB.phone, { active: 168, inactive: 100, compact: 54 });
  assert.deepEqual(RAIL_TAB.tablet, { active: 190, inactive: 128, compact: 58 });
});
