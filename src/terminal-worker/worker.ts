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
  type RenderState,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { TerminalGrid } from '../../shared/terminal-pane';
import { CjkFontLoader, registerFonts, type FontFaceSetLike } from './fonts';
import { MessageGate } from './init-gate';
import { parseMainToWorkerMessage, type MainToWorkerMessage, type WorkerToMainMessage } from './protocol';
import { WorkerWebGl2Renderer, type RendererCanvas } from './webgl2-renderer';
import {
  TerminalWorkerCore,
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

  get renderState(): RenderState {
    return this.terminal.renderState;
  }

  resize(cols: number, rows: number): void {
    this.terminal.resize(cols, rows);
  }

  write(data: string | Uint8Array): void {
    this.terminal.write(data);
  }

  beginFrame(): number {
    return this.terminal.beginFrame();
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

let core: TerminalWorkerCore | undefined;
let renderer: WorkerWebGl2Renderer | undefined;
let cjkLoader: CjkFontLoader | undefined;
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

function disposeAll(): void {
  disposed = true;
  gate.dispose();
  cjkLoader?.dispose();
  cjkLoader = undefined;
  core?.dispose();
  core = undefined;
  renderer?.dispose();
  renderer = undefined;
}

async function handleInit(message: Extract<MainToWorkerMessage, { type: 'init' }>): Promise<void> {
  if (core || initializing || disposed) return;
  initializing = true;
  const payload = message.payload;
  const fontSet = scope.fonts as unknown as FontFaceSetLike | undefined;
  const registered = registerFonts(payload.fonts, { fontSet });
  setGhosttyWasmUrl(payload.wasmUrl);
  // Base faces (Maple/Nerd) only; MiSans CJK slices are fetched on demand by
  // CjkFontLoader once a Chinese glyph actually appears.
  await Promise.all([registered.baseLoads, initGhostty()]);
  initializing = false;
  if (disposed) return;
  const ghostty = getGhostty();
  const loader = new CjkFontLoader({
    fontSet,
    descriptors: registered.cjkDescriptors,
    onLoaded: () => {
      if (disposed) return;
      renderer?.clearGlyphCache();
      core?.requestRepaint();
    },
  });
  cjkLoader = loader;
  let created: WorkerWebGl2Renderer;
  try {
    created = new WorkerWebGl2Renderer(message.canvas as unknown as RendererCanvas, {
      fontFamily: payload.fontFamily,
      fontSize: payload.fontSize,
      cellMetrics: payload.cellMetrics,
      surfaceSize: payload.surfaceSize,
      dpr: payload.dpr,
      padding: payload.padding,
      theme: payload.theme,
      cjkCalibration: payload.cjkCalibration,
      resolveCjkFont: (text, bold) => loader.resolve(text, bold),
      onFatalFailure: reason => scope.postMessage({ type: 'fallback', reason }),
    });
  } catch (error) {
    scope.postMessage({
      type: 'fallback',
      reason: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (disposed) {
    created.dispose();
    return;
  }
  renderer = created;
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
    createWebSocket: socketFactory,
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
      scope.postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
      scope.postMessage({
        type: 'fallback',
        reason: error instanceof Error ? error.message : String(error),
      });
    });
    return;
  }
  if (!core) {
    gate.push(message);
    return;
  }
  core.handleMessage(message);
});
