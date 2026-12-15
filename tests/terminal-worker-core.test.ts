import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CursorVisualStyle,
  RenderStateDirty,
  type RenderCell,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import {
  TerminalWorkerCore,
  decideSynchronizedOutputFrameHold,
  expandSelectionUnit,
  findLinkAt,
  type TerminalHandle,
  type TerminalRendererHandle,
  type WorkerCoreDependencies,
  type WorkerSocketLike,
} from '../src/terminal-worker/worker-core.js';
import type {
  CellMetrics,
  TerminalTheme,
  WorkerInitPayload,
  WorkerToMainMessage,
} from '../src/terminal-worker/protocol.js';
import { RenderFrame } from '../src/terminal-worker/frame.js';
import {
  GlyphCache,
  createContextLossController,
  deviceCellRect,
  emitProceduralDeviceRects,
  emitProceduralShape,
  ensureMinimumContrast,
  fontString,
  gridOrigin,
  isCjkCodepoint,
  mayHaveColorGlyph,
  packRgba,
  pushUnderline,
  type RasterCanvas,
} from '../src/terminal-worker/webgl2-renderer.js';
import {
  CjkFontLoader,
  isBaseFont,
  parseUnicodeRange,
  registerFonts,
  type FontFaceLike,
  type FontFaceSetLike,
} from '../src/terminal-worker/fonts.js';
import { MessageGate } from '../src/terminal-worker/init-gate.js';

type Cb = () => void;

function theme(): TerminalTheme {
  const color = '#000000';
  return {
    background: '#fafaf7', foreground: '#1f2328', cursor: '#0969da', cursorAccent: '#fafaf7',
    selectionBackground: '#d9e6f7', selectionForeground: '#1f2328',
    black: color, red: color, green: color, yellow: color, blue: color, magenta: color, cyan: color, white: color,
    brightBlack: color, brightRed: color, brightGreen: color, brightYellow: color,
    brightBlue: color, brightMagenta: color, brightCyan: color, brightWhite: color,
  };
}

function payload(overrides: Partial<WorkerInitPayload> = {}): WorkerInitPayload {
  return {
    sessionId: 'session-1',
    wsUrl: 'ws://example/terminal',
    wasmUrl: '/ghostty-vt.wasm',
    dpr: 2,
    fontSize: 14,
    lineHeight: 1.3,
    padding: 4,
    fontFamily: 'mono',
    cjkCalibration: true,
    theme: theme(),
    fonts: [],
    initialViewport: { cols: 8, rows: 3 },
    cellMetrics: { width: 8, height: 16, baseline: 12 },
    surfaceSize: { width: 160, height: 96 },
    cursorBlink: false,
    reconnectDelayMs: 1500,
    ...overrides,
  };
}

class FakeSocket implements WorkerSocketLike {
  binaryType = 'blob';
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string | ArrayBuffer): void {
    this.sent.push(typeof data === 'string' ? data : '[binary]');
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map(text => JSON.parse(text) as Record<string, unknown>);
  }
}

class FakeState {
  cols = 8;
  rows = 3;
  dirty = RenderStateDirty.NONE;
  dirtyRows: boolean[] = [];
  cursor = { hasValue: true, x: 0, y: 0, visible: true, blinking: false, visualStyle: CursorVisualStyle.BLOCK };
  colors = {
    background: { r: 250, g: 250, b: 247 },
    foreground: { r: 31, g: 35, b: 40 },
    cursor: { r: 9, g: 105, b: 218 },
    cursorHasValue: true,
    palette: [],
  };

  constructor(private readonly terminal: FakeTerminal) {}

  getRow(y: number): RenderCell[] | null {
    return this.terminal.rowsData[y] ?? null;
  }

  isRowDirty(y: number): boolean {
    return this.dirtyRows[y] ?? false;
  }
}

class FakeTerminal implements TerminalHandle {
  cols: number;
  rows: number;
  rowsData: (RenderCell[] | null)[];
  wrapped = new Set<number>();
  writes: Array<string | Uint8Array> = [];
  hyperlinks = new Map<string, string>();
  modes = new Map<string, boolean>();
  title = '';
  disposed = false;
  state: FakeState;
  private dirty = RenderStateDirty.NONE;

  constructor(cols = 8, rows = 3) {
    this.cols = cols;
    this.rows = rows;
    this.rowsData = new Array(rows).fill(null);
    this.state = new FakeState(this);
  }

  get renderState(): FakeState {
    this.state.cols = this.cols;
    this.state.rows = this.rows;
    return this.state;
  }

  setModeValue(value: number, ansi: boolean, enabled: boolean): void {
    this.modes.set(`${value}:${ansi ? 1 : 0}`, enabled);
  }

  getMode(mode: number, isAnsi?: boolean): boolean {
    const value = mode & 0x7fff;
    const ansi = isAnsi ?? (mode & 0x8000) !== 0;
    return this.modes.get(`${value}:${ansi ? 1 : 0}`) ?? false;
  }

  setText(row: number, text: string): void {
    const cells = Array.from(text).map(char => {
      const codepoint = char.codePointAt(0) ?? 32;
      return {
        codepoint,
        fg: null,
        bg: null,
        flags: 0,
        width: 1,
        hyperlinkId: 0,
        graphemeLen: 0,
      } as RenderCell;
    });
    this.rowsData[row] = cells;
  }

  put(row: number, col: number, char: string, width = 1): void {
    const cells = this.rowsData[row] ?? new Array(this.cols).fill(null).map(() => ({
      codepoint: 0, fg: null, bg: null, flags: 0, width: 1, hyperlinkId: 0, graphemeLen: 0,
    } as RenderCell));
    cells[col] = {
      codepoint: char.codePointAt(0) ?? 0,
      fg: null,
      bg: null,
      flags: 0,
      width,
      hyperlinkId: 0,
      graphemeLen: 0,
    } as RenderCell;
    if (width === 2) {
      cells[col + 1] = {
        codepoint: 0, fg: null, bg: null, flags: 0, width: 0, hyperlinkId: 0, graphemeLen: 0,
      } as RenderCell;
    }
    this.rowsData[row] = cells;
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.rowsData = new Array(rows).fill(null);
  }

  write(data: string | Uint8Array): void {
    this.writes.push(data);
    this.dirty = RenderStateDirty.FULL;
    this.state.dirtyRows = new Array(this.rows).fill(true);
  }

