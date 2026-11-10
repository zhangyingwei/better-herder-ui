import { useEffect, useRef, useState } from 'react';
import type { BrowserPane } from '../../shared/types';
import type { BrowserPaneEvent } from '../../shared/browser-pane';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { Icon } from '../ui';
import { INITIAL_MIRROR_STATE, mirrorAfterClose, mirrorAfterEvent, mirrorNotice, type MirrorState } from '../browser-pane-live';
import { displayPaneUrl } from '../panes';
import { InlineNotice } from './Notices';
import './browser-pane.css';

type FrameSource = ImageBitmap | HTMLImageElement;
type CursorEvent = Extract<BrowserPaneEvent, { type: 'cursor' }>;
type CursorState = CursorEvent & { seq: number };
const isBitmap = (source: FrameSource): source is ImageBitmap => typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap;

/**
 * A read-only mirror of one terminal-browser pane.
 *
 * The mirror is mounted only while its tab is selected, so mounting *is* the
 * subscription decision: unmounting closes the socket and the server stops the
 * screencast. Nothing here listens for pointer, wheel, key or touch input — the
 * canvas is an image of the terminal's page, never a way to drive it.
 */
export function BrowserPaneView({ pane, panelId, mobile }: { pane: BrowserPane; panelId: string; mobile: boolean }) {
  const [mirror, setMirror] = useState<MirrorState>(INITIAL_MIRROR_STATE);
  const [hasFrame, setHasFrame] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [focusing, setFocusing] = useState(false);
  const [focusError, setFocusError] = useState('');
  const [cursor, setCursor] = useState<CursorState | null>(null);
  const [canvasBox, setCanvasBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const hasFrameRef = useRef(false);
  const cursorTimer = useRef<number | undefined>(undefined);
  const cursorSeq = useRef(0);

  const measureCanvas = () => {
    const canvas = canvasRef.current, stage = stageRef.current;
    if (!canvas || !stage) return;
    const c = canvas.getBoundingClientRect(), s = stage.getBoundingClientRect();
    const next = { left: c.left - s.left, top: c.top - s.top, width: c.width, height: c.height };
    setCanvasBox(previous => previous
      && previous.left === next.left && previous.top === next.top
      && previous.width === next.width && previous.height === next.height
      ? previous : next);
  };

  // The canvas is sized by CSS (max-width/max-height plus the phone width
  // rule), so the cursor has to follow its rendered box rather than the
  // intrinsic frame size.
  useEffect(() => {
    measureCanvas();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measureCanvas);
      return () => window.removeEventListener('resize', measureCanvas);
    }
    const observer = new ResizeObserver(measureCanvas);
    if (canvasRef.current) observer.observe(canvasRef.current);
    if (stageRef.current) observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!hasFrame) return;
    const frame = requestAnimationFrame(measureCanvas);
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | undefined;
    let pendingFrame: ArrayBuffer | null = null;
    let decoding = false;
    let frameToken = 0;

    setMirror(current => ({ status: 'connecting', message: '', viewport: current.viewport }));
    setCursor(null);
    window.clearTimeout(cursorTimer.current);

    // A new connection is a new picture. Clearing the previous frame and its
    // `hasFrame` flag keeps a failed reconnect from passing an old image off as
    // the new port's page; the stage returns to its pending notice instead.
    const canvas = canvasRef.current;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    hasFrameRef.current = false;
    setHasFrame(false);

    const draw = (source: FrameSource) => {
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      const width = isBitmap(source) ? source.width : source.naturalWidth;
      const height = isBitmap(source) ? source.height : source.naturalHeight;
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      context.drawImage(source, 0, 0);
      if (!hasFrameRef.current) { hasFrameRef.current = true; setHasFrame(true); }
    };

    const frame = (buffer: ArrayBuffer) => {
      // Decoding is slower than the stream; keep only the newest frame so the
      // last painted state is the one the page ended on.
      if (decoding) { pendingFrame = buffer; return; }
      decoding = true;
      const token = ++frameToken;
      const blob = new Blob([buffer], { type: 'image/jpeg' });
      const image = typeof createImageBitmap === 'function'
        ? createImageBitmap(blob)
        : new Promise<HTMLImageElement>((resolve, reject) => {
          const element = new Image(); const url = URL.createObjectURL(blob);
          element.onload = () => { URL.revokeObjectURL(url); resolve(element); };
          element.onerror = () => { URL.revokeObjectURL(url); reject(new Error('画面无法显示')); };
          element.src = url;
        });
      void image.then(source => {
        if (disposed || token !== frameToken) { if (isBitmap(source)) source.close(); return; }
        draw(source);
        if (isBitmap(source)) source.close();
      }).catch(() => undefined).finally(() => {
        decoding = false;
        const next = pendingFrame;
        pendingFrame = null;
        if (!disposed && next) frame(next);
      });
    };

    const connect = async () => {
      if (disposed) return;
      let ticket: string;
      try {
        ticket = (await api<{ ticket: string }>(`/api/browser-panes/${encodeURIComponent(pane.id)}/ticket`, { method: 'POST', body: '{}' })).ticket;
      } catch (caught) {
        if (disposed) return;
        setMirror(current => ({ ...current, status: 'error', message: userErrorText(caught) }));
        return;
      }
      if (disposed) return;
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const next = new WebSocket(`${protocol}//${location.host}/api/browser-panes/${encodeURIComponent(pane.id)}/live?ticket=${encodeURIComponent(ticket)}`);
      next.binaryType = 'arraybuffer';
      socket = next;
      setMirror(current => ({ ...current, status: 'loading', message: '' }));
      next.onmessage = message => {
        if (disposed) return;
        if (typeof message.data === 'string') {
          try {
            const event = JSON.parse(message.data) as BrowserPaneEvent;
            if (event.type === 'cursor') {
              if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return;
              setCursor({
                ...event,
                x: Math.min(1, Math.max(0, event.x)),
                y: Math.min(1, Math.max(0, event.y)),
                seq: ++cursorSeq.current,
              });
              window.clearTimeout(cursorTimer.current);
              cursorTimer.current = window.setTimeout(() => setCursor(null), 2600);
              return;
            }
            setMirror(current => mirrorAfterEvent(current, event));
          } catch { /* Ignore malformed control frames. */ }
          return;
        }
        if (message.data instanceof ArrayBuffer) frame(message.data);
        else if (message.data instanceof Blob) void message.data.arrayBuffer().then(frame).catch(() => undefined);
      };
      next.onclose = () => {
        // An explicit error already explains itself; a silent close is a drop.
        if (disposed) return;
        setMirror(current => mirrorAfterClose(current));
      };
      next.onerror = () => next.close();
    };

    void connect();
    return () => {
      disposed = true;
      decoding = false;
      pendingFrame = null;
      window.clearTimeout(cursorTimer.current);
      socket?.close();
    };
    // The effect restarts when the pane identity, its CDP port, or the retry
    // counter changes; `pane` itself is not a dependency so title/url updates
    // never tear down a healthy mirror.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.id, pane.cdpPort, attempt]);

  async function focusTerminal() {
    if (focusing) return;
    setFocusing(true);
    setFocusError('');
    try {
      await api(`/api/panels/${encodeURIComponent(panelId)}/focus`, { method: 'POST', body: '{}' });
    } catch (caught) {
      setFocusError(userErrorText(caught));
    } finally {
      setFocusing(false);
    }
  }

  const title = pane.title || '浏览器分屏';
  const notice = mirrorNotice(mirror.status, mirror.message, hasFrame);

  return <div className="browser-mirror" role="region" aria-label="浏览器分屏只读镜像">
    <div className="browser-mirror-bar">
      <Icon name="browser" size={14} className="browser-mirror-globe" />
      <div className="browser-mirror-meta">
        <strong title={title}>{title}</strong>
        {!mobile && <span title={pane.url}>{displayPaneUrl(pane.url)}</span>}
      </div>
      <div className="browser-mirror-actions">
        <span className="browser-mirror-pill">{mobile ? '只读' : '只读镜像'}</span>
        {!mobile && <button type="button" className="browser-mirror-focus" onClick={() => void focusTerminal()} disabled={focusing} title="在终端中查看这个分屏">
          {focusing ? '正在打开…' : '在终端中查看'}
        </button>}
      </div>
    </div>
    {focusError && <div className="browser-mirror-focus-error"><InlineNotice tone="error">{focusError}</InlineNotice></div>}
    <div className="browser-mirror-stage" ref={stageRef}>
      <canvas ref={canvasRef} className={`browser-mirror-frame${hasFrame ? '' : ' is-pending'}`} role="img" aria-label={`${title} 的只读镜像`} />
      {cursor && canvasBox && hasFrame && <div
        className={`browser-mirror-cursor${cursor.action === 'down' ? ' is-down' : ''}`}
        style={{ left: canvasBox.left + cursor.x * canvasBox.width, top: canvasBox.top + cursor.y * canvasBox.height }}
        aria-hidden="true"
      >
        <svg className="browser-mirror-cursor-arrow" width="14" height="18" viewBox="0 0 14 18" aria-hidden="true"><path d="M1 1 L1 14.2 L4.6 10.9 L7.1 16.5 L9.7 15.3 L7.2 9.7 L12 9.5 Z" /></svg>
        {cursor.action === 'click' && <i key={cursor.seq} className="browser-mirror-click" />}
      </div>}
      {notice && <div className={`browser-mirror-notice${hasFrame ? ' is-overlay' : ''}`}>
        <InlineNotice tone={mirror.status === 'error' ? 'error' : 'info'} loading={notice.loading} retry={notice.retry ? () => setAttempt(value => value + 1) : undefined}>{notice.text}</InlineNotice>
      </div>}
    </div>
    {!mobile && !notice && <span className="browser-mirror-note">只读镜像 · 画面随终端页面重绘更新</span>}
  </div>;
}
