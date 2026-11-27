import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { parseTerminalClientFrame, type TerminalServerFrame } from '../shared/terminal-pane.js';
import {
  decideTerminalGeometry,
  parseTerminalRecord,
  TerminalSession,
  terminalInputCommand,
  terminalResizeCommand,
} from './terminal-sessions.js';

const b64 = (text: string) => Buffer.from(text, 'latin1').toString('base64');
const frame = (text: string, full = false) => JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', full, bytes: b64(text) }) + '\n';

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly written: string[] = [];
  writeError?: Error;
  readonly stdin = {
    write: (chunk: string, callback?: (error?: Error) => void) => {
      this.written.push(String(chunk));
      queueMicrotask(() => callback?.(this.writeError));
      return true;
    },
    end: () => undefined,
  };
  killed = false;
  kill(): void { this.killed = true; }
}

interface Harness {
  /** The newest controller; a takeover retry replaces the previous one. */
  readonly child: FakeChild;
  readonly children: FakeChild[];
  session: TerminalSession;
  commands: { command: string; args: string[]; options: Record<string, unknown> }[];
  exited: Promise<void>;
}

function harness(overrides: Partial<ConstructorParameters<typeof TerminalSession>[0]> = {}): Harness {
  const children: FakeChild[] = [];
  const commands: Harness['commands'] = [];
  let resolveExit!: () => void;
  const exited = new Promise<void>(resolve => { resolveExit = resolve; });
  const session = new TerminalSession({
    paneId: 'w1K:p1',
    socketPath: '/tmp/herdr.sock',
    initialGrid: { cols: 80, rows: 24 },
    firstFrameTimeoutMs: 500,
    releaseGraceMs: 20,
    releaseCloseMs: 20,
    spawn: ((command: string, args: string[], options: Record<string, unknown>) => {
      commands.push({ command, args, options });
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    }) as never,
    ...overrides,
  });
  session.onExit = resolveExit;
  return {
    get child() { return children[children.length - 1]!; },
    children, session, commands, exited,
  };
}

function client() {
  const frames: TerminalServerFrame[] = [];
  return { frames, send: (frame: TerminalServerFrame) => frames.push(frame) };
}

const tick = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

