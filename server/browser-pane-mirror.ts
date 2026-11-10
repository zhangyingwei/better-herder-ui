/**
 * Read-only mirror of a terminal-browser pane.
 *
 * The workbench never drives the browser: this module speaks the readonly
 * half of CDP (`Page.*`, plus one `Runtime` binding that only observes the
 * page's own mouse events). There is deliberately no `Input.*` call and the
 * client socket carries no commands, so nothing here can act on the page.
 */

import { WebSocket } from 'ws';
import { BROWSER_PANE_LIMITS, type BrowserPaneEvent, type BrowserPaneViewport } from '../shared/browser-pane.js';
import type { BrowserPane } from '../shared/types.js';

interface CdpTarget { id?: unknown; type?: unknown; title?: unknown; url?: unknown; webSocketDebuggerUrl?: unknown }

interface LayoutMetrics {
  cssVisualViewport?: { clientWidth?: unknown; clientHeight?: unknown };
  visualViewport?: { clientWidth?: unknown; clientHeight?: unknown };
  cssLayoutViewport?: { clientWidth?: unknown; clientHeight?: unknown };
  layoutViewport?: { clientWidth?: unknown; clientHeight?: unknown };
}

export interface BrowserPaneMirrorOptions {
  /** Test seam; the default asks the pane's own CDP port. */
  fetchTargets?: (port: number, timeoutMs: number) => Promise<CdpTarget[]>;
  firstFrameTimeoutMs?: number;
  maxFrameBytes?: number;
  /** Skip a frame when the client is this far behind, like the preview browser does. */
  maxBufferedBytes?: number;
}

const JPEG_QUALITY = 80;
const FIRST_FRAME_TIMEOUT_MS = BROWSER_PANE_LIMITS.firstFrameTimeoutMs;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const CDP_REQUEST_TIMEOUT_MS = 10_000;
/** A page-level binding: the injected listener only reports coordinates. */
const CURSOR_BINDING = '__betterHerdrCursor';
const CURSOR_THROTTLE_MS = 32;
const CURSOR_SCRIPT = `(() => {
  try {
    if (window.top !== window) return;
    if (window.__betterHerdrCursorCleanup) window.__betterHerdrCursorCleanup();
    const send = (event) => {
      const binding = window.__betterHerdrCursor;
      if (typeof binding !== 'function') return;
      const width = Math.max(1, window.innerWidth || 0);
      const height = Math.max(1, window.innerHeight || 0);
      try {
        binding(JSON.stringify({
          action: event.type,
          x: Math.max(0, Math.min(1, event.clientX / width)),
          y: Math.max(0, Math.min(1, event.clientY / height)),
        }));
      } catch (_) {}
    };
    const types = ['mousemove', 'mousedown', 'mouseup', 'click'];
    for (const type of types) window.addEventListener(type, send, { capture: true, passive: true });
    window.__betterHerdrCursorCleanup = () => {
      for (const type of types) window.removeEventListener(type, send, { capture: true });
      delete window.__betterHerdrCursorCleanup;
    };
  } catch (_) {}
})();`;

export interface CursorObservation { action: 'move' | 'down' | 'up' | 'click'; x: number; y: number }

/** Validate one binding payload; anything the page invents is ignored. */
export function parseCursorPayload(payload: unknown): CursorObservation | undefined {
  if (typeof payload !== 'string') return undefined;
  let value: { action?: unknown; x?: unknown; y?: unknown };
  try { value = JSON.parse(payload); } catch { return undefined; }
  const action = value.action;
  const mapped = action === 'mousemove' ? 'move' : action === 'mousedown' ? 'down' : action === 'mouseup' ? 'up' : action === 'click' ? 'click' : undefined;
  if (!mapped) return undefined;
  const x = typeof value.x === 'number' && Number.isFinite(value.x) ? Math.min(1, Math.max(0, value.x)) : -1;
  const y = typeof value.y === 'number' && Number.isFinite(value.y) ? Math.min(1, Math.max(0, value.y)) : -1;
  if (x < 0 || y < 0) return undefined;
  return { action: mapped, x, y };
}

async function fetchTargets(port: number, timeoutMs: number): Promise<CdpTarget[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`浏览器 CDP 返回 ${response.status}`);
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error('浏览器 CDP 返回了无法识别的页面列表');
  return value.filter((item): item is CdpTarget => Boolean(item) && typeof item === 'object');
}