  updateFrame(frame: RenderFrame): RenderStateDirty {
    const dirty = this.dirty;
    const state = this.state;
    const resized = frame.ensureSize(this.cols, this.rows);
    const fullRedraw = resized || dirty === RenderStateDirty.FULL;
    frame.beginWrite(fullRedraw, dirty !== RenderStateDirty.NONE);
    frame.defaultForeground = packRgba(state.colors.foreground.r, state.colors.foreground.g, state.colors.foreground.b);
    frame.defaultBackground = packRgba(state.colors.background.r, state.colors.background.g, state.colors.background.b);
    frame.cursorColor = packRgba(state.colors.cursor.r, state.colors.cursor.g, state.colors.cursor.b);
    const cursor = state.cursor;
    frame.cursor.hasValue = cursor.hasValue;
    frame.cursor.x = cursor.x;
    frame.cursor.y = cursor.y;
    frame.cursor.visible = cursor.hasValue && cursor.visible;
    frame.cursor.blinking = cursor.blinking;
    frame.cursor.visualStyle = cursor.visualStyle;
    frame.cursor.wideTail = false;
    for (let row = 0; row < this.rows; row++) {
      const rowDirty = fullRedraw || (state.dirtyRows[row] ?? false);
      frame.dirtyRows[row] = rowDirty ? 1 : 0;
      if (!rowDirty) continue;
      const cells = this.rowsData[row];
      const base = row * this.cols;
      for (let col = 0; col < this.cols; col++) {
        const cell = cells?.[col];
        const index = base + col;
        if (!cell) {
          frame.codepoints[index] = 0;
          frame.widths[index] = 0;
          frame.foregrounds[index] = frame.defaultForeground;
          frame.backgrounds[index] = frame.defaultBackground;
          frame.styles[index] = 0;
          frame.hyperlinks[index] = 0;
          frame.graphemeOffsets[index] = 0;
          frame.graphemeLengths[index] = 0;
          continue;
        }
        frame.codepoints[index] = cell.codepoint;
        frame.widths[index] = cell.width === 2 ? 2 : cell.width === 0 ? 0 : 1;
        frame.foregrounds[index] = cell.fg ? packRgba(cell.fg.r, cell.fg.g, cell.fg.b) : frame.defaultForeground;
        frame.backgrounds[index] = cell.bg ? packRgba(cell.bg.r, cell.bg.g, cell.bg.b) : frame.defaultBackground;
        frame.styles[index] = cell.flags & 0xffff;
        frame.hyperlinks[index] = cell.hyperlinkId !== 0 || this.hyperlinks.has(`${row},${col}`) ? 1 : 0;
        frame.graphemeOffsets[index] = 0;
        frame.graphemeLengths[index] = 0;
      }
    }
    frame.endWrite();
    return dirty;
  }

  beginFrame(): RenderStateDirty {
    this.state.dirty = this.dirty;
    return this.dirty;
  }

  endFrame(): void {
    this.dirty = RenderStateDirty.NONE;
    this.state.dirty = RenderStateDirty.NONE;
    this.state.dirtyRows = new Array(this.rows).fill(false);
  }

  getGraphemeString(row: number, col: number): string {
    const cell = this.rowsData[row]?.[col];
    return cell?.codepoint ? String.fromCodePoint(cell.codepoint) : '';
  }

  getHyperlinkUri(row: number, col: number): string | null {
    return this.hyperlinks.get(`${row},${col}`) ?? null;
  }

  getTitle(): string {
    return this.title;
  }

  isRowWrapped(row: number): boolean {
    return this.wrapped.has(row);
  }

  scrollViewportDelta(): void {}
  scrollViewportBottom(): void {}
  setForegroundColor(): void {}
  setBackgroundColor(): void {}
  setCursorColor(): void {}
  setPalette(): void {}
  setTitleReport(): void {}

  dispose(): void {
    this.disposed = true;
  }
}

class FakeRenderer implements TerminalRendererHandle {
  resizes: Array<{ surfaceSize: { width: number; height: number }; dpr: number; cellMetrics: CellMetrics }> = [];
  frames: Parameters<TerminalRendererHandle['render']>[0][] = [];
  disposed = false;

  resize(input: { surfaceSize: { width: number; height: number }; dpr: number; cellMetrics: CellMetrics }): void {
    this.resizes.push(input);
  }

  render(frame: Parameters<TerminalRendererHandle['render']>[0]): boolean {
    this.frames.push(frame);
    return true;
  }

  dispose(): void {
    this.disposed = true;
  }
}

function harness(overrides: Partial<WorkerInitPayload> = {}, opts: { socket?: boolean } = {}) {
  let now = 0;
  let rafId = 0;
  const rafQueue = new Map<number, Cb>();
  let timerId = 0;
  const timers = new Map<number, { at: number; callback: Cb }>();
  const terminal = new FakeTerminal(8, 3);
  const renderer = new FakeRenderer();
  const messages: WorkerToMainMessage[] = [];
  const sockets: FakeSocket[] = [];

  const deps: WorkerCoreDependencies = {
    createTerminal: () => terminal,
    createRenderer: () => renderer,
    ...(opts.socket === false ? {} : {
      createWebSocket: (url: string) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    }),
    requestAnimationFrame: (callback: (time: number) => void) => {
      rafId += 1;
      rafQueue.set(rafId, () => callback(now));
      return rafId;
    },
    cancelAnimationFrame: (handle: number) => { rafQueue.delete(handle); },
    setTimeout: (callback: () => void, ms: number) => {
      timerId += 1;
      timers.set(timerId, { at: now + ms, callback });
      return timerId;
    },
    clearTimeout: (handle: number) => { timers.delete(handle); },
    now: () => now,
    send: (message: WorkerToMainMessage) => { messages.push(message); },
  };
  const core = new TerminalWorkerCore(payload(overrides), deps);
  core.start();
  const socket = sockets[0];

  return {
    core,
    terminal,
    renderer,
    messages,
    sockets,
    socket,
    rafCount: () => rafQueue.size,
    runFrame() {
      const queued = Array.from(rafQueue.entries());
      for (const [id, callback] of queued) {
        rafQueue.delete(id);
        callback();
      }
    },
    advance(ms: number) {
      now += ms;
      let progressed = true;
      while (progressed) {
        progressed = false;
        const due = Array.from(timers.entries())
          .filter(([, timer]) => timer.at <= now)
          .sort((a, b) => a[1].at - b[1].at);
        for (const [id, timer] of due) {
          timers.delete(id);
          progressed = true;
          timer.callback();
        }
      }
    },
    get now() { return now; },
  };
}

const textOf = (data: string | Uint8Array): string => typeof data === 'string' ? data : new TextDecoder().decode(data);

