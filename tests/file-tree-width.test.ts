import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FILE_TREE_DEFAULT_WIDTH, FILE_TREE_MAX_WIDTH, FILE_TREE_MIN_WIDTH, FILE_TREE_VIEWER_MIN_WIDTH,
  clampFileTreeWidth, fileTreeRange,
} from '../src/file-tree-width.js';

test('the file tree leaves the preview its minimum column', () => {
  assert.deepEqual(fileTreeRange(600), { min: FILE_TREE_MIN_WIDTH, max: 600 - FILE_TREE_VIEWER_MIN_WIDTH }, 'a wide panel lets the tree grow');
  assert.deepEqual(fileTreeRange(900), { min: FILE_TREE_MIN_WIDTH, max: FILE_TREE_MAX_WIDTH }, 'the absolute cap still applies');
});

test('a narrow panel keeps the tree minimum instead of squeezing the preview to nothing', () => {
  const range = fileTreeRange(300);
  assert.equal(range.max, FILE_TREE_MIN_WIDTH, 'the maximum never falls below the minimum');
  assert.equal(range.min, FILE_TREE_MIN_WIDTH, 'the minimum is capped by the maximum');
});

test('clamping follows the derived range', () => {
  assert.equal(clampFileTreeWidth(40, 600), FILE_TREE_MIN_WIDTH, 'below the minimum clamps up');
  assert.equal(clampFileTreeWidth(2000, 600), 600 - FILE_TREE_VIEWER_MIN_WIDTH, 'above the maximum clamps down');
  assert.equal(clampFileTreeWidth(240, 600), 240, 'a width inside the range survives');
  assert.equal(clampFileTreeWidth(Number.NaN, 600), FILE_TREE_DEFAULT_WIDTH, 'a non-number falls back to the default');
  assert.equal(clampFileTreeWidth(2000, 900), FILE_TREE_MAX_WIDTH, 'the absolute cap wins on a very wide panel');
});
