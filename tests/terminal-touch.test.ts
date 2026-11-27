import test from 'node:test';
import assert from 'node:assert/strict';
import * as scroll from '../src/terminal-scroll.js';

function tracker() {
  assert.equal(typeof scroll.TerminalTouchTracker, 'function', 'touch scrolling needs one direction decision per gesture');
  return new scroll.TerminalTouchTracker();
}

test('a tap remains a tap, while a claimed vertical drag keeps tiny movements', () => {
  const touch = tracker();
  touch.start(100, 100, 0);
  assert.deepEqual(touch.move(101, 104, 16), { claimed: false, pixels: 0 });
  assert.deepEqual(touch.finish(30), { consumed: false, velocity: 0 });
  touch.start(100, 100, 40);
  assert.deepEqual(touch.move(100, 112, 56), { claimed: true, pixels: -12 });
  assert.deepEqual(touch.move(100, 113, 72), { claimed: true, pixels: -1 }, 'the 8px gate must not be repeated on every move');
  assert.equal(touch.finish(75).consumed, true, 'a drag must suppress the canvas touchend focus');
});

test('horizontal gestures are left to pane navigation for the whole gesture', () => {
  const touch = tracker();
  touch.start(100, 100, 0);
  assert.deepEqual(touch.move(120, 102, 16), { claimed: false, pixels: 0 });
  assert.deepEqual(touch.move(125, 150, 32), { claimed: false, pixels: 0 });
  assert.equal(touch.finish(40).consumed, false);
});

test('cancel and a pause before release prevent momentum', () => {
  const touch = tracker();
  touch.start(100, 100, 0); touch.move(100, 140, 16);
  assert.deepEqual(touch.finish(20, true), { consumed: true, velocity: 0 });
  touch.start(100, 100, 30); touch.move(100, 140, 46);
  assert.deepEqual(touch.finish(200), { consumed: true, velocity: 0 });
  touch.start(100, 100, 210); touch.move(100, 140, 226);
  assert.ok(touch.finish(230).velocity < 0, 'a fresh fast drag has negative release velocity');
});

test('momentum integrates elapsed time consistently on 60Hz and 120Hz displays', () => {
  assert.equal(typeof scroll.terminalMomentumStep, 'function', 'momentum must use elapsed time');
  const whole = scroll.terminalMomentumStep(1, 32);
  const first = scroll.terminalMomentumStep(1, 16);
  const second = scroll.terminalMomentumStep(first.velocity, 16);
  assert.ok(Math.abs(whole.pixels - first.pixels - second.pixels) < 1e-9, 'splitting a frame must preserve distance');
  assert.ok(Math.abs(whole.velocity - second.velocity) < 1e-9, 'splitting a frame must preserve decay');
});
