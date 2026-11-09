/**
 * Wire protocol for the read-only mirror of a terminal-browser pane.
 *
 * A browser pane opens a WebSocket to
 * `/api/browser-panes/:paneId/live?ticket=...`.
 * JSON messages are control events; binary messages are JPEG screencast frames.
 * There are no client-to-server commands: the mirror never injects input.
 */

import type { BrowserPane } from './types.js';

export interface BrowserPaneViewport { width: number; height: number }

export type BrowserPaneEvent =
  /** The CDP connection is up and a first frame follows immediately. */
  | { type: 'ready'; pane: BrowserPane; viewport: BrowserPaneViewport }
  /** The pane is no longer available or the CDP connection dropped. */
  | { type: 'state'; live: boolean; message?: string }
  | { type: 'error'; message: string };

export const BROWSER_PANE_LIMITS = {
  /** A 944x1000 quality-80 frame is about 24 KB; reject anything pathological. */
  maxFrameBytes: 4 * 1024 * 1024,
  maxViewportWidth: 4096,
  maxViewportHeight: 4096,
  /** The first screenshot is requested before the screencast starts. */
  firstFrameTimeoutMs: 5000,
} as const;
