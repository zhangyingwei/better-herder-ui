/**
 * Typed protocol between the main thread and the offscreen terminal worker.
 *
 * The worker owns the WebSocket, the Ghostty WASM parser and the WebGL2
 * renderer. The main thread only forwards user input, measurements and
 * scroll requests, and receives coarse state (cursor, modes, frames, text)
 * at a rate that is safe to hand back to React.
 */
import type { TerminalCapabilities, TerminalGrid } from '../../shared/terminal-pane';
import type { TerminalScrollState } from '../../shared/terminal-scroll';

export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

/** One @font-face slice the worker must register before its first paint. */
export interface WorkerFontDescriptor {
  family: string;
  /** Absolute URL (or a `url(...)`-ready source accepted by FontFace). */
  src: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
}

export interface CellMetrics {
  /** Advance width in CSS px (fractional). */
  width: number;
  /** Row height in CSS px (fractional). */
  height: number;
  /** Baseline within the row in CSS px. */
  baseline: number;
}

export interface SurfaceSize {
  /** Backing-store width in device px. */
  width: number;
  /** Backing-store height in device px. */
  height: number;
}

export type TerminalMouseTracking = 'none' | 'x10' | 'normal' | 'button' | 'any';
export type TerminalMouseFormat = 'x10' | 'utf8' | 'sgr';

export interface TerminalModes {
  applicationCursor: boolean;
  bracketedPaste: boolean;
  mouseTracking: TerminalMouseTracking;
  mouseFormat: TerminalMouseFormat;
  focusEvents: boolean;
  kittyFlags: number;
}

export interface SelectionPoint {
  /** 0-based viewport column. */
  column: number;
  /** 0-based viewport row. */
  row: number;
}

export type SelectionUnit = 'cell' | 'word' | 'line';

export interface SelectionRange {
  anchor: SelectionPoint;
  focus: SelectionPoint;
  /** Word/line expansion requested by a double/triple click. */
  unit?: SelectionUnit;
}

export interface WorkerInitPayload {
  sessionId: string;
  wsUrl: string;
  wasmUrl: string;
  dpr: number;
  fontSize: number;
  lineHeight: number;
  padding: number;
  fontFamily: string;
  /** Desktop-only MiSans Terminal weight calibration for CJK glyphs. */
  cjkCalibration: boolean;
  theme: TerminalTheme;
  fonts: WorkerFontDescriptor[];
  initialViewport: TerminalGrid;
  cellMetrics: CellMetrics;
  surfaceSize: SurfaceSize;
  cursorBlink: boolean;
  reconnectDelayMs: number;
  /**
   * When true, the worker asks the host (`reconnect_needed`) for a fresh WS URL
   * before reconnecting, so expired tickets are rotated automatically.
   */
  refreshUrlOnReconnect?: boolean;
}

export type MainToWorkerMessage =
  | { type: 'init'; payload: WorkerInitPayload; canvas: OffscreenCanvas }
  | {
    type: 'resize';
    surfaceSize: SurfaceSize;
    dpr: number;
    cellMetrics: CellMetrics;
    proposal: TerminalGrid;
  }
  | { type: 'input'; data: string }
  | { type: 'scroll'; id: number; lines: number; column?: number; row?: number }
  | { type: 'scroll_sync'; id?: number }
  | { type: 'selection_set'; range: SelectionRange | null }
  | { type: 'selection_copy'; requestId: number }
  | { type: 'link_query'; requestId: number; col: number; row: number }
  | { type: 'hover_link'; hyperlinkId: number; range: SelectionRange | null }
  | { type: 'focus'; focused: boolean }
  | { type: 'reconnect'; wsUrl: string }
  | { type: 'dispose' };

export interface CursorState {
  x: number;
  y: number;
  visible: boolean;
}

