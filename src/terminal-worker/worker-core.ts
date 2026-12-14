/**
 * Engine core that runs inside the terminal worker.
 *
 * Everything here is injected (socket, rAF, timers, terminal and renderer
 * factories) so the scheduling and protocol behaviour can be unit-tested in
 * Node without a browser or WASM.
 */
import {
  RenderStateDirty,
  VtModes,
  type RenderCell,
  type RenderStateColors,
  type RenderStateCursor,
  type RGB,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import {
  decodeBinaryTerminalOutput,
  type TerminalCapabilities,
  type TerminalGrid,
  type TerminalServerFrame,
} from '../../shared/terminal-pane';
import type { TerminalScrollState } from '../../shared/terminal-scroll';
import type { RendererFrame } from './webgl2-renderer';
import {
  type CellMetrics,
  type MainToWorkerMessage,
  type SelectionPoint,
  type SelectionRange,
  type SurfaceSize,
  type TerminalModes,
  type TerminalMouseFormat,
  type TerminalMouseTracking,
  type WorkerInitPayload,
  type WorkerToMainMessage,
} from './protocol';

export const SYNCHRONIZED_OUTPUT_MAX_HOLD_MS = 150;
export const CURSOR_BLINK_INTERVAL_MS = 530;
export const FRAME_BATCH_INTERVAL_MS = 250;

/** Same contract as the library's frame-hold helper, kept public-API-only here. */
export function decideSynchronizedOutputFrameHold(
  active: boolean,
  holdStartMs: number | undefined,
  nowMs: number,
): { action: 'paint' | 'skip'; holdStartMs: number | undefined } {
  if (!active) return { action: 'paint', holdStartMs: undefined };
  const effectiveHoldStartMs = holdStartMs ?? nowMs;
  return {
    action: nowMs - effectiveHoldStartMs >= SYNCHRONIZED_OUTPUT_MAX_HOLD_MS ? 'paint' : 'skip',
    holdStartMs: effectiveHoldStartMs,
  };
}

export interface RenderStateLike {
  readonly cols: number;
  readonly rows: number;
  readonly dirty: RenderStateDirty;
  readonly cursor: RenderStateCursor;
  readonly colors: RenderStateColors;
  getRow(y: number): RenderCell[] | null;
  isRowDirty(y: number): boolean;
}

export interface TerminalHandle {
  readonly cols: number;
  readonly rows: number;
  readonly renderState: RenderStateLike;
  resize(cols: number, rows: number): void;
  write(data: string | Uint8Array): void;
  beginFrame(): RenderStateDirty;
  endFrame(): void;
  getMode(mode: number, isAnsi?: boolean): boolean;
  getGraphemeString(row: number, col: number): string;
  getHyperlinkUri(row: number, col: number): string | null;
  getTitle(): string;
  isRowWrapped(y: number): boolean;
  scrollViewportDelta(delta: number): void;
  scrollViewportBottom(): void;
  /** Optional per-cell SGR underline kind, answered lazily by the WASM adapter. */
  getUnderlineStyle?(row: number, col: number): number;
  setForegroundColor(rgb: RGB | null): void;
  setBackgroundColor(rgb: RGB | null): void;
  setCursorColor(rgb: RGB | null): void;
  setPalette(palette: RGB[] | null): void;
  setTitleReport(enabled: boolean): void;
  dispose(): void;
}

export interface TerminalRendererHandle {
  resize(input: { surfaceSize: SurfaceSize; dpr: number; cellMetrics: CellMetrics }): void;
  render(frame: RendererFrame): boolean;
  dispose(): void;
}

export interface WorkerSocketLike {
  binaryType: string;
  readyState: number;
  send(data: string | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type WebSocketFactory = (url: string) => WorkerSocketLike;

export interface WorkerCoreDependencies {
  createTerminal(viewport: TerminalGrid): TerminalHandle;
  createRenderer(payload: WorkerInitPayload): TerminalRendererHandle;
  createWebSocket?: WebSocketFactory;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
  now(): number;
  send(message: WorkerToMainMessage): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeRange(range: SelectionRange): { start: SelectionPoint; end: SelectionPoint } {
  const { anchor, focus } = range;
  if (anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)) {
    return { start: anchor, end: focus };
  }
  return { start: focus, end: anchor };
}

/** Expand a double/triple click to word/line boundaries on the clicked row. */
export function expandSelectionUnit(
  range: SelectionRange,
  rows: (RenderCell[] | null)[],
  cols: number,
  textAt: (row: number, col: number) => string,
): SelectionRange {
  if (!range.unit || range.unit === 'cell') return range;
  const row = range.focus.row;
  const cells = rows[row] ?? null;
  if (!cells) return range;
  const chars: string[] = [];
  let lastColumn = 0;
  for (let col = 0; col < cols && col < cells.length; col++) {
    const cell = cells[col];
    if (!cell || cell.width === 0) {
      chars[col] = chars[col - 1] ?? ' ';
      continue;
    }
    chars[col] = cell.codepoint === 0 ? ' ' : textAt(row, col);
    if (cell.codepoint !== 0) lastColumn = col;
  }
  if (range.unit === 'line') {
    return { anchor: { row, column: 0 }, focus: { row, column: lastColumn } };
  }
  let column = Math.max(0, Math.min(range.focus.column, cols - 1));
  if (cells[column]?.width === 0 && column > 0) column -= 1;
  const wordChar = (char: string | undefined) => Boolean(char && /[\p{L}\p{N}_./\\\-:@]/u.test(char));
  if (!wordChar(chars[column])) {
    return { anchor: { row, column }, focus: { row, column } };
  }
  let start = column;
  let end = column;
  while (start > 0 && wordChar(chars[start - 1])) start -= 1;
  while (end + 1 < cols && wordChar(chars[end + 1])) end += 1;
  return { anchor: { row, column: start }, focus: { row, column: end } };
}

/**
 * Extract selected text in viewport coordinates. Iteration is over grid
 * columns, so wide characters contribute once and later columns stay aligned.
 */
export function extractSelectionText(
  range: SelectionRange,
  rows: (RenderCell[] | null)[],
  cols: number,
  textAt: (row: number, col: number) => string,
  isWrapped: (row: number) => boolean,
): string {
  const { start, end } = normalizeRange(range);
  const lastRow = Math.min(end.row, rows.length - 1);
  let result = '';
  for (let row = Math.max(0, start.row); row <= lastRow; row++) {
    const cells = rows[row] ?? null;
    if (row > start.row && !isWrapped(row - 1)) result += '\n';
    if (!cells) continue;
    const from = row === start.row ? Math.max(0, start.column) : 0;
    const to = row === end.row ? Math.min(cols - 1, end.column) : cols - 1;
    let segment = '';
    for (let col = from; col <= to && col < cells.length; col++) {
      const cell = cells[col];
      if (!cell || cell.width === 0) continue;
      segment += cell.codepoint === 0 ? ' ' : textAt(row, col);
    }
    result += row === lastRow ? segment.replace(/ +$/u, '') : segment;
  }
  return result;
}

function rowTextWithColumns(
  cells: (RenderCell | null)[] | null,
  cols: number,
  textAt: (row: number, col: number) => string,
  row: number,
): { text: string; columns: number[] } {
  const columns: number[] = [];
  let text = '';
  if (!cells) return { text, columns };
  for (let col = 0; col < cols && col < cells.length; col++) {
    const cell = cells[col];
    if (!cell || cell.width === 0) continue;
    const value = cell.codepoint === 0 ? ' ' : textAt(row, col);
    for (let index = 0; index < value.length; index++) columns.push(col);
    text += value;
  }
  return { text, columns };
}

const URL_PATTERN = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"'`]+/giu;

/** OSC8 is authoritative; otherwise find a plain URL that covers `col`. */
export function findLinkAt(rowTextValue: string, col: number): { url: string; start: number; end: number } | null {
  URL_PATTERN.lastIndex = 0;
  let match = URL_PATTERN.exec(rowTextValue);
  while (match) {
    let url = match[0];
    const start = match.index;
    let end = start + url.length - 1;
    while (url.length > 0 && /[.,;:!?)\]}>]$/u.test(url)) {
      url = url.slice(0, -1);
      end -= 1;
    }
    if (col >= start && col <= end) return { url, start, end };
    match = URL_PATTERN.exec(rowTextValue);
  }
  return null;
}

