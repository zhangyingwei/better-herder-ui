/// <reference types="vite/client" />
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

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
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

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
      setBusy(false);
      setError(cause?.name === 'PasswordException' ? '此 PDF 需要密码，暂不支持预览加密文件。' : `无法读取 PDF：${cause instanceof Error ? cause.message : '请重试。'}`);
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
    if (host.current) host.current.scrollTop = 0;
    async function render() {
      if (previous) await previous.promise.catch(() => {});
      if (!active) return;
      pdfPage = await document!.getPage(page);
      if (!active) return;
      const original = pdfPage.getViewport({ scale: 1 });
      if (![original.width, original.height].every(value => Number.isFinite(value) && value > 0)) throw new Error('PDF 页面尺寸无效。');
      const displayScale = Math.min(width / original.width, MAX_SIDE / original.width, MAX_SIDE / original.height);
      const pixelScale = Math.min(displayScale * Math.min(window.devicePixelRatio || 1, 2), MAX_SIDE / original.width, MAX_SIDE / original.height, Math.sqrt(MAX_PIXELS / (original.width * original.height)));
      const viewport = pdfPage.getViewport({ scale: pixelScale });
      surface.width = Math.max(1, Math.floor(viewport.width));
      surface.height = Math.max(1, Math.floor(viewport.height));
      surface.style.width = `${original.width * displayScale}px`;
      surface.style.height = `${original.height * displayScale}px`;
      task = pdfPage.render({ canvas: surface, viewport });
      renderTask.current = task;
      await task.promise;
      if (active) setBusy(false);
    }
    void render().catch(cause => {
      if (!active || cause?.name === 'RenderingCancelledException') return;
      setBusy(false);
      setError(`PDF 页面渲染失败：${cause instanceof Error ? cause.message : '请重试。'}`);
    }).finally(() => {
      pdfPage?.cleanup();
      if (renderTask.current === task) renderTask.current = null;
    });
    return () => { active = false; task?.cancel(); };
  }, [document, page, width]);

  return <div className="file-viewer-pdf" aria-label={`${title} · PDF 预览`} aria-busy={busy}>
    <div className="file-viewer-pdf-controls">
      <button type="button" className="file-viewer-button" aria-label="PDF 上一页" disabled={!document || busy || page <= 1} onClick={() => setPage(value => value - 1)}>上一页</button>
      <span aria-live="polite">{document ? `${page} / ${document.numPages} 页` : '读取 PDF…'}</span>
      <button type="button" className="file-viewer-button" aria-label="PDF 下一页" disabled={!document || busy || page >= document.numPages} onClick={() => setPage(value => value + 1)}>下一页</button>
    </div>
    <div className="file-viewer-pdf-stage" ref={host} tabIndex={0} aria-label="PDF 页面，可滚动">
      {error ? <div className="file-viewer-notice is-error" role="alert"><strong>无法预览 PDF</strong><span>{error}</span><button type="button" className="file-viewer-button" onClick={onRetry}>重试</button></div>
        : busy && <div className="file-viewer-pdf-loading" role="status"><span className="file-viewer-spinner" aria-hidden="true" />{document ? '正在渲染页面…' : '正在读取 PDF…'}</div>}
      <canvas ref={canvas} role="img" aria-label={`${title}，第 ${page} 页`} style={{ visibility: error || busy ? 'hidden' : 'visible' }} />
    </div>
  </div>;
}
