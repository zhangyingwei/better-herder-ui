/**
 * Main-thread host for the worker terminal.
 *
 * The host owns DOM (canvas shell, hidden IME textarea, pointer/keyboard
 * listeners) and the measurement/proposal loop. Everything that parses VT
 * bytes or paints pixels lives in the worker.
 */
import {
  TerminalGeometry,
  measureCellWithCanvas,
  readHostContentBox,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { TerminalCapabilities } from '../../shared/terminal-pane';
import type { TerminalScrollState } from '../../shared/terminal-scroll';
import type {
  SelectionRange,
  TerminalModes,
  TerminalTheme,
  WorkerFontDescriptor,
  WorkerInitPayload,
  WorkerToMainMessage,
} from './protocol';

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
}

export interface KeyEncodeContext {
  applicationCursor: boolean;
  bracketedPaste: boolean;
  kittyFlags: number;
}

export interface MouseInput {
  action: 'press' | 'release' | 'move' | 'wheel';
  button: number;
  x: number;
  y: number;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
  format: TerminalModes['mouseFormat'];
}

export function workerModuleUrl(): string | null {
  try {
    const url = import.meta.url;
    return typeof url === 'string' && url.length > 0 ? url : null;
  } catch {
    // `esbuild --format=iife` rewrites import.meta; a harness must fall back.
    return null;
  }
}

export interface WorkerSupportProbe {
  /** False when the page has no main-thread window. */
  window?: boolean;
  worker?: boolean;
  offscreenCanvas?: boolean;
  transferControlToOffscreen?: boolean;
  /** Override the discovered module URL; null models an esbuild IIFE harness. */
  moduleUrl?: string | null;
}

export function canUseTerminalWorker(probe?: WorkerSupportProbe): boolean {
  const moduleUrl = probe?.moduleUrl !== undefined ? probe.moduleUrl : workerModuleUrl();
  if (probe) {
    return probe.window !== false
      && probe.worker !== false
      && probe.offscreenCanvas !== false
      && probe.transferControlToOffscreen !== false
      && typeof moduleUrl === 'string'
      && moduleUrl.length > 0;
  }
  if (typeof window === 'undefined') return false;
  if (typeof Worker === 'undefined') return false;
  if (typeof OffscreenCanvas === 'undefined') return false;
  if (typeof HTMLCanvasElement === 'undefined') return false;
  if (typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== 'function') return false;
  return moduleUrl !== null;
}

const DEFAULT_FONT_URLS: Array<Pick<WorkerFontDescriptor, 'family' | 'src'>> = [
  { family: 'Maple Mono Terminal', src: '/fonts/maple-mono-7.9/MapleMonoNF-CN-Latin-subset.woff2' },
  { family: 'Symbols Nerd Font Mono', src: '/fonts/nerd/SymbolsNerdFontMono-Regular.woff2' },
];

