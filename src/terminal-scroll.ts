/**
 * Page-key scrolling for Agent TUIs.
 *
 * Agent CLIs repaint their whole viewport with absolute cursor moves and emit
 * no line feeds, so the terminal's own scrollback stays empty (verified against
 * Claude Code's live stream: zero `\n`/`\r` frames). They do understand
 * PageUp/PageDown, and one key scrolls about half a viewport.
 *
 * Mapping one half-viewport of finger/wheel travel to one key makes the content
 * follow the gesture 1:1. The old fixed 100/120px threshold sent a page per
 * 100px, so a normal wheel notch jumped half a screen and fast swipes dropped
 * their remainder.
 */

/** Distance that earns one PageUp/PageDown: half the visible terminal, with a floor for tiny panes. */
export function terminalPageStep(viewportHeight: number): number {
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 240;
  return Math.max(84, Math.round(height / 2));
}

export interface TerminalPageBatch {
  /** Whole pages to send; the sign says direction (positive = toward newer output). */
  pages: number;
  /** Travel not yet spent, so the next move continues from the same place. */
  remainder: number;
}

/**
 * How many whole pages a scroll distance contains.
 *
 * The remainder is carried, not discarded, so a gesture that ends mid-step is
 * finished by the next one instead of feeling like it hit a dead zone. The cap
 * keeps one pathological event from queueing a storm of keys; the unconsumed
 * distance still stays in the accumulator for the following events.
 */
export function takeTerminalPages(distance: number, step: number, maxPages = 12): TerminalPageBatch {
  if (!Number.isFinite(distance) || distance === 0) {
    return { pages: 0, remainder: Number.isFinite(distance) ? distance : 0 };
  }
  const safeStep = Number.isFinite(step) && step >= 24 ? step : 84;
  const whole = Math.trunc(distance / safeStep);
  const pages = Math.max(-maxPages, Math.min(maxPages, whole));
  return { pages, remainder: distance - pages * safeStep };
}
