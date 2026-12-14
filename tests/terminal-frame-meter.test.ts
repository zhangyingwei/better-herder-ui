import test from 'node:test';
import assert from 'node:assert/strict';
import * as meter from '../src/terminal-frame-meter.js';

test('recordTerminalFrames accumulates and takeTerminalFrames drains per pane', () => {
  meter.recordTerminalFrames('pane-a');
  assert.equal(meter.takeTerminalFrames('pane-a'), 1, 'one reported frame is one frame');
  assert.equal(meter.takeTerminalFrames('pane-a'), 0, 'taking resets the counter');

  meter.recordTerminalFrames('pane-a', 4);
  meter.recordTerminalFrames('pane-a', 2);
  meter.recordTerminalFrames('pane-b', 3);
  assert.equal(meter.takeTerminalFrames('pane-a'), 6, 'batched reports add up');
  assert.equal(meter.takeTerminalFrames('pane-b'), 3, 'panes are counted independently');
});

test('invalid frame reports are ignored instead of skewing the readout', () => {
  meter.recordTerminalFrames('pane-invalid', 0);
  meter.recordTerminalFrames('pane-invalid', -2);
  meter.recordTerminalFrames('pane-invalid', Number.NaN);
  assert.equal(meter.takeTerminalFrames('pane-invalid'), 0, 'non-positive and non-finite reports do not count');
});
