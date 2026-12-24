import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  decodeBinaryTerminalOutput,
  encodeBinaryTerminalOutput,
  parseTerminalClientFrame,
  TERMINAL_BINARY_OUTPUT_TAG,
  type TerminalServerFrame,
} from '../shared/terminal-pane.js';
import {
  decideTerminalGeometry,
  parseTerminalRecord,
  TerminalPaneSessions,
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

function binaryClient() {
  const frames: TerminalServerFrame[] = [];
  const binary: Uint8Array[] = [];
  return {
    frames,
    binary,
    send: (frame: TerminalServerFrame) => frames.push(frame),
    sendBinary: (frame: Uint8Array) => binary.push(frame),
  };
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

test('scroll frames and capabilities are validated against the shared protocol', () => {
  assert.deepEqual(parseTerminalClientFrame({ kind: 'scroll', id: 1, lines: -3, column: 1, row: 2 }),
    { kind: 'scroll', id: 1, lines: -3, column: 1, row: 2 }, 'a complete scroll frame round-trips');
  assert.deepEqual(parseTerminalClientFrame({ kind: 'scroll', id: 2, lines: 0 }), { kind: 'scroll', id: 2, lines: 0 },
    'zero lines is a valid read-only request');
  for (const badge of [{ id: 0 }, { id: 1.5 }, { id: '1' }]) {
    assert.equal(parseTerminalClientFrame({ kind: 'scroll', lines: 1, ...badge }), undefined,
      `scroll id ${JSON.stringify(badge)} must be a positive safe integer`);
  }
  for (const lines of [2001, -2001, 1.5, Number.NaN, '1', undefined]) {
    assert.equal(parseTerminalClientFrame({ kind: 'scroll', id: 1, lines }), undefined,
      `scroll lines ${String(lines)} must be an integer within the bound`);
  }
  for (const extra of [{ column: 0 }, { column: 100001 }, { row: 1.5 }, { row: '2' }]) {
    assert.equal(parseTerminalClientFrame({ kind: 'scroll', id: 1, lines: 1, ...extra }), undefined,
      `scroll coordinate ${JSON.stringify(extra)} must be a 1-based integer cell`);
  }
  assert.deepEqual(parseTerminalClientFrame({ kind: 'scroll_sync' }), { kind: 'scroll_sync' }, 'sync without an id is valid');
  assert.deepEqual(parseTerminalClientFrame({ kind: 'scroll_sync', id: 4 }), { kind: 'scroll_sync', id: 4 }, 'sync keeps its request id');
  assert.equal(parseTerminalClientFrame({ kind: 'scroll_sync', id: 0 }), undefined, 'a sync id must be positive');
  assert.deepEqual(parseTerminalClientFrame({
    kind: 'attach', sessionId: 'p', viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true, binaryOutput: false },
  }), { kind: 'attach', sessionId: 'p', viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } },
  'only declared boolean capabilities survive');
  const undeclared = parseTerminalClientFrame({
    kind: 'attach', sessionId: 'p', viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: 'yes' },
  });
  assert.ok(undeclared?.kind === 'attach', 'an attach with a non-boolean capability is still a valid attach');
  assert.equal('capabilities' in undeclared, false, 'a non-boolean capability is dropped instead of trusted');
});

test('binary output frames keep their tag and exact bytes', () => {
  const payload = new TextEncoder().encode('你好\x1b[2J');
  const frame = encodeBinaryTerminalOutput(payload);
  assert.equal(frame.byteLength, payload.byteLength + 1, 'the frame is the tag plus the raw chunk');
  assert.equal(frame[0], TERMINAL_BINARY_OUTPUT_TAG, 'the first byte identifies terminal output');
  assert.deepEqual(decodeBinaryTerminalOutput(frame), payload, 'decoding returns the original UTF-8 bytes');
  assert.equal(decodeBinaryTerminalOutput(new Uint8Array([0x02, 0x41])), undefined, 'an unknown tag is not terminal output');
  assert.equal(decodeBinaryTerminalOutput(new Uint8Array(0)), undefined, 'an empty frame carries no output');
});

