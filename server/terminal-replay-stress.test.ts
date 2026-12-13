import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createTerminalScreen, OutputFormat, type TerminalScreen } from '@gkoreli/ghostty-vt-js/terminal-screen-emulator';
import { TerminalPaneSessions, TerminalSession } from './terminal-sessions.js';
import {
  REPLAY_CLEAR,
  REPLAY_TRUNCATED_NOTICE,
  TerminalReplay,
  type ReplayAppendResult,
  type ReplayChunk,
} from './terminal-replay.js';
import type { TerminalServerFrame } from '../shared/terminal-pane.js';

/**
 * Independent stress harness for the final, snapshot-only fallback.
 *
 * A bounded replay paints a joining viewer; when it was truncated, attach reads
 * one screen (`readScreen`) and sends clear+snapshot; any failure degrades to
 * clear+notice. Only the public `TerminalSession` / `TerminalPaneSessions`
 * surface is driven, with a fake controller and fake `readScreen`.
 *
 * Run:
 *   node --expose-gc --import tsx --test server/terminal-replay-stress.test.ts
 */

/** The only test seam into node:gc; assigned once so the cast is explicit. */
const globalWithGc = globalThis as typeof globalThis & { gc?: () => void };
const GC_AVAILABLE = typeof globalWithGc.gc === 'function';

const GRID = { cols: 80, rows: 24 };
const NOTICE = REPLAY_CLEAR + REPLAY_TRUNCATED_NOTICE;
const MAX_SNAPSHOT_CHARS = 1024 * 1024;

const encodeFrame = (bytes: Buffer, full = false) =>
  JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', full, bytes: bytes.toString('base64') }) + '\n';
const frame = (text: string, full = false) => encodeFrame(Buffer.from(text, 'utf8'), full);
const tick = (ms = 10) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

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

interface HarnessOptions {
  maxReplayBytes?: number;
  firstFrameTimeoutMs?: number;
  snapshotTimeoutMs?: number;
  releaseGraceMs?: number;
  releaseCloseMs?: number;
  readScreen?: (paneId: string) => Promise<string>;
}

interface Harness {
  session: TerminalSession;
  children: FakeChild[];
  readonly child: FakeChild;
  readonly reads: number;
}

function harness(options: HarnessOptions = {}): Harness {
  const children: FakeChild[] = [];
  let reads = 0;
  const session = new TerminalSession({
    paneId: 'w1K:p1',
    socketPath: '/tmp/herdr.sock',
    initialGrid: GRID,
    binary: 'herdr',
    firstFrameTimeoutMs: options.firstFrameTimeoutMs ?? 500,
    releaseGraceMs: options.releaseGraceMs ?? 20,
    releaseCloseMs: options.releaseCloseMs ?? 20,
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
  });
  return {
    session,
    children,
    get child() { return children[children.length - 1]!; },
    get reads() { return reads; },
  };
}

interface TestClient {
  readonly frames: TerminalServerFrame[];
  send(frame: TerminalServerFrame): void;
}

function client(): TestClient {
  const frames: TerminalServerFrame[] = [];
  return { frames, send: value => { frames.push(value); } };
}

interface DiscardClient {
  readonly failures: TerminalServerFrame[];
  send(frame: TerminalServerFrame): void;
}

function discardClient(): DiscardClient {
  const failures: TerminalServerFrame[] = [];
  return {
    failures,
    send: value => { if (value.kind === 'error' || value.kind === 'exit') failures.push(value); },
  };
}

function outputData(viewer: TestClient): string[] {
  return viewer.frames
    .filter((value): value is Extract<TerminalServerFrame, { kind: 'output' }> => value.kind === 'output')
    .map(value => value.data);
}

function replayOf(viewer: TestClient): string {
  const first = viewer.frames[0];
  if (first?.kind !== 'attached') throw new Error(`expected an attached first frame, got ${first?.kind ?? 'nothing'}`);
  return first.replay;
}

function failures(viewer: TestClient): TerminalServerFrame[] {
  return viewer.frames.filter(value => value.kind === 'error' || value.kind === 'exit');
}

async function startViewer(h: Harness, text = 'BASE', full = true): Promise<TestClient> {
  const viewer = client();
  const attached = h.session.attach(viewer, GRID);
  h.child.stdout.write(frame(text, full));
  await attached;
  return viewer;
}

async function attachDiscarding(h: Harness): Promise<DiscardClient> {
  const discard = discardClient();
  const attached = h.session.attach(discard, GRID);
  h.child.stdout.write(frame('', false));
  await attached;
  return discard;
}

