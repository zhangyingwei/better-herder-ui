import { TERMINAL_SCROLL_MAX_LINES, type TerminalScrollState } from './terminal-scroll.js';

/**
 * The wire protocol between the workbench's terminal view and its server.
 *
 * It extends the session protocol used by the Ghostty browser terminal
 * (`@gkoreli/ghostty-vt-js`): the client proposes a grid, the server decides it
 * and is the only writer of the terminal's size; output and geometry travel in
 * one ordered stream. Clients that advertise `capabilities` can additionally
 * receive binary UTF-8 output frames and send logical scroll requests directly
 * over the open terminal WebSocket without HTTP round-trips.
 */
export interface TerminalGrid {
  cols: number;
  rows: number;
}

export interface TerminalCapabilities {
  /** Server handles `{ kind: 'scroll' | 'scroll_sync' }` frames over the terminal WebSocket. */
  wsScroll?: boolean;
  /** Server sends live output as binary WebSocket frames (`[0x01, ...utf8Bytes]`). */
  binaryOutput?: boolean;
}

/** First byte of a binary WebSocket frame carrying raw UTF-8 VT output bytes. */
export const TERMINAL_BINARY_OUTPUT_TAG = 0x01;

export type TerminalClientFrame =
  | { kind: 'attach'; sessionId: string; viewport: TerminalGrid; capabilities?: TerminalCapabilities }
  | { kind: 'viewport'; viewport: TerminalGrid }
  | { kind: 'input'; data: string }
  | { kind: 'scroll'; id: number; lines: number; column?: number; row?: number }
  | { kind: 'scroll_sync'; id?: number }
  | { kind: 'kill' };

export type TerminalServerFrame =
  | { kind: 'attached'; sessionId: string; geometry: TerminalGrid; replay: string; capabilities?: TerminalCapabilities }
  | { kind: 'geometry'; geometry: TerminalGrid }
  | { kind: 'output'; data: string }
  | { kind: 'scroll_state'; id?: number; state: TerminalScrollState }
  | { kind: 'scroll_error'; id?: number; message: string; statusCode?: number }
  | { kind: 'exit'; code: number | null }
  | { kind: 'error'; message: string };

/** A grid the terminal session will accept; keeps a bad measurement from breaking the stream. */
export function normalizeTerminalGrid(value: unknown): TerminalGrid | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.cols !== 'number' || typeof record.rows !== 'number') return undefined;
  if (!Number.isFinite(record.cols) || !Number.isFinite(record.rows)) return undefined;
  return {
    cols: Math.min(500, Math.max(20, Math.floor(record.cols))),
    rows: Math.min(300, Math.max(5, Math.floor(record.rows))),
  };
}

/** Parse optional capability flags advertised on `attach`. */
export function normalizeTerminalCapabilities(value: unknown): TerminalCapabilities | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const capabilities: TerminalCapabilities = {};
  if (record.wsScroll === true) capabilities.wsScroll = true;
  if (record.binaryOutput === true) capabilities.binaryOutput = true;
  return capabilities.wsScroll || capabilities.binaryOutput ? capabilities : undefined;
}

/** Wrap raw UTF-8 VT output bytes in a tagged binary WebSocket frame. */
export function encodeBinaryTerminalOutput(chunk: Uint8Array): Uint8Array {
  const frame = new Uint8Array(chunk.byteLength + 1);
  frame[0] = TERMINAL_BINARY_OUTPUT_TAG;
  frame.set(chunk, 1);
  return frame;
}

/** Unwrap a tagged binary terminal output frame; returns undefined for unknown tags. */
export function decodeBinaryTerminalOutput(frame: Uint8Array): Uint8Array | undefined {
  if (frame.byteLength < 1 || frame[0] !== TERMINAL_BINARY_OUTPUT_TAG) return undefined;
  return frame.subarray(1);
}

function positiveSafeId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function cellCoordinate(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000 ? value : undefined;
}

/** Parse one browser frame, rejecting anything outside the small protocol. */
export function parseTerminalClientFrame(value: unknown): TerminalClientFrame | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const frame = value as Record<string, unknown>;
  if (frame.kind === 'attach') {
    const viewport = normalizeTerminalGrid(frame.viewport);
    if (!viewport || typeof frame.sessionId !== 'string' || frame.sessionId.length > 200) return undefined;
    const capabilities = normalizeTerminalCapabilities(frame.capabilities);
    return capabilities
      ? { kind: 'attach', sessionId: frame.sessionId, viewport, capabilities }
      : { kind: 'attach', sessionId: frame.sessionId, viewport };
  }
  if (frame.kind === 'viewport') {
    const viewport = normalizeTerminalGrid(frame.viewport);
    return viewport ? { kind: 'viewport', viewport } : undefined;
  }
  if (frame.kind === 'input') {
    if (typeof frame.data !== 'string' || frame.data.length > 256 * 1024) return undefined;
    return { kind: 'input', data: frame.data };
  }
  if (frame.kind === 'scroll') {
    const id = positiveSafeId(frame.id);
    if (id === undefined) return undefined;
    const lines = frame.lines;
    if (typeof lines !== 'number' || !Number.isInteger(lines) || Math.abs(lines) > TERMINAL_SCROLL_MAX_LINES) return undefined;
    const parsed: Extract<TerminalClientFrame, { kind: 'scroll' }> = { kind: 'scroll', id, lines };
    if (frame.column !== undefined) {
      const column = cellCoordinate(frame.column);
      if (column === undefined) return undefined;
      parsed.column = column;
    }
    if (frame.row !== undefined) {
      const row = cellCoordinate(frame.row);
      if (row === undefined) return undefined;
      parsed.row = row;
    }
    return parsed;
  }
  if (frame.kind === 'scroll_sync') {
    if (frame.id === undefined) return { kind: 'scroll_sync' };
    const id = positiveSafeId(frame.id);
    return id === undefined ? undefined : { kind: 'scroll_sync', id };
  }
  if (frame.kind === 'kill') return { kind: 'kill' };
  return undefined;
}