test('negotiated binary clients receive raw chunks while JSON clients keep strings', async () => {
  const { child, session } = harness();
  const raw = Buffer.from('A中\x1b[31m', 'utf8');
  const bin = binaryClient();
  const json = client();
  const first = session.attach(bin, { cols: 80, rows: 24 }, { binaryOutput: true, wsScroll: true });
  child.stdout.write(frame('screen', true));
  await first;
  const second = session.attach(json, { cols: 80, rows: 24 });
  await second;
  try {
    assert.deepEqual(bin.frames[0], {
      kind: 'attached', sessionId: 'w1K:p1', geometry: { cols: 80, rows: 24 }, replay: 'screen', capabilities: { wsScroll: true, binaryOutput: true },
    }, 'the attached frame promises exactly the negotiated channels');
    assert.equal('capabilities' in json.frames[0]!, false, 'a client that declared nothing keeps the old attached frame');
    child.stdout.write(JSON.stringify({ type: 'terminal.frame', encoding: 'ansi', bytes: raw.toString('base64') }) + '\n');
    await tick();
    assert.equal(bin.binary.length, 1, 'one controller frame becomes one binary frame');
    assert.deepEqual(Buffer.from(decodeBinaryTerminalOutput(bin.binary[0]!)!), raw, 'the binary frame carries the exact UTF-8 chunk after the tag');
    assert.equal(bin.frames.filter(item => item.kind === 'output').length, 0, 'a binary client must not also receive JSON output');
    const outputs = json.frames.flatMap(item => item.kind === 'output' ? [item.data] : []);
    assert.deepEqual(outputs, [raw.toString('utf8')], 'the JSON client keeps the decoded text');
  } finally { session.dispose(); }
});

test('a binary capability without a binary sink is not advertised and falls back to JSON', async () => {
  const { child, session } = harness();
  const plain = client();
  const attached = session.attach(plain, { cols: 80, rows: 24 }, { binaryOutput: true });
  child.stdout.write(frame('screen', true));
  await attached;
  try {
    const attachedFrame = plain.frames[0];
    assert.ok(attachedFrame?.kind === 'attached', 'attach must answer with an attached frame');
    assert.equal('capabilities' in attachedFrame, false,
      'a channel the server cannot use must not be promised to the client');
    child.stdout.write(frame('chunk'));
    await tick();
    assert.deepEqual(plain.frames.at(-1), { kind: 'output', data: 'chunk' }, 'without a sink the client still sees output');
  } finally { session.dispose(); }
});

test('a declared wsScroll stays advertised without a binary sink', async () => {
  const { child, session } = harness();
  const plain = client();
  const attached = session.attach(plain, { cols: 80, rows: 24 }, { wsScroll: true, binaryOutput: true });
  child.stdout.write(frame('screen', true));
  await attached;
  try {
    const attachedFrame = plain.frames[0];
    assert.ok(attachedFrame?.kind === 'attached', 'attach must answer with an attached frame');
    assert.deepEqual(attachedFrame.capabilities, { wsScroll: true },
      'only the usable channel is promised back to the client');
  } finally { session.dispose(); }
});

test('combined DEC private mode lists trigger even when split across frames', async () => {
  const transitions: string[] = [];
  const { child, session } = harness({ onModeTransition: paneId => transitions.push(paneId) });
  const one = client();
  const attached = session.attach(one, { cols: 80, rows: 24 });
  child.stdout.write(frame('ready', true));
  await attached;
  try {
    child.stdout.write(frame('\x1b[?25;1049h'));
    await tick();
    assert.equal(transitions.length, 1, 'alt-screen inside a combined mode list is detected');
    child.stdout.write(frame('\x1b[?1000;1002;1006h'));
    await tick();
    assert.equal(transitions.length, 2, 'a mouse-mode bundle is one transition');
    child.stdout.write(frame('\x1b[?1000;1002;100'));
    child.stdout.write(frame('6h'));
    await tick();
    assert.equal(transitions.length, 3, 'a long combined sequence split across frames still joins');
    child.stdout.write(frame('\x1b[?2;25h'));
    await tick();
    assert.equal(transitions.length, 3, 'an unrelated private-mode bundle is not a scroll mode switch');
    child.stdout.write(frame('\x1b[?25;10'));
    child.stdout.write(frame('49l\x1b[?2004h'));
    await tick();
    assert.equal(transitions.length, 4, 'leaving alt-screen inside a split list fires once');
  } finally { session.dispose(); }
});