/** Push a 64-byte replay past its cap with small frames. */
async function overflow(h: Harness, chunks = 5): Promise<void> {
  for (let index = 0; index < chunks; index++) h.child.stdout.write(frame(`chunk-${index}-` + 'x'.repeat(24)));
  await tick(5);
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** ES2023 lib lacks `Promise.withResolvers`; keep the stored resolver explicit. */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(ratio * sorted.length))]!;
}

function forceGc(): boolean {
  if (typeof globalWithGc.gc !== 'function') return false;
  globalWithGc.gc();
  return true;
}

function activeTimers(): number {
  return process.getActiveResourcesInfo().filter(name => name === 'Timeout').length;
}

async function createEmulator(): Promise<TerminalScreen> {
  return createTerminalScreen({ columns: 40, rows: 8 });
}

test('100 MiB stream without a full frame: bounded replay, append p99, heap, late snapshot', { timeout: 180_000 }, async () => {
  const totalFrames = 102_400; // 100 MiB in 1 KiB frames
  const cap = 256 * 1024;
  const line = frame('x'.repeat(1024));
  const snapshot = 'SNAP-' + 'y'.repeat(512);
  const h = harness({
    maxReplayBytes: cap,
    firstFrameTimeoutMs: 6000,
    readScreen: async () => { await tick(2); return snapshot; },
  });
  const discard = await attachDiscarding(h);
  const readsBeforeStream = h.reads;

  // `replay` is private; metrics need its byte count and append timing.
  const internals = h.session as unknown as { replay: TerminalReplay };
  const replay = internals.replay;
  const originalAppend = replay.append.bind(replay);
  const appendSamples: number[] = [];
  let maxReplayBytes = replay.bytes;
  let overCap = 0;
  replay.append = (chunk: ReplayChunk): ReplayAppendResult => {
    const started = performance.now();
    const result = originalAppend(chunk);
    appendSamples.push(performance.now() - started);
    if (replay.bytes > maxReplayBytes) maxReplayBytes = replay.bytes;
    if (replay.bytes > cap) overCap++;
    return result;
  };

  forceGc();
  const baselineHeap = process.memoryUsage().heapUsed;
  let peakHeap = baselineHeap;
  const heapSamples: number[] = [];
  for (let index = 0; index < totalFrames; index++) {
    h.child.stdout.write(line);
    if ((index & 4095) === 4095) await new Promise<void>(resolve => { setImmediate(resolve); });
    if ((index + 1) % 25_600 === 0) {
      forceGc();
      const used = process.memoryUsage().heapUsed;
      peakHeap = Math.max(peakHeap, used);
      heapSamples.push(used);
    }
  }

  assert.deepEqual(discard.failures, [], 'the 100 MiB stream must not end the session');
  assert.equal(overCap, 0, 'the replay must never exceed its cap');
  assert.ok(maxReplayBytes > 0 && maxReplayBytes <= cap, `max replay ${maxReplayBytes} <= ${cap}`);
  assert.equal(appendSamples.length, totalFrames, 'every frame reached the replay');
  const appendP99 = percentile(appendSamples, 0.99);
  assert.ok(appendP99 < 50, `append p99 ${appendP99.toFixed(3)}ms must stay under 50ms`);

  const attachSamples: number[] = [];
  const streamReads = h.reads - readsBeforeStream;
  const readsBeforeLate = h.reads;
  for (let index = 0; index < 20; index++) {
    const viewer = client();
    const started = performance.now();
    await h.session.attach(viewer, GRID);
    attachSamples.push(performance.now() - started);
    assert.equal(viewer.frames[0]?.kind, 'attached', `late attach ${index} gets attached first`);
    assert.equal(replayOf(viewer), REPLAY_CLEAR + snapshot, 'a truncated replay becomes clear+snapshot');
    h.session.detach(viewer);
  }

  const heapGrowthMiB = GC_AVAILABLE ? (peakHeap - baselineHeap) / (1024 * 1024) : null;
  const heap50To100MiB = GC_AVAILABLE && heapSamples.length >= 4
    ? (heapSamples[3]! - heapSamples[1]!) / (1024 * 1024)
    : null;
  if (GC_AVAILABLE) {
    assert.ok(heapGrowthMiB !== null && heapGrowthMiB < 96, `heap growth ${heapGrowthMiB?.toFixed(1)} MiB stays bounded`);
    assert.ok(heap50To100MiB !== null && heap50To100MiB < 32, `heap is not linear (${heap50To100MiB?.toFixed(1)} MiB from 50 to 100 MiB)`);
  }

  console.log(`[stress-metric] ${JSON.stringify({
    scenario: '100MiB',
    frames: totalFrames,
    maxReplayBytes,
    appendP50Ms: percentile(appendSamples, 0.50),
    appendP95Ms: percentile(appendSamples, 0.95),
    appendP99Ms: appendP99,
    appendMaxMs: percentile(appendSamples, 1),
    heapGrowthMiB,
    heapFiftyToHundredMiB: heap50To100MiB,
    gcAvailable: GC_AVAILABLE,
    snapshotReadsDuringStream: streamReads,
    snapshotReadsLateAttach: h.reads - readsBeforeLate,
    attachP50Ms: percentile(attachSamples, 0.50),
    attachP95Ms: percentile(attachSamples, 0.95),
    attachMaxMs: percentile(attachSamples, 1),
    lateReplay: 'clear+snapshot',
  })}`);
  h.session.dispose();
});

