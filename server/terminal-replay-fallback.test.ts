import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { TerminalSession, type TerminalSessionOptions } from './terminal-sessions.js';
import type { TerminalServerFrame } from '../shared/terminal-pane.js';

const b64 = (text: string) => Buffer.from(text, 'latin1').toString('base64');
const frame = (text: string, full = false) => JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', full, bytes: b64(text) }) + '\n';
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly written: string[] = [];
  readonly stdin = {
    write: (chunk: string, callback?: (error?: Error) => void) => {
      this.written.push(String(chunk));
      queueMicrotask(() => callback?.());
      return true;
    },
    end: () => undefined,
  };
  killed = false;
  kill(): void { this.killed = true; }
}

interface Harness {
  session: TerminalSession;
  children: FakeChild[];
  readonly child: FakeChild;
  readonly reads: number;
}

function harness(options: {
  readScreen?: (paneId: string) => Promise<string>;
  maxReplayBytes?: number;
  firstFrameTimeoutMs?: number;
  snapshotTimeoutMs?: number;
} = {}): Harness {
  const children: FakeChild[] = [];
  let reads = 0;
  const sessionOptions: TerminalSessionOptions = {
    paneId: 'w1K:p1',
    socketPath: '/tmp/herdr.sock',
    initialGrid: { cols: 80, rows: 24 },
    firstFrameTimeoutMs: options.firstFrameTimeoutMs ?? 300,
    releaseGraceMs: 20,
    releaseCloseMs: 20,
    maxReplayBytes: options.maxReplayBytes ?? 64,
    snapshotTimeoutMs: options.snapshotTimeoutMs,
    readScreen: options.readScreen
      ? paneId => { reads++; return options.readScreen!(paneId); }
      : undefined,
    spawn: ((_command: string, _args: string[], _spawnOptions: Record<string, unknown>) => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    }) as never,
  };
  const session = new TerminalSession(sessionOptions);
  return {
    session,
    children,
    get child() { return children[children.length - 1]!; },
    get reads() { return reads; },
  };
}

function client() {
  const frames: TerminalServerFrame[] = [];
  return { frames, send: (value: TerminalServerFrame) => frames.push(value) };
}

function failures(target: ReturnType<typeof client>) {
  return target.frames.filter(value => value.kind === 'error' || value.kind === 'exit');
}

async function startWithBase(h: Harness, target: ReturnType<typeof client>) {
  const attached = h.session.attach(target, { cols: 80, rows: 24 });
  h.child.stdout.write(frame('BASE', true));
  await attached;
}

async function overflow(h: Harness) {
  for (let index = 0; index < 5; index++) h.child.stdout.write(frame(`chunk-${index}-` + 'x'.repeat(20)));
  await tick();
}

test('a truncated attach reads one screen snapshot and never kills the live stream', async () => {
  const h = harness({ readScreen: async () => '\x1b[31mSNAP\x1b[0m\r\nrow2' });
  const one = client();
  await startWithBase(h, one);
  await overflow(h);
  assert.deepEqual(failures(one), [], 'overflow must not end the session');

  const two = client();
  await h.session.attach(two, { cols: 80, rows: 24 });
  const first = two.frames[0];
  assert.equal(first?.kind, 'attached', 'the first frame must be attached');
  const replay = (first as { replay: string }).replay;
  assert.equal(replay.startsWith('\x1b[0m\x1b[2J\x1b[H'), true, 'the replay must start from a clear screen');
  assert.equal(replay.includes('SNAP'), true, 'the replay must contain the snapshot');
  assert.equal(h.reads, 1, 'a truncated attach reads exactly one screen');
  h.session.dispose();
});

test('a complete replay is sent byte-for-byte without a Herdr read', async () => {
  const h = harness({ readScreen: async () => 'SNAP' });
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  h.child.stdout.write(frame('\x1b[2JBASE', true));
  await attached;
  h.child.stdout.write(frame('AFTER'));
  await tick();
  const two = client();
  await h.session.attach(two, { cols: 80, rows: 24 });
  const first = two.frames[0];
  assert.equal(first?.kind, 'attached', 'the first frame must be attached');
  assert.equal((first as { replay: string }).replay, '\x1b[2JBASEAFTER', 'a complete replay is not rewritten');
  assert.equal(h.reads, 0, 'a complete replay needs no Herdr read');
  h.session.dispose();
});