export interface ThemeRgb {
  foreground: RGB;
  background: RGB;
  cursor: RGB;
  palette: RGB[];
}

function parseHexColor(value: string): RGB {
  const text = value.trim();
  if (text.startsWith('#') && (text.length === 7 || text.length === 4)) {
    const hex = text.length === 4
      ? text.slice(1).split('').map(part => part + part).join('')
      : text.slice(1);
    const parsed = Number.parseInt(hex, 16);
    if (Number.isFinite(parsed)) return { r: (parsed >> 16) & 0xff, g: (parsed >> 8) & 0xff, b: parsed & 0xff };
  }
  return { r: 0, g: 0, b: 0 };
}

export function themeToRgb(payload: WorkerInitPayload): ThemeRgb {
  const theme = payload.theme;
  const palette: RGB[] = [];
  const entries = [
    theme.black, theme.red, theme.green, theme.yellow, theme.blue, theme.magenta, theme.cyan, theme.white,
    theme.brightBlack, theme.brightRed, theme.brightGreen, theme.brightYellow, theme.brightBlue,
    theme.brightMagenta, theme.brightCyan, theme.brightWhite,
  ];
  for (let index = 0; index < 256; index++) {
    if (index < 16) palette.push(parseHexColor(entries[index]!));
    else if (index < 232) {
      const offset = index - 16;
      const steps = [0, 95, 135, 175, 215, 255];
      palette.push({
        r: steps[Math.floor(offset / 36)]!,
        g: steps[Math.floor(offset / 6) % 6]!,
        b: steps[offset % 6]!,
      });
    } else {
      const level = 8 + (index - 232) * 10;
      palette.push({ r: level, g: level, b: level });
    }
  }
  return {
    foreground: parseHexColor(theme.foreground),
    background: parseHexColor(theme.background),
    cursor: parseHexColor(theme.cursor),
    palette,
  };
}