/** Prefer the page whose title matches the pane; otherwise the first page target. */
export function chooseTarget(targets: readonly CdpTarget[], pane: BrowserPane): CdpTarget | undefined {
  const pages = targets.filter(target => target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string' && target.webSocketDebuggerUrl);
  return pages.find(target => typeof target.title === 'string' && target.title === pane.title)
    ?? pages.find(target => typeof target.url === 'string' && target.url === pane.url)
    ?? pages[0];
}

function positive(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max ? Math.round(value) : 0;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * The CDP page list comes from a local port, but whichever process owns that port
 * can answer it. Only connect back to the same loopback port the pane advertised;
 * anything else would let that process point the server at an arbitrary `ws://` host.
 */
export function trustedCdpTargetUrl(value: unknown, cdpPort: number): string | undefined {
  if (typeof value !== 'string' || !Number.isInteger(cdpPort) || cdpPort <= 0) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== 'ws:') return undefined;
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return undefined;
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port !== cdpPort) return undefined;
  return url.toString();
}

/**
 * `Page.startScreencast` sizes frames from the visual viewport, which on a
 * zoomed page (terminal-browser zooms to its terminal cell size) differs from
 * the `css*` viewport. The non-CSS fields match the screenshot's pixel size,
 * so they must win; the CSS fields are only a fallback for old Chromium.
 */
export function viewportFromMetrics(metrics: LayoutMetrics | undefined): BrowserPaneViewport | undefined {
  if (!metrics) return undefined;
  const candidates = [metrics.visualViewport, metrics.layoutViewport, metrics.cssVisualViewport, metrics.cssLayoutViewport];
  for (const candidate of candidates) {
    const width = positive(candidate?.clientWidth, BROWSER_PANE_LIMITS.maxViewportWidth);
    const height = positive(candidate?.clientHeight, BROWSER_PANE_LIMITS.maxViewportHeight);
    if (width && height) return { width, height };
  }
  return undefined;
}

/**
 * Read the frame size from a JPEG's SOF marker. Only used when CDP omits layout
 * metrics; the width and height sit after the precision byte in every SOF.
 */
export function jpegSize(frame: Buffer): BrowserPaneViewport | undefined {
  if (frame.length < 4 || frame[0] !== 0xff || frame[1] !== 0xd8) return undefined;
  let offset = 2;
  while (offset + 9 <= frame.length) {
    if (frame[offset] !== 0xff) { offset++; continue; }
    const marker = frame[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > frame.length) break;
    const length = frame.readUInt16BE(offset);
    if (length < 2) break;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 7 > frame.length) break;
      const height = frame.readUInt16BE(offset + 3);
      const width = frame.readUInt16BE(offset + 5);
      return width && height ? { width, height } : undefined;
    }
    offset += length;
  }
  return undefined;
}

interface Waiter { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

/** Minimal CDP client over one page target's WebSocket. */
class CdpConnection {
  private nextId = 1;
  private closed = false;
  private readonly waiting = new Map<number, Waiter>();
  private readonly listeners = new Set<(method: string, params: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', raw => this.receive(raw.toString()));
    socket.on('close', () => this.dropped());
    socket.on('error', () => this.dropped());
  }