test('binary 0x01 frames feed bytes directly and JSON output remains supported', () => {
  const h = harness();
  h.socket?.open();
  const raw = new TextEncoder().encode('hello');
  const framed = new Uint8Array(raw.length + 1);
  framed[0] = 0x01;
  framed.set(raw, 1);
  h.socket?.receive(framed.buffer);
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'world' }));
  assert.equal(h.terminal.writes.length, 2, 'both binary and JSON output reach the parser');
  assert.equal(textOf(h.terminal.writes[0]!), 'hello', 'the tag byte is stripped, not parsed as JSON');
  assert.equal(textOf(h.terminal.writes[1]!), 'world', 'legacy JSON output still works');
  h.core.dispose();
});

test('attach advertises binary output and WebSocket scrolling', () => {
  const h = harness();
  h.socket?.open();
  const attach = h.socket?.frames()[0];
  assert.equal(attach?.kind, 'attach', 'the first frame is attach');
  assert.equal(attach?.sessionId, 'session-1', 'the session id rides attach');
  assert.deepEqual(attach?.viewport, { cols: 8, rows: 3 }, 'the host proposal is sent with attach');
  assert.deepEqual(attach?.capabilities, { wsScroll: true, binaryOutput: true }, 'capabilities are negotiated');
  h.core.dispose();
});

test('DEC 2026 holds frames for 150ms and paints a full frame when released', () => {
  const h = harness();
  h.socket?.open();
  h.terminal.setModeValue(2026, false, true);
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'first' }));
  h.runFrame();
  assert.equal(h.renderer.frames.length, 0, 'synchronized output suppresses the first frame');
  h.advance(149);
  h.runFrame();
  assert.equal(h.renderer.frames.length, 0, 'the hold lasts until 150ms');
  h.advance(1);
  h.runFrame();
  assert.equal(h.renderer.frames.length, 1, 'the safety valve paints at 150ms');
  h.terminal.setModeValue(2026, false, false);
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'second' }));
  h.runFrame();
  assert.equal(h.renderer.frames.length, 2, 'the release paints immediately');
  assert.equal(h.renderer.frames[1]!.fullRedraw, true, 'release forces a complete dirty frame');
  h.core.dispose();
});

test('rAF is driven on demand, not as an idle loop', () => {
  const h = harness();
  h.socket?.open();
  assert.equal(h.rafCount(), 0, 'no frame callback exists while the terminal is idle');
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'x' }));
  assert.equal(h.rafCount(), 1, 'output schedules exactly one frame');
  h.runFrame();
  assert.equal(h.rafCount(), 0, 'the scheduler stops after painting');
  h.core.dispose();
});

test('scroll waits for attach, then uses the WebSocket when advertised', () => {
  const h = harness();
  h.socket?.open();
  h.core.handleMessage({ type: 'scroll', id: 7, lines: -2 });
  assert.equal(h.messages.some(message => message.type === 'scroll_error'), false, 'pre-attach scroll is queued, not rejected');
  h.socket?.receive(JSON.stringify({
    kind: 'attached',
    sessionId: 'session-1',
    geometry: { cols: 8, rows: 3 },
    replay: '',
    capabilities: { wsScroll: true },
  }));
  const attachedFrames = h.socket?.frames() ?? [];
  assert.equal(attachedFrames.some(frame => frame.kind === 'scroll' && frame.id === 7), true, 'the queued scroll flushes after attach');
  h.core.handleMessage({ type: 'scroll', id: 8, lines: -3, column: 4, row: 2 });
  h.core.handleMessage({ type: 'scroll_sync', id: 9 });
  const frames = h.socket?.frames() ?? [];
  const scroll = frames.find(frame => frame.kind === 'scroll' && frame.id === 8);
  assert.deepEqual(scroll, { kind: 'scroll', id: 8, lines: -3, column: 4, row: 2 }, 'scroll carries id and position');
  assert.equal(frames.some(frame => frame.kind === 'scroll_sync' && frame.id === 9), true, 'scroll_sync carries its id');
  h.socket?.receive(JSON.stringify({ kind: 'scroll_state', id: 8, state: { mode: 'history', offsetFromBottom: 3, maxOffsetFromBottom: 10, viewportRows: 3 } }));
  const state = h.messages.find(message => message.type === 'scroll_state');
  assert.equal(state?.type === 'scroll_state' ? state.id : undefined, 8, 'scroll state is forwarded with its id');
  h.core.dispose();
});

test('scroll after a disconnect fails fast with 503', () => {
  const h = harness();
  h.socket?.open();
  h.socket?.receive(JSON.stringify({
    kind: 'attached',
    sessionId: 'session-1',
    geometry: { cols: 8, rows: 3 },
    replay: '',
    capabilities: { wsScroll: true },
  }));
  h.core.handleMessage({ type: 'scroll', id: 20, lines: -1 });
  h.socket?.close();
  h.core.handleMessage({ type: 'scroll', id: 21, lines: -1 });
  const errors = h.messages.filter(message => message.type === 'scroll_error');
  assert.equal(errors.some(error => error.type === 'scroll_error' && error.id === 20 && error.statusCode === 503), true, 'an outstanding request is failed on close');
  assert.equal(errors.some(error => error.type === 'scroll_error' && error.id === 21 && error.statusCode === 503), true, 'a new request on a closed socket is failed immediately');
  h.core.dispose();
});

test('scroll queued while connecting is failed on close', () => {
  const h = harness();
  h.core.handleMessage({ type: 'scroll_sync', id: 30 });
  assert.equal(h.messages.some(message => message.type === 'scroll_error'), false, 'connecting requests wait for attach');
  h.socket?.close();
  const error = h.messages.find(message => message.type === 'scroll_error' && message.id === 30);
  assert.equal(error?.type === 'scroll_error' ? error.statusCode : undefined, 503, 'a queued request fails when the connection drops');
  h.core.dispose();
});

test('selection extraction handles wide characters and soft wraps', () => {
  const h = harness();
  h.socket?.open();
  h.terminal.setText(0, 'abcd');
  h.terminal.put(1, 0, '你', 2);
  h.terminal.put(1, 2, 'x');
  h.terminal.wrapped.add(0);
  h.core.handleMessage({
    type: 'selection_set',
    range: { anchor: { row: 0, column: 1 }, focus: { row: 1, column: 2 } },
  });
  h.runFrame();
  h.core.handleMessage({ type: 'selection_copy', requestId: 5 });
  const result = h.messages.find(message => message.type === 'selection_text');
  assert.equal(result?.type === 'selection_text' ? result.text : undefined, 'bcd你x', 'wide tails are skipped and the wrapped row joins without a newline');
  h.core.dispose();
});

