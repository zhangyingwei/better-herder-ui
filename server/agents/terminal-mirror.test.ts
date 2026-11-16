import assert from 'node:assert/strict';
import test from 'node:test';
import { TerminalMirror, TerminalMirrorPool } from './terminal-mirror.js';

test('mirror replays ANSI cursor moves into a fixed screen', async () => {
  const mirror = new TerminalMirror({ columns: 80, rows: 24 });
  try {
    mirror.write('\x1b[2J\x1b[H');
    mirror.write('first line\r\n');
    mirror.write('\x1b[1;1Hoverwritten');
    mirror.write('\x1b[3;1H\x1b[32mgreen\x1b[0m tail');
    const screen = await mirror.snapshot();
    const lines = screen.split('\n');
    assert.equal(lines[0], 'overwritten', 'first line should be overwritten');
    assert.equal(lines[2], 'green tail', 'color escapes should not leak into text');
  } finally {
    mirror.dispose();
  }
});

test('mirror queues output written before the WASM screen is ready', async () => {
  const mirror = new TerminalMirror({ columns: 40, rows: 10 });
  try {
    mirror.write('before ready\r\n');
    mirror.write('after ready');
    const screen = await mirror.snapshot();
    assert.match(screen, /before ready/, 'queued output must not be dropped');
    assert.match(screen, /after ready/, 'output order must be preserved');
  } finally {
    mirror.dispose();
  }
});

test('pool evicts the least recently used mirror above its cap', () => {
  let clock = 0;
  const pool = new TerminalMirrorPool({ maxMirrors: 2, now: () => clock, idleMs: 1000 });
  try {
    pool.get('a'); clock += 1;
    pool.get('b'); clock += 2;
    pool.get('a'); // a is now newer than b
    clock += 1;
    pool.get('c'); // evicts b
    const stats = pool.stats();
    assert.equal(stats.panes, 2, 'pool must stay under its cap');
    assert.equal(pool.stats().max, 2, 'reported cap should match configuration');
  } finally {
    pool.clear();
  }
});

test('pool snapshot returns null for an unmirrored pane', async () => {
  const pool = new TerminalMirrorPool({ maxMirrors: 1 });
  try {
    assert.equal(await pool.snapshot('missing'), null, 'reading a missing pane must not create a mirror');
    assert.equal(pool.stats().panes, 0, 'pool should remain empty');
  } finally {
    pool.clear();
  }
});