test('snapshot rejection and timeout fall back to a clear notice', async () => {
  for (const readScreen of [
    async () => { throw new Error('herdr down'); },
    () => new Promise<string>(() => undefined),
  ]) {
    const h = harness({ readScreen, snapshotTimeoutMs: 40 });
    const one = client();
    await startWithBase(h, one);
    await overflow(h);
    const two = client();
    const started = performance.now();
    await h.session.attach(two, { cols: 80, rows: 24 });
    const elapsed = performance.now() - started;
    const first = two.frames[0];
    assert.equal(first?.kind, 'attached', 'attach must still complete');
    assert.equal((first as { replay: string }).replay.includes('较早的终端输出已截断'), true, 'fallback must explain the truncation');
    assert.equal(elapsed < 500, true, `attach must respect the snapshot timeout (took ${elapsed.toFixed(1)}ms)`);
    assert.deepEqual(failures(one), [], 'a failed snapshot must not end the session');
    h.session.dispose();
  }
});

test('concurrent attaches share one screen read and each gets one attached frame', async () => {
  let release!: (value: string) => void;
  const pending = new Promise<string>(resolve => { release = resolve; });
  const h = harness({ readScreen: () => pending });
  h.child.stdout.write(frame('BASE', true));
  await tick();
  await overflow(h);
  const viewers = Array.from({ length: 10 }, () => client());
  const attachments = viewers.map(viewer => h.session.attach(viewer, { cols: 80, rows: 24 }));
  await tick();
  assert.equal(h.reads, 1, 'ten concurrent attaches share one Herdr read');
  release('\x1b[31mSNAP\x1b[0m');
  await Promise.all(attachments);
  for (const viewer of viewers) {
    assert.equal(viewer.frames.filter(value => value.kind === 'attached').length, 1, 'each viewer gets exactly one attached');
    assert.equal(viewer.frames[0]?.kind, 'attached', 'attached is the first frame');
  }
  h.session.dispose();
});

test('output during a snapshot read never precedes attached', async () => {
  let release!: (value: string) => void;
  const pending = new Promise<string>(resolve => { release = resolve; });
  const h = harness({ readScreen: () => pending });
  const one = client();
  await startWithBase(h, one);
  await overflow(h);
  const two = client();
  const attaching = h.session.attach(two, { cols: 80, rows: 24 });
  h.child.stdout.write(frame('LIVE-DURING-READ'));
  await tick();
  assert.equal(two.frames.length, 0, 'a joining viewer receives nothing before attached');
  release('\x1b[31mSNAP\x1b[0m');
  await attaching;
  assert.equal(two.frames[0]?.kind, 'attached', 'attached is still the first frame');
  assert.equal(two.frames.length, 1, 'live output waits until after the replay');
  h.session.dispose();
});

test('a single frame larger than the cap is dropped whole and attach still works', async () => {
  const h = harness({ readScreen: async () => 'SNAP' });
  const one = client();
  await startWithBase(h, one);
  h.child.stdout.write(frame('x'.repeat(4096)));
  await tick();
  assert.deepEqual(failures(one), [], 'an oversized frame must not end the session');
  const two = client();
  await h.session.attach(two, { cols: 80, rows: 24 });
  assert.equal(two.frames[0]?.kind, 'attached', 'attach still completes after an oversized frame');
  assert.equal(((two.frames[0] as { replay: string }).replay).includes('SNAP'), true, 'the snapshot repairs the half replay');
  h.session.dispose();
});

test('a full frame during the snapshot read wins over the older snapshot', async () => {
  let release!: (value: string) => void;
  const pending = new Promise<string>(resolve => { release = resolve; });
  const h = harness({ readScreen: () => pending });
  const one = client();
  await startWithBase(h, one);
  await overflow(h);
  const two = client();
  const attaching = h.session.attach(two, { cols: 80, rows: 24 });
  await tick();
  // The controller repaints while the joining viewer is waiting for the read.
  h.child.stdout.write(frame('FRESH-FULL', true));
  await tick();
  release('STALE-SNAP');
  await attaching;
  const first = two.frames[0];
  assert.equal(first?.kind, 'attached', 'the first frame must be attached');
  const replay = (first as { replay: string }).replay;
  assert.equal(replay.includes('FRESH-FULL'), true, 'the fresh full frame must win');
  assert.equal(replay.includes('STALE-SNAP'), false, 'the older snapshot must be discarded');
  h.session.dispose();
});

test('UTF-8 split across frames survives the replay and live output', async () => {
  const h = harness();
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  h.child.stdout.write(frame('A', true));
  await attached;
  const bytes = Buffer.from('你好', 'utf8');
  h.child.stdout.write(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: bytes.subarray(0, 2).toString('base64') }) + '\n');
  h.child.stdout.write(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: bytes.subarray(2).toString('base64') }) + '\n');
  await tick();
  const live = one.frames.filter(value => value.kind === 'output').map(value => (value as { data: string }).data).join('');
  assert.equal(live.endsWith('你好'), true, 'the live stream preserves the split character');
  const two = client();
  await h.session.attach(two, { cols: 80, rows: 24 });
  const replay = (two.frames[0] as { replay: string }).replay;
  assert.equal(replay.endsWith('你好'), true, 'the replay preserves the split character');
  h.session.dispose();
});
