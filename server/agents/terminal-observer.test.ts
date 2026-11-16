import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn as nodeSpawn } from 'node:child_process';
import test from 'node:test';
import { MirrorRuntime, parseObserveRecord } from './terminal-observer.js';

interface FakeStream extends EventEmitter {
  setEncoding(encoding: string): void;
}

interface FakeChild extends EventEmitter {
  stdout: FakeStream;
  stderr: FakeStream;
  killed: boolean;
  kill(): boolean;
}

interface SpawnCall {
  binary: string;
  args: string[];
  options: { stdio: readonly unknown[]; env?: NodeJS.ProcessEnv; windowsHide?: boolean };
}

function makeStream(): FakeStream {
  return Object.assign(new EventEmitter(), { setEncoding: () => {} });
}

function makeChild(): FakeChild {
  const child = new EventEmitter() as unknown as FakeChild;
  child.stdout = makeStream();
  child.stderr = makeStream();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

function fakeSpawner(): {
  spawn: typeof nodeSpawn;
  calls: SpawnCall[];
  children: Map<string, FakeChild>;
} {
  const calls: SpawnCall[] = [];
  const children = new Map<string, FakeChild>();
  const spawn = ((
    binary: string,
    args: string[],
    options: SpawnCall['options'],
  ): FakeChild => {
    const child = makeChild();
    calls.push({ binary, args, options });
    children.set(args[3], child);
    return child;
  }) as unknown as typeof nodeSpawn;
  return { spawn, calls, children };
}

const base64 = (data: string | Buffer): string => Buffer.from(data).toString('base64');

function frameLine(data: string | Buffer, full = false): string {
  return JSON.stringify({
    type: 'terminal.frame',
    encoding: 'ansi',
    full,
    width: 200,
    height: 60,
    seq: 1,
    bytes: base64(data),
  }) + '\n';
}

function push(child: FakeChild, data: string): void {
  child.stdout.emit('data', data);
}

test('attach spawns a read-only 200x60 observe and feeds its frames into the mirror', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('w1:p1');
    assert.deepEqual(
      fake.calls[0]?.args,
      ['terminal', 'session', 'observe', 'w1:p1', '--cols', '200', '--rows', '60'],
      'attach must project at the mirror size',
    );
    assert.equal(fake.calls[0]?.options.stdio[0], 'ignore', 'observe stdin must stay closed');

    const child = fake.children.get('w1:p1');
    assert.ok(child, 'attach must spawn one child');
    push(child, frameLine('\x1b[2J\x1b[Hhello\r\nworld'));
    const screen = await runtime.snapshot('w1:p1');
    assert.ok(screen, 'the mirror must have text');
    assert.ok(screen.includes('hello'), 'the first line must reach the mirror');
    assert.ok(screen.includes('world'), 'later lines must reach the mirror');
  } finally {
    runtime.stopAll();
  }
});

test('a frame split across records, including a split UTF-8 codepoint, is replayed in order', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    const child = fake.children.get('p');
    assert.ok(child, 'attach must spawn one child');
    push(child, frameLine('\x1b[2J\x1b[1;1'));
    push(child, frameLine('Hhel'));
    push(child, frameLine('lo'));
    push(child, frameLine('\x1b[2;1H'));
    const bytes = Buffer.from('你');
    push(child, frameLine(bytes.subarray(0, 2)));
    push(child, frameLine(bytes.subarray(2)));

    const screen = await runtime.snapshot('p');
    assert.ok(screen, 'the mirror must have text');
    assert.ok(screen.includes('hello'), 'escape sequence split across frames must still apply');
    assert.ok(screen.includes('你'), 'a UTF-8 codepoint split across frames must survive');
    assert.equal(runtime.stats().failures, 0, 'valid split frames must not count as failures');
  } finally {
    runtime.stopAll();
  }
});

