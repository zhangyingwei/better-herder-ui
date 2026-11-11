import { useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, CompositionEvent, FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { BrowserCommand, BrowserEvent, BrowserButton, BrowserViewport, BrowserPageInfo, BrowserDialogType } from '../../shared/browser';
import { BROWSER_LIMITS } from '../../shared/browser';
import type { Panel, PanelUi, Project } from '../../shared/types';
import { api, apiBlob, ApiError } from '../api';
import { userErrorText } from '../error-copy';
import { AlertDialog, Button, Field, Icon, IconButton } from '../ui';
import { EmptyState } from './EmptyState';
import { InlineNotice } from './Notices';

const VIEWPORTS = ['375x812', '768x1024', '1280x800', '1440x900'] as const;
const ZOOMS = [50, 75, 100, 125, 150];
const DEFAULT_VIEWPORT = VIEWPORTS[0];
const RECONNECT_MAX = 10_000;
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

type Connection = 'connecting' | 'loading' | 'idle' | 'error';

export interface LiveBrowserProps {
  project: Project;
  panel: Panel;
  ui: PanelUi;
  onUi: (patch: Partial<PanelUi>) => void;
  mobile: boolean;
}

export function parseViewport(value: string): BrowserViewport {
  const [width, height] = value.split('x').map(Number);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : parseViewport(DEFAULT_VIEWPORT);
}

/** Wheel deltas arrive in pixels, lines or pages; the remote page expects pixels. */
export function normalizeWheel(delta: number, deltaMode: number, viewportHeight: number): number {
  if (!Number.isFinite(delta)) return 0;
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * viewportHeight;
  return delta;
}

export function mapPointer(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }, viewport: BrowserViewport) {
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  return {
    x: Math.max(0, Math.min(viewport.width - 1, (clientX - rect.left) / rect.width * viewport.width)),
    y: Math.max(0, Math.min(viewport.height - 1, (clientY - rect.top) / rect.height * viewport.height)),
  };
}

type KeyLike = Pick<KeyboardEvent<HTMLTextAreaElement>, 'key' | 'code' | 'keyCode' | 'location' | 'repeat' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'> & { isComposing: boolean };

/** Printable keys carry their text so the server can synthesize both key and character events. */
export function keyCommand(event: KeyLike, action: 'down' | 'up'): Extract<BrowserCommand, { type: 'key' }> | null {
  if (event.isComposing || event.keyCode === 229 || event.key === 'Unidentified') return null;
  const printable = action === 'down' && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
  return {
    type: 'key', action, key: event.key, code: event.code, keyCode: event.keyCode, location: event.location,
    ...(printable ? { text: event.key } : {}),
    altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, repeat: event.repeat,
  };
}

function normalizeAddress(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.href;
  } catch { return null; }
}

/** Passwords typed into the address bar stay in memory, never in panel state. */
export function redactCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = '';
    parsed.password = '';
    return parsed.href;
  } catch { return url; }
}

async function fileBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  return btoa(binary);
}

const isBitmap = (source: ImageBitmap | HTMLImageElement): source is ImageBitmap => typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap;

