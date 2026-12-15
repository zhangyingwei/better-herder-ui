/**
 * Dedicated Worker entry: registers fonts + loads Ghostty WASM, then hands the
 * canvas to the WebGL2 renderer and the core scheduler.
 *
 * `tsconfig.json` intentionally has no `WebWorker` lib, so the scope is
 * described by a minimal local interface instead of widening the project's
 * global types.
 */
import {
  PointTag,
  getGhostty,
  init as initGhostty,
  setGhosttyWasmUrl,
  type GhosttyTerminal,
  type RenderStateDirty,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { TerminalGrid } from '../../shared/terminal-pane';
import type { RenderFrame } from './frame';
import {
  CjkFontLoader,
  hasNerdFontFamily,
  registerFonts,
  withoutNerdFontFamily,
  type FontFaceSetLike,
  type UnicodeInterval,
} from './fonts';
import { MessageGate } from './init-gate';
import { parseMainToWorkerMessage, type MainToWorkerMessage, type WorkerToMainMessage } from './protocol';
import { WorkerWebGl2Renderer, isCjkCodepoint, type RendererCanvas } from './webgl2-renderer';
import {
  TerminalWorkerCore,
  buildAttachFrame,
  type TerminalHandle,
  type TerminalRendererHandle,
  type WorkerSocketLike,
} from './worker-core';

interface WorkerScope {
  postMessage(message: WorkerToMainMessage): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  fonts?: FontFaceSet;
  requestAnimationFrame?(callback: (time: number) => void): number;
  cancelAnimationFrame?(handle: number): void;
}

const scope = self as unknown as WorkerScope;

class WasmTerminalAdapter implements TerminalHandle {
  readonly terminal: GhosttyTerminal;

  constructor(terminal: GhosttyTerminal) {
    this.terminal = terminal;
  }

  get cols(): number {
    return this.terminal.cols;
  }

  get rows(): number {
    return this.terminal.rows;
  }

  resize(cols: number, rows: number): void {
    this.terminal.resize(cols, rows);
  }

  write(data: string | Uint8Array): void {
    this.terminal.write(data);
  }

  updateFrame(frame: RenderFrame): RenderStateDirty {
    const state = this.terminal.renderState;
    const dirty = state.updateInto(this.terminal.handle, frame);
    const cursor = state.cursor;
    const hasValue = cursor.hasValue;
    const x = cursor.x;
    const y = cursor.y;
    frame.cursor.hasValue = hasValue;
    frame.cursor.x = x;
    frame.cursor.y = y;
    frame.cursor.visible = hasValue && cursor.visible;
    frame.cursor.blinking = cursor.blinking;
    frame.cursor.visualStyle = cursor.visualStyle;
    const index = y * frame.cols + x;
    frame.cursor.wideTail = hasValue
      && frame.cols > 0
      && x > 0
      && index < frame.widths.length
      && frame.widths[index] === 0
      && frame.widths[index - 1] === 2;
    return dirty;
  }

  endFrame(): void {
    this.terminal.endFrame();
  }

  getMode(mode: number, isAnsi?: boolean): boolean {
    return isAnsi === undefined ? this.terminal.getMode(mode) : this.terminal.getMode(mode, isAnsi);
  }

  getGraphemeString(row: number, col: number): string {
    return this.terminal.getGraphemeString(row, col);
  }

  getHyperlinkUri(row: number, col: number): string | null {
    return this.terminal.getHyperlinkUri(row, col);
  }

  getTitle(): string {
    return this.terminal.getTitle();
  }

  isRowWrapped(row: number): boolean {
    return this.terminal.isRowWrapped(row);
  }

  scrollViewportDelta(delta: number): void {
    this.terminal.scrollViewportDelta(delta);
  }

  scrollViewportBottom(): void {
    this.terminal.scrollViewportBottom();
  }

  getUnderlineStyle(row: number, col: number): number {
    const ref = this.terminal.gridRef({ tag: PointTag.VIEWPORT, x: col, y: row });
    if (!ref) return 1;
    try {
      return ref.style()?.underline ?? 1;
    } finally {
      ref.dispose();
    }
  }

  setForegroundColor(rgb: { r: number; g: number; b: number } | null): void {
    this.terminal.setForegroundColor(rgb);
  }

  setBackgroundColor(rgb: { r: number; g: number; b: number } | null): void {
    this.terminal.setBackgroundColor(rgb);
  }

  setCursorColor(rgb: { r: number; g: number; b: number } | null): void {
    this.terminal.setCursorColor(rgb);
  }

  setPalette(palette: Array<{ r: number; g: number; b: number }> | null): void {
    this.terminal.setPalette(palette);
  }

  setTitleReport(enabled: boolean): void {
    this.terminal.setTitleReport(enabled);
  }

  dispose(): void {
    this.terminal.dispose();
  }
}

type BufferedSocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: unknown }
  | { type: 'error'; event: unknown }
  | { type: 'close' };

/**
 * WebSocket opened in parallel with WASM/base-font loading. Before the core
 * binds handlers it sends the first attach itself and buffers every event in
 * arrival order; `flushPendingEvents` replays them once the core connects.
 */