test('an untruncated replay is sent byte-for-byte and reads nothing', async () => {
  const h = harness({ readScreen: async () => 'SNAP' });
  const one = await startViewer(h, '\x1b[2JBASE');
  h.child.stdout.write(frame('AFTER'));
  await tick(5);
  assert.equal(h.reads, 0, 'the first attach had no read either');

  const two = client();
  await h.session.attach(two, GRID);
  assert.equal(two.frames[0]?.kind, 'attached', 'attached first');
  assert.equal(replayOf(two), '\x1b[2JBASEAFTER', 'a complete replay is forwarded unchanged');
  assert.equal(h.reads, 0, 'a complete replay never calls Herdr');
  assert.deepEqual(failures(one), []);
  h.session.dispose();
});

test('a single 5 MiB frame is dropped whole and a late viewer still gets a snapshot', { timeout: 30_000 }, async () => {
  const h = harness({ maxReplayBytes: 64 * 1024, readScreen: async () => 'SNAP-HUGE' });
  const existing = await startViewer(h, 'BASE');
  h.child.stdout.write(frame('Z'.repeat(5 * 1024 * 1024)));
  await tick(20);
  assert.deepEqual(failures(existing), [], 'an oversized frame must not end the session');

  const internals = h.session as unknown as { replay: TerminalReplay };
  assert.equal(internals.replay.bytes, 0, 'the oversized frame is not retained');
  assert.equal(internals.replay.truncated, true, 'the replay is marked incomplete');

  const viewer = client();
  const started = performance.now();
  await h.session.attach(viewer, GRID);
  assert.ok(performance.now() - started < 2500, 'attach stays bounded');
  assert.equal(viewer.frames[0]?.kind, 'attached', 'attached first');
  assert.equal(replayOf(viewer), REPLAY_CLEAR + 'SNAP-HUGE', 'the snapshot repairs the empty replay');
  h.session.dispose();
});

test('late join after overflow: attached first, no output before it, clear+snapshot replay', async () => {
  const snapshot = '\x1b[31mSNAP-LATE\x1b[0m\r\nrow2';
  const h = harness({ readScreen: async () => snapshot });
  const existing = await startViewer(h, 'BASE');
  await overflow(h);

  const viewer = client();
  await h.session.attach(viewer, GRID);
  assert.equal(viewer.frames[0]?.kind, 'attached', 'attached must be the first frame');
  assert.equal(viewer.frames.findIndex(value => value.kind === 'output'), -1, 'no output precedes attached');
  assert.equal(replayOf(viewer), REPLAY_CLEAR + snapshot, 'the replay is clear + snapshot');
  assert.equal(replayOf(viewer).includes('chunk-4'), false, 'no half-stream leaks in');
  assert.deepEqual(failures(existing), [], 'the existing viewer survives the overflow');
  h.session.dispose();
});