test('malformed JSON, bad base64 and unknown records are ignored without throwing', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    const child = fake.children.get('p');
    assert.ok(child, 'attach must spawn one child');
    assert.doesNotThrow(() => {
      push(child, 'this is not json\n');
      push(child, JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: '@@@not base64@@@' }) + '\n');
      push(child, JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: 'abc' }) + '\n');
      push(child, JSON.stringify({ type: 'terminal.notice', message: 'unknown' }) + '\n');
    });
    assert.equal(await runtime.snapshot('p'), null, 'garbage must not create a mirror');

    push(child, frameLine('\x1b[2J\x1b[Hstill fine'));
    assert.ok((await runtime.snapshot('p'))?.includes('still fine'), 'a good frame after garbage must still work');
    assert.equal(runtime.stats().failures, 4, 'each rejected record is counted once');
    assert.equal(runtime.stats().panes, 1, 'only the valid frame created a mirror');
  } finally {
    runtime.stopAll();
  }
});

test('attach is idempotent for an already attached pane', () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    runtime.attach('p');
    runtime.attach('p');
    assert.equal(fake.calls.length, 1, 'one observe per pane');
    assert.equal(runtime.stats().attached, 1, 'one attached stream');
    assert.deepEqual(runtime.attachedPanes(), ['p']);
  } finally {
    runtime.stopAll();
  }
});

test('snapshot never attaches or creates a mirror for an unknown pane', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    assert.equal(await runtime.snapshot('missing'), null);
    assert.equal(fake.calls.length, 0, 'reading must not spawn observe');
    assert.equal(runtime.stats().panes, 0);
  } finally {
    runtime.stopAll();
  }
});

test('detach kills the child and drops the mirror', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    const child = fake.children.get('p');
    assert.ok(child, 'attach must spawn one child');
    push(child, frameLine('\x1b[2J\x1b[Htext'));
    const detachedScreen = await runtime.snapshot('p');
    assert.ok(detachedScreen?.includes('text'), 'the mirror must show the pane before detaching');
    runtime.detach('p');
    assert.equal(child.killed, true, 'detach must stop the observe process');
    assert.equal(runtime.stats().attached, 0);
    assert.equal(runtime.stats().panes, 0);
    assert.equal(await runtime.snapshot('p'), null, 'a detached pane must read as unavailable');
    runtime.detach('p');
  } finally {
    runtime.stopAll();
  }
});

test('terminal.closed, stderr and a failed exit drop the stream and its mirror', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('closed');
    const closedChild = fake.children.get('closed');
    assert.ok(closedChild, 'attach must spawn one child');
    push(closedChild, frameLine('\x1b[2J\x1b[Htext'));
    push(closedChild, JSON.stringify({ type: 'terminal.closed', reason: 'terminal target gone' }) + '\n');
    assert.equal(runtime.stats().attached, 0, 'closed must detach');
    assert.equal(runtime.stats().panes, 0, 'closed must drop the mirror');
    assert.equal(closedChild.killed, true, 'closed must reap the child');
    assert.equal(runtime.stats().failures, 1, 'a closed reason means observe failed');

    runtime.attach('exits');
    const exitChild = fake.children.get('exits');
    assert.ok(exitChild, 'attach must spawn one child');
    push(exitChild, frameLine('\x1b[2J\x1b[Htext'));
    exitChild.emit('exit', 1, null);
    assert.equal(runtime.stats().attached, 0, 'exit must detach');
    assert.equal(runtime.stats().panes, 0, 'exit must drop the mirror');
    assert.equal(runtime.stats().failures, 2, 'a non-zero exit is a failure');

    runtime.attach('clean');
    const cleanChild = fake.children.get('clean');
    assert.ok(cleanChild, 'attach must spawn one child');
    cleanChild.emit('exit', 0, null);
    assert.equal(runtime.stats().failures, 2, 'a clean exit is not a failure');

    runtime.attach('stderr');
    const stderrChild = fake.children.get('stderr');
    assert.ok(stderrChild, 'attach must spawn one child');
    push(stderrChild, frameLine('\x1b[2J\x1b[Htext'));
    stderrChild.stderr.emit('data', 'socket closed');
    assert.equal(runtime.stats().attached, 0, 'stderr must detach');
    assert.equal(runtime.stats().panes, 0, 'stderr must drop the mirror');
    assert.equal(stderrChild.killed, true, 'stderr must reap the child');
    assert.equal(runtime.stats().failures, 3, 'stderr is a failure');
  } finally {
    runtime.stopAll();
  }
});

