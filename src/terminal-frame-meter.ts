/**
 * Terminal output-frame meter.
 *
 * Engines report frames explicitly: the worker host batches its paints, and the
 * main-thread session counts each output frame it writes. Nothing here decorates
 * `window.WebSocket`; every socket parses its own frames, once.
 *
 * The count is content updates, not animation frames. Ghostty's render loop
 * runs on every rAF tick (120 on a ProMotion display) even when nothing
 * changed; that number would overstate what the user sees.
 */

const counts = new Map<string, number>();

/** Count output frames that actually reached this pane. */
export function recordTerminalFrames(paneId: string, count = 1): void {
  if (!paneId || !Number.isFinite(count) || count <= 0) return;
  counts.set(paneId, (counts.get(paneId) ?? 0) + count);
}

/** Take the frames that arrived since the previous sample for this pane. */
export function takeTerminalFrames(paneId: string): number {
  const frames = counts.get(paneId) ?? 0;
  counts.set(paneId, 0);
  return frames;
}