  static connect(url: string, timeoutMs: number): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { handshakeTimeout: timeoutMs });
      const timer = setTimeout(() => {
        socket.terminate();
        reject(new Error('浏览器 CDP 连接超时'));
      }, timeoutMs);
      timer.unref?.();
      socket.once('open', () => { clearTimeout(timer); resolve(new CdpConnection(socket)); });
      socket.once('error', error => { clearTimeout(timer); reject(error); });
    });
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('浏览器 CDP 连接已关闭'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`浏览器 CDP ${method} 超时`));
      }, CDP_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }), error => {
        if (!error) return;
        const entry = this.waiting.get(id);
        if (!entry) return;
        this.waiting.delete(id);
        clearTimeout(entry.timer);
        entry.reject(error);
      });
    });
  }

  onEvent(listener: (method: string, params: unknown) => void) { this.listeners.add(listener); }
  onClose(listener: () => void) { this.closeListeners.add(listener); }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [, entry] of this.waiting) { clearTimeout(entry.timer); entry.reject(new Error('浏览器 CDP 连接已关闭')); }
    this.waiting.clear();
    try { this.socket.close(); } catch { this.socket.terminate(); }
  }

  private receive(raw: string) {
    let message: { id?: unknown; result?: unknown; error?: { message?: unknown }; method?: unknown; params?: unknown };
    try { message = JSON.parse(raw); } catch { return; }
    if (typeof message.id === 'number') {
      const entry = this.waiting.get(message.id);
      if (!entry) return;
      this.waiting.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(String(message.error.message || '浏览器 CDP 请求失败')));
      else entry.resolve(message.result ?? {});
      return;
    }
    if (typeof message.method !== 'string') return;
    for (const listener of this.listeners) listener(message.method, message.params);
  }

  private dropped() {
    if (this.closed) return;
    this.closed = true;
    for (const [, entry] of this.waiting) { clearTimeout(entry.timer); entry.reject(new Error('浏览器 CDP 连接已断开')); }
    this.waiting.clear();
    for (const listener of this.closeListeners) listener();
  }
}

/**
 * Streams one pane's screencast to one workbench WebSocket. The client never
 * sends anything but a close; every failure ends with a `state { live: false }`.
 */
export class BrowserPaneMirror {
  private cdp?: CdpConnection;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private live = false;
  private lastCursorAt = 0;
  private lastCursorKey = '';
  private readonly options: {
    fetchTargets: (port: number, timeoutMs: number) => Promise<CdpTarget[]>;
    firstFrameTimeoutMs: number;
    maxFrameBytes: number;
    maxBufferedBytes: number;
  };

  constructor(private readonly pane: BrowserPane, private readonly client: WebSocket, options: BrowserPaneMirrorOptions = {}) {
    this.options = {
      fetchTargets: options.fetchTargets ?? fetchTargets,
      firstFrameTimeoutMs: options.firstFrameTimeoutMs ?? FIRST_FRAME_TIMEOUT_MS,
      maxFrameBytes: options.maxFrameBytes ?? BROWSER_PANE_LIMITS.maxFrameBytes,
      maxBufferedBytes: options.maxBufferedBytes ?? MAX_BUFFERED_BYTES,
    };
    const stop = () => this.stop();
    client.on('close', stop);
    client.on('error', stop);
  }

  /** The pane this mirror belongs to; the close route stops it before the pane vanishes. */
  get paneId(): string { return this.pane.id; }

  async start(): Promise<void> {
    this.timer = setTimeout(() => this.fail('浏览器分屏首帧超时'), this.options.firstFrameTimeoutMs);
    this.timer.unref?.();
    try {
      const targets = await this.options.fetchTargets(this.pane.cdpPort, this.options.firstFrameTimeoutMs);
      const target = chooseTarget(targets, this.pane);
      if (!target || typeof target.webSocketDebuggerUrl !== 'string') throw new Error('浏览器分屏没有可镜像的页面');
      const targetUrl = trustedCdpTargetUrl(target.webSocketDebuggerUrl, this.pane.cdpPort);
      if (!targetUrl) throw new Error('浏览器 CDP 目标地址不可信');
      const cdp = await CdpConnection.connect(targetUrl, this.options.firstFrameTimeoutMs);
      if (this.stopped) { cdp.close(); return; }
      this.cdp = cdp;
      cdp.onClose(() => this.disconnected());
      cdp.onEvent((method, params) => this.onEvent(method, params));

      await cdp.send('Page.enable');
      // A screencast frame cannot carry the cursor. A passive page binding
      // reports the page's own mouse events so the client can draw one; this
      // observes only and never dispatches input.
      await cdp.send('Runtime.enable').catch(() => undefined);
      await cdp.send('Runtime.addBinding', { name: CURSOR_BINDING }).catch(() => undefined);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CURSOR_SCRIPT }).catch(() => undefined);
      await cdp.send('Runtime.evaluate', { expression: CURSOR_SCRIPT }).catch(() => undefined);
      const shot = await cdp.send<{ data?: unknown }>('Page.captureScreenshot', { format: 'jpeg', quality: JPEG_QUALITY });
      const frame = typeof shot.data === 'string' ? Buffer.from(shot.data, 'base64') : Buffer.alloc(0);
      if (!frame.length) throw new Error('浏览器分屏首帧为空');
      if (frame.length > this.options.maxFrameBytes) throw new Error('浏览器分屏首帧超出大小上限');