class PreopenedSocket implements WorkerSocketLike {
  private readonly ws: WebSocket;
  private readonly attachFrame: string;
  private readonly buffered: BufferedSocketEvent[] = [];
  private bound = false;
  private attachSent = false;
  private discarded = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(url: string, attachFrame: string) {
    this.ws = new WebSocket(url);
    this.attachFrame = attachFrame;
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => {
      if (this.discarded) return;
      if (!this.bound) {
        try {
          this.ws.send(this.attachFrame);
          this.attachSent = true;
        } catch {
          // A close event follows; core reconnect handles it.
        }
        this.buffered.push({ type: 'open' });
        return;
      }
      this.onopen?.();
    };
    this.ws.onmessage = event => {
      if (this.discarded) return;
      if (!this.bound) this.buffered.push({ type: 'message', data: event.data });
      else this.onmessage?.({ data: event.data });
    };
    this.ws.onerror = event => {
      if (this.discarded) return;
      if (!this.bound) this.buffered.push({ type: 'error', event });
      else this.onerror?.(event);
    };
    this.ws.onclose = () => {
      if (this.discarded) return;
      if (!this.bound) this.buffered.push({ type: 'close' });
      else this.onclose?.();
    };
  }

  get binaryType(): string {
    return this.ws.binaryType;
  }

  set binaryType(value: string) {
    this.ws.binaryType = value as BinaryType;
  }

  get readyState(): number {
    return this.ws.readyState;
  }

  get preAttached(): boolean {
    return this.attachSent;
  }

  send(data: string | ArrayBuffer): void {
    this.ws.send(data);
  }

  close(): void {
    this.ws.close();
  }

  flushPendingEvents(): void {
    if (this.bound) return;
    this.bound = true;
    const events = this.buffered.splice(0);
    for (const event of events) {
      if (this.discarded) return;
      switch (event.type) {
        case 'open':
          this.onopen?.();
          break;
        case 'message':
          this.onmessage?.({ data: event.data });
          break;
        case 'error':
          this.onerror?.(event.event);
          break;
        case 'close':
          this.onclose?.();
          break;
      }
    }
  }

  discard(): void {
    if (this.discarded) return;
    this.discarded = true;
    this.bound = true;
    this.buffered.length = 0;
    this.ws.onopen = null;
    this.ws.onmessage = null;
    this.ws.onerror = null;
    this.ws.onclose = null;
    try {
      if (this.ws.readyState === 0 || this.ws.readyState === 1) this.ws.close();
    } catch {
      // Already closed.
    }
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
  }
}

let core: TerminalWorkerCore | undefined;
let renderer: WorkerWebGl2Renderer | undefined;
let cjkLoader: CjkFontLoader | undefined;
let preopenedSocket: PreopenedSocket | undefined;
let nerdFontInFamily = false;
let nerdFontReady = false;
let cjkInvalidationHandle: number | null = null;
let cjkInvalidationRanges: UnicodeInterval[] = [];
let initializing = false;
let disposed = false;
const gate = new MessageGate();

function requestFrame(callback: (time: number) => void): number {
  if (scope.requestAnimationFrame) return scope.requestAnimationFrame(callback);
  return setTimeout(() => callback(Date.now()), 16) as unknown as number;
}

function cancelFrame(handle: number): void {
  if (scope.cancelAnimationFrame) {
    scope.cancelAnimationFrame(handle);
    return;
  }
  clearTimeout(handle as never);
}

function socketFactory(url: string): WorkerSocketLike {
  return new WebSocket(url) as unknown as WorkerSocketLike;
}

function closePreopenedSocket(): void {
  const socket = preopenedSocket;
  preopenedSocket = undefined;
  socket?.discard();
}

function clearCjkInvalidation(): void {
  if (cjkInvalidationHandle !== null) {
    cancelFrame(cjkInvalidationHandle);
    cjkInvalidationHandle = null;
  }
  cjkInvalidationRanges = [];
}

function scheduleCjkInvalidation(ranges: UnicodeInterval[]): void {
  if (disposed) return;
  for (const range of ranges) cjkInvalidationRanges.push(range);
  if (cjkInvalidationHandle !== null) return;
  cjkInvalidationHandle = requestFrame(() => {
    cjkInvalidationHandle = null;
    if (disposed) {
      cjkInvalidationRanges = [];
      return;
    }
    const loaded = cjkInvalidationRanges;
    cjkInvalidationRanges = [];
    if (loaded.length === 0) return;
    renderer?.invalidateGlyphs(codepoint => {
      for (let index = 0; index < loaded.length; index++) {
        const range = loaded[index]!;
        if (codepoint >= range[0] && codepoint <= range[1]) return true;
      }
      return false;
    });
    core?.requestRepaint();
  });
}

function applyNerdFontIfReady(fullFamily: string): void {
  if (disposed || !nerdFontReady || !nerdFontInFamily || !renderer) return;
  renderer.setFontFamily(fullFamily);
  renderer.invalidateGlyphs(codepoint =>
    codepoint > 0x00ff
    && !isCjkCodepoint(codepoint)
    && !(codepoint >= 0x2500 && codepoint <= 0x259f));
  core?.requestRepaint();
}