test('a spawn failure is counted and does not leave an attached stream', () => {
  const spawn = (() => {
    throw new Error('herdr missing');
  }) as unknown as typeof nodeSpawn;
  const runtime = new MirrorRuntime({ spawn, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    assert.equal(runtime.stats().attached, 0);
    assert.equal(runtime.stats().failures, 1);
  } finally {
    runtime.stopAll();
  }
});

test('attach beyond the cap evicts the least recently used pane and its process', async () => {
  let clock = 0;
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({
    spawn: fake.spawn,
    maxMirrors: 2,
    idleMs: 10_000,
    now: () => clock,
    sweepIntervalMs: 0,
  });
  try {
    runtime.attach('a');
    const childA = fake.children.get('a');
    assert.ok(childA, 'attach a must spawn a child');
    push(childA, frameLine('\x1b[2J\x1b[Ha'));
    clock += 1;

    runtime.attach('b');
    const childB = fake.children.get('b');
    assert.ok(childB, 'attach b must spawn a child');
    push(childB, frameLine('\x1b[2J\x1b[Hb'));
    clock += 5;

    assert.ok((await runtime.snapshot('a'))?.includes('a'), 'reading a refreshes its recency');
    clock += 1;
    runtime.attach('c');
    const childC = fake.children.get('c');
    assert.ok(childC, 'attach c must spawn a child');
    push(childC, frameLine('\x1b[2J\x1b[Hc'));

    assert.equal(childB.killed, true, 'b was least recently used');
    assert.equal(childA.killed, false, 'a was read more recently');
    assert.deepEqual(runtime.attachedPanes(), ['a', 'c']);
    assert.equal(runtime.stats().attached, 2, 'attached must respect the cap');
    assert.equal(runtime.stats().panes, 2, 'mirrors must respect the cap');
  } finally {
    runtime.stopAll();
  }
});

test('idle streams are swept by time even under the cap', async () => {
  let clock = 0;
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({
    spawn: fake.spawn,
    maxMirrors: 4,
    idleMs: 1000,
    now: () => clock,
    sweepIntervalMs: 0,
  });
  try {
    runtime.attach('idle');
    const child = fake.children.get('idle');
    assert.ok(child, 'attach must spawn one child');
    push(child, frameLine('\x1b[2J\x1b[Htext'));

    clock = 500;
    assert.deepEqual(runtime.sweep(), [], 'still inside the idle window');

    clock = 1501;
    assert.deepEqual(runtime.sweep(), ['idle'], 'the idle pane is reclaimed');
    assert.equal(child.killed, true, 'sweeping must kill the observe process');
    assert.equal(runtime.stats().attached, 0);
    assert.equal(runtime.stats().panes, 0);
    assert.equal(await runtime.snapshot('idle'), null);
  } finally {
    runtime.stopAll();
  }
});

test('stats count frames, bytes, failures, panes, cap and attached', async () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, maxMirrors: 7, sweepIntervalMs: 0 });
  try {
    runtime.attach('p');
    const child = fake.children.get('p');
    assert.ok(child, 'attach must spawn one child');
    push(child, 'bad json\n');
    push(child, JSON.stringify({ type: 'terminal.frame', bytes: '****' }) + '\n');
    push(child, JSON.stringify({ type: 'terminal.unknown' }) + '\n');
    push(child, frameLine('\x1b[2J\x1b[Hhi'));
    await runtime.snapshot('p');

    assert.deepEqual(runtime.stats(), {
      panes: 1,
      max: 7,
      attached: 1,
      frames: 1,
      bytes: Buffer.byteLength('\x1b[2J\x1b[Hhi'),
      failures: 3,
    });
  } finally {
    runtime.stopAll();
  }
});

test('twelve attached panes stay within the cap under a stream of frames', async t => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({
    spawn: fake.spawn,
    maxMirrors: 12,
    idleMs: 10 * 60_000,
    sweepIntervalMs: 0,
  });
  try {
    const started = performance.now();
    for (let pane = 0; pane < 13; pane++) {
      const paneId = `p${pane}`;
      runtime.attach(paneId);
      const child = fake.children.get(paneId);
      assert.ok(child, 'each attach must spawn one child');
      push(child, frameLine('\x1b[2J\x1b[H' + `pane ${pane} ready`));
      for (let frame = 0; frame < 20; frame++) {
        push(child, frameLine(`\x1b[3;1Hframe ${frame} ${'x'.repeat(1000)}`));
      }
    }
    const elapsed = performance.now() - started;
    await runtime.snapshot('p12');

    const stats = runtime.stats();
    assert.equal(stats.max, 12);
    assert.equal(stats.attached, 12, 'no more than twelve observe processes');
    assert.ok(stats.panes <= 12, 'no more than twelve mirrors');
    assert.equal(fake.calls.length, 13, 'the thirteenth attach evicts the first pane');
    assert.equal(fake.children.get('p0')?.killed, true, 'the oldest pane was evicted');
    t.diagnostic(`13 attaches / ${stats.frames} frames / ${stats.bytes} bytes in ${elapsed.toFixed(1)} ms`);
  } finally {
    runtime.stopAll();
  }
});