test('snapshot reject, never, empty, non-string, oversize and late settle: bounded attach, fallback, no unhandled', { timeout: 30_000 }, async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  let maxAttachMs = 0;
  try {
    const cases: { name: string; read: () => Promise<string> }[] = [
      { name: 'rejects', read: async () => { throw new Error('herdr down'); } },
      { name: 'never resolves', read: () => new Promise<string>(() => { /* timeout must win */ }) },
      { name: 'empty screen', read: async () => '' },
      { name: 'non-string', read: async () => 42 as unknown as string },
      { name: 'oversize chars', read: async () => 'x'.repeat(MAX_SNAPSHOT_CHARS + 1) },
      { name: 'rejects after the timeout', read: () => new Promise<string>((_resolve, reject) => { setTimeout(() => reject(new Error('late')), 80); }) },
      { name: 'resolves after the timeout', read: () => new Promise<string>(resolve => { setTimeout(() => resolve('SNAP-LATE'), 80); }) },
    ];
    for (const failure of cases) {
      const h = harness({ readScreen: failure.read, snapshotTimeoutMs: 30 });
      const existing = await startViewer(h, 'BASE');
      await overflow(h);
      const viewer = client();
      const started = performance.now();
      await h.session.attach(viewer, GRID);
      const elapsed = performance.now() - started;
      maxAttachMs = Math.max(maxAttachMs, elapsed);
      assert.ok(elapsed < 2500, `${failure.name}: attach finishes in ${elapsed.toFixed(0)}ms`);
      assert.equal(viewer.frames[0]?.kind, 'attached', `${failure.name}: attached first`);
      assert.equal(replayOf(viewer), NOTICE, `${failure.name}: degrade to clear + notice`);
      await tick(120);
      assert.equal(viewer.frames.length, 1, `${failure.name}: a late result appends no frames`);
      assert.deepEqual(failures(existing), [], `${failure.name}: the session survives`);
      h.session.dispose();
    }
    await tick(50);
    console.log(`[stress-metric] ${JSON.stringify({ scenario: 'snapshot-failures', cases: cases.length, maxAttachMs: Number(maxAttachMs.toFixed(2)) })}`);
    assert.deepEqual(unhandled, [], 'no snapshot rejection escapes as unhandled');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('snapshot size boundary is counted in characters, not bytes', { timeout: 30_000 }, async () => {
  const exact = 'x'.repeat(MAX_SNAPSHOT_CHARS);
  const hExact = harness({ readScreen: async () => exact, maxReplayBytes: 64 });
  await startViewer(hExact, 'BASE');
  await overflow(hExact);
  const exactViewer = client();
  await hExact.session.attach(exactViewer, GRID);
  const exactReplay = replayOf(exactViewer);
  assert.ok(exactReplay.startsWith(REPLAY_CLEAR), 'the max-size snapshot is accepted');
  assert.equal(exactReplay.length, REPLAY_CLEAR.length + MAX_SNAPSHOT_CHARS, 'the snapshot bytes are not padded');
  hExact.session.dispose();

  const hOver = harness({ readScreen: async () => 'x'.repeat(MAX_SNAPSHOT_CHARS + 1) });
  await startViewer(hOver, 'BASE');
  await overflow(hOver);
  const overViewer = client();
  await hOver.session.attach(overViewer, GRID);
  assert.equal(replayOf(overViewer), NOTICE, 'one character over the limit falls back');
  hOver.session.dispose();

  const cjk = '中'.repeat(300_000); // 300k chars, 900k UTF-8 bytes
  const hCjk = harness({ readScreen: async () => cjk });
  await startViewer(hCjk, 'BASE');
  await overflow(hCjk);
  const cjkViewer = client();
  await hCjk.session.attach(cjkViewer, GRID);
  const cjkReplay = replayOf(cjkViewer);
  assert.ok(cjkReplay.includes(cjk), 'a multi-byte screen under the char limit is accepted');
  console.log(`[stress-metric] ${JSON.stringify({ scenario: 'snapshot-size', chars: MAX_SNAPSHOT_CHARS, cjkReplayBytes: Buffer.byteLength(cjkReplay, 'utf8') })}`);
  hCjk.session.dispose();

  const emoji = '🐰'.repeat(600_000); // 1.2M UTF-16 units > 1M char limit
  const hEmoji = harness({ readScreen: async () => emoji });
  await startViewer(hEmoji, 'BASE');
  await overflow(hEmoji);
  const emojiViewer = client();
  await hEmoji.session.attach(emojiViewer, GRID);
  assert.equal(replayOf(emojiViewer), NOTICE, 'surrogate pairs count as two units, so this falls back');
  hEmoji.session.dispose();
});

test('output during a snapshot read: attached first, marker once, live frames after attach delivered', async () => {
  const { promise: pending, resolve: release } = deferred<string>();
  const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000 });
  const existing = await startViewer(h, 'BASE');
  await overflow(h);

  const late = client();
  const attaching = h.session.attach(late, GRID);
  await tick(5);
  assert.equal(late.frames.length, 0, 'nothing arrives before attached');
  for (let index = 0; index < 50; index++) h.child.stdout.write(frame(`DURING-${index}-` + 'd'.repeat(20)));
  await tick(5);
  assert.equal(late.frames.length, 0, 'live output waits for attached');
  assert.equal(outputData(existing).filter(value => value.startsWith('DURING-')).length, 50, 'the existing viewer loses no frame');

  release('SNAP-MARK-ONCE');
  await attaching;
  assert.equal(late.frames[0]?.kind, 'attached', 'attached is still the first frame');
  assert.equal(replayOf(late).split('SNAP-MARK-ONCE').length - 1, 1, 'the snapshot marker appears exactly once');

  h.child.stdout.write(frame('AFTER-ATTACH'));
  await tick(5);
  assert.ok(outputData(late).includes('AFTER-ATTACH'), 'live frames after attached are delivered');
  h.session.dispose();
});