test('split VT screen and mouse switches trigger one mode transition each', async () => {
  const transitions: string[] = [];
  const { child, session } = harness({ onModeTransition: paneId => transitions.push(paneId) });
  const one = client();
  const attached = session.attach(one, { cols: 80, rows: 24 });
  child.stdout.write(frame('ready', true));
  await attached;
  try {
    child.stdout.write(frame('\x1b[?10'));
    child.stdout.write(frame('49h'));
    await tick();
    assert.deepEqual(transitions, ['w1K:p1'], 'an alt-screen switch split across controller frames still fires');
    child.stdout.write(frame('\x1b[?1049l\x1b[?1000h'));
    await tick();
    assert.deepEqual(transitions, ['w1K:p1', 'w1K:p1'], 'leaving alt-screen and enabling mouse report one switch each');
    child.stdout.write(frame('\x1b[?1006l'));
    await tick();
    assert.equal(transitions.length, 3, 'mouse encoding switches are mode transitions too');
    child.stdout.write(frame('\x1bc'));
    await tick();
    assert.equal(transitions.length, 4, 'a full terminal reset invalidates the mode');
    child.stdout.write(frame('plain output'));
    await tick();
    assert.equal(transitions.length, 4, 'a sequence wholly inside the previous tail is not reported twice');
    assert.deepEqual(one.frames.flatMap(item => item.kind === 'output' ? [item.data] : []),
      ['\x1b[?10', '49h', '\x1b[?1049l\x1b[?1000h', '\x1b[?1006l', '\x1bc', 'plain output'], 'detection never alters the output stream');
  } finally { session.dispose(); }
});

test('pane sessions forward mode switches and close notifications per pane', async () => {
  const transitions: string[] = [];
  const closed: string[] = [];
  const children: FakeChild[] = [];
  const sessions = new TerminalPaneSessions({
    socketPath: '/tmp/herdr.sock',
    firstFrameTimeoutMs: 500,
    releaseGraceMs: 20,
    spawn: ((_command: string, _args: string[], _options: Record<string, unknown>) => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    }) as never,
    onModeTransition: paneId => transitions.push(paneId),
    onSessionClosed: paneId => closed.push(paneId),
  });
  const viewer = client();
  const attached = sessions.attach('w1K:p1', viewer, { cols: 80, rows: 24 }, { wsScroll: true });
  children[0]!.stdout.write(frame('ready', true));
  await attached;
  children[0]!.stdout.write(frame('\x1b[?1049h'));
  await tick();
  assert.deepEqual(transitions, ['w1K:p1'], 'the shared controller reports the pane that switched modes');
  const attachedFrame = viewer.frames[0];
  assert.ok(attachedFrame?.kind === 'attached', 'the pane manager must answer with an attached frame');
  assert.deepEqual(attachedFrame.capabilities, { wsScroll: true }, 'capabilities travel through the pane manager');
  sessions.close('w1K:p1');
  assert.deepEqual(closed, ['w1K:p1'], 'closing a pane drops its scroll mode cache');
  sessions.closeAll();
  assert.deepEqual(closed, ['w1K:p1'], 'a pane already closed is not announced twice');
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

test('a Windows controller receives the bare HERDR_SOCKET_PATH Herdr expects', () => {
  const { commands } = harness({
    socketPath: String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
    platform: 'win32',
  });
  assert.equal(
    (commands[0].options.env as Record<string, unknown>).HERDR_SOCKET_PATH,
    String.raw`C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
    'Herdr adds the named-pipe prefix itself; a prefixed env value would be prefixed twice',
  );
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