function absoluteUrl(src: string, base?: string): string {
  try {
    return new URL(src, base ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/')).href;
  } catch {
    return src;
  }
}

/**
 * Font slices the worker must register so its Canvas atlas matches the DOM.
 * CSSOM is the source of truth for MiSans' unicode-range slices; if a sheet is
 * unreadable (cross-origin), only the two local faces are returned.
 */
export function collectTerminalFonts(desktop: boolean): WorkerFontDescriptor[] {
  const wanted = new Set([
    'Maple Mono Terminal',
    'Symbols Nerd Font Mono',
    ...(desktop ? ['MiSans Terminal', 'MiSans Terminal Bold'] : []),
  ]);
  const fonts: WorkerFontDescriptor[] = [];
  const seen = new Set<string>();
  const push = (descriptor: WorkerFontDescriptor) => {
    const key = `${descriptor.family}|${descriptor.src}|${descriptor.unicodeRange ?? ''}|${descriptor.weight ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    fonts.push(descriptor);
  };
  if (typeof document !== 'undefined') {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules)) {
        if (typeof CSSFontFaceRule === 'undefined' || !(rule instanceof CSSFontFaceRule)) continue;
        const family = rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
        if (!wanted.has(family)) continue;
        const source = rule.style.getPropertyValue('src');
        const match = source.match(/url\((["']?)([^"')]+)\1\)/i);
        if (!match) continue;
        push({
          family,
          src: absoluteUrl(match[2]!, sheet.href ?? undefined),
          weight: rule.style.getPropertyValue('font-weight') || undefined,
          style: rule.style.getPropertyValue('font-style') || undefined,
          unicodeRange: rule.style.getPropertyValue('unicode-range') || undefined,
        });
      }
    }
  }
  for (const fallback of DEFAULT_FONT_URLS) {
    if (!fonts.some(font => font.family === fallback.family)) {
      push({ ...fallback, src: absoluteUrl(fallback.src) });
    }
  }
  return fonts;
}

function modifierParameter(event: KeyLike): number {
  return 1 + (event.shiftKey ? 1 : 0) + (event.altKey ? 2 : 0) + (event.ctrlKey ? 4 : 0);
}

function controlCharacter(event: KeyLike): string | null {
  if (!event.ctrlKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key.length === 1 && key >= 'a' && key <= 'z') return String.fromCharCode(key.charCodeAt(0) - 96);
  if (key === '[' || key === '3') return '\x1b';
  if (key === '\\' || key === '4') return '\x1c';
  if (key === ']' || key === '5') return '\x1d';
  if (key === '^' || key === '6') return '\x1e';
  if (key === '_' || key === '7') return '\x1f';
  if (key === '@' || key === '2') return '\x00';
  if (key === ' ') return '\x00';
  return null;
}

/**
 * Encode one host keydown. Returns null when the browser should keep the key
 * (Meta/Cmd shortcuts, dead keys, composition).
 */
export function encodeTerminalKey(event: KeyLike, context: KeyEncodeContext): string | null {
  if (event.metaKey) return null;
  const control = controlCharacter(event);
  if (control !== null) return control;
  const parameter = modifierParameter(event);
  const modifier = parameter > 1 ? `${parameter}` : null;
  const csiFinal = (final: string, plain: string) => modifier ? `\x1b[1;${modifier}${final}` : plain;
  const arrow = (final: string, plainFinal: string) => {
    if (modifier) return `\x1b[1;${modifier}${final}`;
    return context.applicationCursor ? `\x1bO${plainFinal}` : `\x1b[${final}`;
  };
  switch (event.key) {
    case 'Escape':
      return '\x1b';
    case 'Tab':
      return event.shiftKey ? '\x1b[Z' : '\t';
    case 'Enter':
      if (event.shiftKey) return '\x1b[13;2u';
      return event.altKey ? '\x1b\r' : '\r';
    case 'Backspace':
      return event.altKey ? '\x1b\x7f' : '\x7f';
    case 'Delete':
      return modifier ? `\x1b[3;${modifier}~` : '\x1b[3~';
    case 'Insert':
      return modifier ? `\x1b[2;${modifier}~` : '\x1b[2~';
    case 'Home':
      return csiFinal('H', '\x1b[H');
    case 'End':
      return csiFinal('F', '\x1b[F');
    case 'PageUp':
      return modifier ? `\x1b[5;${modifier}~` : '\x1b[5~';
    case 'PageDown':
      return modifier ? `\x1b[6;${modifier}~` : '\x1b[6~';
    case 'ArrowUp':
      return arrow('A', 'A');
    case 'ArrowDown':
      return arrow('B', 'B');
    case 'ArrowRight':
      return arrow('C', 'C');
    case 'ArrowLeft':
      return arrow('D', 'D');
    case 'F1':
      return modifier ? `\x1b[1;${modifier}P` : '\x1bOP';
    case 'F2':
      return modifier ? `\x1b[1;${modifier}Q` : '\x1bOQ';
    case 'F3':
      return modifier ? `\x1b[1;${modifier}R` : '\x1bOR';
    case 'F4':
      return modifier ? `\x1b[1;${modifier}S` : '\x1bOS';
    case 'F5':
      return modifier ? `\x1b[15;${modifier}~` : '\x1b[15~';
    case 'F6':
      return modifier ? `\x1b[17;${modifier}~` : '\x1b[17~';
    case 'F7':
      return modifier ? `\x1b[18;${modifier}~` : '\x1b[18~';
    case 'F8':
      return modifier ? `\x1b[19;${modifier}~` : '\x1b[19~';
    case 'F9':
      return modifier ? `\x1b[20;${modifier}~` : '\x1b[20~';
    case 'F10':
      return modifier ? `\x1b[21;${modifier}~` : '\x1b[21~';
    case 'F11':
      return modifier ? `\x1b[23;${modifier}~` : '\x1b[23~';
    case 'F12':
      return modifier ? `\x1b[24;${modifier}~` : '\x1b[24~';
    default:
      break;
  }
  if (event.key.length !== 1) return null;
  if (event.altKey) return `\x1b${event.key}`;
  return event.key;
}

/** Bracketed paste wrapping with the paste-injection escape stripped. */
export function encodePaste(text: string, bracketed: boolean): string {
  const safe = text.replace(/\x1b\[201~/g, '').replace(/\x00/g, '');
  if (bracketed) return `\x1b[200~${safe}\x1b[201~`;
  return safe.replace(/\r?\n/g, '\r');
}

/** SGR / X10 mouse report in cell coordinates. */
export function encodeMouseEvent(input: MouseInput): string {
  const modifiers = (input.shift ? 4 : 0) + (input.alt ? 8 : 0) + (input.ctrl ? 16 : 0);
  let button: number;
  if (input.action === 'wheel') button = input.button === 0 ? 64 : 65;
  else if (input.action === 'move') button = 32 + (input.button & 3);
  else if (input.action === 'release') button = 3;
  else button = input.button & 3;
  button += modifiers;
  if (input.format === 'sgr') {
    const suffix = input.action === 'release' ? 'm' : 'M';
    return `\x1b[<${button};${input.x + 1};${input.y + 1}${suffix}`;
  }
  const x = Math.min(222, Math.max(1, input.x + 1));
  const y = Math.min(222, Math.max(1, input.y + 1));
  return `\x1b[M${String.fromCharCode(32 + button, 32 + x, 32 + y)}`;
}

export function isCopyShortcut(event: KeyLike, hasSelection: boolean): boolean {
  return hasSelection
    && event.code === 'KeyC'
    && Boolean(event.metaKey || (event.ctrlKey && event.shiftKey));
}

export function isPasteShortcut(event: KeyLike): boolean {
  return Boolean(event.metaKey || event.ctrlKey) && (event.code === 'KeyV' || event.key.toLowerCase() === 'v');
}

/** Button to report for a motion event, or null when the mode disallows motion. */
export function mouseMoveButton(
  tracking: TerminalModes['mouseTracking'],
  buttons: number,
  lastButton: number,
): number | null {
  if (tracking === 'any') return (buttons & 3) === 0 ? 3 : lastButton;
  if (tracking === 'button') return (buttons & 3) !== 0 ? lastButton : null;
  return null;
}

export interface BeforeInputLike {
  inputType: string;
  data: string | null;
  isComposing?: boolean;
  bracketedPaste?: boolean;
}

/** Map a mobile/IME `beforeinput` to terminal bytes, or null to ignore it. */
export function encodeBeforeInput(input: BeforeInputLike): string | null {
  if (input.isComposing) return null;
  switch (input.inputType) {
    case 'insertText':
    case 'insertReplacementText':
      return input.data ?? null;
    case 'insertLineBreak':
    case 'insertParagraph':
      return '\r';
    case 'deleteContentBackward':
      return '\x7f';
    case 'deleteContentForward':
      return '\x1b[3~';
    case 'insertFromPaste':
      return input.data ? encodePaste(input.data, input.bracketedPaste ?? false) : null;
    default:
      return null;
  }
}

export interface RecentTextInput {
  text: string;
  at: number;
}

/** keydown/compositionend and beforeinput can both report the same glyph. */
export function shouldDedupeTextInput(text: string, previous: RecentTextInput | null, now: number, windowMs = 80): boolean {
  return Boolean(previous && previous.text === text && now - previous.at >= 0 && now - previous.at < windowMs);
}

export interface PointerStart {
  column: number;
  row: number;
  x: number;
  y: number;
  pointerType: string;
}

/** A mouse drag starts only after a cell change or 4 CSS px of motion. */
export function beginsSelectionDrag(
  start: PointerStart,
  cell: { column: number; row: number },
  clientX: number,
  clientY: number,
): boolean {
  if (start.pointerType === 'touch') return false;
  if (start.column !== cell.column || start.row !== cell.row) return true;
  return Math.hypot(clientX - start.x, clientY - start.y) >= 4;
}

export interface TerminalWorkerHostOptions {
  hostEl: HTMLElement;
  sessionId: string;
  wsUrl: string;
  wasmUrl: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  padding: number;
  cjkCalibration: boolean;
  theme: TerminalTheme;
  cursorBlink: boolean;
  reconnectDelayMs: number;
  /** Mint a fresh WebSocket URL (with a fresh ticket) before each reconnect. */
  resolveWsUrl?: () => Promise<string>;
  dpr?: number;
  workerUrl?: string | URL;
  onReady?: () => void;
  /** Server capabilities from the first/latest `attached` frame. */
  onAttached?: (capabilities: TerminalCapabilities) => void;
  /** The worker's socket closed; attachments and negotiated capabilities are stale. */
  onDetached?: () => void;
  onFallback?: (reason: string) => void;
  onScrollState?: (state: TerminalScrollState, id?: number) => void;
  onScrollError?: (message: string, id?: number, statusCode?: number) => void;
  onOutputFrames?: (frames: number, renderMs?: number) => void;
  onError?: (message: string) => void;
  onExit?: (code: number | null) => void;
  onTitleChange?: (title: string) => void;
}

interface PendingScroll {
  resolve: (state: TerminalScrollState) => void;
  reject: (error: Error) => void;
  timer: number;
}

interface PendingLink {
  resolve: (result: { url: string | null; range?: SelectionRange }) => void;
}

export class TerminalWorkerHost {
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly textarea: HTMLTextAreaElement;
  readonly geometry: TerminalGeometry;
  private readonly options: TerminalWorkerHostOptions;
  private readonly worker: Worker;
  private dpr: number;
  private ready = false;
  private readonly resizeObserver?: ResizeObserver;
  private cursor = { x: 0, y: 0, visible: false };
  private modes: TerminalModes = {
    applicationCursor: false,
    bracketedPaste: false,
    mouseTracking: 'none',
    mouseFormat: 'x10',
    focusEvents: false,
    kittyFlags: 0,
  };
  private disposed = false;
  private scrollId = 0;
  private readonly pendingScroll = new Map<number, PendingScroll>();
  private readonly pendingCopy = new Map<number, (text: string) => void>();
  private readonly pendingLink = new Map<number, PendingLink>();
  private selection: SelectionRange | null = null;
  private pointerStart: PointerStart | null = null;
  private draggingSelection = false;
  private mousePressActive = false;
  private didDrag = false;
  private lastMouseButton = 0;
  private lastKeyText: RecentTextInput | null = null;
  private lastCommittedText: RecentTextInput | null = null;
  private hoverTimer: number | null = null;
  private reconnectRetryTimer: number | null = null;
  private resolvingReconnect = false;
  private lastLinkCell = '';
  private lastResize: {
    surfaceSize: { width: number; height: number };
    dpr: number;
    cellMetrics: { width: number; height: number; baseline: number };
    proposal: { cols: number; rows: number };
  } | null = null;
  private lastHoverSent: { hyperlinkId: number; range: SelectionRange | null } = { hyperlinkId: 0, range: null };

  constructor(options: TerminalWorkerHostOptions) {
    this.options = options;
    this.dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const root = document.createElement('div');
    root.className = 'terminal-worker-root';
    root.style.position = 'absolute';
    root.style.inset = '0';
    // Prevent the wide off-edge hidden IME textarea from turning root into a
    // scroll container (caret scroll-into-view shifts root.scrollLeft on `hidden`).
    root.style.overflow = 'hidden';
    root.style.overflow = 'clip';
    root.style.touchAction = 'none';
    this.root = root;
    this.canvas = document.createElement('canvas');
    this.canvas.style.position = 'absolute';
    this.canvas.style.inset = '0';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    root.appendChild(this.canvas);
    this.textarea = document.createElement('textarea');
    this.textarea.className = 'terminal-worker-ime';
    this.textarea.autocapitalize = 'off';
    this.textarea.autocomplete = 'off';
    this.textarea.spellcheck = false;
    this.textarea.setAttribute('aria-label', '终端输入');
    this.textarea.style.cssText =
      'position:absolute;left:0;top:0;width:24em;height:1em;padding:0;margin:0;border:0;outline:0;resize:none;'
      + `white-space:nowrap;font-size:${options.fontSize}px;line-height:${options.lineHeight};`
      + 'overflow:hidden;opacity:0;background:transparent;color:transparent;caret-color:transparent;'
      + 'pointer-events:none;z-index:1;clip-path:inset(50%);';
    root.appendChild(this.textarea);
    options.hostEl.appendChild(root);
    this.geometry = new TerminalGeometry({
      measureCell: measureCellWithCanvas({
        fontSize: options.fontSize,
        fontFamily: options.fontFamily,
        lineHeight: options.lineHeight,
      }),
      readHostBox: readHostContentBox(root),
      devicePixelRatio: this.dpr,
      padding: options.padding,
    });
    this.worker = options.workerUrl
      ? new Worker(options.workerUrl, { type: 'module' })
      : new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', event => this.handleMessage(event.data as WorkerToMainMessage));
    this.worker.addEventListener('error', event => {
      const message = event.message || '终端 Worker 失败。';
      if (!this.ready) options.onFallback?.(message);
      else options.onError?.(message);
    });
    this.worker.addEventListener('messageerror', () => {
      const message = '终端 Worker 消息解析失败。';
      if (!this.ready) options.onFallback?.(message);
      else options.onError?.(message);
    });
    const surface = this.surfaceSize();
    const proposal = { ...this.geometry.proposal };
    const metrics = { ...this.geometry.metrics };
    const init: WorkerInitPayload = {
      sessionId: options.sessionId,
      wsUrl: options.wsUrl,
      wasmUrl: options.wasmUrl,
      dpr: this.dpr,
      fontSize: options.fontSize,
      lineHeight: options.lineHeight,
      padding: options.padding,
      fontFamily: options.fontFamily,
      cjkCalibration: options.cjkCalibration,
      theme: options.theme,
      fonts: collectTerminalFonts(options.cjkCalibration),
      initialViewport: proposal,
      cellMetrics: metrics,
      surfaceSize: surface,
      cursorBlink: options.cursorBlink,
      reconnectDelayMs: options.reconnectDelayMs,
      refreshUrlOnReconnect: Boolean(options.resolveWsUrl),
    };
    const offscreen = this.canvas.transferControlToOffscreen();
    this.worker.postMessage({ type: 'init', payload: init, canvas: offscreen }, [offscreen]);
    this.lastResize = {
      surfaceSize: { ...surface },
      dpr: this.dpr,
      cellMetrics: { ...metrics },
      proposal: { ...proposal },
    };
    this.installListeners();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.sendResize());
      this.resizeObserver.observe(root);
    }
    this.sendResize();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (this.disposed) return;
        this.geometry.remeasure();
        this.sendResize();
      });
    }
  }

  sendScroll(request: { lines: number; column?: number; row?: number }): Promise<TerminalScrollState> {
    const id = ++this.scrollId;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingScroll.delete(id);
        reject(new Error('终端滚动请求超时。'));
      }, 10_000);
      this.pendingScroll.set(id, { resolve, reject, timer });
      this.worker.postMessage({
        type: 'scroll',
        id,
        lines: request.lines,
        ...(request.column !== undefined ? { column: request.column } : {}),
        ...(request.row !== undefined ? { row: request.row } : {}),
      });
    });
  }

  syncScroll(): Promise<TerminalScrollState> {
    const id = ++this.scrollId;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingScroll.delete(id);
        reject(new Error('终端滚动同步超时。'));
      }, 10_000);
      this.pendingScroll.set(id, { resolve, reject, timer });
      this.worker.postMessage({ type: 'scroll_sync', id });
    });
  }

  async copySelection(): Promise<string> {
    const requestId = ++this.scrollId + 1_000_000;
    const text = await new Promise<string>(resolve => {
      this.pendingCopy.set(requestId, resolve);
      this.worker.postMessage({ type: 'selection_copy', requestId });
    });
    if (text && typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Clipboard permission denied; the caller still gets the text.
      }
    }
    return text;
  }

  requestLink(col: number, row: number): Promise<{ url: string | null; range?: SelectionRange }> {
    const requestId = ++this.scrollId + 2_000_000;
    return new Promise(resolve => {
      this.pendingLink.set(requestId, { resolve });
      this.worker.postMessage({ type: 'link_query', requestId, col, row });
    });
  }

  focus(): void {
    this.textarea.focus({ preventScroll: true });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.removeListeners();
    for (const pending of this.pendingScroll.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error('终端已关闭。'));
    }
    this.pendingScroll.clear();
    for (const resolve of this.pendingCopy.values()) resolve('');
    this.pendingCopy.clear();
    for (const pending of this.pendingLink.values()) pending.resolve({ url: null });
    this.pendingLink.clear();
    if (this.hoverTimer !== null) window.clearTimeout(this.hoverTimer);
    if (this.reconnectRetryTimer !== null) window.clearTimeout(this.reconnectRetryTimer);
    this.reconnectRetryTimer = null;
    this.worker.postMessage({ type: 'dispose' });
    this.worker.terminate();
    this.root.remove();
  }

  private surfaceSize(): { width: number; height: number } {
    const box = readHostContentBox(this.root)();
    return {
      width: Math.max(1, Math.round(box.width * this.dpr)),
      height: Math.max(1, Math.round(box.height * this.dpr)),
    };
  }

  private sendResize(): void {
    if (this.disposed) return;
    const dpr = this.options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    if (dpr !== this.dpr) this.dpr = dpr;
    this.geometry.reproposal();
    const surface = this.surfaceSize();
    const metrics = this.geometry.metrics;
    const proposal = this.geometry.proposal;
    const last = this.lastResize;
    if (
      last
      && last.surfaceSize.width === surface.width
      && last.surfaceSize.height === surface.height
      && last.dpr === this.dpr
      && last.cellMetrics.width === metrics.width
      && last.cellMetrics.height === metrics.height
      && last.cellMetrics.baseline === metrics.baseline
      && last.proposal.cols === proposal.cols
      && last.proposal.rows === proposal.rows
    ) {
      return;
    }
    this.lastResize = {
      surfaceSize: { ...surface },
      dpr: this.dpr,
      cellMetrics: { width: metrics.width, height: metrics.height, baseline: metrics.baseline },
      proposal: { cols: proposal.cols, rows: proposal.rows },
    };
    this.worker.postMessage({
      type: 'resize',
      surfaceSize: this.lastResize.surfaceSize,
      dpr: this.lastResize.dpr,
      cellMetrics: this.lastResize.cellMetrics,
      proposal: this.lastResize.proposal,
    });
    this.positionIme();
  }

  private handleMessage(message: WorkerToMainMessage): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'ready':
        this.ready = true;
        this.options.onReady?.();
        this.sendResize();
        return;
      case 'attached':
        if (this.reconnectRetryTimer !== null) {
          window.clearTimeout(this.reconnectRetryTimer);
          this.reconnectRetryTimer = null;
        }
        this.options.onAttached?.(message.capabilities);
        return;
      case 'detached':
        this.options.onDetached?.();
        return;
      case 'reconnect_needed':
        this.requestReconnectUrl();
        return;
      case 'geometry': {
        this.geometry.applyDecision(message.geometry);
        this.positionIme();
        return;
      }
      case 'cursor':
        this.cursor = { x: message.x, y: message.y, visible: message.visible };
        this.positionIme();
        return;
      case 'modes':
        this.modes = {
          applicationCursor: message.applicationCursor,
          bracketedPaste: message.bracketedPaste,
          mouseTracking: message.mouseTracking,
          mouseFormat: message.mouseFormat,
          focusEvents: message.focusEvents,
          kittyFlags: message.kittyFlags,
        };
        return;
      case 'scroll_state': {
        const id = message.id;
        if (id !== undefined) {
          const pending = this.pendingScroll.get(id);
          if (pending) {
            this.pendingScroll.delete(id);
            window.clearTimeout(pending.timer);
            pending.resolve(message.state);
          }
        }
        this.options.onScrollState?.(message.state, id);
        return;
      }
      case 'scroll_error': {
        const id = message.id;
        if (id !== undefined) {
          const pending = this.pendingScroll.get(id);
          if (pending) {
            this.pendingScroll.delete(id);
            window.clearTimeout(pending.timer);
            pending.reject(new Error(message.message));
          }
        }
        this.options.onScrollError?.(message.message, id, message.statusCode);
        return;
      }
      case 'selection_text': {
        const resolve = this.pendingCopy.get(message.requestId);
        if (resolve) {
          this.pendingCopy.delete(message.requestId);
          resolve(message.text);
        }
        return;
      }
      case 'link_result': {
        const pending = this.pendingLink.get(message.requestId);
        if (pending) {
          this.pendingLink.delete(message.requestId);
          pending.resolve({ url: message.url, range: message.range });
        }
        return;
      }
      case 'title':
        this.options.onTitleChange?.(message.title);
        return;
      case 'frame_batch':
        this.options.onOutputFrames?.(message.frames, message.renderMs);
        return;
      case 'exit':
        this.options.onExit?.(message.code);
        return;
      case 'error':
        this.options.onError?.(message.message);
        return;
      case 'fallback':
        this.options.onFallback?.(message.reason);
        return;
    }
  }

  private requestReconnectUrl(): void {
    if (this.disposed || this.resolvingReconnect) return;
    const resolveUrl = this.options.resolveWsUrl;
    if (!resolveUrl) {
      this.worker.postMessage({ type: 'reconnect', wsUrl: this.options.wsUrl });
      return;
    }
    this.resolvingReconnect = true;
    void resolveUrl()
      .then(wsUrl => {
        this.resolvingReconnect = false;
        if (this.disposed) return;
        if (!wsUrl) throw new Error('empty terminal reconnect URL');
        this.worker.postMessage({ type: 'reconnect', wsUrl });
      })
      .catch(() => {
        this.resolvingReconnect = false;
        if (this.disposed || this.options.reconnectDelayMs <= 0) return;
        if (this.reconnectRetryTimer !== null) return;
        this.reconnectRetryTimer = window.setTimeout(() => {
          this.reconnectRetryTimer = null;
          this.requestReconnectUrl();
        }, this.options.reconnectDelayMs);
      });
  }

  private resetImeScroll(): void {
    this.textarea.scrollTop = 0;
    this.textarea.scrollLeft = 0;
    this.root.scrollLeft = 0;
    this.root.scrollTop = 0;
  }

  private positionIme(): void {
    this.resetImeScroll();
    const decided = this.geometry.decided;
    if (!decided) return;
    if (this.composing) return;
    const box = this.geometry.canvasBox();
    const metrics = this.geometry.metrics;
    const maxLeft = Math.max(0, box.cssWidth - metrics.width);
    const maxTop = Math.max(0, box.cssHeight - metrics.height);
    const rawLeft = box.gridOriginX + this.cursor.x * metrics.width;
    const rawTop = box.gridOriginY + this.cursor.y * metrics.height;
    const left = Math.min(Math.max(0, rawLeft), maxLeft);
    const top = Math.min(Math.max(0, rawTop), maxTop);
    this.textarea.style.left = `${left}px`;
    this.textarea.style.top = `${top}px`;
    this.textarea.style.height = `${metrics.height}px`;
    this.resetImeScroll();
  }

  private readonly onImeScroll = (): void => {
    this.resetImeScroll();
  };

  private installListeners(): void {
    this.textarea.addEventListener('keydown', this.onKeyDown);
    this.textarea.addEventListener('compositionstart', this.onCompositionStart);
    this.textarea.addEventListener('compositionupdate', this.onCompositionUpdate);
    this.textarea.addEventListener('compositionend', this.onCompositionEnd);
    this.textarea.addEventListener('beforeinput', this.onBeforeInput);
    this.textarea.addEventListener('input', this.onInput);
    this.textarea.addEventListener('paste', this.onPaste);
    this.textarea.addEventListener('focus', this.onFocus);
    this.textarea.addEventListener('blur', this.onBlur);
    this.textarea.addEventListener('scroll', this.onImeScroll);
    this.root.addEventListener('scroll', this.onImeScroll);
    this.root.addEventListener('pointerdown', this.onPointerDown);
    this.root.addEventListener('pointermove', this.onPointerMove);
    this.root.addEventListener('pointerup', this.onPointerUp);
    this.root.addEventListener('pointercancel', this.onPointerUp);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('dblclick', this.onDoubleClick);
    this.root.addEventListener('contextmenu', this.onContextMenu);
  }

  private removeListeners(): void {
    this.textarea.removeEventListener('keydown', this.onKeyDown);
    this.textarea.removeEventListener('compositionstart', this.onCompositionStart);
    this.textarea.removeEventListener('compositionupdate', this.onCompositionUpdate);
    this.textarea.removeEventListener('compositionend', this.onCompositionEnd);
    this.textarea.removeEventListener('beforeinput', this.onBeforeInput);
    this.textarea.removeEventListener('input', this.onInput);
    this.textarea.removeEventListener('paste', this.onPaste);
    this.textarea.removeEventListener('focus', this.onFocus);
    this.textarea.removeEventListener('blur', this.onBlur);
    this.textarea.removeEventListener('scroll', this.onImeScroll);
    this.root.removeEventListener('scroll', this.onImeScroll);
    this.root.removeEventListener('pointerdown', this.onPointerDown);
    this.root.removeEventListener('pointermove', this.onPointerMove);
    this.root.removeEventListener('pointerup', this.onPointerUp);
    this.root.removeEventListener('pointercancel', this.onPointerUp);
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('dblclick', this.onDoubleClick);
    this.root.removeEventListener('contextmenu', this.onContextMenu);
  }

  private composing = false;

  private clearSelection(): void {
    if (!this.selection) return;
    this.selection = null;
    this.worker.postMessage({ type: 'selection_set', range: null });
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.composing || event.isComposing || event.keyCode === 229) return;
    if (isCopyShortcut(event, Boolean(this.selection))) {
      event.preventDefault();
      void this.copySelection();
      return;
    }
    if (isPasteShortcut(event)) return;
    const data = encodeTerminalKey(event, {
      applicationCursor: this.modes.applicationCursor,
      bracketedPaste: this.modes.bracketedPaste,
      kittyFlags: this.modes.kittyFlags,
    });
    if (data === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.clearSelection();
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.lastKeyText = { text: data, at: performance.now() };
    }
    this.sendInput(data);
  };

  private readonly onCompositionStart = (): void => {
    this.composing = true;
    this.resetImeScroll();
  };

  private readonly onCompositionUpdate = (): void => {
    this.composing = true;
    this.resetImeScroll();
  };

  private readonly onCompositionEnd = (event: CompositionEvent): void => {
    this.composing = false;
    this.textarea.value = '';
    if (event.data) {
      this.clearSelection();
      this.lastCommittedText = { text: event.data, at: performance.now() };
      this.sendInput(event.data);
    }
    this.positionIme();
  };

  private readonly onBeforeInput = (event: InputEvent): void => {
    if (this.composing || event.isComposing) return;
    const pasted = event.inputType === 'insertFromPaste' && !event.data
      ? event.dataTransfer?.getData('text/plain') ?? null
      : event.data;
    const data = encodeBeforeInput({
      inputType: event.inputType,
      data: pasted,
      isComposing: event.isComposing,
      bracketedPaste: this.modes.bracketedPaste,
    });
    if (data === null) return;
    const now = performance.now();
    if (shouldDedupeTextInput(data, this.lastKeyText, now) || shouldDedupeTextInput(data, this.lastCommittedText, now)) {
      this.textarea.value = '';
      return;
    }
    if (event.cancelable) event.preventDefault();
    this.textarea.value = '';
    this.sendInput(data);
  };

  private readonly onInput = (event: Event): void => {
    if (this.composing || (event as InputEvent).isComposing) {
      this.resetImeScroll();
      return;
    }
    this.textarea.value = '';
    this.resetImeScroll();
  };

  private readonly onPaste = (event: ClipboardEvent): void => {
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    this.textarea.value = '';
    if (!text) return;
    const now = performance.now();
    if (shouldDedupeTextInput(text, this.lastCommittedText, now)) return;
    this.lastCommittedText = { text, at: now };
    this.sendInput(encodePaste(text, this.modes.bracketedPaste));
  };

  private readonly onFocus = (): void => {
    this.worker.postMessage({ type: 'focus', focused: true });
  };

  private readonly onBlur = (): void => {
    this.composing = false;
    this.textarea.value = '';
    this.resetImeScroll();
    this.worker.postMessage({ type: 'focus', focused: false });
    this.positionIme();
  };

  private cellAt(event: PointerEvent | MouseEvent): { column: number; row: number } | null {
    if (!this.geometry.decided) return null;
    const box = this.root.getBoundingClientRect();
    const cell = this.geometry.cellAt(event.clientX - box.left, event.clientY - box.top);
    return { column: cell.col, row: cell.row };
  }

  private sendInput(data: string): void {
    this.worker.postMessage({ type: 'input', data });
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.focus();
    this.clearSelection();
    this.didDrag = false;
    this.pointerStart = null;
    this.mousePressActive = false;
    const cell = this.cellAt(event);
    if (!cell) return;
    const tracking = this.modes.mouseTracking !== 'none' && !event.shiftKey;
    if (tracking) {
      this.mousePressActive = true;
      this.lastMouseButton = event.button;
      this.worker.postMessage({
        type: 'input',
        data: encodeMouseEvent({
          action: 'press',
          button: event.button,
          x: cell.column,
          y: cell.row,
          shift: event.shiftKey,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          format: this.modes.mouseFormat,
        }),
      });
      event.preventDefault();
      return;
    }
    if (event.button !== 0 || event.pointerType === 'touch') return;
    this.root.setPointerCapture(event.pointerId);
    this.pointerStart = {
      column: cell.column,
      row: cell.row,
      x: event.clientX,
      y: event.clientY,
      pointerType: event.pointerType,
    };
    event.preventDefault();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const cell = this.cellAt(event);
    if (!cell) return;
    if (this.modes.mouseTracking !== 'none' && !event.shiftKey) {
      const button = mouseMoveButton(this.modes.mouseTracking, event.buttons, this.lastMouseButton);
      if (button !== null) {
        this.worker.postMessage({
          type: 'input',
          data: encodeMouseEvent({
            action: 'move',
            button,
            x: cell.column,
            y: cell.row,
            shift: event.shiftKey,
            alt: event.altKey,
            ctrl: event.ctrlKey,
            format: this.modes.mouseFormat,
          }),
        });
        return;
      }
    }
    if (this.pointerStart && beginsSelectionDrag(this.pointerStart, cell, event.clientX, event.clientY)) {
      this.draggingSelection = true;
      this.didDrag = true;
      this.selection = {
        anchor: { column: this.pointerStart.column, row: this.pointerStart.row },
        focus: cell,
      };
      this.worker.postMessage({ type: 'selection_set', range: this.selection });
      return;
    }
    if (this.draggingSelection) return;
    if (this.hoverTimer !== null) window.clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = null;
      const key = `${cell.column},${cell.row}`;
      if (key === this.lastLinkCell) return;
      this.lastLinkCell = key;
      void this.requestLink(cell.column, cell.row).then(result => {
        if (this.disposed) return;
        this.root.style.cursor = result.url ? 'pointer' : '';
        const next = { hyperlinkId: result.url ? 1 : 0, range: result.range ?? null };
        const last = this.lastHoverSent;
        if (
          next.hyperlinkId === 0
          && next.range === null
          && last.hyperlinkId === 0
          && last.range === null
        ) {
          return;
        }
        this.lastHoverSent = next;
        this.worker.postMessage({ type: 'hover_link', ...next });
      });
    }, 80);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.mousePressActive) {
      this.mousePressActive = false;
      const cell = this.cellAt(event);
      if (cell) {
        this.worker.postMessage({
          type: 'input',
          data: encodeMouseEvent({
            action: 'release',
            button: event.button,
            x: cell.column,
            y: cell.row,
            shift: event.shiftKey,
            alt: event.altKey,
            ctrl: event.ctrlKey,
            format: this.modes.mouseFormat,
          }),
        });
      }
    }
    this.pointerStart = null;
    this.draggingSelection = false;
    if (this.root.hasPointerCapture(event.pointerId)) this.root.releasePointerCapture(event.pointerId);
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (this.didDrag) {
      this.didDrag = false;
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      const cell = this.cellAt(event);
      if (!cell) return;
      void this.requestLink(cell.column, cell.row).then(result => {
        if (result.url && typeof window !== 'undefined') window.open(result.url, '_blank', 'noopener,noreferrer');
      });
      return;
    }
    const cell = this.cellAt(event);
    if (!cell) return;
    if (event.detail >= 3) {
      this.selection = { anchor: cell, focus: cell, unit: 'line' };
    } else if (event.detail === 2) {
      this.selection = { anchor: cell, focus: cell, unit: 'word' };
    } else {
      return;
    }
    this.worker.postMessage({ type: 'selection_set', range: this.selection });
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    const cell = this.cellAt(event);
    if (!cell) return;
    this.selection = { anchor: cell, focus: cell, unit: 'word' };
    this.worker.postMessage({ type: 'selection_set', range: this.selection });
  };

  private readonly onContextMenu = (event: MouseEvent): void => {
    if (this.modes.mouseTracking !== 'none' && !event.shiftKey) event.preventDefault();
  };

}