test('parseObserveRecord accepts real herdr observe frames and rejects garbage', () => {
  const real = JSON.stringify({
    type: 'terminal.frame',
    encoding: 'ansi',
    full: true,
    width: 200,
    height: 60,
    seq: 1,
    bytes: base64('\x1b[2J\x1b[Hhi'),
  });
  const record = parseObserveRecord(real);
  assert.ok(record && record.type === 'frame', 'a real observe frame must parse');
  assert.equal(record.bytes, Buffer.byteLength('\x1b[2J\x1b[Hhi'));
  assert.equal(record.full, true);

  assert.deepEqual(parseObserveRecord(JSON.stringify({ type: 'terminal.closed', reason: 'gone' })), {
    type: 'closed',
    reason: 'gone',
  });
  assert.equal(parseObserveRecord('not json'), undefined);
  assert.equal(parseObserveRecord(JSON.stringify({ type: 'terminal.frame', bytes: 'abc' })), undefined);
  assert.equal(parseObserveRecord(JSON.stringify({ type: 'terminal.frame', bytes: '====' })), undefined);
  assert.equal(parseObserveRecord('   '), undefined);
});

test('sync lets a newly blocked pane replace the lowest-priority stream once', () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    const running = Array.from({ length: 12 }, (_, index) => `running-${index}`);
    runtime.sync(running);
    const killedBefore = [...fake.children.values()].filter(child => child.killed).length;
    assert.equal(runtime.stats().attached, 12);

    // The service sorts blocked/pending panes first; the runtime keeps that prefix.
    const reordered = ['blocked-0', ...running];
    runtime.sync(reordered);
    assert.equal(runtime.stats().attached, 12, 'the cap still holds');
    assert.ok(fake.children.has('blocked-0'), 'the higher-priority pane gets a mirror');
    assert.equal(fake.children.get('running-11')?.killed, true, 'only the lowest-priority stream is dropped');
    assert.equal([...fake.children.values()].filter(child => child.killed).length, killedBefore + 1);

    const spawned = fake.calls.length;
    const killed = [...fake.children.values()].filter(child => child.killed).length;
    runtime.sync(reordered);
    assert.equal(fake.calls.length, spawned, 'a stable priority order does not churn');
    assert.equal([...fake.children.values()].filter(child => child.killed).length, killed,
      'a stable priority order does not kill again');
  } finally {
    runtime.stopAll();
  }
});

test('sync caps at 12 without spawning or killing wanted panes on repeated passes', () => {
  const fake = fakeSpawner();
  const runtime = new MirrorRuntime({ spawn: fake.spawn, sweepIntervalMs: 0 });
  try {
    const wanted = Array.from({ length: 15 }, (_, index) => `pane-${index}`);
    runtime.sync(wanted);
    assert.equal(fake.calls.length, 12, 'only the first 12 wanted panes get an observe child');
    assert.equal(runtime.stats().attached, 12);

    const spawned = fake.calls.length;
    const killed = [...fake.children.values()].filter(child => child.killed).length;
    runtime.sync(wanted);
    assert.equal(fake.calls.length, spawned, 'a repeated pass never respawns a wanted pane');
    assert.equal([...fake.children.values()].filter(child => child.killed).length, killed,
      'a repeated pass never kills a wanted pane just to make room');

    runtime.sync(wanted.slice(0, 5));
    assert.equal(runtime.stats().attached, 5, 'panes outside the wanted set are detached');
    assert.equal([...fake.children.values()].filter(child => child.killed).length, killed + 7,
      'only panes that left the wanted set are killed');
  } finally {
    runtime.stopAll();
  }
});