test('terminal records carry the controller bytes and ignore junk', () => {
  const raw = Buffer.from('\x1b[2J你好', 'utf8');
  const record = parseTerminalRecord(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', full: true, bytes: raw.toString('base64') }));
  assert.equal(record?.type, 'frame');
  assert.deepEqual((record as { chunk: Buffer }).chunk, raw);
  assert.equal((record as { bytes: number }).bytes, raw.length);
  assert.equal((record as { full: boolean }).full, true);
  assert.deepEqual(parseTerminalRecord(JSON.stringify({ type: 'terminal.closed' })), { type: 'closed', reason: '' });
  assert.deepEqual(parseTerminalRecord(JSON.stringify({ type: 'terminal.closed', reason: 'detached' })), { type: 'closed', reason: 'detached' });
  assert.equal(parseTerminalRecord(''), undefined);
  assert.equal(parseTerminalRecord('not json'), undefined);
  assert.equal(parseTerminalRecord(JSON.stringify({ type: 'terminal.frame', bytes: 'not base64!' })), undefined);
  assert.equal(parseTerminalRecord(JSON.stringify({ type: 'terminal.frame', bytes: 'abc' })), undefined, 'a partial base64 group is rejected');
  assert.equal(parseTerminalRecord(JSON.stringify({ type: 'terminal.frame' })), undefined);
  assert.equal(parseTerminalRecord(JSON.stringify({ type: 'something.else', bytes: b64('x') })), undefined);
});

test('browser frames are validated and their grid is clamped', () => {
  assert.deepEqual(parseTerminalClientFrame({ kind: 'attach', sessionId: 'w1K:p1', viewport: { cols: 1, rows: 1 } }), {
    kind: 'attach', sessionId: 'w1K:p1', viewport: { cols: 20, rows: 5 },
  });
  assert.deepEqual(parseTerminalClientFrame({ kind: 'viewport', viewport: { cols: 120, rows: 40 } }), { kind: 'viewport', viewport: { cols: 120, rows: 40 } });
  assert.deepEqual(parseTerminalClientFrame({ kind: 'input', data: 'ls' }), { kind: 'input', data: 'ls' });
  assert.deepEqual(parseTerminalClientFrame({ kind: 'kill' }), { kind: 'kill' });
  assert.equal(parseTerminalClientFrame({ kind: 'attach', sessionId: 'p', viewport: { cols: 'x', rows: 1 } }), undefined);
  assert.equal(parseTerminalClientFrame({ kind: 'attach', viewport: { cols: 80, rows: 24 } }), undefined);
  assert.equal(parseTerminalClientFrame({ kind: 'input', data: 'x'.repeat(256 * 1024 + 1) }), undefined);
  assert.equal(parseTerminalClientFrame({ kind: 'write', data: 'x' }), undefined);
  assert.equal(parseTerminalClientFrame(null), undefined);
});

test('logical scrolling preserves every merged wheel step and translates cell coordinates', async () => {
  const { child, session } = harness();
  const viewer = client();
  const attached = session.attach(viewer, { cols: 80, rows: 24 });
  child.stdout.write(frame('screen', true));
  await attached;
  try {
    assert.equal(typeof session.scroll, 'function', 'the shared controller must expose logical scrolling');
    await session.scroll({ lines: -3, column: 11, row: 6 });
    const commands = child.written.flatMap(text => text.trim().split('\n').map(line => JSON.parse(line)));
    assert.deepEqual(commands, Array.from({ length: 3 }, () => ({ type: 'terminal.scroll', source: 'wheel', direction: 'up', lines: 1, column: 10, row: 5 })),
      'Herdr 0.9.3 emits one application wheel per command, so merged steps must not collapse');
    await session.scroll({ lines: 1, column: 100000, row: 100000 });
    assert.deepEqual(JSON.parse(child.written.at(-1)!.trim()), { type: 'terminal.scroll', source: 'wheel', direction: 'down', lines: 1, column: 79, row: 23 },
      'coordinates must stay within the current zero-based terminal grid');
    const count = child.written.length;
    await session.scroll({ lines: 0 });
    assert.equal(child.written.length, count, 'zero movement must not send any command');
  } finally { session.dispose(); }
});

test('logical scroll refuses disconnected viewers and reports write failure without replay', async () => {
  const { child, session } = harness();
  const viewer = client();
  const attached = session.attach(viewer, { cols: 80, rows: 24 });
  child.stdout.write(frame('screen', true));
  await attached;
  try {
    assert.equal(typeof session.scroll, 'function', 'logical scrolling must use the existing controller');
    child.writeError = new Error('pipe closed');
    await assert.rejects(session.scroll({ lines: -2 }), /pipe closed/, 'stdin failure must reach the HTTP caller');
    assert.equal(child.written.length, 1, 'an uncertain write must not be retried');
    session.detach(viewer);
    await assert.rejects(session.scroll({ lines: 1 }), /连接|关闭/, 'no viewers means there is no active scrolling target');
    assert.equal(child.written.length, 1, 'detached views must not send scrolling');
  } finally { session.dispose(); }
});

test('input and resize commands keep bytes exact', () => {
  const input = JSON.parse(terminalInputCommand('ls\r\u0003')) as { type: string; bytes: string };
  assert.equal(input.type, 'terminal.input');
  assert.equal(Buffer.from(input.bytes, 'base64').toString('latin1'), 'ls\r\u0003');
  assert.equal(JSON.parse(terminalResizeCommand({ cols: 120, rows: 40 })).type, 'terminal.resize');
});

test('typed text reaches the controller as UTF-8, not latin1', () => {
  // ghostty-vt-js sends IME text as Unicode strings; latin1 would keep only
  // each character's low byte and Chinese would arrive as punctuation.
  const input = JSON.parse(terminalInputCommand("echo '中文测试 🐰'")) as { bytes: string };
  assert.equal(Buffer.from(input.bytes, 'base64').toString('utf8'), "echo '中文测试 🐰'", 'text round-trips through UTF-8');
  assert.equal(Buffer.from(input.bytes, 'base64').toString('latin1').includes('中'), false, 'no codepoint is truncated');
});

test('the shared grid is the only viewer\'s, or the smallest of several', () => {
  assert.deepEqual(decideTerminalGeometry([], { cols: 80, rows: 24 }), { cols: 80, rows: 24 });
  assert.deepEqual(decideTerminalGeometry([{ cols: 120, rows: 40 }], { cols: 80, rows: 24 }), { cols: 120, rows: 40 });
  assert.deepEqual(decideTerminalGeometry([{ cols: 120, rows: 40 }, { cols: 90, rows: 30 }], { cols: 80, rows: 24 }), { cols: 90, rows: 30 });
  assert.deepEqual(decideTerminalGeometry([{ cols: 1, rows: 1 }], { cols: 80, rows: 24 }), { cols: 20, rows: 5 }, 'a bad measurement is clamped');
});

test('a full frame is the replay, later frames stream, and input/resize reach the controller', async () => {
  const { child, session, commands } = harness();
  assert.deepEqual(commands[0].args, ['terminal', 'session', 'control', 'w1K:p1', '--cols', '80', '--rows', '24']);
  assert.equal(commands[0].command, 'herdr');
  assert.equal((commands[0].options.env as Record<string, unknown>).HERDR_SOCKET_PATH, '/tmp/herdr.sock');
  const one = client();
  const attached = session.attach(one, { cols: 100, rows: 30 });
  child.stdout.write(frame('\x1b[2Jhello', true));
  await attached;
  assert.deepEqual(one.frames[0], { kind: 'attached', sessionId: 'w1K:p1', geometry: { cols: 100, rows: 30 }, replay: '\x1b[2Jhello' });
  assert.ok(commands[0].args.includes('--cols'), 'the controller must negotiate its initial grid');

  child.stdout.write(frame('\r\nworld'));
  await tick();
  assert.deepEqual(one.frames.at(-1), { kind: 'output', data: '\r\nworld' });

  session.handle(one, { kind: 'input', data: 'ls\r' });
  const input = JSON.parse(child.written.at(-1)!) as { type: string; bytes: string };
  assert.equal(input.type, 'terminal.input');
  assert.equal(Buffer.from(input.bytes, 'base64').toString('latin1'), 'ls\r');

  session.handle(one, { kind: 'viewport', viewport: { cols: 120, rows: 40 } });
  const resize = JSON.parse(child.written.at(-1)!) as { type: string; cols: number; rows: number };
  assert.deepEqual(resize, { type: 'terminal.resize', cols: 120, rows: 40 });
  assert.deepEqual(one.frames.at(-1), { kind: 'geometry', geometry: { cols: 120, rows: 40 } });
});

test('UTF-8 split across controller frames survives the replay and live output', async () => {
  const { child, session } = harness();
  const one = client();
  const attached = session.attach(one, { cols: 80, rows: 24 });
  const bytes = Buffer.from('你好', 'utf8');
  child.stdout.write(frame('A', true));
  await attached;
  child.stdout.write(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: bytes.subarray(0, 2).toString('base64') }) + '\n');
  child.stdout.write(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: bytes.subarray(2).toString('base64') }) + '\n');
  await tick();
  assert.deepEqual(one.frames.filter(item => item.kind === 'output').map(item => (item as { data: string }).data), ['', '你好']);

  const two = client();
  await session.attach(two, { cols: 80, rows: 24 });
  const replay = (two.frames[0] as { replay: string }).replay;
  assert.match(replay, /你好$/);
});