test('a full frame during the read wins over the older snapshot', async () => {
  const { promise: pending, resolve: release } = deferred<string>();
  const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000 });
  const existing = await startViewer(h, 'BASE');
  await overflow(h);

  const late = client();
  const attaching = h.session.attach(late, GRID);
  await tick(5);
  h.child.stdout.write(frame('FRESH-FULL', true));
  await tick(5);
  release('STALE-SNAP');
  await attaching;

  assert.equal(late.frames[0]?.kind, 'attached', 'attached first');
  assert.equal(replayOf(late), 'FRESH-FULL', 'the fresh full frame wins over the older snapshot');
  assert.equal(replayOf(late).includes('STALE-SNAP'), false, 'the older snapshot is discarded');
  assert.ok(outputData(existing).includes('FRESH-FULL'), 'the existing viewer received the full frame');

  const next = client();
  await h.session.attach(next, GRID);
  assert.equal(replayOf(next), 'FRESH-FULL', 'the internal replay is the fresh full frame');
  assert.equal(h.reads, 1, 'the fresh replay needs no read');
  h.session.dispose();
});

test('a full frame larger than the cap during the read still yields snapshot or notice, never an empty replay', { timeout: 30_000 }, async () => {
  const huge = 'Z'.repeat(5 * 1024 * 1024);

  // The read returns a snapshot; the huge full frame left the replay truncated.
  const first = deferred<string>();
  const hSnapshot = harness({ readScreen: () => first.promise, maxReplayBytes: 64, snapshotTimeoutMs: 5000 });
  await startViewer(hSnapshot, 'BASE');
  await overflow(hSnapshot);
  const snapshotViewer = client();
  const snapshotAttach = hSnapshot.session.attach(snapshotViewer, GRID);
  await tick(2);
  hSnapshot.child.stdout.write(frame(huge, true));
  await tick(2);
  first.resolve('SNAP-AFTER-HUGE');
  await snapshotAttach;
  const snapshotReplay = replayOf(snapshotViewer);
  assert.equal(snapshotReplay, REPLAY_CLEAR + 'SNAP-AFTER-HUGE', 'a truncated replay after the full frame still uses the snapshot');
  assert.equal(snapshotReplay.includes('ZZZZ'), false, 'the discarded full frame is not spliced in');
  hSnapshot.session.dispose();

  // The read fails; the same edge must emit the notice, not an empty replay.
  const second = deferred<string>();
  const hNotice = harness({ readScreen: () => second.promise, maxReplayBytes: 64, snapshotTimeoutMs: 5000 });
  await startViewer(hNotice, 'BASE');
  await overflow(hNotice);
  const noticeViewer = client();
  const noticeAttach = hNotice.session.attach(noticeViewer, GRID);
  await tick(2);
  hNotice.child.stdout.write(frame(huge, true));
  await tick(2);
  second.resolve('');
  await noticeAttach;
  assert.equal(replayOf(noticeViewer), NOTICE, 'a failed read after the oversized full frame falls back');
  hNotice.session.dispose();

  // A fresh full frame, then enough small frames to truncate again before the
  // read returns: the replay is incomplete again, so the snapshot still wins.
  const third = deferred<string>();
  const hRetruncate = harness({ readScreen: () => third.promise, maxReplayBytes: 64, snapshotTimeoutMs: 5000 });
  await startViewer(hRetruncate, 'BASE');
  await overflow(hRetruncate);
  const retruncateViewer = client();
  const retruncateAttach = hRetruncate.session.attach(retruncateViewer, GRID);
  await tick(2);
  hRetruncate.child.stdout.write(frame('FRESH-FULL', true));
  await overflow(hRetruncate);
  third.resolve('SNAP-AFTER-RETRUNCATE');
  await retruncateAttach;
  assert.equal(replayOf(retruncateViewer), REPLAY_CLEAR + 'SNAP-AFTER-RETRUNCATE', 'truncation after the fresh full frame still uses the snapshot');
  assert.equal(replayOf(retruncateViewer).includes('FRESH-FULL'), false, 'the incomplete fresh replay is not used');
  hRetruncate.session.dispose();
});