      const metrics = await cdp.send<LayoutMetrics>('Page.getLayoutMetrics').catch(() => undefined);
      const viewport = viewportFromMetrics(metrics) ?? jpegSize(frame);
      if (!viewport) throw new Error('无法确定浏览器分屏的页面尺寸');

      if (!this.event({ type: 'ready', pane: this.pane, viewport })) {
        // The client left during setup; stop the stream rather than leaking the CDP socket.
        this.stop();
        return;
      }
      this.sendFrame(frame);
      this.live = true;
      clearTimeout(this.timer);
      this.timer = undefined;
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: JPEG_QUALITY,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 2,
      });
    } catch (error) {
      this.fail(error instanceof Error ? error.message : '浏览器分屏镜像启动失败');
    }
  }

  /** The client or the app is done; stop the stream before releasing the CDP socket. */
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.live = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const cdp = this.cdp;
    this.cdp = undefined;
    if (!cdp) return;
    void (async () => {
      try { await cdp.send('Runtime.evaluate', { expression: "window['__betterHerdrCursorCleanup']?.()" }); } catch { /* already gone */ }
      try { await cdp.send('Page.stopScreencast'); } catch { /* already gone */ }
      cdp.close();
    })();
  }

  private onEvent(method: string, params: unknown) {
    if (method === 'Runtime.bindingCalled') { this.onCursorBinding(params); return; }
    if (method !== 'Page.screencastFrame') return;
    const event = params as { data?: unknown; sessionId?: unknown } | undefined;
    // Every frame is acknowledged even when this one is dropped, or Chromium stops streaming.
    void this.cdp?.send('Page.screencastFrameAck', { sessionId: event?.sessionId }).catch(() => undefined);
    if (!this.live || this.stopped) return;
    if (typeof event?.data !== 'string' || !event.data) return;
    const frame = Buffer.from(event.data, 'base64');
    if (!frame.length || frame.length > this.options.maxFrameBytes) return;
    this.sendFrame(frame);
  }

  /** The passive page listener reported a mouse event; forward it as a cursor. */
  private onCursorBinding(params: unknown) {
    if (!this.live || this.stopped) return;
    const event = params as { name?: unknown; payload?: unknown } | undefined;
    if (event?.name !== CURSOR_BINDING) return;
    const cursor = parseCursorPayload(event.payload);
    if (!cursor) return;
    const now = Date.now();
    // Movement is throttled and deduplicated; clicks always pass so a rapid
    // click never disappears behind a move event.
    if (cursor.action === 'move') {
      if (now - this.lastCursorAt < CURSOR_THROTTLE_MS) return;
      const key = `${cursor.x.toFixed(3)}:${cursor.y.toFixed(3)}`;
      if (key === this.lastCursorKey) return;
      this.lastCursorKey = key;
    }
    this.lastCursorAt = now;
    this.event({ type: 'cursor', ...cursor });
  }

  private sendFrame(frame: Buffer) {
    if (this.stopped || this.client.readyState !== WebSocket.OPEN) return;
    if (this.client.bufferedAmount > this.options.maxBufferedBytes) return;
    this.client.send(frame, { binary: true });
  }

  private event(value: BrowserPaneEvent): boolean {
    if (this.client.readyState !== WebSocket.OPEN) return false;
    this.client.send(JSON.stringify(value));
    return true;
  }

  /** CDP went away on its own: tell the client so it can mint a new ticket. */
  private disconnected() {
    if (this.stopped) return;
    this.stopped = true;
    this.live = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.cdp = undefined;
    this.event({ type: 'state', live: false, message: '浏览器分屏连接已断开' });
    try { this.client.close(); } catch { /* already closing */ }
  }

  private fail(message: string) {
    if (this.stopped) return;
    this.stopped = true;
    this.live = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.cdp?.close();
    this.cdp = undefined;
    if (this.event({ type: 'error', message })) this.event({ type: 'state', live: false, message });
    try { this.client.close(); } catch { /* already closing */ }
  }
}