function disposeAll(): void {
  disposed = true;
  gate.dispose();
  clearCjkInvalidation();
  cjkLoader?.dispose();
  cjkLoader = undefined;
  closePreopenedSocket();
  core?.dispose();
  core = undefined;
  renderer?.dispose();
  renderer = undefined;
  nerdFontReady = false;
  nerdFontInFamily = false;
}

async function handleInit(message: Extract<MainToWorkerMessage, { type: 'init' }>): Promise<void> {
  if (core || initializing || disposed) return;
  initializing = true;
  const payload = message.payload;
  const fontSet = scope.fonts as unknown as FontFaceSetLike | undefined;
  const registered = registerFonts(payload.fonts, { fontSet });
  nerdFontInFamily = hasNerdFontFamily(payload.fontFamily);
  nerdFontReady = false;
  let preopened: PreopenedSocket;
  try {
    preopened = new PreopenedSocket(
      payload.wsUrl,
      JSON.stringify(buildAttachFrame(payload.sessionId, payload.initialViewport)),
    );
  } catch (error) {
    initializing = false;
    const reason = error instanceof Error ? error.message : String(error);
    scope.postMessage({ type: 'error', message: reason });
    scope.postMessage({ type: 'fallback', reason });
    return;
  }
  preopenedSocket = preopened;
  setGhosttyWasmUrl(payload.wasmUrl);
  void registered.nerdLoaded.then(loaded => {
    if (disposed || !loaded) return;
    nerdFontReady = true;
    applyNerdFontIfReady(payload.fontFamily);
  });
  // Only Maple/base faces and Ghostty WASM block startup; the Nerd font and
  // MiSans CJK slices arrive in the background. The WebSocket is already dialing.
  await Promise.all([registered.baseLoads, initGhostty()]);
  initializing = false;
  if (disposed) return;
  const ghostty = getGhostty();
  const loader = new CjkFontLoader({
    fontSet,
    descriptors: registered.cjkDescriptors,
    onLoaded: ranges => scheduleCjkInvalidation(ranges),
  });
  cjkLoader = loader;
  let created: WorkerWebGl2Renderer;
  try {
    created = new WorkerWebGl2Renderer(message.canvas as unknown as RendererCanvas, {
      fontFamily: nerdFontInFamily ? withoutNerdFontFamily(payload.fontFamily) : payload.fontFamily,
      fontSize: payload.fontSize,
      cellMetrics: payload.cellMetrics,
      surfaceSize: payload.surfaceSize,
      dpr: payload.dpr,
      padding: payload.padding,
      theme: payload.theme,
      cjkCalibration: payload.cjkCalibration,
      resolveCjkFont: (text, bold) => loader.resolve(text, bold),
      onFatalFailure: reason => {
        closePreopenedSocket();
        scope.postMessage({ type: 'fallback', reason });
      },
    });
  } catch (error) {
    closePreopenedSocket();
    clearCjkInvalidation();
    cjkLoader?.dispose();
    cjkLoader = undefined;
    scope.postMessage({
      type: 'fallback',
      reason: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (disposed) {
    created.dispose();
    closePreopenedSocket();
    return;
  }
  renderer = created;
  applyNerdFontIfReady(payload.fontFamily);
  const rendererHandle: TerminalRendererHandle = {
    resize: input => created.resize(input),
    render: frame => created.render(frame),
    dispose: () => created.dispose(),
  };
  core = new TerminalWorkerCore(payload, {
    createTerminal: (viewport: TerminalGrid) => new WasmTerminalAdapter(
      ghostty.createTerminal({ cols: viewport.cols, rows: viewport.rows, maxScrollback: 0 }),
    ),
    createRenderer: () => rendererHandle,
    createWebSocket: (url: string) => {
      const initial = preopenedSocket;
      preopenedSocket = undefined;
      if (initial) return initial;
      return socketFactory(url);
    },
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
    setTimeout: (callback, ms) => setTimeout(callback, ms) as unknown as number,
    clearTimeout: handle => clearTimeout(handle as never),
    now: () => Date.now(),
    send: message => scope.postMessage(message),
  });
  if (disposed) {
    core.dispose();
    core = undefined;
    renderer = undefined;
    created.dispose();
    closePreopenedSocket();
    return;
  }
  core.start();
  gate.drain(core);
}

scope.addEventListener('message', event => {
  if (disposed) return;
  const message = parseMainToWorkerMessage(event.data);
  if (!message) return;
  if (message.type === 'dispose') {
    disposeAll();
    return;
  }
  if (message.type === 'init') {
    void handleInit(message).catch(error => {
      if (disposed) return;
      initializing = false;
      closePreopenedSocket();
      clearCjkInvalidation();
      cjkLoader?.dispose();
      cjkLoader = undefined;
      core?.dispose();
      core = undefined;
      renderer?.dispose();
      renderer = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      scope.postMessage({ type: 'error', message: reason });
      scope.postMessage({ type: 'fallback', reason });
    });
    return;
  }
  if (!core) {
    gate.push(message);
    return;
  }
  core.handleMessage(message);
});