test('20 concurrent attaches share one read and each gets exactly one attached frame', async () => {
  const { promise: pending, resolve: release } = deferred<string>();
  const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000 });
  h.child.stdout.write(frame('BASE', true));
  await tick(2);
  await overflow(h, 5);

  const viewers = Array.from({ length: 20 }, () => client());
  const attachments = viewers.map(viewer => h.session.attach(viewer, GRID));
  await tick(5);
  assert.equal(h.reads, 1, 'twenty concurrent attaches must share one Herdr read');
  release('SNAP-20');
  await Promise.all(attachments);

  for (const [index, viewer] of viewers.entries()) {
    assert.equal(viewer.frames.filter(value => value.kind === 'attached').length, 1, `viewer ${index}: exactly one attached`);
    assert.equal(viewer.frames[0]?.kind, 'attached', `viewer ${index}: attached first`);
    assert.ok(replayOf(viewer).includes('SNAP-20'), `viewer ${index}: snapshot replay`);
    assert.equal(viewer.frames.some(value => value.kind === 'output'), false, `viewer ${index}: no output before attached`);
  }
  h.session.dispose();
});

test('20 concurrent attaches share one failing read and all degrade to the notice', async () => {
  const h = harness({ readScreen: async () => { throw new Error('herdr down'); }, snapshotTimeoutMs: 5000 });
  h.child.stdout.write(frame('BASE', true));
  await tick(2);
  await overflow(h, 5);

  const viewers = Array.from({ length: 20 }, () => client());
  await Promise.all(viewers.map(viewer => h.session.attach(viewer, GRID)));
  assert.equal(h.reads, 1, 'one shared read even when it rejects');
  for (const [index, viewer] of viewers.entries()) {
    assert.equal(viewer.frames.filter(value => value.kind === 'attached').length, 1, `viewer ${index}: exactly one attached`);
    assert.equal(replayOf(viewer), NOTICE, `viewer ${index}: shared failure degrades to the notice`);
  }
  h.session.dispose();
});

test('200 rapid attach/detach cycles recycle controllers and closeAll silences the stream', { timeout: 30_000 }, async () => {
  const children: FakeChild[] = [];
  const timersBefore = activeTimers();
  const sessions = new TerminalPaneSessions({
    socketPath: '/tmp/herdr.sock',
    binary: 'herdr',
    firstFrameTimeoutMs: 500,
    releaseGraceMs: 1,
    spawn: ((_command: string, _args: string[], _spawnOptions: Record<string, unknown>) => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    }) as never,
  });

  for (let index = 0; index < 200; index++) {
    const viewer = client();
    const attached = sessions.attach('w1K:p1', viewer, GRID);
    children.at(-1)!.stdout.write(frame('BASE', true));
    await attached;
    sessions.detach('w1K:p1', viewer);
    // Let the release grace run so each cycle recycles a controller.
    await tick(3);
  }
  const afterCycles = activeTimers();
  assert.ok(children.length > 20, `cycles created controller generations: ${children.length}`);
  assert.equal(children.slice(0, -1).every(value => value.killed), true, 'released controllers are killed');

  const finalViewer = client();
  const finalAttached = sessions.attach('w1K:p1', finalViewer, GRID);
  children.at(-1)!.stdout.write(frame('FINAL', true));
  await finalAttached;
  assert.equal(finalViewer.frames[0]?.kind, 'attached', 'a new viewer still attaches');
  assert.equal(finalViewer.frames.length, 1, 'no stale frames reach the new viewer');

  sessions.closeAll();
  const child = children.at(-1)!;
  child.stdout.write(frame('AFTER-CLOSE'));
  child.emit('exit', 0);
  await tick(20);
  assert.equal(finalViewer.frames.length, 1, 'closeAll stops all frames');
  assert.equal(child.killed, true, 'closeAll kills the controller');
  const afterClose = activeTimers();
  assert.ok(afterCycles - timersBefore <= 3, `timers do not grow: ${timersBefore} -> ${afterCycles}`);
  assert.ok(afterClose - timersBefore <= 3, `closeAll clears timers: ${timersBefore} -> ${afterClose}`);
  console.log(`[stress-metric] ${JSON.stringify({ scenario: 'attach-detach-200', controllers: children.length, timersBefore, afterCycles, afterClose })}`);
  assert.equal(children.every(value => value.killed), true, 'every controller was reclaimed');
});

