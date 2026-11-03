import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONVERSATION_MIN_WIDTH, PANEL_DEFAULT_WIDTH, PANEL_MIN_WIDTH, PANEL_OVERLAY_BREAKPOINT,
  clampPanelWidth, defaultPanelRatio, panelWidthFromRatio, panelWidthRange, ratioFromPanelWidth,
} from '../src/panel-width.js';

test('the rail range leaves the conversation its minimum and has no absolute cap', () => {
  assert.deepEqual(panelWidthRange(1660), { min: PANEL_MIN_WIDTH, max: 1660 - CONVERSATION_MIN_WIDTH }, 'a wide workspace leaves 352 for the conversation');
  assert.deepEqual(panelWidthRange(700), { min: PANEL_MIN_WIDTH, max: 700 - CONVERSATION_MIN_WIDTH }, 'a narrow workspace keeps both minimums');
});

test('a workspace too narrow for both minimums keeps the rail minimum', () => {
  const range = panelWidthRange(540);
  assert.equal(range.max, PANEL_MIN_WIDTH, 'the maximum never falls below the minimum');
  assert.equal(range.min, PANEL_MIN_WIDTH, 'the minimum is capped by the maximum');
  assert.equal(PANEL_OVERLAY_BREAKPOINT, 672, 'the overlay threshold is the sum of both minimums');
});

test('clamping follows the derived range', () => {
  assert.equal(clampPanelWidth(100, 1660), PANEL_MIN_WIDTH, 'below the minimum clamps up');
  assert.equal(clampPanelWidth(5000, 1660), 1660 - CONVERSATION_MIN_WIDTH, 'above the maximum clamps down');
  assert.equal(clampPanelWidth(700, 1660), 700, 'a width inside the range survives');
  assert.equal(clampPanelWidth(Number.NaN, 1660), PANEL_DEFAULT_WIDTH, 'a non-number falls back to the default');
});

test('ratio and width round-trip at different workspace sizes', () => {
  for (const workspace of [700, 1100, 1660, 2200]) {
    for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
      const width = panelWidthFromRatio(ratio, workspace);
      assert.ok(Math.abs(ratioFromPanelWidth(width, workspace) - ratio) < 1e-9, `ratio ${ratio} survives a round-trip at ${workspace}px`);
    }
  }
});

test('the ratio is clamped for out-of-range values', () => {
  assert.equal(ratioFromPanelWidth(0, 1660), 0, 'a width below the minimum is the low end');
  assert.equal(ratioFromPanelWidth(5000, 1660), 1, 'a width above the maximum is the high end');
  assert.equal(panelWidthFromRatio(-1, 1660), PANEL_MIN_WIDTH, 'a negative ratio is the minimum');
  assert.equal(panelWidthFromRatio(2, 1660), 1660 - CONVERSATION_MIN_WIDTH, 'a ratio above one is the maximum');
});

test('a narrow workspace can only report the rail minimum', () => {
  const width = panelWidthFromRatio(0.8, 540);
  assert.equal(width, PANEL_MIN_WIDTH, 'no ratio can make the rail narrower than its minimum');
  assert.equal(ratioFromPanelWidth(width, 540), 0, 'a zero-width range reports the low end');
});

test('the default width is 600 clamped into the current range', () => {
  assert.equal(panelWidthFromRatio(defaultPanelRatio(1660), 1660), PANEL_DEFAULT_WIDTH, 'a wide workspace opens at 600');
  assert.equal(panelWidthFromRatio(defaultPanelRatio(700), 700), 700 - CONVERSATION_MIN_WIDTH, 'a narrow workspace opens at its maximum');
  assert.equal(panelWidthFromRatio(defaultPanelRatio(540), 540), PANEL_MIN_WIDTH, 'an overlay-sized workspace opens at the minimum');
});