test('word and line expansion use the clicked row text', () => {
  const frame = new RenderFrame();
  frame.ensureSize(7, 1);
  for (let column = 0; column < 7; column++) {
    frame.codepoints[column] = 'foo bar'.codePointAt(column)!;
    frame.widths[column] = 1;
  }
  const word = expandSelectionUnit({ anchor: { row: 0, column: 5 }, focus: { row: 0, column: 5 }, unit: 'word' }, frame, 7);
  assert.deepEqual(word.anchor, { row: 0, column: 4 }, 'double click starts at the word');
  assert.deepEqual(word.focus, { row: 0, column: 6 }, 'double click ends at the word');
  const line = expandSelectionUnit({ anchor: { row: 0, column: 5 }, focus: { row: 0, column: 5 }, unit: 'line' }, frame, 7);
  assert.deepEqual(line.anchor, { row: 0, column: 0 }, 'triple click selects the whole row');
  assert.deepEqual(line.focus, { row: 0, column: 6 }, 'triple click ends at the last character');
});

test('plain text links resolve when the cell is inside the URL', () => {
  assert.deepEqual(findLinkAt('see https://example.com/x, ok', 12), {
    url: 'https://example.com/x',
    start: 4,
    end: 24,
  }, 'trailing punctuation is not part of the link');
  assert.equal(findLinkAt('see https://example.com/x', 0), null, 'a cell outside the URL is not a link');
});

test('OSC 8 hyperlinks win over text detection', () => {
  const h = harness();
  h.socket?.open();
  h.terminal.setText(0, 'linked');
  h.terminal.hyperlinks.set('0,0', 'https://osc8.example');
  h.core.handleMessage({ type: 'link_query', requestId: 3, col: 0, row: 0 });
  const result = h.messages.find(message => message.type === 'link_result');
  assert.equal(result?.type === 'link_result' ? result.url : undefined, 'https://osc8.example', 'the OSC 8 URI is authoritative');
  h.core.dispose();
});

test('frame counts are batched instead of one message per paint', () => {
  const h = harness();
  h.socket?.open();
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'one' }));
  h.runFrame();
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'two' }));
  h.runFrame();
  assert.equal(h.messages.some(message => message.type === 'frame_batch'), false, 'paint messages are not posted per frame');
  h.advance(249);
  assert.equal(h.messages.some(message => message.type === 'frame_batch'), false, 'the batch waits for its window');
  h.advance(1);
  const batch = h.messages.find(message => message.type === 'frame_batch');
  assert.equal(batch?.type === 'frame_batch' ? batch.frames : undefined, 2, 'two paints become one batch report');
  h.core.dispose();
});

test('close reconnects after the configured delay and dispose stops it', () => {
  const h = harness();
  h.socket?.open();
  assert.equal(h.sockets.length, 1, 'one socket on start');
  h.socket?.close();
  h.advance(1499);
  assert.equal(h.sockets.length, 1, 'reconnect waits for the delay');
  h.advance(1);
  assert.equal(h.sockets.length, 2, 'a new socket is created after the delay');
  h.core.dispose();
  assert.equal(h.terminal.disposed, true, 'the terminal handle is disposed');
  assert.equal(h.renderer.disposed, true, 'the renderer handle is disposed');
  h.advance(5000);
  assert.equal(h.sockets.length, 2, 'dispose cancels pending reconnects');
});

test('mode changes are forwarded to the host', () => {
  const h = harness();
  h.socket?.open();
  h.terminal.setModeValue(1, false, true);
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'mode' }));
  h.runFrame();
  const mode = h.messages.filter(message => message.type === 'modes').at(-1);
  assert.equal(mode?.type === 'modes' ? mode.applicationCursor : undefined, true, 'DECCKM reaches the host');
  h.core.dispose();
});

test('synchronized output helper honours the safety valve', () => {
  assert.deepEqual(decideSynchronizedOutputFrameHold(false, undefined, 10), { action: 'paint', holdStartMs: undefined }, 'inactive sync paints');
  assert.deepEqual(decideSynchronizedOutputFrameHold(true, undefined, 10), { action: 'skip', holdStartMs: 10 }, 'the first held frame starts the timer');
  assert.deepEqual(decideSynchronizedOutputFrameHold(true, 10, 159), { action: 'skip', holdStartMs: 10 }, 'under 150ms still holds');
  assert.deepEqual(decideSynchronizedOutputFrameHold(true, 10, 160), { action: 'paint', holdStartMs: 10 }, '150ms forces a paint');
});

