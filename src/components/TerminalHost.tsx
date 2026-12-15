/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import type { ITerminalOptions, Terminal as MainThreadTerminal } from '@gkoreli/ghostty-vt-js/browser-terminal';
import ghosttyWasmUrl from '@gkoreli/ghostty-vt-js/wasm?url';
import {
  decodeBinaryTerminalOutput,
  type TerminalCapabilities,
  type TerminalGrid,
  type TerminalServerFrame,
} from '../../shared/terminal-pane';
import type { TerminalScrollState } from '../../shared/terminal-scroll';
import { recordTerminalFrames } from '../terminal-frame-meter';
import { canUseTerminalWorker, TerminalWorkerHost } from '../terminal-worker/host';
import { installTerminalCjkFont } from './terminal-cjk-font';
import { TERMINAL_CJK_SAMPLE } from './terminal-cjk-sample';
import { installTerminalGeometryAccess, registerTerminalGeometry } from './terminal-geometry';
import { installTerminalImeAnchor } from './terminal-ime';

/**
 * The browser end of one terminal session.
 *
 * Preferred engine: a dedicated Worker with an OffscreenCanvas WebGL2 renderer.
 * If that cannot start (no Worker/OffscreenCanvas, a Worker script error, a GPU
 * context that never recovers) the component falls back — invisibly — to the
 * main-thread `Terminal` (WebGL2 first, Canvas 2D when the GPU renderer fails).
 * Both engines own their WebSocket and consume the same protocol: `attach`
 * advertises `{ wsScroll, binaryOutput }`, binary `0x01` frames skip JSON, and
 * scrolling rides the socket when the server echoes `wsScroll`.
 */

export type TerminalBackend = 'worker-webgl2' | 'main-webgl2' | 'main-canvas';

export interface TerminalHostController {
  readonly backend: TerminalBackend;
  readonly wsScrollSupported: boolean;
  /** The socket has received its `attached` frame. */
  readonly attached: boolean;
  sendScroll(request: { lines: number; column?: number; row?: number }): Promise<TerminalScrollState>;
  syncScroll(): Promise<TerminalScrollState>;
}

type WorkerTheme = ConstructorParameters<typeof TerminalWorkerHost>[0]['theme'];

export interface TerminalHostProps {
  sessionId: string;
  /** WebSocket URL, absolute or resolved against this page's origin. */
  url: string;
  /** Optional refresher called before each automatic reconnect (e.g. rotating an expiring ticket). */
  resolveUrl?: () => Promise<string>;
  className?: string;
  /** Desktop-only CJK weight calibration; phones keep the native face. */
  mobile: boolean;
  reconnectDelayMs?: number;
  options: Omit<ITerminalOptions, 'cols' | 'rows'>;
  onReadyController?: (controller: TerminalHostController) => void;
  onReady?: () => void;
  onAttached?: (capabilities: TerminalCapabilities) => void;
  onScrollState?: (state: TerminalScrollState) => void;
  onScrollError?: (message: string, statusCode?: number) => void;
  onError?: (message: string) => void;
  onExit?: (code: number | null) => void;
  onTitleChange?: (title: string) => void;
}

interface Engine {
  backend: TerminalBackend;
  attached: boolean;
  wsScrollSupported: boolean;
  sendScroll(request: { lines: number; column?: number; row?: number }): Promise<TerminalScrollState>;
  syncScroll(): Promise<TerminalScrollState>;
  dispose(): void;
}

interface PendingScroll {
  resolve: (state: TerminalScrollState) => void;
  reject: (error: Error) => void;
  timer: number;
}

const DEFAULT_RECONNECT_DELAY_MS = 1_500;

/**
 * The main-thread fallback renders CJK through the library's own Canvas glyph
 * rasterizer, so the desktop MiSans slices must be warm before the first paint.
 * The worker path never calls this: it fetches only the slices a glyph needs.
 */
function warmMainThreadMiSans(): Promise<unknown> {
  if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  return Promise.all([
    document.fonts.load('14px "MiSans Terminal"', TERMINAL_CJK_SAMPLE),
    document.fonts.load('14px "MiSans Terminal Bold"', TERMINAL_CJK_SAMPLE),
  ]).catch(() => undefined);
}