test('a later viewer gets the newest full screen, not a partial history', async () => {
  const { child, session } = harness();
  const one = client();
  const first = session.attach(one, { cols: 80, rows: 24 });
  child.stdout.write(frame('A', true));
  await first;
  child.stdout.write(frame('B'));
  await tick();
  child.stdout.write(frame('C', true));
  await tick();

  const two = client();
  await session.attach(two, { cols: 80, rows: 24 });
  assert.deepEqual(two.frames[0], { kind: 'attached', sessionId: 'w1K:p1', geometry: { cols: 80, rows: 24 }, replay: 'C' });
  assert.deepEqual(one.frames.filter(item => item.kind === 'output').map(item => (item as { data: string }).data), ['B', 'C'], 'the first frame is the attach replay, not an output frame');
});

test('a second viewer shrinks the shared grid and a release follows the last one out', async () => {
  const { child, session, exited } = harness();
  const one = client();
  const first = session.attach(one, { cols: 120, rows: 40 });
  child.stdout.write(frame('A', true));
  await first;

  const two = client();
  const second = session.attach(two, { cols: 90, rows: 30 });
  await second;
  assert.deepEqual(two.frames[0], { kind: 'attached', sessionId: 'w1K:p1', geometry: { cols: 90, rows: 30 }, replay: 'A' });
  assert.deepEqual(one.frames.at(-1), { kind: 'geometry', geometry: { cols: 90, rows: 30 } });

  session.detach(two);
  assert.deepEqual(one.frames.at(-1), { kind: 'geometry', geometry: { cols: 120, rows: 40 } }, 'the surviving viewer gets its grid back');
  session.detach(one);
  await tick(40);
  assert.equal(child.written.some(value => JSON.parse(value).type === 'terminal.release'), true);
  child.emit('exit', 0);
  await exited;
});

