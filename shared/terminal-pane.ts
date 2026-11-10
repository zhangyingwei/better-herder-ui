/**
 * The wire protocol between the workbench's terminal view and its server.
 *
 * It is the session protocol used by the Ghostty browser terminal
 * (`@gkoreli/ghostty-vt-js`): the client proposes a grid, the server decides it
 * and is the only writer of the terminal's size; output and geometry travel in
 * one ordered stream. Input and output are byte-exact latin1 strings, so a
 * keystroke or an ANSI sequence survives JSON unchanged.
 */
export interface TerminalGrid {
  cols: number;
  rows: number;
}

export type TerminalClientFrame =
  | { kind: 'attach'; sessionId: string; viewport: TerminalGrid }
  | { kind: 'viewport'; viewport: TerminalGrid }
  | { kind: 'input'; data: string }
  | { kind: 'kill' };

export type TerminalServerFrame =
  | { kind: 'attached'; sessionId: string; geometry: TerminalGrid; replay: string }
  | { kind: 'geometry'; geometry: TerminalGrid }
  | { kind: 'output'; data: string }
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

/** Parse one browser frame, rejecting anything outside the small protocol. */
export function parseTerminalClientFrame(value: unknown): TerminalClientFrame | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const frame = value as Record<string, unknown>;
  if (frame.kind === 'attach') {
    const viewport = normalizeTerminalGrid(frame.viewport);
    if (!viewport || typeof frame.sessionId !== 'string' || frame.sessionId.length > 200) return undefined;
    return { kind: 'attach', sessionId: frame.sessionId, viewport };
  }
  if (frame.kind === 'viewport') {
    const viewport = normalizeTerminalGrid(frame.viewport);
    return viewport ? { kind: 'viewport', viewport } : undefined;
  }
  if (frame.kind === 'input') {
    if (typeof frame.data !== 'string' || frame.data.length > 256 * 1024) return undefined;
    return { kind: 'input', data: frame.data };
  }
  if (frame.kind === 'kill') return { kind: 'kill' };
  return undefined;
}