function modifierMask(event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

function Notice({ children, error = false, loading = false, retry }: { children: React.ReactNode; error?: boolean; loading?: boolean; retry?: () => void }) {
  return <InlineNotice tone={error ? 'error' : 'info'} loading={loading} retry={retry}>{children}</InlineNotice>;
}

export function LiveBrowser({ project, panel, ui, onUi, mobile }: LiveBrowserProps) {
  const viewport = parseViewport(ui.viewport);
  const zoom = ZOOMS.includes(ui.zoom) ? ui.zoom : 100;
  const initialUrl = ui.browserUrl || project.browserUrl || '';
  const [address, setAddress] = useState(initialUrl);
  const [addressError, setAddressError] = useState('');
  const [started, setStarted] = useState(Boolean(initialUrl));
  const [status, setStatus] = useState<Connection>('connecting');
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  const [title, setTitle] = useState('');
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [frameSize, setFrameSize] = useState(viewport);
  const [hasFrame, setHasFrame] = useState(false);
  const [pages, setPages] = useState<BrowserPageInfo[]>([]);
  const [activePageId, setActivePageId] = useState('main');
  const [dialog, setDialog] = useState<{ id: number; dialogType: BrowserDialogType; message: string; defaultValue?: string; pageId?: string } | null>(null);
  const [dialogText, setDialogText] = useState('');
  const [chooser, setChooser] = useState<{ multiple: boolean } | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  // The upload is async; a newer chooser may replace this one while it runs.
  // Keep the current chooser in a ref so a stale upload cannot answer it.
  const chooserRef = useRef(chooser);
  chooserRef.current = chooser;
  const [fileError, setFileError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const keysRef = useRef<HTMLTextAreaElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLInputElement>(null);
  const addressFocused = useRef(false);
  const sendRef = useRef<(command: BrowserCommand) => boolean>(() => false);
  const viewportRef = useRef(viewport);
  const frameSizeRef = useRef(viewport);
  const urlRef = useRef(initialUrl);
  const pendingNavigate = useRef('');
  const forceNavigate = useRef('');
  const pressedModifiers = useRef(new Set<string>());
  const composing = useRef(false);
  const frameToken = useRef(0);
  const hasFrameRef = useRef(false);
  const decoding = useRef(false);
  const onUiRef = useRef(onUi);
  const persistedUrl = useRef(initialUrl);
  const clickState = useRef({ at: 0, x: 0, y: 0, count: 0 });
  const pointerState = useRef({ type: null as 'mouse' | 'touch' | null, id: null as number | null, down: false, move: 0, x: 0, y: 0, downX: 0, downY: 0, button: 'left' as BrowserButton, clickCount: 1 });
  const wheelState = useRef({ x: 0, y: 0, deltaX: 0, deltaY: 0, modifiers: 0, frame: 0 });
  viewportRef.current = viewport;
  frameSizeRef.current = frameSize;
  onUiRef.current = onUi;

  useEffect(() => {
    if (!addressFocused.current) setAddress(serverUrl || initialUrl);
  }, [serverUrl, initialUrl]);

  // A browser prompt holds the keyboard in its input; a confirm/alert defaults
  // to the accept action, matching the old in-panel card. Phones keep the
  // primitive's own focus so a prompt never raises the keyboard unasked. The
  // remote page's own keyboard proxy (keysRef) is untouched.
  useEffect(() => {
    if (!dialog || mobile) return;
    const frame = requestAnimationFrame(() => {
      if (dialog.dialogType === 'prompt') {
        const input = promptRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.select();
        return;
      }
      document.querySelector<HTMLButtonElement>('.tools-browser-dialog .ui-overlay-actions .ui-button:last-child')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [dialog?.id, dialog?.dialogType, mobile]);

  useEffect(() => {
    if (!started) return;
    let disposed = false;
    let attempt = 0;
    let retry: number | undefined;
    let socket: WebSocket | null = null;
    let pendingReady = true;

    const send = (command: BrowserCommand) => {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(command));
      return true;
    };
    sendRef.current = send;

    const schedule = () => {
      if (disposed) return;
      const delay = Math.min(RECONNECT_MAX, 1_000 * 2 ** attempt++);
      retry = window.setTimeout(() => void connect(), delay);
    };

    const draw = (source: ImageBitmap | HTMLImageElement) => {
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      const width = isBitmap(source) ? source.width : source.naturalWidth;
      const height = isBitmap(source) ? source.height : source.naturalHeight;
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      context.drawImage(source, 0, 0);
      if (!hasFrameRef.current) { hasFrameRef.current = true; setHasFrame(true); }
    };

    let pendingFrame: ArrayBuffer | null = null;
    const frame = (buffer: ArrayBuffer) => {
      // Decoding is slower than the stream on phones; keep the newest frame so a page
      // that stopped changing still ends on its final state.
      if (decoding.current) { pendingFrame = buffer; return; }
      decoding.current = true;
      const token = ++frameToken.current;
      const blob = new Blob([buffer], { type: 'image/jpeg' });
      const image = typeof createImageBitmap === 'function'
        ? createImageBitmap(blob)
        : new Promise<HTMLImageElement>((resolve, reject) => {
          const element = new Image(); const url = URL.createObjectURL(blob);
          element.onload = () => { URL.revokeObjectURL(url); resolve(element); };
          element.onerror = () => { URL.revokeObjectURL(url); reject(new Error('截图无法显示')); };
          element.src = url;
        });
      void image.then(source => {
        if (disposed || token !== frameToken.current) { if (isBitmap(source)) source.close(); return; }
        draw(source);
        if (isBitmap(source)) source.close();
      }).catch(() => undefined).finally(() => {
        decoding.current = false;
        const next = pendingFrame;
        pendingFrame = null;
        if (!disposed && next) frame(next);
      });
    };

    const syncAddress = (url: string) => {
      // about:blank is the server's placeholder before the first navigation.
      // Chromium reports chrome-error:// for its own error pages; that is not a
      // real address and must never replace or overwrite the requested one.
      if (!url || url === 'about:blank' || !/^https?:\/\//i.test(url)) return;
      urlRef.current = url;
      setServerUrl(url);
      if (!addressFocused.current) setAddress(url);
      if (url !== persistedUrl.current) {
        persistedUrl.current = url;
        // Basic Auth credentials stay in this tab's memory, not in saved panel state.
        onUiRef.current({ browserUrl: redactCredentials(url) });
      }
    };

    const saveDownload = async (file: { id: string; name: string }) => {
      try {
        const blob = await apiBlob(`/api/browser/${encodeURIComponent(panel.id)}/downloads/${encodeURIComponent(file.id)}`);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name || 'download';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (caught) {
        setError(userErrorText(caught));
      }
    };

    const handleEvent = (message: BrowserEvent) => {
      if (message.type === 'ready' || message.type === 'meta') setFrameSize(message.viewport);
      if (message.type === 'download') { void saveDownload(message); }
      if (message.type === 'pages') {
        setPages(message.pages);
        setActivePageId(message.activeId);
        // A dialog belongs to one page; drop it if that window disappeared.
        setDialog(current => current?.pageId && !message.pages.some(item => item.id === current.pageId) ? null : current);
      }
      if (message.type === 'dialog') {
        setDialog(message);
        setDialogText(message.defaultValue ?? '');
      }
      if (message.type === 'filechooser') {
        setChooser({ multiple: message.multiple });
        setFileError('');
      }
      if (message.type === 'ready') {
        attempt = 0;
        syncAddress(message.url);
        setTitle(message.title);
        setCanGoBack(message.canGoBack);
        setCanGoForward(message.canGoForward);
        setStatus('idle');
        setError('');
        if (pendingReady) {
          pendingReady = false;
          const forced = forceNavigate.current;
          forceNavigate.current = '';
          const target = forced || pendingNavigate.current;
          pendingNavigate.current = '';
          // A fresh server session navigates to the requested URL itself; only
          // ask again when it reattached an older page (or retry forced a reload).
          if (target && message.url !== 'about:blank' && (forced || target !== message.url)) void send({ type: 'navigate', url: target });
        }
      }
      if (message.type === 'state') {
        if (message.url) syncAddress(message.url);
        if (message.title !== undefined) setTitle(message.title);
        if (message.canGoBack !== undefined) setCanGoBack(message.canGoBack);
        if (message.canGoForward !== undefined) setCanGoForward(message.canGoForward);
        if (message.status === 'error') { setStatus('error'); if (message.message) setError(message.message); }
        else { setStatus(message.status); if (message.status === 'loading' || message.status === 'idle') setError(''); }
      }
      if (message.type === 'error') { setStatus('error'); setError(message.message); }
    };

    const connect = async () => {
      if (disposed) return;
      let ticket: string;
      try {
        ticket = (await api<{ ticket: string }>(`/api/browser/${encodeURIComponent(panel.id)}/ticket`, { method: 'POST', body: '{}' })).ticket;
      } catch (caught) {
        if (disposed) return;
        setError(userErrorText(caught)); setStatus('error');
        // A deleted panel never comes back; retrying only spins against a 404.
        if (!(caught instanceof ApiError && caught.status === 404)) schedule();
        return;
      }
      if (disposed) return;
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const next = new WebSocket(`${protocol}//${location.host}/api/browser/${encodeURIComponent(panel.id)}/live?ticket=${encodeURIComponent(ticket)}`);
      next.binaryType = 'arraybuffer';
      socket = next; pendingReady = true;
      next.onopen = () => {
        if (disposed) return;
        setConnected(true);
        setStatus('loading');
        // A reconnected server resends any dialog that is still blocking its page.
        setDialog(null);
        setChooser(null);
        setFileError('');
        void send({ type: 'open', url: urlRef.current, viewport: viewportRef.current });
      };
      next.onmessage = message => {
        if (disposed) return;
        if (typeof message.data === 'string') {
          try { handleEvent(JSON.parse(message.data) as BrowserEvent); } catch { /* Ignore malformed control frames. */ }
          return;
        }
        if (message.data instanceof ArrayBuffer) frame(message.data);
        else if (message.data instanceof Blob) void message.data.arrayBuffer().then(frame).catch(() => undefined);
      };
      next.onclose = close => {
        if (disposed) return;
        setConnected(false);
        if (close.code === 4001) { setStatus('error'); setError('这个浏览器已在另一个窗口打开。'); return; }
        if (close.code === 4002) { setStatus('error'); setError('同时打开的预览过多，请关闭其他浏览页面后重试。'); return; }
        setStatus('connecting');
        schedule();
      };
      next.onerror = () => next.close();
    };

    void connect();
    return () => {
      // Release a gesture before the socket goes away so the reused page is not left pressed.
      const pointer = pointerState.current;
      if (pointer.down) {
        if (pointer.type === 'touch') sendRef.current({ type: 'touch', action: 'cancel', points: [] });
        else sendRef.current({ type: 'pointer', action: 'up', x: pointer.x, y: pointer.y, button: pointer.button, clickCount: 0, buttons: 0, modifiers: 0 });
        pointer.down = false; pointer.type = null; pointer.id = null;
      }
      decoding.current = false;
      pendingFrame = null;
      disposed = true;
      window.clearTimeout(retry);
      socket?.close();
      sendRef.current = () => false;
    };
  }, [panel.id, started, retryKey]);

  useEffect(() => {
    setFrameSize(viewport);
    sendRef.current({ type: 'resize', viewport });
  }, [viewport.width, viewport.height]);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const state = wheelState.current;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const position = mapPointer(event.clientX, event.clientY, rect, frameSizeRef.current);
      state.x = position.x; state.y = position.y;
      state.deltaX += normalizeWheel(event.deltaX, event.deltaMode, frameSizeRef.current.height);
      state.deltaY += normalizeWheel(event.deltaY, event.deltaMode, frameSizeRef.current.height);
      state.modifiers = modifierMask(event);
      if (state.frame) return;
      state.frame = requestAnimationFrame(() => {
        state.frame = 0;
        sendRef.current({ type: 'wheel', x: state.x, y: state.y, deltaX: state.deltaX, deltaY: state.deltaY, modifiers: state.modifiers });
        state.deltaX = 0; state.deltaY = 0;
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
      if (state.frame) cancelAnimationFrame(state.frame);
      state.frame = 0; state.deltaX = 0; state.deltaY = 0;
    };
  }, [started, hasFrame, error]);

  useEffect(() => () => {
    const pointer = pointerState.current;
    if (pointer.move) cancelAnimationFrame(pointer.move);
    const wheel = wheelState.current;
    if (wheel.frame) cancelAnimationFrame(wheel.frame);
  }, []);

  const currentUrl = () => normalizeAddress(address) ?? normalizeAddress(serverUrl) ?? urlRef.current;

  function navigate(event?: FormEvent) {
    event?.preventDefault();
    const target = normalizeAddress(address);
    if (!target) { setAddressError('请输入有效的 http 或 https 地址。'); return; }
    setAddressError('');
    setError('');
    setAddress(target);
    setServerUrl(target);
    urlRef.current = target;
    persistedUrl.current = target;
    pendingNavigate.current = target;
    setStarted(true);
    onUi({ browserUrl: redactCredentials(target) });
    if (sendRef.current({ type: 'navigate', url: target })) pendingNavigate.current = '';
  }

  function history(action: 'back' | 'forward' | 'reload' | 'stop') {
    if (sendRef.current({ type: 'history', action })) return;
    if (action === 'reload') { setError(''); setRetryKey(value => value + 1); }
  }

  function retry() {
    // Reconnect as well: the first open may have failed before the server had a
    // session, in which case a plain navigate would be ignored forever.
    const target = currentUrl();
    setError('');
    setStatus('connecting');
    forceNavigate.current = target;
    // Avoid a wasted first navigation to the previous URL before the forced one.
    if (target) urlRef.current = target;
    setRetryKey(value => value + 1);
  }

  function answerDialog(accept: boolean) {
    if (!dialog) return;
    sendRef.current({ type: 'dialog', id: dialog.id, accept, ...(accept && dialog.dialogType === 'prompt' ? { text: dialogText } : {}) });
    setDialog(null);
  }

  function cancelChooser() {
    // Uploading owns the chooser until it finishes: cancelling now would let a
    // stale upload answer the next chooser with the previous file list.
    if (fileBusy) return;
    sendRef.current({ type: 'files', ids: [] });
    setChooser(null);
    setFileError('');
  }

  function switchPage(id: string) {
    if (!id || id === activePageId) return;
    setActivePageId(id);
    setHasFrame(false);
    setError('');
    sendRef.current({ type: 'page', action: 'switch', id });
  }

  function closePage() {
    if (activePageId === 'main') return;
    sendRef.current({ type: 'page', action: 'close', id: activePageId });
  }

  async function pickFiles(files: FileList | null) {
    const target = chooser;
    if (!target || fileBusy) return;
    if (!files?.length) {
      // An empty list cancels the browser's file chooser.
      sendRef.current({ type: 'files', ids: [] });
      setChooser(null);
      return;
    }
    setFileBusy(true);
    setFileError('');
    try {
      const payload = await Promise.all([...files].map(async file => ({
        name: file.name,
        content_type: file.type || 'application/octet-stream',
        data_base64: await fileBase64(file),
      })));
      const result = await api<{ files: { id: string; name: string }[] }>(`/api/browser/${encodeURIComponent(panel.id)}/files`, {
        method: 'POST', body: JSON.stringify({ files: payload }),
      });
      // The page moved on while we uploaded: drop the result instead of
      // answering a chooser it was never selected for.
      if (chooserRef.current !== target) return;
      sendRef.current({ type: 'files', ids: result.files.map(file => file.id) });
      setChooser(null);
    } catch (caught) {
      setFileError(userErrorText(caught));
    } finally {
      setFileBusy(false);
    }
  }

  function focusKeyboard() {
    const input = keysRef.current;
    if (input && document.activeElement !== input) input.focus({ preventScroll: true });
  }

  function point(event: { clientX: number; clientY: number }) {
    return mapPointer(event.clientX, event.clientY, canvasRef.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 }, frameSizeRef.current);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    // Without this the browser's default mousedown moves focus to the canvas and the hidden input loses the keyboard.
    event.preventDefault();
    const pointer = pointerState.current;
    const type = event.pointerType === 'touch' ? 'touch' : 'mouse';
    // The protocol forwards one touch point; ignore extra fingers instead of emitting contradictory starts.
    if (type === 'touch' && pointer.down) return;
    const position = point(event);
    pointer.type = type;
    pointer.id = event.pointerId;
    pointer.down = true;
    pointer.x = position.x; pointer.y = position.y; pointer.downX = position.x; pointer.downY = position.y;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Capture is best-effort. */ }
    if (pointer.type === 'touch') {
      sendRef.current({ type: 'touch', action: 'start', points: [position] });
      return;
    }
    focusKeyboard();
    const button: BrowserButton = event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left';
    const now = performance.now();
    const click = clickState.current;
    const count = now - click.at < 420 && Math.hypot(position.x - click.x, position.y - click.y) < 8 ? Math.min(3, click.count + 1) : 1;
    clickState.current = { at: now, x: position.x, y: position.y, count };
    pointer.button = button; pointer.clickCount = count;
    sendRef.current({ type: 'pointer', action: 'down', ...position, button, clickCount: count, buttons: event.buttons, modifiers: modifierMask(event) });
  }

  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const pointer = pointerState.current;
    const type = event.pointerType === 'touch' ? 'touch' : 'mouse';
    if (pointer.type === null) pointer.type = type;
    if (pointer.type === 'touch' && (!pointer.down || event.pointerId !== pointer.id)) return;
    const position = point(event);
    pointer.x = position.x; pointer.y = position.y;
    if (pointer.type === 'touch' && Math.hypot(position.x - pointer.downX, position.y - pointer.downY) > 8) {
      // A drag scrolls the remote page; suppress the keyboard on release.
      pointer.downX = Number.NaN;
    }
    if (pointer.move) return;
    const modifiers = modifierMask(event);
    const buttons = event.buttons;
    pointer.move = requestAnimationFrame(() => {
      pointer.move = 0;
      if (pointer.type === 'touch') sendRef.current({ type: 'touch', action: 'move', points: [{ x: pointer.x, y: pointer.y }] });
      else sendRef.current({ type: 'pointer', action: 'move', x: pointer.x, y: pointer.y, button: pointer.button, clickCount: 0, buttons, modifiers });
    });
  }

  function onPointerUp(event: ReactPointerEvent<HTMLCanvasElement>) {
    const pointer = pointerState.current;
    if (!pointer.down) return;
    if (pointer.type === 'touch' && event.pointerId !== pointer.id) return;
    if (pointer.move) { cancelAnimationFrame(pointer.move); pointer.move = 0; }
    const position = point(event);
    const touch = pointer.type === 'touch';
    if (touch) {
      sendRef.current({ type: 'touch', action: event.type === 'pointercancel' ? 'cancel' : 'end', points: [] });
      if (event.type !== 'pointercancel' && Number.isFinite(pointer.downX)) focusKeyboard();
    } else {
      sendRef.current({ type: 'pointer', action: 'up', ...position, button: pointer.button, clickCount: pointer.clickCount, buttons: event.buttons, modifiers: modifierMask(event) });
    }
    pointer.down = false;
    pointer.type = null;
    pointer.id = null;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* Capture is best-effort. */ }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const command = keyCommand(event.nativeEvent, 'down');
    if (!command) return;
    event.preventDefault();
    if (MODIFIER_KEYS.has(command.key)) pressedModifiers.current.add(command.key);
    sendRef.current(command);
  }

  function onKeyUp(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current && event.keyCode !== 229) return;
    const command = keyCommand(event.nativeEvent, 'up');
    if (!command) return;
    event.preventDefault();
    pressedModifiers.current.delete(command.key);
    sendRef.current(command);
  }

  function sendText(text: string) {
    const value = text.slice(0, BROWSER_LIMITS.maxText);
    if (value) sendRef.current({ type: 'text', text: value });
  }

  function flushText(element: HTMLTextAreaElement) {
    const text = element.value;
    if (!text) return;
    element.value = '';
    sendText(text);
  }

  function onInput(event: FormEvent<HTMLTextAreaElement>) {
    if (composing.current) return;
    flushText(event.currentTarget);
  }

  function onCompositionEnd(event: CompositionEvent<HTMLTextAreaElement>) {
    composing.current = false;
    const text = event.currentTarget.value || event.data || '';
    event.currentTarget.value = '';
    sendText(text);
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    event.preventDefault();
    sendText(event.clipboardData.getData('text'));
  }

  function releaseModifiers() {
    for (const key of pressedModifiers.current) sendRef.current({ type: 'key', action: 'up', key, code: '', keyCode: 0, location: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false });
    pressedModifiers.current.clear();
  }

  const scale = zoom / 100;
  const loading = started && connected && (status === 'loading' || !hasFrame) && !error;
  const statusText = !started ? '未连接' : status === 'error' ? (connected ? '加载失败' : '连接异常') : status === 'loading' ? '正在加载…' : status === 'connecting' ? '正在连接…' : '已连接';
  // The canvas stays mounted on failure: Chromium renders its own connection and
  // certificate pages there, and the user must be able to click "高级 → 继续前往".
  // App-level errors move to a row above the canvas so they never cover the page.
  const device = <div className="tools-device" style={{ width: frameSize.width * scale, height: frameSize.height * scale }}>
      <canvas ref={canvasRef} className="tools-browser-canvas-el" width={frameSize.width} height={frameSize.height}
        style={{ width: frameSize.width * scale, height: frameSize.height * scale }} role="application"
        aria-label="远程页面，点击后可滚动和输入"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onContextMenu={event => event.preventDefault()} />
      <textarea ref={keysRef} className="tools-browser-keys" aria-label="远程页面键盘输入" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        onKeyDown={onKeyDown} onKeyUp={onKeyUp} onInput={onInput} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={onCompositionEnd}
        onPaste={onPaste} onBlur={releaseModifiers} />
      {loading && <div className="tools-browser-loading" role="status"><span className="tools-spinner" />{hasFrame ? '正在加载…' : connected ? '正在加载页面…' : '正在连接远程页面…'}</div>}
      {started && !connected && !error && <div className="tools-browser-loading is-reconnect" role="status">{hasFrame ? '连接已断开，正在重连…' : '正在连接远程页面…'}</div>}
    </div>;

  return <div className="tools-browser" aria-label="远程浏览器">
    <form className="tools-browser-address" onSubmit={navigate}>
      <Icon name="globe" size={14} strokeWidth={1.5} />
      <Field className="tools-browser-address-field">
        <input ref={addressRef} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="项目预览地址" placeholder="http://localhost:3000" value={address}
          onChange={event => { setAddress(event.target.value); setAddressError(''); setError(''); }} onFocus={() => { addressFocused.current = true; }} onBlur={() => { addressFocused.current = false; }} />
      </Field>
      <Button type="submit" variant="ghost" size="sm" className="tools-icon-button" aria-label="打开地址" title="打开地址"><Icon name="go" size={14} strokeWidth={1.5} /></Button>
    </form>
    {addressError && <p className="tools-browser-address-error" role="alert">{addressError}</p>}
    <div className="tools-browser-controls">
      <div className="tools-browser-nav" role="group" aria-label="页面导航">
        <IconButton icon="back" label="后退" size="sm" expandedHitArea={false} className="tools-icon-button" disabled={!canGoBack} onClick={() => history('back')} />
        <IconButton icon="forward" label="前进" size="sm" expandedHitArea={false} className="tools-icon-button" disabled={!canGoForward} onClick={() => history('forward')} />
        <IconButton icon="reload" label="刷新" size="sm" expandedHitArea={false} className="tools-icon-button" onClick={() => history('reload')} />
        <IconButton icon="stop" label="停止加载" size="sm" expandedHitArea={false} className="tools-icon-button" disabled={status !== 'loading'} onClick={() => history('stop')} />
      </div>
      <Field className="tools-browser-select" label="视口" title="预览视口" action={<Icon name="chevron-down" size={11} strokeWidth={1.5} />}>
        <select aria-label="预览视口" value={ui.viewport} onChange={event => { onUi({ viewport: event.target.value }); setFrameSize(parseViewport(event.target.value)); }}>{VIEWPORTS.map(value => <option key={value} value={value}>{value.replace('x', ' × ')}</option>)}</select>
      </Field>
      <Field className="tools-browser-select" label="缩放" title="预览缩放" action={<Icon name="chevron-down" size={11} strokeWidth={1.5} />}>
        <select aria-label="预览缩放" value={zoom} onChange={event => onUi({ zoom: Number(event.target.value) })}>{ZOOMS.map(value => <option key={value} value={value}>{value}%</option>)}</select>
      </Field>
      {pages.length > 1 && <Field className="tools-browser-select" label="窗口" title="预览窗口" action={<Icon name="chevron-down" size={11} strokeWidth={1.5} />}>
        <select aria-label="预览窗口" value={activePageId} onChange={event => switchPage(event.target.value)}>{pages.map(item => <option key={item.id} value={item.id}>{item.title || item.url || item.id}</option>)}</select>
      </Field>}
      {pages.length > 1 && activePageId !== 'main' && <button type="button" className="tools-browser-window-close" onClick={closePage}>关闭窗口</button>}
      {(status !== 'idle' || !connected) && <span className={`tools-browser-status is-${status}`} role="status">{statusText}</span>}
    </div>
    {started && error && <div className="tools-browser-error-row"><Notice error retry={retry}>{error}</Notice></div>}
    <AlertDialog
      open={Boolean(chooser)}
      title="页面请求选择文件"
      message={<>
        <p>{fileBusy ? '正在上传…' : `选择一个文件发送给页面${chooser?.multiple ? '（可多选）' : ''}。`}</p>
        {fileError && <p className="is-error" role="alert">{fileError}</p>}
        <input ref={fileRef} type="file" multiple={chooser?.multiple} hidden onChange={event => void pickFiles(event.target.files)} />
      </>}
      dismissible={!fileBusy}
      actions={[
        { label: '取消', tone: 'cancel', onSelect: cancelChooser, disabled: fileBusy },
        { label: '选择文件', onSelect: () => fileRef.current?.click(), disabled: fileBusy, busy: fileBusy },
      ]}
      onClose={() => { if (!fileBusy) cancelChooser(); }}
      className="tools-browser-chooser"
    />
    <div className={`tools-browser-canvas${hasFrame ? ' is-live' : ''}`} aria-busy={loading}>
      {title && started && <div className="tools-browser-title" title={serverUrl || address}>{title}</div>}
      {started ? device : <EmptyState icon="browser" title="在右栏浏览项目" detail="在上方输入项目地址，按 Enter 直接浏览并操作页面。" />}
    </div>
    <AlertDialog
      open={Boolean(dialog)}
      title={dialog ? (dialog.message || (dialog.dialogType === 'beforeunload' ? '确定要离开此页面吗？' : '页面弹窗')) : ''}
      message={dialog?.dialogType === 'prompt'
        ? <input ref={promptRef} autoFocus value={dialogText} onChange={event => setDialogText(event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') { event.preventDefault(); answerDialog(true); }
          if (event.key === 'Escape') { event.preventDefault(); answerDialog(false); }
        }} />
        : undefined}
      actions={dialog ? [
        ...(dialog.dialogType !== 'alert' ? [{ label: dialog.dialogType === 'beforeunload' ? '留在页面' : '取消', tone: 'cancel' as const, onSelect: () => answerDialog(false) }] : []),
        { label: dialog.dialogType === 'beforeunload' ? '离开' : '确定', onSelect: () => answerDialog(true) },
      ] : []}
      onClose={() => answerDialog(false)}
      dismissible={dialog?.dialogType !== 'alert'}
      className="tools-browser-dialog"
    />
    <div className="tools-browser-footer"><Icon name="lock" size={11} strokeWidth={1.5} /><span>远程浏览器 · 可直接点击、输入和滚动</span></div>
  </div>;
}