test('a pane another client already controls is retried with takeover', async () => {
  const h = harness();
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  // Herdr's exact refusal: the pid is incidental, the sentence is what we match.
  h.child.stdout.write(JSON.stringify({ type: 'terminal.closed', reason: 'terminal attach failed: terminal term_1 already has an attached client; retry with --takeover' }) + '\n');
  await tick();
  assert.equal(h.children.length, 2, 'the refused controller is replaced once');
  assert.equal(h.children[0]!.killed, true, 'the replaced controller is stopped');
  assert.deepEqual(h.commands[1]!.args.at(-1), '--takeover', 'the retry asks for exclusive control');
  h.child.stdout.write(frame('taken over', true));
  await attached;
  assert.deepEqual(one.frames[0], { kind: 'attached', sessionId: 'w1K:p1', geometry: { cols: 80, rows: 24 }, replay: 'taken over' }, 'the retry connects the viewer');
});

test('a second refusal after takeover explains the occupied terminal', async () => {
  const h = harness();
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  const reason = JSON.stringify({ type: 'terminal.closed', reason: 'terminal attach failed: already has an attached client; retry with --takeover' }) + '\n';
  h.child.stdout.write(reason);
  await tick();
  h.child.stdout.write(reason);
  await attached;
  assert.deepEqual(one.frames, [{ kind: 'error', message: '终端正被其他窗口占用，请关闭占用它的窗口后重试。' }]);
});

test('a stream detached after the first frame is an exit, not a takeover retry', async () => {
  const h = harness();
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  h.child.stdout.write(frame('hello', true));
  await attached;
  h.child.stdout.write(JSON.stringify({ type: 'terminal.closed', reason: 'detached' }) + '\n');
  await tick();
  assert.equal(h.children.length, 1, 'a live stream is never respawned behind the viewer');
  assert.deepEqual(one.frames.at(-1), { kind: 'exit', code: null });
});

test('a detached stream that never produced a frame is retried, then explained', async () => {
  const h = harness();
  const one = client();
  const attached = h.session.attach(one, { cols: 80, rows: 24 });
  const detached = JSON.stringify({ type: 'terminal.closed', reason: 'detached' }) + '\n';
  h.child.stdout.write(detached);
  await tick();
  assert.deepEqual(h.commands[1]!.args.at(-1), '--takeover', 'detachment before the first frame is contention');
  h.child.stdout.write(detached);
  await attached;
  assert.deepEqual(one.frames, [{ kind: 'error', message: '终端被其他窗口接管了，请重新打开终端分屏。' }]);
});

test('a controller that exits before its first frame explains itself', async () => {
  const { child, session } = harness({ firstFrameTimeoutMs: 200 });
  const one = client();
  const attached = session.attach(one, { cols: 80, rows: 24 });
  child.stderr.write('terminal attach failed: already has an attached client\n');
  await tick();
  child.emit('exit', 1);
  await attached;
  assert.deepEqual(one.frames, [{ kind: 'error', message: 'terminal attach failed: already has an attached client' }]);
});

test('a silent controller times out instead of hanging the pane forever', async () => {
  const { session } = harness({ firstFrameTimeoutMs: 30 });
  const one = client();
  await session.attach(one, { cols: 80, rows: 24 });
  assert.equal(one.frames.length, 1);
  assert.equal(one.frames[0].kind, 'error');
  assert.match((one.frames[0] as { message: string }).message, /超时/);
});