test('UTF-8 split across frames, including inside a 4-byte emoji, survives live and replay', async () => {
  const h = harness({ maxReplayBytes: 4096 });
  const existing = await startViewer(h, 'BASE');
  const text = '你好，世界 🐰🚀 ok';
  const bytes = Buffer.from(text, 'utf8');
  const cuts = [0, 1, 3, 5, 8, 10, 13, 16, 17, 19, 20, 22, 24, bytes.length];
  for (let index = 0; index < cuts.length - 1; index++) {
    h.child.stdout.write(encodeFrame(bytes.subarray(cuts[index], cuts[index + 1])));
  }
  await tick(10);
  const live = outputData(existing).join('');
  assert.equal(live, text, 'live output reassembles every split character');
  assert.equal(live.includes('\uFFFD'), false, 'no replacement characters');

  const viewer = client();
  await h.session.attach(viewer, GRID);
  assert.equal(replayOf(viewer), 'BASE' + text, 'the complete replay ends with the full text');
  h.session.dispose();
});

test('release during the snapshot read cannot block: the joining viewer gets exit after the release', async () => {
  const { promise: pending, resolve: release } = deferred<string>();
  const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000, releaseGraceMs: 5, releaseCloseMs: 5 });
  const existing = await startViewer(h, 'BASE');
  await overflow(h);

  const late = client();
  const attaching = h.session.attach(late, GRID);
  await tick(2);
  h.session.detach(existing); // last viewer leaves: release fires after the grace
  await tick(20);
  assert.equal(h.session.usable, false, 'the session released while the read was pending');
  release('SNAP-AFTER-RELEASE');
  await attaching;

  assert.equal(late.frames[0]?.kind, 'exit', 'a viewer whose snapshot finished after release gets exit');
  assert.equal(h.child.written.some(value => value.includes('terminal.release')), true, 'the release command was sent');
  await tick(10);
  assert.equal(h.child.killed, true, 'the controller is closed after the release');
});

