/// <reference types="vite/client" />
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ToolIcon } from './ToolIcon';
import { ViewerNotice, ViewerRetry } from './ViewerNotice';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const MAX_SIDE = 4096;
const MAX_PIXELS = 8_000_000;

export function PdfPreview({ url, title, onRetry }: { url: string; title: string; onRetry: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderTask = useRef<RenderTask | null>(null);
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const pinch = useRef<{ distance: number; zoom: number; next: number } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  // Wheel events arrive faster than React renders, so they read the latest zoom from here.
  const zoomRef = useRef(1);
  const base = useRef({ width: 0, height: 0, zoom: 1 });
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);

  useLayoutEffect(() => {
    const element = host.current;
    const surface = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      const measured = entries[0]?.contentRect.width;
      if (measured != null) setWidth(Math.max(0, Math.floor(measured)));
    });
    setWidth(Math.max(0, Math.floor(element.clientWidth - 32)));
    observer.observe(element);
    return () => {
      observer.disconnect();
      renderTask.current?.cancel();
      if (surface) { surface.width = 0; surface.height = 0; }
    };
  }, []);

  useEffect(() => {
    let active = true;
    let loadingTask: PDFDocumentLoadingTask | undefined;
    setDocument(undefined);
    setPage(1);
    setZoom(1);
    setBusy(true);
    setError('');
    async function load() {
      const options = { url, isEvalSupported: false, useSystemFonts: true };
      loadingTask = getDocument(options);
      const pdf = await loadingTask.promise;
      if (active) setDocument(pdf);
    }
    void load().catch(cause => {
      if (!active) return;
      console.error(cause);
      setBusy(false);
      setError(cause?.name === 'PasswordException' ? '此 PDF 需要密码，暂不支持预览加密文件。' : '无法读取这个 PDF，请重试。');
    });
    return () => {
      active = false;
      renderTask.current?.cancel();
      // The loading task owns both the document transport and its worker.
      void loadingTask?.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    if (!document || !canvas.current || width <= 0) return;
    const surface = canvas.current;
    let active = true;
    let task: RenderTask | undefined;
    let pdfPage: PDFPageProxy | undefined;
    const previous = renderTask.current;
    previous?.cancel();
    setBusy(true);
    setError('');
    async function render() {
      if (previous) await previous.promise.catch(() => {});
      if (!active) return;
      pdfPage = await document!.getPage(page);
      if (!active) return;
      const original = pdfPage.getViewport({ scale: 1 });
      if (![original.width, original.height].every(value => Number.isFinite(value) && value > 0)) throw new Error('PDF 页面尺寸无效。');
      const displayScale = Math.min(width / original.width, MAX_SIDE / original.width, MAX_SIDE / original.height) * zoom;
      const pixelScale = Math.min(displayScale * Math.min(window.devicePixelRatio || 1, 2), MAX_SIDE / original.width, MAX_SIDE / original.height, Math.sqrt(MAX_PIXELS / (original.width * original.height)));
      const viewport = pdfPage.getViewport({ scale: pixelScale });
      surface.width = Math.max(1, Math.floor(viewport.width));
      surface.height = Math.max(1, Math.floor(viewport.height));
      surface.style.width = `${original.width * displayScale}px`;
      surface.style.height = `${original.height * displayScale}px`;
      base.current = { width: original.width * displayScale, height: original.height * displayScale, zoom };
      task = pdfPage.render({ canvas: surface, viewport });
      renderTask.current = task;
      await task.promise;
      if (active) setBusy(false);
    }
    void render().catch(cause => {
      if (!active || cause?.name === 'RenderingCancelledException') return;
      console.error(cause);
      setBusy(false);
      setError('PDF 页面无法显示，请重试。');
    }).finally(() => {
      pdfPage?.cleanup();
      if (renderTask.current === task) renderTask.current = null;
    });
    return () => { active = false; task?.cancel(); };
  }, [document, page, width, zoom]);

  // Keep the reading position on page changes; pinch zoom keeps what is already on screen.
  useEffect(() => { if (host.current) host.current.scrollTop = 0; }, [document, page]);

  // A page-level pinch would scale the whole workbench, so the PDF canvas zooms itself.
  function startPinch(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!distance) return;
    pinch.current = { distance, zoom, next: zoom };
  }
  function movePinch(event: React.TouchEvent<HTMLDivElement>) {
    const start = pinch.current;
    if (!start || event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!distance || !base.current.width) return;
    const next = Math.min(4, Math.max(1, start.zoom * distance / start.distance));
    start.next = next;
    const surface = canvas.current;
    if (!surface) return;
    surface.style.width = `${Math.round(base.current.width * next / base.current.zoom)}px`;
    surface.style.height = `${Math.round(base.current.height * next / base.current.zoom)}px`;
  }
  function endPinch(event: React.TouchEvent<HTMLDivElement>) {
    const start = pinch.current;
    if (event.touches.length >= 2 || !start) return;
    pinch.current = null;
    const next = Math.round(start.next * 100) / 100;
    if (Math.abs(next - zoom) > 0.01) setZoom(next);
  }

  // Desktop: the wheel zooms around the pointer. The page is re-rendered once the wheel settles.
  useEffect(() => {
    const stage = host.current;
    if (!stage) return;
    let timer = 0;
    function onWheel(event: WheelEvent) {
      const surface = canvas.current;
      if (!surface || !stage || !base.current.width) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
      const current = zoomRef.current;
      const next = Math.min(4, Math.max(1, current * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018))));
      if (Math.abs(next - current) < 0.001) return;
      zoomRef.current = next;
      const rect = surface.getBoundingClientRect();
      const nx = rect.width ? (event.clientX - rect.left) / rect.width : 0.5;
      const ny = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
      surface.style.width = `${Math.round(base.current.width * next / base.current.zoom)}px`;
      surface.style.height = `${Math.round(base.current.height * next / base.current.zoom)}px`;
      // Keep the point under the pointer fixed while the canvas grows or shrinks.
      const scaled = surface.getBoundingClientRect();
      stage.scrollLeft += scaled.left + nx * scaled.width - event.clientX;
      stage.scrollTop += scaled.top + ny * scaled.height - event.clientY;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setZoom(Math.round(zoomRef.current * 100) / 100), 140);
    }
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => { window.clearTimeout(timer); stage.removeEventListener('wheel', onWheel); };
  }, []);

  // Desktop: drag the page to pan it. Touch keeps native scrolling.
  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const stage = event.currentTarget;
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    if ((event.target as Element).closest('button, a, input')) return;
    if (stage.scrollWidth <= stage.clientWidth + 1 && stage.scrollHeight <= stage.clientHeight + 1) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
    setDragging(true);
  }
  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    event.preventDefault();
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
  }
  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  return <div className="file-viewer-pdf" aria-label={`${title} · PDF 预览`} aria-busy={busy}>
    <div className={`file-viewer-pdf-stage${dragging ? ' is-dragging' : ''}`} ref={host} tabIndex={0} aria-label="PDF 页面，可缩放、拖动与滚动" onTouchStart={startPinch} onTouchMove={movePinch} onTouchEnd={endPinch} onTouchCancel={endPinch} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
      {error ? <ViewerNotice kind="error" role="alert" title="无法预览 PDF" detail={error} action={<ViewerRetry label="重试" onClick={onRetry} />} />
        : busy && !document ? <ViewerNotice kind="loading" role="status" detail="正在读取 PDF…" />
          : busy ? <div className="file-viewer-pdf-loading" role="status"><span className="file-viewer-spinner" aria-hidden="true" />正在渲染页面…</div>
            : null}
      <canvas ref={canvas} role="img" aria-label={`${title}，第 ${page} 页`} style={{ visibility: error || busy ? 'hidden' : 'visible' }} />
    </div>
    {document && <div className="file-viewer-pill" role="group" aria-label="PDF 翻页">
      <button type="button" className="file-viewer-button" aria-label="PDF 上一页" disabled={busy || page <= 1} onClick={() => setPage(value => value - 1)}><ToolIcon name="chevron" size={16} className="file-viewer-pill-back" /></button>
      <span aria-live="polite" aria-label={`第 ${page} 页，共 ${document.numPages} 页`}>{page} / {document.numPages}</span>
      <button type="button" className="file-viewer-button" aria-label="PDF 下一页" disabled={busy || page >= document.numPages} onClick={() => setPage(value => value + 1)}><ToolIcon name="chevron" size={16} /></button>
    </div>}
  </div>;
}
