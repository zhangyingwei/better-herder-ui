import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../src/components/TerminalPaneView.tsx', import.meta.url)), 'utf8');

test('a terminal swipe is consumed before Ghostty can focus its hidden textarea', () => {
  // The library focuses the hidden textarea from a touchend listener on the
  // canvas. A bubbling handler on the stage runs after that listener, so the
  // keyboard opens at the end of every swipe. The swipe path must stop the
  // event in the capture phase, before it reaches the canvas.
  assert.match(
    source,
    /if \(wasScrolled\) \{[\s\S]*?event\.stopPropagation\(\);[\s\S]*?event\.preventDefault\(\);/,
    'a scrolled gesture stops the touchend before the canvas can focus and prevent its default click',
  );
  assert.match(
    source,
    /addEventListener\('touchend', onTouchEnd, \{ passive: false, capture: true \}\)/,
    'touchend listens in the capture phase',
  );
  assert.match(
    source,
    /addEventListener\('touchcancel', onTouchCancel, \{ passive: true, capture: true \}\)/,
    'touchcancel follows the same path',
  );
  assert.match(
    source,
    /removeEventListener\('touchend', onTouchEnd, \{ capture: true \}\)/,
    'cleanup matches the capture registration',
  );
  assert.match(
    source,
    /removeEventListener\('touchcancel', onTouchCancel, \{ capture: true \}\)/,
    'touchcancel cleanup matches too',
  );
  // A tap must still reach the canvas: only the scrolled branch stops it.
  assert.match(
    source,
    /const wasScrolled = scrolled;[\s\S]*?if \(wasScrolled\) \{/,
    'the suppression is gated on a real scroll, not on every touch',
  );
});
