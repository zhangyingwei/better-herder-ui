/**
 * Scroll protocol shared by the workbench and its server.
 *
 * The server reads the pane's position from Herdr and moves it only through
 * Herdr's own viewport, so a state is always an answer about the real pane, not
 * a guess from the browser mirror. Gestures are expressed as whole lines:
 * positive means newer output (down), negative means older output (up).
 */
export interface TerminalScrollState {
  mode: 'history' | 'application' | 'unavailable';
  offsetFromBottom: number;
  maxOffsetFromBottom: number;
  viewportRows: number;
  /** Herdr chooses the live mouse/alternate-scroll encoding; these offsets describe host history only. */
  applicationInput?: 'herdr';
  message?: string;
}

export interface TerminalScrollRequest {
  /** Integer; positive scrolls toward newer output, negative toward history. */
  lines: number;
  /** Optional 1-based terminal cell column. */
  column?: number;
  /** Optional 1-based terminal cell row. */
  row?: number;
}

/** One request may move at most 2000 lines; the client merges gestures within this range. */
export const TERMINAL_SCROLL_MAX_LINES = 2000;