test('dispose during the snapshot read resolves the joining viewer with exit and no unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const { promise: pending, resolve: release } = deferred<string>();
    const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000 });
    await startViewer(h, 'BASE');
    await overflow(h);
    const late = client();
    const attaching = h.session.attach(late, GRID);
    await tick(2);
    h.session.dispose();
    release('SNAP-AFTER-DISPOSE');
    await attaching;
    assert.equal(late.frames[0]?.kind, 'exit', 'dispose rejects the pending attach with exit');
    await tick(20);
    assert.deepEqual(unhandled, [], 'the disposed snapshot read does not reject unhandled');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('client disconnect during the read: app-style late detach still releases the controller', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const { promise: pending, resolve: release } = deferred<string>();
    const h = harness({ readScreen: () => pending, snapshotTimeoutMs: 5000, releaseGraceMs: 50, releaseCloseMs: 5 });
    const existing = await startViewer(h, 'BASE');
    await overflow(h);
    h.session.detach(existing); // the joining viewer is the only remaining client

    const late = client();
    const attaching = h.session.attach(late, GRID);
    await tick(2);
    h.session.detach(late); // close before the client was registered: a no-op
    release('SNAP-DISCONNECT');
    await attaching;
    assert.equal(late.frames[0]?.kind, 'attached', 'the attach still completes');

    // app.ts compensates for the in-flight window: once the attach resolves and
    // the socket is already closed, it detaches again.
    h.session.detach(late);
    await tick(80);
    assert.equal(h.session.usable, false, 'the late detach releases the otherwise-idle controller');
    assert.equal(h.child.written.some(value => value.includes('terminal.release')), true, 'the release command was sent');
    await tick(10);
    assert.equal(h.child.killed, true, 'the controller closes after the release');
    assert.deepEqual(unhandled, [], 'no rejection escapes the disconnect race');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('render-level: shell cursor at the last line is preserved; mid-screen cursor remains a known limitation; absolute TUI matches', { timeout: 30_000 }, async () => {
  const formatter = new TerminalReplay(1024 * 1024);
  const snapshotText = (screen: TerminalScreen) => formatter.snapshotText(screen.render(OutputFormat.AnsiEscapes));

  // Shell/REPL: the controller's cursor is at the end of the last non-empty
  // line. Without the old forced CRLF, the joining viewer's cursor matches.
  const shell = await createEmulator();
  try {
    shell.write('$ echo hi\r\nhi\r\n$ ');
    const snapshot = snapshotText(shell);
    shell.write('ls\r\n');
    const expected = shell.render(OutputFormat.PlainText);
    assert.equal(expected, '$ echo hi\nhi\n$ ls', 'the controller appends to the prompt line');

    const viewer = await createEmulator();
    try {
      viewer.write(snapshot);
      viewer.write('ls\r\n');
      assert.equal(viewer.render(OutputFormat.PlainText), expected, 'the joining viewer matches the controller for the shell scenario');
    } finally {
      viewer.dispose();
    }
  } finally {
    shell.dispose();
  }

  // Known limitation: a cursor in the middle of the screen is not encoded in
  // the screen dump, so a relative live frame lands after the dump's last line.
  const mid = await createEmulator();
  try {
    mid.write('\x1b[1;1HHeader\x1b[5;1HBody\x1b[2;1Hprompt> ');
    const snapshot = snapshotText(mid);
    mid.write('X');
    const expected = mid.render(OutputFormat.PlainText);
    assert.equal(expected, 'Header\nprompt> X\n\n\nBody');

    const viewer = await createEmulator();
    try {
      viewer.write(snapshot);
      viewer.write('X');
      const actual = viewer.render(OutputFormat.PlainText);
      assert.equal(actual, 'Header\nprompt>\n\n\nBodyX', 'the relative frame lands at the end of the dump, not the real cursor');
      assert.notEqual(actual, expected, 'known limitation: mid-screen cursors are not restored');
    } finally {
      viewer.dispose();
    }
  } finally {
    mid.dispose();
  }

  // Absolute-cursor TUI output: every live frame repositions itself, so the
  // snapshot baseline is enough.
  const tui = await createEmulator();
  try {
    tui.write('\x1b[2J\x1b[1;1HHeader\x1b[5;1HBody');
    const snapshot = snapshotText(tui);
    tui.write('\x1b[8;1HFooter');
    const expected = tui.render(OutputFormat.PlainText);

    const viewer = await createEmulator();
    try {
      viewer.write(snapshot);
      viewer.write('\x1b[8;1HFooter');
      assert.equal(viewer.render(OutputFormat.PlainText), expected, 'absolute live output paints the same screen');
    } finally {
      viewer.dispose();
    }
  } finally {
    tui.dispose();
  }
});

test('TerminalPaneSessions: per-pane snapshot reads stay isolated across concurrent panes', { timeout: 30_000 }, async () => {
  const paneIds = Array.from({ length: 6 }, (_value, index) => `w1K:p${index}`);
  const childrenByPane = new Map<string, FakeChild>();
  const readsByPane = new Map<string, number>();
  const sessions = new TerminalPaneSessions({
    socketPath: '/tmp/herdr.sock',
    binary: 'herdr',
    firstFrameTimeoutMs: 1000,
    snapshotTimeoutMs: 5000,
    readScreen: async paneId => {
      readsByPane.set(paneId, (readsByPane.get(paneId) ?? 0) + 1);
      await tick(5);
      return `SNAP[${paneId}]`;
    },
    spawn: ((_command: string, args: string[], _spawnOptions: Record<string, unknown>) => {
      const child = new FakeChild();
      childrenByPane.set(args[3]!, child);
      return child as unknown as ChildProcessWithoutNullStreams;
    }) as never,
  });

  for (const paneId of paneIds) {
    const viewer = client();
    const attached = sessions.attach(paneId, viewer, GRID);
    childrenByPane.get(paneId)!.stdout.write(frame('BASE', true));
    await attached;
    childrenByPane.get(paneId)!.stdout.write(frame('Z'.repeat(5 * 1024 * 1024)));
    await tick(5);
  }

  const lateViewers = paneIds.flatMap(paneId => [client(), client()].map(viewer => ({ paneId, viewer })));
  const attachments = lateViewers.map(({ paneId, viewer }) => sessions.attach(paneId, viewer, GRID));
  await Promise.all(attachments);

  for (const paneId of paneIds) assert.equal(readsByPane.get(paneId), 1, `${paneId}: two attaches share one read`);
  for (const { paneId, viewer } of lateViewers) {
    assert.equal(viewer.frames[0]?.kind, 'attached', `${paneId}: attached first`);
    const replay = replayOf(viewer);
    assert.ok(replay.includes(`SNAP[${paneId}]`), `${paneId}: own snapshot`);
    for (const other of paneIds) {
      if (other !== paneId) assert.equal(replay.includes(`SNAP[${other}]`), false, `${paneId}: no cross-pane snapshot`);
    }
  }
  console.log(`[stress-metric] ${JSON.stringify({ scenario: 'multi-pane', panes: paneIds.length, controllers: childrenByPane.size, readsPerPane: [...readsByPane.values()] })}`);

  sessions.closeAll();
  assert.equal([...childrenByPane.values()].every(child => child.killed), true, 'closeAll reclaims every pane controller');
  const before = lateViewers.map(({ viewer }) => viewer.frames.length);
  for (const child of childrenByPane.values()) child.stdout.write(frame('AFTER-CLOSE'));
  await tick(20);
  assert.deepEqual(lateViewers.map(({ viewer }) => viewer.frames.length), before, 'no frames after closeAll');
});
