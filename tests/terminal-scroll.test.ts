import test from 'node:test';
import assert from 'node:assert/strict';
import * as scroll from '../src/terminal-scroll.js';

function accumulator() {
  assert.equal(typeof scroll.TerminalLineAccumulator, 'function', 'scrolling needs a line accumulator, not half-screen page keys');
  return new scroll.TerminalLineAccumulator();
}

test('one row of pixel travel responds without waiting for half a screen', () => {
  const travel = accumulator();
  assert.equal(travel.add(-24, 0, 20, 32), -1);
  assert.equal(travel.add(-16, 0, 20, 32), -1, 'unspent pixels complete the following row');
});

test('many small trackpad deltas preserve the same distance as one event', () => {
  const travel = accumulator();
  let lines = 0;
  for (let i = 0; i < 20; i++) lines += travel.add(-2, 0, 20, 32);
  assert.equal(lines, -2, 'twenty tiny events must not be individually rounded to zero');
  assert.equal(accumulator().add(-40, 0, 20, 32), lines);
});

test('wheel units distinguish pixels, lines and visible pages', () => {
  assert.equal(accumulator().add(-3, 1, 20, 32), -3);
  assert.equal(accumulator().add(1, 2, 20, 32), 32);
  assert.equal(accumulator().add(-1000, 0, 20, 32), -50, 'fast movement keeps all earned rows');
});

test('opposite travel cancels sub-row remainder, and a new gesture clears it', () => {
  const travel = accumulator();
  assert.equal(travel.add(-8, 0, 20, 32), 0);
  assert.equal(travel.add(8, 0, 20, 32), 0);
  assert.equal(travel.add(20, 0, 20, 32), 1);
  travel.add(-18, 0, 20, 32);
  travel.reset();
  assert.equal(travel.add(-4, 0, 20, 32), 0, 'old gesture travel cannot trigger a new one');
});

test('changing wheel units does not dilute a discrete line event with old pixel remainder', () => {
  const travel = accumulator();
  travel.add(24, 0, 20, 32);
  assert.equal(travel.add(-3, 1, 20, 32), -3, 'three line units must remain three lines after a pixel gesture');
});

test('a boundary discards only the fractional travel pointing outside history', () => {
  const travel = accumulator();
  travel.add(18, 0, 20, 32);
  assert.equal(typeof travel.discard, 'function', 'boundary handling must clear outward fractional travel');
  travel.discard(1);
  assert.equal(travel.add(-20, 0, 20, 32), -1, 'outward remainder cannot cancel a full reverse line');
  travel.add(-12, 0, 20, 32);
  travel.discard(1);
  assert.equal(travel.add(-8, 0, 20, 32), -1, 'inward fractional travel survives the opposite boundary');
});

test('invalid measurements and non-finite motion produce no scroll', () => {
  const travel = accumulator();
  for (const value of [NaN, Infinity, -Infinity]) assert.equal(travel.add(value, 0, 20, 32), 0);
  assert.equal(travel.add(-40, 0, 0, 32), 0);
  assert.equal(travel.add(-40, 0, NaN, 32), 0);
  assert.equal(travel.add(-1, 2, 20, 0), 0);
  assert.equal(travel.add(-20, 0, 20, 32), -1, 'invalid input does not poison the accumulator');
});