export type WorkerToMainMessage =
  | { type: 'ready'; backend: 'worker-webgl2' }
  /** Server capabilities from `attached`, so the pane can pick the scroll channel. */
  | { type: 'attached'; capabilities: TerminalCapabilities }
  /** The socket closed; the main thread must stop treating the session as attached. */
  | { type: 'detached' }
  /** The worker is ready to reconnect and needs a fresh WS URL (with a fresh ticket). */
  | { type: 'reconnect_needed' }
  | { type: 'geometry'; geometry: TerminalGrid; cellMetrics: CellMetrics }
  | { type: 'cursor'; x: number; y: number; visible: boolean }
  | ({ type: 'modes' } & TerminalModes)
  | { type: 'scroll_state'; id?: number; state: TerminalScrollState }
  | { type: 'scroll_error'; id?: number; message: string; statusCode?: number }
  | { type: 'selection_text'; requestId: number; text: string }
  | { type: 'link_result'; requestId: number; url: string | null; range?: SelectionRange }
  | { type: 'title'; title: string }
  /** Batched paint counter; never one message per frame. */
  | { type: 'frame_batch'; frames: number; renderMs?: number }
  | { type: 'exit'; code: number | null }
  | { type: 'error'; message: string }
  | { type: 'fallback'; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function positiveSafeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined;
  return value;
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

export function normalizeSelectionPoint(value: unknown): SelectionPoint | undefined {
  if (!isRecord(value)) return undefined;
  const column = nonNegativeInteger(value.column);
  const row = nonNegativeInteger(value.row);
  if (column === undefined || row === undefined) return undefined;
  return { column, row };
}

export function normalizeSelectionRange(value: unknown): SelectionRange | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const anchor = normalizeSelectionPoint(value.anchor);
  const focus = normalizeSelectionPoint(value.focus);
  if (!anchor || !focus) return undefined;
  const unit = value.unit === 'word' || value.unit === 'line' ? value.unit : undefined;
  return unit ? { anchor, focus, unit } : { anchor, focus };
}

export function normalizeCellMetrics(value: unknown): CellMetrics | undefined {
  if (!isRecord(value)) return undefined;
  const width = finiteNumber(value.width);
  const height = finiteNumber(value.height);
  const baseline = finiteNumber(value.baseline);
  if (width === undefined || height === undefined || baseline === undefined) return undefined;
  if (width <= 0 || height <= 0 || baseline < 0) return undefined;
  return { width, height, baseline };
}

export function parseMainToWorkerMessage(value: unknown): MainToWorkerMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  switch (value.type) {
    case 'init':
      return isRecord(value.payload) && value.canvas != null
        ? { type: 'init', payload: value.payload as unknown as WorkerInitPayload, canvas: value.canvas as OffscreenCanvas }
        : null;
    case 'resize': {
      const surfaceSize = isRecord(value.surfaceSize) ? value.surfaceSize : undefined;
      const width = surfaceSize ? finiteNumber(surfaceSize.width) : undefined;
      const height = surfaceSize ? finiteNumber(surfaceSize.height) : undefined;
      const dpr = finiteNumber(value.dpr);
      const cellMetrics = normalizeCellMetrics(value.cellMetrics);
      const proposal = isRecord(value.proposal) ? value.proposal : undefined;
      const cols = proposal ? finiteNumber(proposal.cols) : undefined;
      const rows = proposal ? finiteNumber(proposal.rows) : undefined;
      if (width === undefined || height === undefined || dpr === undefined || !cellMetrics || cols === undefined || rows === undefined) return null;
      return {
        type: 'resize',
        surfaceSize: { width, height },
        dpr,
        cellMetrics,
        proposal: { cols, rows },
      };
    }
    case 'input':
      return typeof value.data === 'string' ? { type: 'input', data: value.data } : null;
    case 'scroll': {
      const id = positiveSafeInteger(value.id);
      const lines = finiteNumber(value.lines);
      if (id === undefined || lines === undefined) return null;
      const column = finiteNumber(value.column);
      const row = finiteNumber(value.row);
      return {
        type: 'scroll',
        id,
        lines,
        ...(column !== undefined ? { column } : {}),
        ...(row !== undefined ? { row } : {}),
      };
    }
    case 'scroll_sync': {
      if (value.id === undefined) return { type: 'scroll_sync' };
      const id = positiveSafeInteger(value.id);
      return id === undefined ? null : { type: 'scroll_sync', id };
    }
    case 'selection_set': {
      const range = normalizeSelectionRange(value.range);
      if (range === undefined) return null;
      return { type: 'selection_set', range };
    }
    case 'selection_copy': {
      const requestId = positiveSafeInteger(value.requestId);
      return requestId === undefined ? null : { type: 'selection_copy', requestId };
    }
    case 'link_query': {
      const requestId = positiveSafeInteger(value.requestId);
      const col = nonNegativeInteger(value.col);
      const row = nonNegativeInteger(value.row);
      if (requestId === undefined || col === undefined || row === undefined) return null;
      return { type: 'link_query', requestId, col, row };
    }
    case 'hover_link': {
      const hyperlinkId = finiteNumber(value.hyperlinkId);
      const range = normalizeSelectionRange(value.range);
      if (hyperlinkId === undefined || range === undefined) return null;
      return { type: 'hover_link', hyperlinkId, range };
    }
    case 'focus':
      return typeof value.focused === 'boolean' ? { type: 'focus', focused: value.focused } : null;
    case 'reconnect':
      return typeof value.wsUrl === 'string' && value.wsUrl.length > 0
        ? { type: 'reconnect', wsUrl: value.wsUrl }
        : null;
    case 'dispose':
      return { type: 'dispose' };
    default:
      return null;
  }
}
