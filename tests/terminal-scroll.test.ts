import test from 'node:test';
import assert from 'node:assert/strict';

import { takeTerminalPages, terminalPageStep } from '../src/terminal-scroll.js';

test('a page costs half the visible terminal, with a floor for tiny panes', () => {
  assert.equal(terminalPageStep(600), 300, 'half a 600px pane earns one PageUp');
  assert.equal(terminalPageStep(180), 90, 'small panes still use half their height');
  assert.equal(terminalPageStep(80), 84, 'a collapsed pane keeps a usable minimum');
  assert.equal(terminalPageStep(0), 120, 'an unmeasured pane falls back to a sane height');
  assert.equal(terminalPageStep(Number.NaN), 120, 'junk measurements do not become the step');
});

test('one half-viewport of travel sends exactly one page', () => {
  const step = terminalPageStep(600);
  assert.deepEqual(takeTerminalPages(300, step), { pages: 1, remainder: 0 }, 'a half-screen drag pages once');
  assert.deepEqual(takeTerminalPages(-300, step), { pages: -1, remainder: 0 }, 'the sign sets the direction');
});

test('leftover travel is carried instead of dropped', () => {
  const step = 300;
  const first = takeTerminalPages(240, step);
  assert.deepEqual(first, { pages: 0, remainder: 240 }, 'a short drag waits instead of snapping');
  const second = takeTerminalPages(first.remainder + 120, step);
  assert.deepEqual(second, { pages: 1, remainder: 60 }, 'the following movement finishes the page');
  assert.equal(second.remainder, 60, 'the remainder survives for the next gesture');
});

test('a fast gesture sends every page it earned', () => {
  assert.deepEqual(takeTerminalPages(900, 300), { pages: 3, remainder: 0 }, 'a three-half-screen flick is not capped to two');
  assert.deepEqual(takeTerminalPages(1500, 300), { pages: 5, remainder: 0 }, 'long flicks keep pace with the finger');
});

test('a pathological event cannot queue an unbounded key storm', () => {
  const batch = takeTerminalPages(30_000, 300);
  assert.equal(batch.pages, 12, 'one event sends at most a dozen pages');
  assert.equal(batch.remainder, 30_000 - 12 * 300, 'the unconsumed distance is kept, not silently discarded');
});

test('direction changes cancel like a native scroller', () => {
  const step = 300;
  const up = takeTerminalPages(-120, step);
  const backDown = takeTerminalPages(up.remainder + 120, step);
  assert.deepEqual(backDown, { pages: 0, remainder: 0 }, 'a short reversal returns to where the gesture started');
});

test('invalid input never emits a page', () => {
  assert.deepEqual(takeTerminalPages(Number.NaN, 300), { pages: 0, remainder: 0 }, 'NaN is ignored');
  assert.deepEqual(takeTerminalPages(300, 0), { pages: 3, remainder: 48 }, 'a broken step falls back to a safe one');
  assert.deepEqual(takeTerminalPages(0, 300), { pages: 0, remainder: 0 }, 'zero distance sends nothing');
});