export class TerminalWorkerCore {
  readonly payload: WorkerInitPayload;
  private readonly deps: WorkerCoreDependencies;
  private terminal?: TerminalHandle;
  private renderer?: TerminalRendererHandle;
  private socket?: WorkerSocketLike;
  private currentWsUrl: string;
  private disposed = false;
  private capabilities: TerminalCapabilities = {};
  private attached = false;
  private pendingScrolls: Array<
    | { type: 'scroll'; id: number; lines: number; column?: number; row?: number }
    | { type: 'scroll_sync'; id?: number }
  > = [];
  private readonly outstandingScrollIds = new Set<number>();
  private hasPendingOutput = false;
  private proposal?: TerminalGrid;
  private surfaceSize: SurfaceSize;
  private dpr: number;
  private cellMetrics: CellMetrics;
  private rowsCache: (RenderCell[] | null)[] = [];
  private cachedCols = 0;
  private frameHandle: number | null = null;
  private pendingForce = false;
  private syncHoldStart?: number;
  private pendingFrames = 0;
  private pendingRenderMs = 0;
  private batchTimer: number | null = null;
  private blinkTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private cursorBlinkOn = true;
  private lastCursorSignature = '';
  private lastModesSignature = '';
  private lastTitle = '';
  private modes: TerminalModes = {
    applicationCursor: false,
    bracketedPaste: false,
    mouseTracking: 'none',
    mouseFormat: 'x10',
    focusEvents: false,
    kittyFlags: 0,
  };
  private selection: SelectionRange | null = null;
  private hoverLink: { hyperlinkId: number; range: SelectionRange | null } | null = null;

