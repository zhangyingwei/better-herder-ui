/**
 * Wire protocol for the interactive remote browser.
 *
 * A panel opens a WebSocket to `/api/browser/:panelId/live?ticket=...`.
 * Control messages are JSON; screencast frames are binary JPEG messages.
 * The server owns the Chromium page; the client owns rendering and input capture.
 */

export type BrowserViewport = { width: number; height: number };
export type BrowserButton = 'left' | 'middle' | 'right';
export type BrowserTouchAction = 'start' | 'move' | 'end' | 'cancel';
export type BrowserStatus = 'loading' | 'idle' | 'error';
export type BrowserDialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload';
export interface BrowserPageInfo { id: string; title: string; url: string }

export interface BrowserTouchPoint { x: number; y: number }

export type BrowserCommand =
  /** First message on a connection: create or reattach the panel's page and open a URL. */
  | { type: 'open'; url: string; viewport: BrowserViewport }
  | { type: 'navigate'; url: string }
  | { type: 'history'; action: 'back' | 'forward' | 'reload' | 'stop' }
  | { type: 'resize'; viewport: BrowserViewport }
  | {
    type: 'pointer'; action: 'move' | 'down' | 'up'; x: number; y: number; button: BrowserButton; clickCount: number;
    /** Bitmask of buttons still held (left 1, right 2, middle 4); required for drag and selection. */
    buttons?: number;
    /** Alt 1, Ctrl 2, Meta 4, Shift 8. */
    modifiers?: number;
  }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: number }
  | {
    type: 'key'; action: 'down' | 'up';
    key: string; code: string; keyCode: number; location: number;
    /** Present on key down for keys that insert text (printable characters). */
    text?: string;
    altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat: boolean;
  }
  /** IME composition, paste, or a mobile keyboard that only reports text input. */
  | { type: 'text'; text: string }
  | { type: 'touch'; action: BrowserTouchAction; points: BrowserTouchPoint[] }
  /** Answer the pending alert/confirm/prompt shown by the page. */
  | { type: 'dialog'; id: number; accept: boolean; text?: string }
  /** Switch the canvas to another page opened with window.open / target=_blank, or close it. */
  | { type: 'page'; action: 'switch' | 'close'; id: string }
  /** Hand staged uploads to the page's pending file chooser; an empty list cancels it. */
  | { type: 'files'; ids: string[] };

export type BrowserEvent =
  /** The page is ready and frames are about to stream. */
  | { type: 'ready'; url: string; title: string; viewport: BrowserViewport; canGoBack: boolean; canGoForward: boolean }
  /** The screencast dimensions changed (resize or first frame). */
  | { type: 'meta'; viewport: BrowserViewport }
  | { type: 'state'; status: BrowserStatus; url?: string; title?: string; canGoBack?: boolean; canGoForward?: boolean; message?: string }
  | { type: 'error'; message: string }
  /** Pages in this panel's browser context; the canvas follows activeId. */
  | { type: 'pages'; pages: BrowserPageInfo[]; activeId: string }
  /** The page is blocked on a JavaScript dialog until the client answers. */
  | { type: 'dialog'; id: number; dialogType: BrowserDialogType; message: string; defaultValue?: string; pageId?: string }
  /** The page asked the user to pick files. */
  | { type: 'filechooser'; multiple: boolean }
  /** A download finished in the remote browser and is ready to fetch. */
  | { type: 'download'; id: string; name: string };

export const BROWSER_LIMITS = {
  minWidth: 240,
  maxWidth: 2560,
  minHeight: 240,
  maxHeight: 2160,
  maxText: 128 * 1024,
  maxUrl: 4096,
} as const;