function absoluteWebSocketUrl(url: string): string {
  if (/^wss?:/i.test(url)) return url;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${url.startsWith('/') ? url : `/${url}`}`;
}

/** The transport is same-origin; the discriminant is checked, fields read defensively. */
function parseServerFrame(value: unknown): TerminalServerFrame | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (!('kind' in value) || typeof value.kind !== 'string') return undefined;
  return value as TerminalServerFrame;
}

function isTerminalGrid(value: unknown): value is TerminalGrid {
  if (!value || typeof value !== 'object') return false;
  return 'cols' in value && 'rows' in value
    && typeof value.cols === 'number' && typeof value.rows === 'number';
}

export function TerminalHost({
  sessionId,
  url,
  resolveUrl,
  className,
  mobile,
  reconnectDelayMs = DEFAULT_RECONNECT_DELAY_MS,
  options,
  onReadyController,
  onReady,
  onAttached,
  onScrollState,
  onScrollError,
  onError,
  onExit,
  onTitleChange,
}: TerminalHostProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [engineTier, setEngineTier] = useState<'worker' | 'main'>(() => (canUseTerminalWorker() ? 'worker' : 'main'));

  // Re-renders (a breakpoint flip, a parent state change) must never rebuild
  // the engine or its socket; the engine reads these through refs.
  const callbacks = useRef({ resolveUrl, onReadyController, onReady, onAttached, onScrollState, onScrollError, onError, onExit, onTitleChange });
  callbacks.current = { resolveUrl, onReadyController, onReady, onAttached, onScrollState, onScrollError, onError, onExit, onTitleChange };
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const mobileRef = useRef(mobile);
  mobileRef.current = mobile;

  const [controller] = useState<TerminalHostController>(() => ({
    get backend() { return engineRef.current?.backend ?? 'main-webgl2'; },
    get wsScrollSupported() { return engineRef.current?.wsScrollSupported ?? false; },
    get attached() { return engineRef.current?.attached ?? false; },
    sendScroll: request => engineRef.current?.sendScroll(request) ?? Promise.reject(new Error('终端尚未就绪。')),
    syncScroll: () => engineRef.current?.syncScroll() ?? Promise.reject(new Error('终端尚未就绪。')),
  }));

  useEffect(() => {
    callbacks.current.onReadyController?.(controller);
  }, [controller]);

  // Widening the window back to desktop on the main-thread fallback must warm
  // the MiSans slices it now needs; the worker path must not (it loads CJK
  // slices per glyph).
  useEffect(() => {
    if (engineTier !== 'main' || mobile) return;
    void warmMainThreadMiSans();
  }, [engineTier, mobile]);

  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl || !url) return;
    const delay = reconnectDelayMs;
    let disposed = false;
    let releaseGeometry: (() => void) | undefined;

    if (engineTier === 'worker') {
      let workerHost: TerminalWorkerHost | null = null;
      let fellBack = false;
      const engine: Engine = {
        backend: 'worker-webgl2',
        attached: false,
        wsScrollSupported: false,
        sendScroll: request => workerHost?.sendScroll(request) ?? Promise.reject(new Error('终端尚未就绪。')),
        syncScroll: () => workerHost?.syncScroll() ?? Promise.reject(new Error('终端尚未就绪。')),
        dispose: () => {
          if (releaseGeometry) releaseGeometry();
          releaseGeometry = undefined;
          workerHost?.dispose();
          workerHost = null;
          if (engineRef.current === engine) engineRef.current = null;
        },
      };
      const fallBack = (reason: string) => {
        if (disposed || fellBack) return;
        fellBack = true;
        console.warn(`terminal worker unavailable, switching to the main thread: ${reason}`);
        setEngineTier('main');
      };
      try {
        workerHost = new TerminalWorkerHost({
          hostEl,
          sessionId,
          wsUrl: absoluteWebSocketUrl(url),
          wasmUrl: new URL(ghosttyWasmUrl, window.location.origin).href,
          fontFamily: optionsRef.current.fontFamily ?? 'monospace',
          fontSize: optionsRef.current.fontSize ?? 14,
          lineHeight: optionsRef.current.lineHeight ?? 1.3,
          padding: optionsRef.current.padding ?? 4,
          cjkCalibration: !mobileRef.current,
          theme: optionsRef.current.theme as WorkerTheme,
          cursorBlink: Boolean(optionsRef.current.cursorBlink),
          reconnectDelayMs: delay,
          resolveWsUrl: callbacks.current.resolveUrl
            ? () => callbacks.current.resolveUrl!().then(absoluteWebSocketUrl)
            : undefined,
          // Omitted on purpose: TerminalWorkerHost reads `window.devicePixelRatio`
          // per resize, so crossing between a 1x and a Retina display (and the
          // supersampling override for 1x) stays live.
          onReady: () => callbacks.current.onReady?.(),
          onAttached: capabilities => {
            engine.attached = true;
            engine.wsScrollSupported = capabilities.wsScroll === true;
            callbacks.current.onAttached?.(capabilities);
          },
          // A directed reply (id present) is consumed by the sendScroll/syncScroll
          // promise; only the server's unsolicited push reaches the pane.
          onScrollState: (state, id) => { if (id === undefined) callbacks.current.onScrollState?.(state); },
          onScrollError: (message, id, statusCode) => { if (id === undefined) callbacks.current.onScrollError?.(message, statusCode); },
          onDetached: () => {
            engine.attached = false;
            engine.wsScrollSupported = false;
          },
          onOutputFrames: frames => recordTerminalFrames(sessionId, frames),
          onError: message => { if (!fellBack) callbacks.current.onError?.(message); },
          onExit: code => callbacks.current.onExit?.(code),
          onTitleChange: title => callbacks.current.onTitleChange?.(title),
          onFallback: fallBack,
        });
        engineRef.current = engine;
        releaseGeometry = registerTerminalGeometry(hostEl, workerHost.geometry);
      } catch (error) {
        // The host appends its root before the Worker constructor runs; a
        // startup throw leaves that partial subtree behind.
        for (const stale of Array.from(hostEl.querySelectorAll('.terminal-worker-root'))) stale.remove();
        fallBack(error instanceof Error ? error.message : String(error));
      }
      return () => {
        disposed = true;
        engine.dispose();
      };
    }

    // Main-thread engine: the same protocol over a socket this component owns.
    let terminal: MainThreadTerminal | null = null;
    let TerminalClass: typeof MainThreadTerminal | null = null;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let rendererMode: ITerminalOptions['renderer'] = optionsRef.current.renderer ?? 'auto';
    let scrollId = 0;
    const pending = new Map<number, PendingScroll>();

    const engine: Engine = {
      backend: 'main-webgl2',
      attached: false,
      wsScrollSupported: false,
      sendScroll: request => sendScroll(request),
      syncScroll: () => syncScroll(),
      dispose: () => {
        disposed = true;
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        rejectPending('终端已关闭。');
        const current = socket;
        socket = null;
        if (current) {
          current.onopen = null;
          current.onmessage = null;
          current.onclose = null;
          current.onerror = null;
          current.close();
        }
        terminal?.dispose();
        terminal = null;
        if (engineRef.current === engine) engineRef.current = null;
      },
    };
    engineRef.current = engine;

    function rejectPending(message: string): void {
      for (const entry of pending.values()) {
        window.clearTimeout(entry.timer);
        entry.reject(new Error(message));
      }
      pending.clear();
    }

    function sendJson(frame: Record<string, unknown>): boolean {
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      try {
        socket.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    }

    function sendScroll(request: { lines: number; column?: number; row?: number }): Promise<TerminalScrollState> {
      return new Promise((resolve, reject) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) { reject(new Error('终端尚未连接。')); return; }
        if (!engine.wsScrollSupported) { reject(new Error('终端 WebSocket 不支持滚动，请使用 HTTP 回退。')); return; }
        const id = ++scrollId;
        const timer = window.setTimeout(() => {
          pending.delete(id);
          reject(new Error('终端滚动请求超时。'));
        }, 10_000);
        pending.set(id, { resolve, reject, timer });
        if (!sendJson({
          kind: 'scroll',
          id,
          lines: request.lines,
          ...(request.column !== undefined ? { column: request.column } : {}),
          ...(request.row !== undefined ? { row: request.row } : {}),
        })) {
          window.clearTimeout(timer);
          pending.delete(id);
          reject(new Error('终端连接已断开，请稍后重试。'));
        }
      });
    }

    function syncScroll(): Promise<TerminalScrollState> {
      return new Promise((resolve, reject) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) { reject(new Error('终端尚未连接。')); return; }
        if (!engine.wsScrollSupported) { reject(new Error('终端 WebSocket 不支持滚动，请使用 HTTP 回退。')); return; }
        const id = ++scrollId;
        const timer = window.setTimeout(() => {
          pending.delete(id);
          reject(new Error('终端滚动同步超时。'));
        }, 10_000);
        pending.set(id, { resolve, reject, timer });
        if (!sendJson({ kind: 'scroll_sync', id })) {
          window.clearTimeout(timer);
          pending.delete(id);
          reject(new Error('终端连接已断开，请稍后重试。'));
        }
      });
    }

    function handleMessage(data: unknown): void {
      if (data instanceof ArrayBuffer) {
        const payload = decodeBinaryTerminalOutput(new Uint8Array(data));
        if (!payload || payload.byteLength === 0) return;
        terminal?.write(payload);
        recordTerminalFrames(sessionId, 1);
        return;
      }
      if (typeof data !== 'string') return;
      let decoded: unknown;
      try { decoded = JSON.parse(data); } catch { return; }
      const frame = parseServerFrame(decoded);
      if (!frame) return;
      switch (frame.kind) {
        case 'attached':
          engine.attached = true;
          engine.wsScrollSupported = frame.capabilities?.wsScroll === true;
          if (isTerminalGrid(frame.geometry)) terminal?.applyGeometry(frame.geometry);
          if (typeof frame.replay === 'string') terminal?.write(frame.replay);
          callbacks.current.onAttached?.(frame.capabilities ?? {});
          return;
        case 'geometry':
          if (isTerminalGrid(frame.geometry)) terminal?.applyGeometry(frame.geometry);
          return;
        case 'output':
          if (typeof frame.data !== 'string' || frame.data.length === 0) return;
          terminal?.write(frame.data);
          recordTerminalFrames(sessionId, 1);
          return;
        case 'scroll_state': {
          const state = frame.state as TerminalScrollState;
          if (frame.id !== undefined) {
            // A directed reply belongs to sendScroll/syncScroll; forwarding it
            // again would resurrect `ready` after the queue marked itself failed.
            const entry = pending.get(frame.id);
            if (entry) {
              pending.delete(frame.id);
              window.clearTimeout(entry.timer);
              entry.resolve(state);
            }
            return;
          }
          callbacks.current.onScrollState?.(state);
          return;
        }
        case 'scroll_error': {
          if (frame.id !== undefined) {
            const entry = pending.get(frame.id);
            if (entry) {
              pending.delete(frame.id);
              window.clearTimeout(entry.timer);
              entry.reject(new Error(frame.message));
            }
            return;
          }
          callbacks.current.onScrollError?.(frame.message, frame.statusCode);
          return;
        }
        case 'exit':
          callbacks.current.onExit?.(frame.code);
          return;
        case 'error':
          terminal?.write(`\r\n\x1b[31m${frame.message}\x1b[0m\r\n`);
          callbacks.current.onError?.(frame.message);
          return;
      }
    }

    let currentUrl = url;

    function scheduleReconnect(): void {
      if (disposed || delay <= 0) return;
      if (reconnectTimer !== null) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (disposed || !terminal) return;
        const refresh = callbacks.current.resolveUrl;
        if (!refresh) {
          connect();
          return;
        }
        void refresh()
          .then(nextUrl => {
            if (disposed || !terminal) return;
            if (!nextUrl) throw new Error('empty terminal reconnect URL');
            currentUrl = nextUrl;
            connect();
          })
          .catch(() => {
            scheduleReconnect();
          });
      }, delay);
    }

    function connect(): void {
      if (disposed || !terminal) return;
      const next = new WebSocket(absoluteWebSocketUrl(currentUrl));
      socket = next;
      next.binaryType = 'arraybuffer';
      next.onopen = () => {
        engine.attached = false;
        sendJson({
          kind: 'attach',
          sessionId,
          viewport: terminal?.proposal ?? { cols: 80, rows: 24 },
          capabilities: { wsScroll: true, binaryOutput: true },
        });
      };
      next.onmessage = event => { if (socket === next) handleMessage(event.data); };
      next.onclose = () => {
        if (socket !== next) return;
        engine.attached = false;
        engine.wsScrollSupported = false;
        rejectPending('终端连接已断开，请稍后重试。');
        scheduleReconnect();
      };
      next.onerror = () => {
        // A close follows; reconnect is handled there.
      };
    }

    function wireTerminal(created: MainThreadTerminal): void {
      const parent = hostEl;
      if (!parent) return;
      terminal = created;
      created.open(parent);
      created.onData(data => sendJson({ kind: 'input', data }));
      created.onProposal(viewport => sendJson({ kind: 'viewport', viewport }));
      created.onTitleChange(title => callbacks.current.onTitleChange?.(title));
      created.onRendererFailure(failure => {
        if (disposed || rendererMode === 'canvas') return;
        console.warn(`terminal GPU renderer failed, rebuilding on canvas: ${failure.message}`);
        rendererMode = 'canvas';
        rebuild();
      });
      // The renderer resolves its backend after open(); report the real one.
      engine.backend = created.renderer?.backend === 'canvas' ? 'main-canvas' : 'main-webgl2';
      callbacks.current.onReady?.();
    }

    function rebuild(): void {
      const Terminal = TerminalClass;
      if (!Terminal || disposed) return;
      const oldSocket = socket;
      socket = null;
      if (oldSocket) {
        oldSocket.onopen = null;
        oldSocket.onmessage = null;
        oldSocket.onclose = null;
        oldSocket.onerror = null;
        oldSocket.close();
      }
      engine.attached = false;
      engine.wsScrollSupported = false;
      rejectPending('终端渲染器已切换，请稍后重试。');
      terminal?.dispose();
      terminal = null;
      const created = new Terminal({ ...optionsRef.current, renderer: rendererMode });
      if (disposed) { created.dispose(); return; }
      wireTerminal(created);
      connect();
    }

    void (async () => {
      try {
        // Deferred so the worker tier never evaluates/compiles the main-thread
        // engine, and the page's initial chunk stays free of the WASM wrapper.
        // The desktop fallback rasterizes CJK on the main thread, so its
        // MiSans slices must be ready before the first paint; run that while
        // the WASM module compiles so the warm-up costs no extra wall time.
        // The main-thread renderer also cannot hot-swap a filled glyph atlas,
        // so the Nerd Font must arrive before the first paint as well.
        const cjkWarm = mobileRef.current ? Promise.resolve() : warmMainThreadMiSans();
        const nerdWarm = typeof document !== 'undefined' && document.fonts
          ? document.fonts.load('14px "Symbols Nerd Font Mono"').catch(() => undefined)
          : Promise.resolve();
        const module = await import('@gkoreli/ghostty-vt-js/browser-terminal');
        if (disposed) return;
        TerminalClass = module.Terminal;
        installTerminalCjkFont();
        installTerminalImeAnchor(module.Terminal);
        installTerminalGeometryAccess(module.Terminal);
        module.setGhosttyWasmUrl(new URL(ghosttyWasmUrl, window.location.origin).href);
        await Promise.all([module.init(), cjkWarm, nerdWarm]);
        if (disposed) return;
        wireTerminal(new module.Terminal({ ...optionsRef.current, renderer: rendererMode }));
        if (disposed) return;
        connect();
      } catch (error) {
        if (!disposed) callbacks.current.onError?.(error instanceof Error ? error.message : String(error));
      }
    })();

    return () => engine.dispose();
  }, [sessionId, url, reconnectDelayMs, engineTier]);

  return <div ref={hostRef} className={className} style={{ display: 'block', position: 'relative' }} />;
}