  constructor(payload: WorkerInitPayload, deps: WorkerCoreDependencies) {
    this.payload = payload;
    this.deps = deps;
    this.currentWsUrl = payload.wsUrl;
    this.surfaceSize = payload.surfaceSize;
    this.dpr = payload.dpr;
    this.cellMetrics = payload.cellMetrics;
  }

  start(): void {
    if (this.disposed || this.terminal) return;
    const terminal = this.deps.createTerminal(this.payload.initialViewport);
    this.terminal = terminal;
    this.cachedCols = terminal.cols;
    this.rowsCache = new Array(terminal.rows).fill(null);
    const theme = themeToRgb(this.payload);
    terminal.setForegroundColor(theme.foreground);
    terminal.setBackgroundColor(theme.background);
    terminal.setCursorColor(theme.cursor);
    terminal.setPalette(theme.palette);
    terminal.setTitleReport(false);
    this.renderer = this.deps.createRenderer(this.payload);
    this.syncModes(true);
    this.deps.send({ type: 'ready', backend: 'worker-webgl2' });
    this.connect();
  }

  /** Force a full repaint, e.g. after an on-demand font slice finishes loading. */
  requestRepaint(): void {
    this.requestPaint(true);
  }

  handleMessage(message: MainToWorkerMessage): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'input':
        this.sendInput(message.data);
        return;
      case 'resize':
        this.handleResize(message.surfaceSize, message.dpr, message.cellMetrics, message.proposal);
        return;
      case 'scroll':
        this.requestScroll(message.id, message.lines, message.column, message.row);
        return;
      case 'scroll_sync':
        this.requestScrollSync(message.id);
        return;
      case 'selection_set':
        this.selection = message.range ? expandSelectionUnit(
          message.range,
          this.rowsCache,
          this.terminal?.cols ?? 0,
          this.textAt,
        ) : null;
        this.requestPaint(true);
        return;
      case 'selection_copy':
        this.copySelection(message.requestId);
        return;
      case 'link_query':
        this.queryLink(message.requestId, message.col, message.row);
        return;
      case 'hover_link':
        this.hoverLink = { hyperlinkId: message.hyperlinkId, range: message.range };
        this.requestPaint(true);
        return;
      case 'focus':
        if (this.modes.focusEvents) this.sendInput(message.focused ? '\x1b[I' : '\x1b[O');
        return;
      case 'reconnect':
        this.currentWsUrl = message.wsUrl;
        if (this.reconnectTimer !== null) {
          this.deps.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (!this.socket) this.connect();
        return;
      case 'init':
      case 'dispose':
        return;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frameHandle !== null) this.deps.cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
    if (this.batchTimer !== null) this.deps.clearTimeout(this.batchTimer);
    if (this.blinkTimer !== null) this.deps.clearTimeout(this.blinkTimer);
    if (this.reconnectTimer !== null) this.deps.clearTimeout(this.reconnectTimer);
    this.batchTimer = null;
    this.blinkTimer = null;
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
    this.renderer?.dispose();
    this.renderer = undefined;
    this.terminal?.dispose();
    this.terminal = undefined;
    this.pendingFrames = 0;
  }

  private connect(): void {
    if (this.disposed || !this.deps.createWebSocket) return;
    const socket = this.deps.createWebSocket(this.currentWsUrl);
    this.socket = socket;
    this.attached = false;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.attached = false;
      this.sendJson({
        kind: 'attach',
        sessionId: this.payload.sessionId,
        viewport: this.proposal ?? this.payload.initialViewport,
        capabilities: { wsScroll: true, binaryOutput: true },
      });
    };
    socket.onmessage = event => { if (this.socket === socket) this.handleSocketData(event.data); };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.attached = false;
      this.capabilities = {};
      this.failScrolls(503, '终端连接已断开，请稍后重试。');
      this.deps.send({ type: 'detached' });
      if (this.disposed || this.payload.reconnectDelayMs <= 0) return;
      if (this.reconnectTimer !== null) return;
      this.reconnectTimer = this.deps.setTimeout(() => {
        this.reconnectTimer = null;
        if (this.payload.refreshUrlOnReconnect) this.deps.send({ type: 'reconnect_needed' });
        else this.connect();
      }, this.payload.reconnectDelayMs);
    };
    socket.onerror = () => {
      // A close follows; reconnect is handled there.
    };
  }

  private handleSocketData(data: unknown): void {
    if (this.disposed) return;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const bytes = data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const payload = decodeBinaryTerminalOutput(bytes);
      if (payload) this.writeOutput(payload);
      return;
    }
    let frame: unknown = data;
    if (typeof data === 'string') {
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!isRecord(frame) || typeof frame.kind !== 'string') return;
    this.handleServerFrame(frame as unknown as TerminalServerFrame);
  }

  private handleServerFrame(frame: TerminalServerFrame): void {
    switch (frame.kind) {
      case 'attached':
        this.attached = true;
        this.capabilities = frame.capabilities ?? {};
        this.deps.send({ type: 'attached', capabilities: this.capabilities });
        this.applyGeometry(frame.geometry);
        this.writeOutput(frame.replay);
        this.flushPendingScrolls();
        return;
      case 'geometry':
        this.applyGeometry(frame.geometry);
        return;
      case 'output':
        this.writeOutput(frame.data);
        return;
      case 'scroll_state':
        if (frame.id !== undefined) this.outstandingScrollIds.delete(frame.id);
        this.deps.send({ type: 'scroll_state', id: frame.id, state: frame.state as TerminalScrollState });
        return;
      case 'scroll_error':
        if (frame.id !== undefined) this.outstandingScrollIds.delete(frame.id);
        this.deps.send({ type: 'scroll_error', id: frame.id, message: frame.message, statusCode: frame.statusCode });
        return;
      case 'exit':
        this.deps.send({ type: 'exit', code: frame.code });
        return;
      case 'error':
        this.writeOutput(`\r\n\x1b[31m${frame.message}\x1b[0m\r\n`);
        this.deps.send({ type: 'error', message: frame.message });
        return;
    }
  }

  private writeOutput(data: string | Uint8Array): void {
    const terminal = this.terminal;
    if (!terminal) return;
    terminal.write(data);
    this.hasPendingOutput = typeof data === 'string' ? data.length > 0 : data.byteLength > 0;
    this.cursorBlinkOn = true;
    this.requestPaint(true);
  }

  private requestPaint(force = false): void {
    if (this.disposed) return;
    if (force) this.pendingForce = true;
    if (this.frameHandle !== null) return;
    this.frameHandle = this.deps.requestAnimationFrame(() => {
      this.frameHandle = null;
      const forceNext = this.pendingForce;
      this.pendingForce = false;
      this.paint(forceNext);
    });
  }

  private paint(force: boolean): void {
    const terminal = this.terminal;
    const renderer = this.renderer;
    if (!terminal || !renderer || this.disposed) return;
    const now = this.deps.now();
    const wasHeld = this.syncHoldStart !== undefined;
    const syncActive = terminal.getMode(VtModes.SYNC_OUTPUT);
    const decision = decideSynchronizedOutputFrameHold(syncActive, this.syncHoldStart, now);
    this.syncHoldStart = decision.holdStartMs;
    if (decision.action === 'skip') {
      this.requestPaint(force);
      return;
    }
    const releasedSync = !syncActive && wasHeld;
    const started = now;
    let dirty: RenderStateDirty;
    try {
      dirty = terminal.beginFrame();
      const state = terminal.renderState;
      this.ensureRows(state.rows, state.cols, dirty);
      const dirtyRows: boolean[] = [];
      let anyDirty = dirty !== RenderStateDirty.NONE;
      for (let row = 0; row < state.rows; row++) {
        const rowDirty = state.isRowDirty(row);
        dirtyRows.push(rowDirty);
        if (rowDirty) anyDirty = true;
        if (rowDirty || dirty === RenderStateDirty.FULL || this.rowsCache[row] === null) {
          this.rowsCache[row] = state.getRow(row);
        }
      }
      const cursor = state.cursor;
      const frame: RendererFrame = {
        cols: state.cols,
        rows: state.rows,
        fullRedraw: dirty === RenderStateDirty.FULL || releasedSync,
        dirtyRows,
        cells: this.rowsCache,
        cursor,
        colors: state.colors,
        cursorBlinkOn: this.cursorBlinkOn,
        selection: this.selection,
        hoverLink: this.hoverLink,
        textAt: this.textAt,
        underlineStyleAt: (row, col) => this.underlineStyleAt(row, col),
      };
      if (anyDirty || force || releasedSync) {
        const painted = renderer.render(frame);
        if (this.hasPendingOutput) {
          if (painted) this.countFrame(this.deps.now() - started);
          this.hasPendingOutput = false;
        }
      }
      this.syncModes(false);
      this.syncTitle();
      this.syncCursor(cursor);
    } catch (error) {
      this.deps.send({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      terminal.endFrame();
    }
    this.scheduleBlink();
  }

  private ensureRows(rows: number, cols: number, dirty: RenderStateDirty): void {
    if (this.rowsCache.length === rows && this.cachedCols === cols) return;
    this.cachedCols = cols;
    this.rowsCache = new Array(rows).fill(null);
    if (dirty === RenderStateDirty.NONE) this.requestPaint(true);
  }

  private readonly textAt = (row: number, col: number): string => {
    const cell = this.rowsCache[row]?.[col];
    if (!cell || cell.codepoint === 0) return ' ';
    if (!cell.graphemeLen && cell.codepoint < 0x10000) return String.fromCodePoint(cell.codepoint);
    return this.terminal?.getGraphemeString(row, col) || String.fromCodePoint(cell.codepoint);
  };

  private underlineStyleAt(row: number, col: number): number {
    // RenderCell carries the underline flag, not its SGR kind. The real
    // terminal adapter answers this via a GridRef only for underlined cells.
    return this.terminal?.getUnderlineStyle?.(row, col) ?? 1;
  }

  private syncTitle(): void {
    const title = this.terminal?.getTitle() ?? '';
    if (title === this.lastTitle) return;
    this.lastTitle = title;
    this.deps.send({ type: 'title', title });
  }

  private syncCursor(cursor: RenderStateCursor): void {
    const signature = `${cursor.x},${cursor.y},${cursor.visible ? 1 : 0}`;
    if (signature === this.lastCursorSignature) return;
    this.lastCursorSignature = signature;
    this.deps.send({ type: 'cursor', x: cursor.x, y: cursor.y, visible: cursor.visible });
  }

  private syncModes(force: boolean): void {
    const terminal = this.terminal;
    if (!terminal) return;
    const mouseTracking: TerminalMouseTracking = terminal.getMode(VtModes.MOUSE_ANY)
      ? 'any'
      : terminal.getMode(VtModes.MOUSE_BUTTON)
        ? 'button'
        : terminal.getMode(VtModes.MOUSE_NORMAL)
          ? 'normal'
          : terminal.getMode(9, false)
            ? 'x10'
            : 'none';
    const mouseFormat: TerminalMouseFormat = terminal.getMode(VtModes.MOUSE_SGR)
      ? 'sgr'
      : terminal.getMode(1005, false)
        ? 'utf8'
        : 'x10';
    const modes: TerminalModes = {
      applicationCursor: terminal.getMode(VtModes.DECCKM),
      bracketedPaste: terminal.getMode(VtModes.BRACKETED_PASTE),
      mouseTracking,
      mouseFormat,
      focusEvents: terminal.getMode(VtModes.FOCUS_EVENT),
      kittyFlags: this.modes.kittyFlags,
    };
    const signature = JSON.stringify(modes);
    if (!force && signature === this.lastModesSignature) return;
    this.modes = modes;
    this.lastModesSignature = signature;
    this.deps.send({ type: 'modes', ...modes });
  }

  private scheduleBlink(): void {
    if (this.blinkTimer !== null) {
      this.deps.clearTimeout(this.blinkTimer);
      this.blinkTimer = null;
    }
    const cursor = this.terminal?.renderState.cursor;
    if (this.disposed || !this.payload.cursorBlink || !cursor?.blinking || !cursor.visible) return;
    this.blinkTimer = this.deps.setTimeout(() => {
      this.blinkTimer = null;
      this.cursorBlinkOn = !this.cursorBlinkOn;
      this.requestPaint(true);
    }, CURSOR_BLINK_INTERVAL_MS);
  }

  private countFrame(renderMs: number): void {
    this.pendingFrames += 1;
    this.pendingRenderMs += renderMs;
    if (this.batchTimer !== null) return;
    this.batchTimer = this.deps.setTimeout(() => {
      this.batchTimer = null;
      const frames = this.pendingFrames;
      const total = this.pendingRenderMs;
      this.pendingFrames = 0;
      this.pendingRenderMs = 0;
      if (frames === 0 || this.disposed) return;
      this.deps.send({ type: 'frame_batch', frames, renderMs: Math.round((total / frames) * 100) / 100 });
    }, FRAME_BATCH_INTERVAL_MS);
  }

  private handleResize(surfaceSize: SurfaceSize, dpr: number, cellMetrics: CellMetrics, proposal: TerminalGrid): void {
    this.surfaceSize = surfaceSize;
    this.dpr = dpr;
    this.cellMetrics = cellMetrics;
    this.proposal = proposal;
    this.renderer?.resize({ surfaceSize, dpr, cellMetrics });
    if (this.socket?.readyState === 1) this.sendJson({ kind: 'viewport', viewport: proposal });
    this.requestPaint(true);
  }

  private applyGeometry(grid: TerminalGrid): void {
    if (!this.terminal || !Number.isFinite(grid.cols) || !Number.isFinite(grid.rows)) return;
    const cols = Math.min(500, Math.max(1, Math.floor(grid.cols)));
    const rows = Math.min(300, Math.max(1, Math.floor(grid.rows)));
    const terminal = this.terminal;
    if (cols !== terminal.cols || rows !== terminal.rows) {
      terminal.resize(cols, rows);
      this.cachedCols = cols;
      this.rowsCache = new Array(rows).fill(null);
    }
    this.deps.send({ type: 'geometry', geometry: { cols, rows }, cellMetrics: this.cellMetrics });
    this.requestPaint(true);
  }

  private requestScroll(id: number, lines: number, column?: number, row?: number): void {
    if (!this.socket || this.socket.readyState > 1) {
      this.failScroll(id, 503);
      return;
    }
    if (!this.attached) {
      this.pendingScrolls.push({ type: 'scroll', id, lines, ...(column !== undefined ? { column } : {}), ...(row !== undefined ? { row } : {}) });
      return;
    }
    this.dispatchScroll({ type: 'scroll', id, lines, ...(column !== undefined ? { column } : {}), ...(row !== undefined ? { row } : {}) });
  }

  private requestScrollSync(id?: number): void {
    if (!this.socket || this.socket.readyState > 1) {
      this.failScroll(id, 503);
      return;
    }
    if (!this.attached) {
      this.pendingScrolls.push(id === undefined ? { type: 'scroll_sync' } : { type: 'scroll_sync', id });
      return;
    }
    this.dispatchScroll(id === undefined ? { type: 'scroll_sync' } : { type: 'scroll_sync', id });
  }

  private dispatchScroll(
    request:
      | { type: 'scroll'; id: number; lines: number; column?: number; row?: number }
      | { type: 'scroll_sync'; id?: number },
  ): void {
    if (!this.capabilities.wsScroll) {
      this.sendScrollError(request.id, 501, '终端 WebSocket 不支持滚动，请使用 HTTP 回退。');
      return;
    }
    if (request.id !== undefined) this.outstandingScrollIds.add(request.id);
    const sent = this.sendJson(request.type === 'scroll'
      ? {
        kind: 'scroll',
        id: request.id,
        lines: request.lines,
        ...(request.column !== undefined ? { column: request.column } : {}),
        ...(request.row !== undefined ? { row: request.row } : {}),
      }
      : request.id === undefined ? { kind: 'scroll_sync' } : { kind: 'scroll_sync', id: request.id });
    if (!sent && request.id !== undefined) {
      this.outstandingScrollIds.delete(request.id);
      this.failScroll(request.id, 503);
    }
  }

  private flushPendingScrolls(): void {
    const queued = this.pendingScrolls.splice(0);
    for (const request of queued) this.dispatchScroll(request);
  }

  private failScrolls(statusCode: number, message: string): void {
    const queued = this.pendingScrolls.splice(0);
    for (const request of queued) this.sendScrollError(request.id, statusCode, message);
    for (const id of this.outstandingScrollIds) this.sendScrollError(id, statusCode, message);
    this.outstandingScrollIds.clear();
  }

  private failScroll(id: number | undefined, statusCode: number): void {
    this.sendScrollError(id, statusCode, '终端连接已断开，请稍后重试。');
  }

  private sendScrollError(id: number | undefined, statusCode: number, message: string): void {
    this.deps.send({ type: 'scroll_error', id, message, statusCode });
  }

  private copySelection(requestId: number): void {
    const text = this.selection
      ? extractSelectionText(
        this.selection,
        this.rowsCache,
        this.terminal?.cols ?? 0,
        this.textAt,
        row => this.terminal?.isRowWrapped(row) ?? false,
      )
      : '';
    this.deps.send({ type: 'selection_text', requestId, text });
  }

  private queryLink(requestId: number, col: number, row: number): void {
    const terminal = this.terminal;
    if (!terminal) {
      this.deps.send({ type: 'link_result', requestId, url: null });
      return;
    }
    const hyperlink = terminal.getHyperlinkUri(row, col);
    if (hyperlink) {
      this.deps.send({
        type: 'link_result',
        requestId,
        url: hyperlink,
        range: { anchor: { row, column: col }, focus: { row, column: col } },
      });
      return;
    }
    const mapped = rowTextWithColumns(this.rowsCache[row] ?? null, terminal.cols, this.textAt, row);
    const textIndex = mapped.columns.indexOf(col);
    const found = textIndex >= 0 ? findLinkAt(mapped.text, textIndex) : null;
    if (!found) {
      this.deps.send({ type: 'link_result', requestId, url: null });
      return;
    }
    this.deps.send({
      type: 'link_result',
      requestId,
      url: found.url.startsWith('www.') ? `https://${found.url}` : found.url,
      range: {
        anchor: { row, column: mapped.columns[found.start] ?? col },
        focus: { row, column: mapped.columns[found.end] ?? col },
      },
    });
  }

  private sendInput(data: string): void {
    if (!data) return;
    this.sendJson({ kind: 'input', data });
  }

  private sendJson(frame: Record<string, unknown>): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      // The socket closed between the guard and the send; reconnect handles it.
      return false;
    }
  }
}

export type { MainToWorkerMessage };
