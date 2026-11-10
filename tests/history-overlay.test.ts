import test from 'node:test';
import assert from 'node:assert/strict';
import { isStaleOverlayState, isTopOverlay, overlayState, pushOverlayToken, removeOverlayToken, shouldDismissOnPop } from '../src/history-overlay.js';

test('pushOverlayToken appends a token and moves an existing one to the top', () => {
  assert.deepEqual(pushOverlayToken([], 'a'), ['a']);
  assert.deepEqual(pushOverlayToken(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(pushOverlayToken(['a', 'b'], 'a'), ['b', 'a']);
  const stack = ['a'];
  const next = pushOverlayToken(stack, 'b');
  assert.deepEqual(stack, ['a'], 'the input stack must not be mutated');
  assert.notEqual(next, stack, 'pushOverlayToken must return a new stack');
});

test('removeOverlayToken drops the token and keeps the rest in order', () => {
  assert.deepEqual(removeOverlayToken(['a', 'b', 'a'], 'a'), ['b']);
  assert.deepEqual(removeOverlayToken(['a', 'b'], 'missing'), ['a', 'b']);
  assert.deepEqual(removeOverlayToken([], 'a'), []);
});

test('isTopOverlay only trusts the last token', () => {
  assert.equal(isTopOverlay(['a', 'b'], 'b'), true);
  assert.equal(isTopOverlay(['a', 'b'], 'a'), false);
  assert.equal(isTopOverlay([], 'a'), false);
  assert.equal(isTopOverlay(['a'], 'unknown'), false);
});

test('a single overlay dismisses when the pop lands on a real page', () => {
  assert.equal(shouldDismissOnPop({ token: 'a', stack: ['a'], stateToken: undefined }), true, 'no overlay token means a real page below');
  assert.equal(shouldDismissOnPop({ token: 'a', stack: ['a'], stateToken: 'a' }), false, 'landing on its own entry is not a dismissal');
});

test('a pop onto a closed overlay entry never dismisses the layer below', () => {
  // Phone flow: conversation page → split list sheet → split menu. When the
  // split lands both sheets close in one commit, so history still holds the
  // middle sheet's entry while its token is already gone from the live stack.
  const stack = ['conversation'];
  assert.equal(isStaleOverlayState(stack, 'split-sheet'), true, 'the middle entry belongs to a closed overlay');
  assert.equal(shouldDismissOnPop({ token: 'conversation', stack, stateToken: 'split-sheet' }), false, 'the stale hop must not close the conversation page');
});

test('one back in a two-layer stack closes only the newer overlay', () => {
  const stack = ['a', 'b'];
  assert.equal(shouldDismissOnPop({ token: 'b', stack, stateToken: 'a' }), true);
  assert.equal(shouldDismissOnPop({ token: 'a', stack, stateToken: 'a' }), false);
});

test('one back in a three-layer stack closes only the top overlay', () => {
  const stack = ['a', 'b', 'c'];
  assert.equal(shouldDismissOnPop({ token: 'c', stack, stateToken: 'b' }), true);
  assert.equal(shouldDismissOnPop({ token: 'b', stack, stateToken: 'b' }), false);
  assert.equal(shouldDismissOnPop({ token: 'a', stack, stateToken: 'b' }), false);
});

test('a token that is not on top never dismisses on pop', () => {
  const stack = ['a', 'b', 'c'];
  assert.equal(shouldDismissOnPop({ token: 'a', stack, stateToken: undefined }), false);
  assert.equal(shouldDismissOnPop({ token: 'b', stack, stateToken: undefined }), false);
});

test('empty stacks and unknown tokens stay inert', () => {
  assert.equal(shouldDismissOnPop({ token: 'a', stack: [], stateToken: undefined }), false);
  assert.equal(shouldDismissOnPop({ token: 'missing', stack: ['a'], stateToken: undefined }), false);
});

test('stale entries are detected only when no live overlay owns them', () => {
  assert.equal(isStaleOverlayState([], undefined), false);
  assert.equal(isStaleOverlayState([], 'old'), true);
  assert.equal(isStaleOverlayState(['a'], 'a'), false);
  assert.equal(isStaleOverlayState(['a'], 'old'), true);
});

test('overlayState keeps foreign history state and stamps the token', () => {
  assert.deepEqual(overlayState({ scroll: 12 }, 'a'), { scroll: 12, bhOverlay: 'a' });
  assert.deepEqual(overlayState({ scroll: 12, bhOverlay: 'old' }, 'a'), { scroll: 12, bhOverlay: 'a' });
  assert.deepEqual(overlayState(null, 'a'), { bhOverlay: 'a' });
  assert.deepEqual(overlayState(undefined, 'a'), { bhOverlay: 'a' });
  assert.deepEqual(overlayState('not-an-object', 'a'), { bhOverlay: 'a' });
  assert.deepEqual(overlayState(7, 'a'), { bhOverlay: 'a' });
});