test('renderer helpers keep boxes connected and contrast readable', () => {
  const first = deviceCellRect(0.3, 0, 7.3, 16, 0, 0);
  const second = deviceCellRect(0.3, 0, 7.3, 16, 1, 0);
  assert.equal(first.x + first.width, second.x, 'adjacent cells share one device-pixel boundary');
  const gray = packRgba(210, 210, 210);
  const paper = packRgba(250, 250, 247);
  const readable = ensureMinimumContrast(gray, paper);
  assert.notEqual(readable, gray, 'low-contrast text is clamped');
  assert.ok(readable === packRgba(0, 0, 0) || readable === packRgba(255, 255, 255), 'clamping picks black or white');
  assert.equal(ensureMinimumContrast(packRgba(128, 128, 128), paper), packRgba(128, 128, 128), '1.5:1 keeps readable grays instead of forcing black');
  assert.equal(isCjkCodepoint('你'.codePointAt(0)!), true, 'CJK is detected for calibration');
  assert.equal(isCjkCodepoint('A'.codePointAt(0)!), false, 'Latin is not calibrated');
  assert.match(fontString('Maple', 14, true, false, true), /MiSans Terminal Bold/, 'bold CJK uses the calibrated family');
  assert.doesNotMatch(fontString('Maple', 14, true, false, true), /700/, 'calibrated CJK never asks Canvas for synthetic 700');
  assert.match(fontString('Maple', 14, true, false, '"MiSans Terminal Bold #7"'), /MiSans Terminal Bold #7/, 'slice-scoped bold CJK family is applied directly');
  assert.doesNotMatch(fontString('Maple', 14, true, false, '"MiSans Terminal Bold #7"'), /700/, 'slice-scoped bold CJK avoids synthetic 700');
  assert.equal(fontString('Maple, "PingFang SC"', 14, false, false, null), '14px Maple, "PingFang SC"', 'unloaded CJK falls back to the base fontFamily without touching any slice family');
});

test('procedural box and block shapes cover the cell without gaps', () => {
  const horizontal = emitProceduralShape(0x2500);
  assert.equal(horizontal?.length, 1, 'a light horizontal line is one rect');
  assert.equal(horizontal?.[0]?.width, 1, 'horizontal rules span the full cell width');
  assert.equal(horizontal?.[0]?.height, 1 / 8, 'the stroke uses the light weight');
  const block = emitProceduralShape(0x2588);
  assert.deepEqual(block, [{ x: 0, y: 0, width: 1, height: 1 }], 'a full block fills the whole cell');
  const corner = emitProceduralShape(0x250c);
  assert.ok((corner?.length ?? 0) >= 2, 'a corner has both arms');
  assert.equal(emitProceduralShape('A'.codePointAt(0)!), null, 'letters rasterise as glyphs');

  // Device-pixel procedural box drawing on a realistic non-square 17x36 cell:
  // horizontal and vertical light strokes share the same pixel thickness (2px)
  // and corners meet flush without 1px overhang or gap.
  const devH = emitProceduralDeviceRects(0x2500, 100, 200, 17, 36);
  const devV = emitProceduralDeviceRects(0x2502, 100, 200, 17, 36);
  assert.equal(devH?.length, 1, 'device horizontal rule is a single rect');
  assert.equal(devV?.length, 1, 'device vertical rule is a single rect');
  assert.equal(devH?.[0]?.height, devV?.[0]?.width, 'horizontal and vertical light strokes have identical pixel thickness');
  assert.equal(devH?.[0]?.height, 2, '17px cell width rounds to a 2px light stroke');
  assert.equal(devH![0]!.y % 2, 0, '2px horizontal stroke starts on an even device pixel so 2:1 supersampled downscaling stays razor-sharp');
  assert.equal(devV![0]!.x % 2, 0, '2px vertical stroke starts on an even device pixel so 2:1 supersampled downscaling stays razor-sharp');

  const devCorner = emitProceduralDeviceRects(0x250c, 100, 200, 17, 36)!;
  const hArm = devCorner.find(r => r.width > r.height)!;
  const vArm = devCorner.find(r => r.height > r.width)!;
  assert.equal(hArm.height, vArm.width, 'corner horizontal and vertical arms have equal thickness');
  assert.equal(hArm.x, vArm.x, 'top-left corner arms start flush on the exact same x pixel without overhang');
  assert.equal(hArm.y, vArm.y, 'top-left corner arms start flush on the exact same y pixel without overhang');
  assert.equal(hArm.x + hArm.width, 117, 'right arm reaches the exact cell right boundary');
  assert.equal(vArm.y + vArm.height, 236, 'down arm reaches the exact cell bottom boundary');
  assert.equal(hArm.y, devH?.[0]?.y, 'corner right arm aligns vertically with adjacent ─ cell');
  assert.equal(vArm.x, devV?.[0]?.x, 'corner down arm aligns horizontally with adjacent │ cell');

  const devDoubleH = emitProceduralDeviceRects(0x2550, 100, 200, 17, 36)!;
  const devDoubleCorner = emitProceduralDeviceRects(0x2554, 100, 200, 17, 36)!;
  assert.equal(devDoubleH.length, 2, 'double horizontal line has two strokes');
  assert.equal(devDoubleCorner.some(r => r.y === devDoubleH[0]!.y && r.x + r.width === 117), true, 'double corner outer horizontal aligns with ═');
  assert.equal(devDoubleCorner.some(r => r.y === devDoubleH[1]!.y && r.x + r.width === 117), true, 'double corner inner horizontal aligns with ═');

  const origin = gridOrigin({ width: 200, height: 96 }, 2, { width: 8, height: 16 }, 10, 3);
  assert.deepEqual(origin, { x: 20, y: 0 }, 'the grid is centred in the sub-cell leftover');
  assert.deepEqual(gridOrigin({ width: 160, height: 96 }, 2, { width: 8, height: 16 }, 10, 3), { x: 0, y: 0 }, 'a tight host has no padding offset');
});

test('underline kinds emit the expected decoration geometry', () => {
  const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
  const batch = { push: (x: number, y: number, width: number, height: number) => rects.push({ x, y, width, height }) };
  pushUnderline(batch, 0, 0, 40, 16, 12, 2, 1, 1, 2);
  assert.equal(rects.length, 1, 'single underline is one line');
  rects.length = 0;
  pushUnderline(batch, 0, 0, 40, 16, 12, 2, 2, 1, 2);
  assert.equal(rects.length, 2, 'double underline is two lines');
  rects.length = 0;
  pushUnderline(batch, 0, 0, 40, 16, 12, 2, 4, 1, 2);
  assert.ok(rects.length > 2, 'dotted underline is a dot run');
});

test('context loss restores quietly but fails after the 10s watchdog', () => {
  let fatal = '';
  const timers = new Map<number, { callback: () => void; at: number }>();
  const now = 0;
  let id = 0;
  const controller = createContextLossController({
    onFatalFailure: reason => { fatal = reason; },
    setTimeout: (callback, ms) => { id += 1; timers.set(id, { callback, at: now + ms }); return id; },
    clearTimeout: handle => { timers.delete(handle as number); },
  });
  controller.lost();
  controller.restored();
  for (const timer of timers.values()) timer.callback();
  assert.equal(fatal, '', 'a context restored before the watchdog does not degrade');
  controller.lost();
  assert.equal(controller.waiting, true, 'the watchdog is armed on loss');
  const due = Array.from(timers.values())[0];
  due?.callback();
  assert.match(fatal, /10000ms/, 'the fatal reason names the timeout');
  controller.dispose();
});

/* Host-side encoding tests live here because tests/terminal-worker-host.test.ts
   is outside this task's file ownership. */
import {
  beginsSelectionDrag,
  canUseTerminalWorker,
  collectTerminalFonts,
  encodeBeforeInput,
  encodeMouseEvent,
  encodePaste,
  encodeTerminalKey,
  isCopyShortcut,
  isPasteShortcut,
  mouseMoveButton,
  shouldDedupeTextInput,
  workerModuleUrl,
  type PointerStart,
} from '../src/terminal-worker/host.js';

const keyContext = { applicationCursor: false, bracketedPaste: false, kittyFlags: 0 };

test('the worker host is unavailable without a DOM', () => {
  assert.equal(canUseTerminalWorker(), false, 'Node has no window/OffscreenCanvas, so the harness must fall back');
  assert.equal(typeof workerModuleUrl(), 'string', 'the module URL exists under tsx, but DOM capability is the gate');
});

test('font collection falls back to the two local faces without CSSOM', () => {
  const fonts = collectTerminalFonts(true);
  assert.equal(fonts.length, 2, 'without a document only Maple and Nerd Font are known');
  assert.deepEqual(fonts.map(font => font.family), ['Maple Mono Terminal', 'Symbols Nerd Font Mono'], 'the local faces lead the list');
});

test('keyboard encoding covers control, arrows, modifiers and function keys', () => {
  assert.equal(encodeTerminalKey({ key: 'c', code: 'KeyC', ctrlKey: true }, keyContext), '\x03', 'Ctrl+C is ETX');
  assert.equal(encodeTerminalKey({ key: 'x', code: 'KeyX', altKey: true }, keyContext), '\x1bx', 'Alt prefixes ESC');
  assert.equal(encodeTerminalKey({ key: 'ArrowUp', code: 'ArrowUp' }, keyContext), '\x1b[A', 'normal cursor mode uses CSI');
  assert.equal(encodeTerminalKey({ key: 'ArrowUp', code: 'ArrowUp' }, { ...keyContext, applicationCursor: true }), '\x1bOA', 'application cursor mode uses SS3');
  assert.equal(encodeTerminalKey({ key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true }, keyContext), '\x1b[1;5C', 'Ctrl+arrow uses the modifier parameter');
  assert.equal(encodeTerminalKey({ key: 'Enter', code: 'Enter', shiftKey: true }, keyContext), '\x1b[13;2u', 'Shift+Enter is distinct from Enter');
  assert.equal(encodeTerminalKey({ key: 'Tab', code: 'Tab', shiftKey: true }, keyContext), '\x1b[Z', 'Shift+Tab is CSI Z');
  assert.equal(encodeTerminalKey({ key: 'F5', code: 'F5' }, keyContext), '\x1b[15~', 'F5 uses tilde notation');
  assert.equal(encodeTerminalKey({ key: 'PageUp', code: 'PageUp' }, keyContext), '\x1b[5~', 'PageUp uses tilde notation');
  assert.equal(encodeTerminalKey({ key: 'c', code: 'KeyC', metaKey: true }, keyContext), null, 'Meta/Cmd is left to the browser');
  assert.equal(encodeTerminalKey({ key: 'Dead', code: 'Dead' }, keyContext), null, 'dead keys are not sent');
});

test('paste is sanitised and bracket-wrapped only when the app asked', () => {
  const bracketed = encodePaste('a\nb', true);
  assert.equal(bracketed, '\x1b[200~a\nb\x1b[201~', 'bracketed paste keeps newlines inside the envelope');
  const plain = encodePaste('a\nb', false);
  assert.equal(plain, 'a\rb', 'plain paste turns newlines into carriage returns');
  assert.equal(encodePaste('x\x1b[201~y', true), '\x1b[200~xy\x1b[201~', 'an embedded paste-end sequence cannot escape the envelope');
});

test('mouse reports encode SGR and X10 coordinates', () => {
  assert.equal(
    encodeMouseEvent({ action: 'press', button: 0, x: 1, y: 2, format: 'sgr' }),
    '\x1b[<0;2;3M',
    'SGR press uses 1-based cell coordinates',
  );
  assert.equal(
    encodeMouseEvent({ action: 'release', button: 0, x: 1, y: 2, format: 'sgr' }),
    '\x1b[<3;2;3m',
    'SGR release uses the lowercase final',
  );
  assert.equal(
    encodeMouseEvent({ action: 'wheel', button: 0, x: 0, y: 0, format: 'sgr' }),
    '\x1b[<64;1;1M',
    'wheel up is button 64',
  );
  assert.equal(
    encodeMouseEvent({ action: 'press', button: 2, x: 0, y: 0, shift: true, format: 'sgr' }),
    '\x1b[<6;1;1M',
    'modifiers use the xterm bits',
  );
  assert.equal(
    encodeMouseEvent({ action: 'press', button: 0, x: 0, y: 0, format: 'x10' }),
    `\x1b[M${String.fromCharCode(32, 33, 33)}`,
    'X10 uses the three-byte report',
  );
});

test('worker support is gated on DOM, canvas transfer and a usable module URL', () => {
  const base = {
    window: true,
    worker: true,
    offscreenCanvas: true,
    transferControlToOffscreen: true,
    moduleUrl: 'https://example.test/worker.js',
  };
  assert.equal(canUseTerminalWorker(base), true, 'a complete browser environment can host the worker');
  assert.equal(canUseTerminalWorker({ ...base, moduleUrl: null }), false, 'an invalid import.meta.url falls back to the main thread');
  assert.equal(canUseTerminalWorker({ ...base, window: false }), false, 'no window means no host');
  assert.equal(canUseTerminalWorker({ ...base, offscreenCanvas: false }), false, 'no OffscreenCanvas means no worker renderer');
  assert.equal(canUseTerminalWorker({ ...base, transferControlToOffscreen: false }), false, 'without transferControlToOffscreen the canvas cannot move');
});

/* ------------------------------------------------------------------------ */
/* Turn 2 rework coverage                                                   */
/* ------------------------------------------------------------------------ */

test('idle cursor blinking never inflates output fps', () => {
  const h = harness({ cursorBlink: true });
  h.terminal.state.cursor.blinking = true;
  h.socket?.open();
  h.core.handleMessage({ type: 'focus', focused: true });
  h.socket?.receive(JSON.stringify({ kind: 'output', data: 'x' }));
  h.runFrame();
  h.advance(250);
  const first = h.messages.filter(message => message.type === 'frame_batch');
  assert.equal(first.at(-1)?.type === 'frame_batch' ? first.at(-1)!.frames : undefined, 1, 'real output is counted once');
  h.advance(280);
  h.runFrame();
  h.advance(250);
  const batches = h.messages.filter(message => message.type === 'frame_batch');
  assert.equal(batches.length, 1, 'a blink-only paint does not schedule another frame batch');
  h.core.dispose();
});

test('only base fonts register at startup; CJK slices fetch once and register under slice-scoped names', async () => {
  assert.deepEqual(
    parseUnicodeRange('U+4E2D, U+4F60-4F61, U+59??'),
    [[0x4e2d, 0x4e2d], [0x4f60, 0x4f61], [0x5900, 0x59ff]],
    'unicode-range parses single points, ranges, and wildcards',
  );
  const loaded: string[] = [];
  const addedFamilies: string[] = [];
  const fontSet: FontFaceSetLike = {
    check: () => false,
    load: () => Promise.resolve([]),
    add: face => { addedFamilies.push((face as { family: string }).family); },
  };
  const descriptors = [
    { family: 'Maple Mono Terminal', src: '/maple.woff2' },
    { family: 'Symbols Nerd Font Mono', src: '/nerd.woff2' },
    { family: 'MiSans Terminal', src: '/MiSans.1.woff2', weight: '250', unicodeRange: 'U+4F60, U+597D' },
    { family: 'MiSans Terminal Bold', src: '/MiSans.1.woff2', weight: '450', unicodeRange: 'U+4F60, U+597D' },
  ];
  let releaseNerd!: () => void;
  const nerdGate = new Promise<void>(resolve => { releaseNerd = resolve; });
  const registered = registerFonts(descriptors, {
    fontSet,
    createFontFace: family => {
      const face: FontFaceLike & { family: string } = {
        family,
        load: async () => {
          if (family === 'Symbols Nerd Font Mono') await nerdGate;
          loaded.push(family);
          return face;
        },
      };
      return face;
    },
  });
  assert.deepEqual(addedFamilies, ['Maple Mono Terminal'], 'Nerd Font is not added before its face finishes loading');
  assert.equal(registered.cjkDescriptors.length, 2, 'deferred CJK descriptors are handed to CjkFontLoader');
  assert.equal(isBaseFont(descriptors[2]!), false, 'a CJK unicode-range slice is not a base face');
  assert.equal(isBaseFont({ family: 'MiSans Terminal', src: '/latin.woff2', unicodeRange: 'U+0000-00FF,U+2000-206F' }), false, 'even low-codepoint MiSans Terminal slices stay on demand');
  assert.equal(isBaseFont({ family: 'MiSans Terminal Bold', src: '/latin-bold.woff2', unicodeRange: 'U+0000-00FF' }), false, 'the bold MiSans alias is never a base face');
  await registered.baseLoads;
  assert.deepEqual(loaded, ['Maple Mono Terminal'], 'only Maple blocks startup');
  assert.deepEqual(addedFamilies, ['Maple Mono Terminal'], 'Nerd Font stays deferred while loading');
  releaseNerd();
  assert.equal(await registered.nerdLoaded, true, 'deferred Nerd Font resolves true after its face loads');
  assert.deepEqual(addedFamilies, ['Maple Mono Terminal', 'Symbols Nerd Font Mono'], 'Nerd Font joins self.fonts only after load');
  assert.deepEqual(loaded, ['Maple Mono Terminal', 'Symbols Nerd Font Mono'], 'Nerd Font finished in the background');

  let loadedCallback = 0;
  const fetchedUrls: string[] = [];
  const createdFaces: Array<{ family: string; weight: string | undefined }> = [];
  const loader = new CjkFontLoader({
    fontSet,
    descriptors: registered.cjkDescriptors,
    onLoaded: () => { loadedCallback += 1; },
    fetchBytes: async url => {
      fetchedUrls.push(url);
      return new Uint8Array([1, 2, 3, 4]).buffer;
    },
    createFontFace: (family, _source, opts) => {
      createdFaces.push({ family, weight: opts.weight });
      const face: FontFaceLike & { family: string } = {
        family,
        load: async () => face,
      };
      return face;
    },
  });
  assert.equal(loader.sliceCount, 1, 'normal and bold aliases sharing a woff2 collapse into one slice');
  assert.equal(loader.resolve('你', false), null, 'returns null while the slice is loading');
  assert.equal(loader.resolve('好', true), null, 'second glyph in the same slice shares the in-flight fetch');
  assert.equal(fetchedUrls.length, 1, 'the slice woff2 is fetched once');
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(loader.pendingCount, 0, 'the pending request is released');
  assert.equal(loadedCallback, 1, 'the renderer is told to repaint after both weights finish loading');
  assert.deepEqual(
    createdFaces,
    [
      { family: 'MiSans Terminal #1', weight: '250' },
      { family: 'MiSans Terminal Bold #1', weight: '450' },
    ],
    'both calibrated normal and bold FontFaces are instantiated under slice-scoped names',
  );
  assert.equal(loader.resolve('你', false), '"MiSans Terminal #1"', 'normal glyphs resolve to the normal slice family');
  assert.equal(loader.resolve('好', true), '"MiSans Terminal Bold #1"', 'bold glyphs resolve to the bold slice family');
  assert.equal(loader.resolve('A', false), null, 'uncovered codepoints return null without fetching');
  loader.dispose();
});

test('messages arriving during init are buffered and disposed queues are dropped', () => {
  const gate = new MessageGate();
  const seen: string[] = [];
  const sink = { handleMessage: (message: { type: string }) => { seen.push(message.type); } };
  gate.push({ type: 'resize' } as never);
  gate.push({ type: 'input', data: 'x' } as never);
  gate.drain(sink);
  assert.deepEqual(seen, ['resize', 'input'], 'buffered messages replay in arrival order');
  gate.push({ type: 'input', data: 'y' } as never);
  gate.dispose();
  gate.drain(sink);
  assert.deepEqual(seen, ['resize', 'input'], 'dispose clears the queue and later drains do nothing');
  assert.equal(gate.disposed, true, 'the gate reports the disposed lifecycle');
});

test('beforeinput maps mobile editing commands to terminal bytes', () => {
  assert.equal(encodeBeforeInput({ inputType: 'insertText', data: '你' }), '你', 'insertText forwards the character');
  assert.equal(encodeBeforeInput({ inputType: 'insertText', data: '你', isComposing: true }), null, 'composition text is not sent twice');
  assert.equal(encodeBeforeInput({ inputType: 'insertLineBreak', data: null }), '\r', 'a line break is CR');
  assert.equal(encodeBeforeInput({ inputType: 'deleteContentBackward', data: null }), '\x7f', 'backspace is DEL');
  assert.equal(encodeBeforeInput({ inputType: 'deleteContentForward', data: null }), '\x1b[3~', 'forward delete is CSI 3~');
  assert.equal(encodeBeforeInput({ inputType: 'insertFromPaste', data: 'a\nb', bracketedPaste: true }), '\x1b[200~a\nb\x1b[201~', 'mobile paste uses bracketed paste');
  assert.equal(encodeBeforeInput({ inputType: 'formatBold', data: null }), null, 'unrelated input types are ignored');
});

test('input dedupe and drag thresholds are explicit', () => {
  assert.equal(shouldDedupeTextInput('a', { text: 'a', at: 100 }, 150), true, 'the same glyph within the window is the same event');
  assert.equal(shouldDedupeTextInput('a', { text: 'a', at: 100 }, 200), false, 'a later intentional repeat is sent');
  assert.equal(shouldDedupeTextInput('b', { text: 'a', at: 100 }, 110), false, 'different text is never deduped');
  const start: PointerStart = { column: 2, row: 3, x: 10, y: 10, pointerType: 'mouse' };
  assert.equal(beginsSelectionDrag(start, { column: 2, row: 3 }, 12, 12), false, 'a sub-4px wobble is a click');
  assert.equal(beginsSelectionDrag(start, { column: 2, row: 3 }, 16, 10), true, '4px of motion starts a selection');
  assert.equal(beginsSelectionDrag(start, { column: 3, row: 3 }, 10, 10), true, 'a different cell starts a selection');
  assert.equal(beginsSelectionDrag({ ...start, pointerType: 'touch' }, { column: 4, row: 3 }, 30, 30), false, 'touch never starts a selection in the host');
});

test('copy and paste shortcuts match Ghostty and do not hijack Ctrl+C', () => {
  const ctrlC = { key: 'c', code: 'KeyC', ctrlKey: true };
  const cmdC = { key: 'c', code: 'KeyC', metaKey: true };
  const ctrlShiftC = { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true };
  assert.equal(isCopyShortcut(ctrlC, true), false, 'plain Ctrl+C is SIGINT, not copy');
  assert.equal(isCopyShortcut(cmdC, true), true, 'Cmd+C copies a selection');
  assert.equal(isCopyShortcut(ctrlShiftC, true), true, 'Ctrl+Shift+C copies a selection');
  assert.equal(isCopyShortcut(cmdC, false), false, 'copy needs a selection');
  assert.equal(isPasteShortcut({ key: 'v', code: 'KeyV', metaKey: true }), true, 'Cmd+V is paste');
  assert.equal(isPasteShortcut({ key: 'V', code: 'KeyV', ctrlKey: true }), true, 'Ctrl+V is paste');
  assert.equal(isPasteShortcut({ key: 'v', code: 'KeyV' }), false, 'plain v is input');
});

function fakeRaster(onFill: () => void): { canvas: RasterCanvas; context: OffscreenCanvasRenderingContext2D } {
  const context = {
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillStyle: '#fff',
    clearRect: () => {},
    fillText: () => { onFill(); },
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const offset = (y * width + x) * 4;
          data[offset] = 255;
          data[offset + 1] = 255;
          data[offset + 2] = 255;
          data[offset + 3] = 255;
        }
      }
      return { data, width, height } as ImageData;
    },
  } as unknown as OffscreenCanvasRenderingContext2D;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as RasterCanvas;
  return { canvas, context };
}

