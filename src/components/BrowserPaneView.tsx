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
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hasFrameRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | undefined;
    let pendingFrame: ArrayBuffer | null = null;
    let decoding = false;
    let frameToken = 0;

    setMirror(current => ({ status: 'connecting', message: '', viewport: current.viewport }));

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
          try { setMirror(current => mirrorAfterEvent(current, JSON.parse(message.data) as BrowserPaneEvent)); } catch { /* Ignore malformed control frames. */ }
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
    <div className="browser-mirror-stage">
      <canvas ref={canvasRef} className={`browser-mirror-frame${hasFrame ? '' : ' is-pending'}`} role="img" aria-label={`${title} 的只读镜像`} />
      {notice && <div className={`browser-mirror-notice${hasFrame ? ' is-overlay' : ''}`}>
        <InlineNotice tone={mirror.status === 'error' ? 'error' : 'info'} loading={notice.loading} retry={notice.retry ? () => setAttempt(value => value + 1) : undefined}>{notice.text}</InlineNotice>
      </div>}
    </div>
    {!mobile && !notice && <span className="browser-mirror-note">只读镜像 · 画面随终端页面重绘更新</span>}
  </div>;
}
