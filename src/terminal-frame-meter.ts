/**
 * Terminal output-frame meter.
 *
 * ghostty-vt-js owns its WebSocket internally, so the component has no handle
 * to observe the stream. This decorates the constructor once: sockets whose URL
 * is a pane terminal are watched, and every `output` frame increments that
 * pane's counter. Messages still reach the terminal unchanged.
 *
 * The count is content updates, not animation frames. Ghostty's render loop
 * calls its timing hook on every rAF tick (120fps on a ProMotion display) even
 * when nothing changed; that number would overstate what the user sees.
 */

const counts = new Map<string, number>();
let installed = false;

/** The decoded pane id in `/api/panes/<id>/terminal`, or undefined for other URLs. */
export function terminalPaneId(url: string): string | undefined {
  const match = /\/api\/panes\/([^/?#]+)\/terminal(?:[?#]|$)/.exec(url);
  if (!match) return undefined;
  try { return decodeURIComponent(match[1]); } catch { return undefined; }
}

/**
 * Install the meter. Safe to call more than once, and a no-op without a DOM
 * (the test runner imports this module under Node).
 */
export function terminalFrameMeter(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const Original = window.WebSocket;
  class MeteredWebSocket extends Original {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const paneId = terminalPaneId(String(url));
      if (!paneId) return;
      this.addEventListener('message', event => {
        if (typeof event.data !== 'string') return;
        try {
          if ((JSON.parse(event.data) as { kind?: string }).kind === 'output') {
            counts.set(paneId, (counts.get(paneId) ?? 0) + 1);
          }
        } catch { /* a malformed frame is not a frame we can count */ }
      });
    }
  }
  window.WebSocket = MeteredWebSocket as unknown as typeof WebSocket;
}

/** Take the frames that arrived since the previous sample for this pane. */
export function takeTerminalFrames(paneId: string): number {
  const frames = counts.get(paneId) ?? 0;
  counts.set(paneId, 0);
  return frames;
}

terminalFrameMeter();