test('glyph atlas recycles on overflow instead of blacklisting characters', () => {
  let fills = 0;
  const raster = fakeRaster(() => { fills += 1; });
  const cache = new GlyphCache('mono', 4, { width: 4, height: 4, baseline: 3 }, 1, false, 1, 16, undefined, raster);
  const request = (text: string) => ({ text, bold: false, italic: false, span: 1, cjk: false });
  for (const text of ['A', 'B', 'C', 'D']) {
    assert.notEqual(cache.get(request(text)), null, `${text} fits before the page is full`);
  }
  assert.equal(cache.get(request('E')), 'overflow', 'a full page reports overflow, not a miss');
  assert.equal(cache.get(request('E')), 'overflow', 'overflow is not cached as a miss');
  assert.equal(cache.misses.has('1|00|1|E'), false, 'the glyph is still eligible after recycling');
  cache.clear();
  assert.notEqual(cache.get(request('E')), 'overflow', 'clearing the atlas makes room again');
  assert.equal(fills > 0, true, 'the rasterizer was exercised');
});

test('glyph metrics updates clear stale entries and CJK misses resolve slice-scoped fonts', () => {
  let cjkRequests = 0;
  let sliceReady = false;
  const raster = fakeRaster(() => {});
  const cache = new GlyphCache(
    'mono, "MiSans Terminal", "PingFang SC"',
    4,
    { width: 4, height: 4, baseline: 3 },
    1,
    true,
    1,
    32,
    (text, bold) => {
      cjkRequests += 1;
      assert.equal(text, '你', 'the loader receives the grapheme that needs a slice');
      if (!sliceReady) return null;
      return bold ? '"MiSans Terminal Bold #3"' : '"MiSans Terminal #3"';
    },
    raster,
  );
  const request = (text: string, cjk: boolean, bold = false) => ({ text, bold, italic: false, span: 1, cjk });
  assert.notEqual(cache.get(request('A', false)), null, 'ASCII rasterises');
  assert.equal(cjkRequests, 0, 'ASCII never requests a CJK slice');
  assert.notEqual(cache.get(request('你', true)), null, 'CJK still paints with the fallback face while loading');
  assert.equal(cjkRequests, 1, 'CJK asks for its Unicode-range slice');
  assert.doesNotMatch(raster.context.font, /MiSans Terminal #/, 'fallback paint never touches a slice-scoped family before it finishes loading');

  sliceReady = true;
  cache.clear();
  assert.notEqual(cache.get(request('你', true, true)), null, 'bold CJK rasterises after slice loads');
  assert.match(raster.context.font, /"MiSans Terminal Bold #3"/, 'loaded bold CJK uses the slice-scoped bold family');
  assert.doesNotMatch(raster.context.font, /700/, 'calibrated bold CJK never adds synthetic 700 weight');

  assert.equal(mayHaveColorGlyph('A'), false, 'ASCII is never probed for intrinsic colour');
  assert.equal(mayHaveColorGlyph('你'), false, 'plain CJK is never probed');
  assert.equal(mayHaveColorGlyph('😀'), true, 'emoji is a colour candidate');
  cache.updateMetrics({ width: 6, height: 6, baseline: 4 }, 2);
  assert.equal(cache.entries.size, 0, 'resize clears glyphs rasterised with the old metrics');
});

test('refreshUrlOnReconnect asks the host for a fresh ticket URL before redialing', () => {
  const h = harness({
    wsUrl: 'ws://example/terminal?ticket=t1',
    refreshUrlOnReconnect: true,
    reconnectDelayMs: 500,
  });
  assert.equal(h.sockets.length, 1, 'initial socket dials the startup ticket URL');
  assert.equal(h.sockets[0]?.url, 'ws://example/terminal?ticket=t1', 'initial URL carries ticket t1');
  h.socket?.open();
  h.socket?.close();
  h.advance(500);
  assert.equal(
    h.messages.some(message => message.type === 'reconnect_needed'),
    true,
    'after the reconnect backoff the worker asks the host to mint a fresh ticket',
  );
  assert.equal(h.sockets.length, 1, 'the worker does not redial the expired URL while waiting for a fresh one');
  h.core.handleMessage({ type: 'reconnect', wsUrl: 'ws://example/terminal?ticket=t2' });
  assert.equal(h.sockets.length, 2, 'providing a fresh URL opens the replacement socket');
  assert.equal(h.sockets[1]?.url, 'ws://example/terminal?ticket=t2', 'the replacement socket uses the rotated ticket');
  h.core.dispose();
});

test('mouse motion follows the active tracking mode', () => {
  assert.equal(mouseMoveButton('none', 0, 0), null, 'no tracking means no motion reports');
  assert.equal(mouseMoveButton('x10', 1, 0), null, 'X10 has no motion reports');
  assert.equal(mouseMoveButton('normal', 1, 0), null, 'normal tracking has no motion reports');
  assert.equal(mouseMoveButton('button', 0, 0), null, 'button tracking stays quiet without a held button');
  assert.equal(mouseMoveButton('button', 1, 2), 2, 'button tracking reports the held button');
  assert.equal(mouseMoveButton('any', 0, 0), 3, 'any-event motion without buttons uses button 3');
  assert.equal(mouseMoveButton('any', 1, 0), 0, 'any-event motion keeps the held button');
});
