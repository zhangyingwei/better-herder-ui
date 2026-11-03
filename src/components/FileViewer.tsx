import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers } from '@codemirror/view';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import type { DiffHunk, FileChange, FilePreview, Project } from '../../shared/types';
import { ApiError, api, apiBlob } from '../api';
import { downloadProjectPath } from '../download';
import { userErrorText } from '../error-copy';
import { fileLinkReference, fileMarkdownSchema, resolveFileLink } from '../file-markdown';
import { isExternalFilePath } from '../file-tree';
import { folderName } from '../path-utils';
import { ToolIcon } from './ToolIcon';
import { ViewerNotice, ViewerRetry } from './ViewerNotice';
import './file-viewer.css';
import './download.css';

const PdfPreview = lazy(() => import('./PdfPreview').then(module => ({ default: module.PdfPreview })));

export interface FileViewerProps {
  project: Project;
  path: string;
  line?: number;
  /** The edit that produced this card, when the preview was opened from a file card. */
  change?: FileChange;
  onOpenFile?: (path: string) => void;
  /** Show this project-relative file in the tools rail's file tree. */
  onRevealInTools?: (path: string) => void;
  /** The target file is gone; search the file panel by this file's name instead. */
  onSearchFile?: (name: string) => void;
  compact?: boolean;
}

type View = 'change' | 'preview' | 'source';

function sizeLabel(size: number) {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
}

function FitGlyph() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" /></svg>;
}

function PreviewGlyph() {
  return <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.5" /></svg>;
}

function SourceGlyph() {
  return <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 7-5 5 5 5M15 7l5 5-5 5" /></svg>;
}

function DiffGlyph() {
  return <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h8M8 3v8M12 18h8" /></svg>;
}

function errorLabel(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (/FILE_TOO_LARGE|too large|exceed|超限|过大|超过|413/i.test(text)) return /超过|超限|过大/.test(text) ? text : '文件超过预览大小限制，请选择较小的文件。';
  return userErrorText(error, '无法读取文件，请重试。');
}

export function FileViewer(props: FileViewerProps) {
  const location = props.path.match(/(?:#L|:)(\d+)(?:(?:C|:)\d+)?(?:-L\d+)?$/);
  // Absolute paths belong to the server's preview scope; never rebase them onto the project.
  const external = isExternalFilePath(props.path);
  const source = external ? props.path.replace(/(?:#L\d+(?:C\d+)?(?:-L\d+)?|:\d+(?::\d+)?)$/i, '') : props.path;
  const path = !source ? '' : external ? source : resolveFileLink(source, props.project) ?? props.path;
  return <Viewer key={`${props.project.id}:${path}`} {...props} path={path} line={props.line ?? (location ? Number(location[1]) : undefined)} />;
}

function Viewer({ project, path, line, change, onOpenFile, onRevealInTools, onSearchFile, compact = false }: FileViewerProps) {
  const [state, setState] = useState<{ preview?: FilePreview; url?: string; error?: string; notFound?: boolean; loading: boolean; loadedBytes?: number }>({ loading: Boolean(path) });
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  // Guards against overlapping page requests and against a page landing after the file changed.
  const moreRequest = useRef(false);
  const autoPages = useRef(0);
  const previewKey = `${project.id}:${path}:${revision}`;
  const previewKeyRef = useRef(previewKey);
  previewKeyRef.current = previewKey;
  const [view, setView] = useState<View>(change ? 'change' : 'preview');
  const [mediaError, setMediaError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  useEffect(() => {
    if (!downloadError) return;
    const timer = window.setTimeout(() => setDownloadError(''), 8000);
    return () => window.clearTimeout(timer);
  }, [downloadError]);
  const [zoom, setZoom] = useState(0);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [imageDragging, setImageDragging] = useState(false);
  const imagePinch = useRef<{ distance: number; zoom: number } | null>(null);
  const imageDrag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const imageStage = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  // Wheel events arrive faster than React renders, so they read the latest zoom from here.
  const zoomRef = useRef(0);
  // The point on the image held under the fingers (or the stage centre for the buttons).
  const pinchFocus = useRef<{ nx: number; ny: number; x: number; y: number } | null>(null);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  function fitPercent(stage: HTMLElement) {
    const style = getComputedStyle(stage);
    const fitWidth = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const fitHeight = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    return imageSize.width && imageSize.height && fitWidth > 0 && fitHeight > 0 ? Math.min(fitWidth / imageSize.width, fitHeight / imageSize.height) * 100 : 100;
  }
  function anchorTo(x: number, y: number) {
    const rect = imageRef.current?.getBoundingClientRect();
    pinchFocus.current = rect && rect.width && rect.height ? { nx: (x - rect.left) / rect.width, ny: (y - rect.top) / rect.height, x, y } : null;
  }
  function zoomTo(next: number) {
    const stage = imageStage.current;
    if (next && stage) { const rect = stage.getBoundingClientRect(); anchorTo(rect.left + rect.width / 2, rect.top + rect.height / 2); }
    else if (!next) pinchFocus.current = null;
    setZoom(next);
  }
  useLayoutEffect(() => {
    const focus = pinchFocus.current;
    const stage = imageStage.current;
    const image = imageRef.current;
    if (!focus || !stage || !image || !zoom) return;
    const rect = image.getBoundingClientRect();
    stage.scrollLeft += rect.left - (focus.x - focus.nx * rect.width);
    stage.scrollTop += rect.top - (focus.y - focus.ny * rect.height);
  }, [zoom]);
  // Browsers zoom the whole page for a two-finger gesture, so the canvas handles it locally instead.
  function startImagePinch(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!distance) return;
    const stage = event.currentTarget;
    anchorTo((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    imagePinch.current = { distance, zoom: zoom || fitPercent(stage) };
  }
  function moveImagePinch(event: React.TouchEvent<HTMLDivElement>) {
    const pinch = imagePinch.current;
    if (!pinch || event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!distance) return;
    // Two fingers can also drag the image while pinching.
    if (pinchFocus.current) { pinchFocus.current.x = (a.clientX + b.clientX) / 2; pinchFocus.current.y = (a.clientY + b.clientY) / 2; }
    setZoom(Math.round(Math.min(400, Math.max(25, pinch.zoom * distance / pinch.distance))));
  }
  function endImagePinch(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length < 2) imagePinch.current = null;
  }
  // Desktop: the wheel zooms around the pointer, and the buttons still work. Touch is untouched.
  useEffect(() => {
    const stage = imageStage.current;
    if (!stage) return;
    function onWheel(event: WheelEvent) {
      const image = imageRef.current;
      const rect = image?.getBoundingClientRect();
      if (!stage || !image || !rect?.width || !rect.height) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
      const fit = fitPercent(stage);
      const current = zoomRef.current || fit;
      const min = Math.min(25, Math.round(fit));
      const next = Math.min(400, Math.max(min, Math.round(current * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018)))));
      if (next === Math.round(current)) return;
      anchorTo(event.clientX, event.clientY);
      zoomRef.current = next;
      setZoom(next);
    }
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [imageSize.width, imageSize.height]);
  // Desktop: drag the zoomed image to pan it. Touch keeps native scrolling.
  function startImageDrag(event: React.PointerEvent<HTMLDivElement>) {
    const stage = event.currentTarget;
    if (event.pointerType !== 'mouse' || event.button !== 0 || !zoomRef.current) return;
    if (stage.scrollWidth <= stage.clientWidth + 1 && stage.scrollHeight <= stage.clientHeight + 1) return;
    imageDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(event.pointerId);
    setImageDragging(true);
  }
  function moveImageDrag(event: React.PointerEvent<HTMLDivElement>) {
    const start = imageDrag.current;
    if (!start || event.pointerId !== start.id) return;
    event.preventDefault();
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
  }
  function endImageDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (imageDrag.current?.id !== event.pointerId) return;
    imageDrag.current = null;
    setImageDragging(false);
  }
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    moreRequest.current = false;
    autoPages.current = 0;
    setState({ loading: true });
    setMediaError('');
    setZoom(0);
    setLoadingMore(false);
    setMoreError('');
    async function load() {
      const query = `path=${encodeURIComponent(path)}`;
      const base = `/api/projects/${encodeURIComponent(project.id)}`;
      const preview = await api<FilePreview>(`${base}/preview?${query}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (['text', 'markdown', 'html'].includes(preview.kind) && typeof preview.content !== 'string') throw new Error(preview.reason || '服务未返回可读取的文本内容。');
      if (['image', 'pdf', 'audio', 'video'].includes(preview.kind)) {
        const blob = await apiBlob(`${base}/asset?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: preview.mime }));
      }
      setState({ preview, url: objectUrl, loading: false, loadedBytes: preview.content ? new TextEncoder().encode(preview.content).byteLength : undefined });
    }
    void load().catch(error => { if (!controller.signal.aborted) setState({ loading: false, error: errorLabel(error), notFound: error instanceof ApiError && error.status === 404 }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [project.id, path, revision]);

  // Pages are fetched on demand; the request key makes a late page for a previous file harmless.
  async function loadMore() {
    const offset = state.preview?.nextOffset;
    if (moreRequest.current || offset === undefined || !path) return;
    const key = previewKey;
    moreRequest.current = true;
    setLoadingMore(true);
    try {
      const base = `/api/projects/${encodeURIComponent(project.id)}`;
      const more = await api<FilePreview>(`${base}/preview?path=${encodeURIComponent(path)}&offset=${offset}`);
      if (previewKeyRef.current !== key) return;
      if (more.kind === 'unsupported') { setMoreError(more.reason || '无法继续读取此文件。'); return; }
      const added = new TextEncoder().encode(more.content ?? '').byteLength;
      setState(previous => previous.preview ? {
        ...previous,
        preview: { ...previous.preview, content: (previous.preview.content ?? '') + (more.content ?? ''), nextOffset: more.nextOffset },
        loadedBytes: (previous.loadedBytes ?? 0) + added,
      } : previous);
      setMoreError('');
    } catch (error) {
      if (previewKeyRef.current === key) setMoreError(errorLabel(error));
    } finally {
      if (previewKeyRef.current === key) setLoadingMore(false);
      moreRequest.current = false;
    }
  }

  // A message link can target a line far into an unloaded file: keep paging until it is covered.
  // The cap keeps a huge file from turning one click into hundreds of requests.
  useEffect(() => {
    const content = state.preview?.content;
    if (!state.preview?.paged || state.preview.nextOffset === undefined || !line || !content) return;
    if (content.split('\n').length >= line || autoPages.current >= 64) return;
    autoPages.current += 1;
    void loadMore();
  }, [state.preview?.content, state.preview?.nextOffset, line]);

  const preview = state.preview;
  const error = state.error || mediaError;
  const retry = () => setRevision(value => value + 1);
  async function download() {
    if (downloading) return;
    setDownloading(true);
    setDownloadError('');
    try { await downloadProjectPath(project.id, path); }
    catch (error) { setDownloadError(userErrorText(error, '下载失败，请重试。')); }
    finally { setDownloading(false); }
  }
  const paged = preview?.paged === true;
  const hasSource = preview?.kind === 'markdown' || preview?.kind === 'html';
  return <section className={`file-viewer${compact ? ' is-compact' : ''}`} aria-label="文件预览" aria-busy={state.loading}>
    <header className="file-viewer-header">
      {!!path && <ToolIcon name="file" size={14} className="file-viewer-kind-icon" />}
      <span className="file-viewer-path" title={path}>{path || '选择文件'}</span>
      {!!path && <span className="file-viewer-readonly" role="img" aria-label="只读" title="只读"><ToolIcon name="lock" size={13} /></span>}
      {(change || (preview && !error && hasSource && !paged)) && <div className="file-viewer-modes" role="group" aria-label="显示方式">
        {change && <button type="button" className="file-viewer-button" aria-label="更改" title="本次编辑的更改" aria-pressed={view === 'change'} onClick={() => setView('change')}><span className="file-viewer-mode-icon"><DiffGlyph /></span><span className="file-viewer-mode-label">更改</span></button>}
        {change && !hasSource && <button type="button" className="file-viewer-button" aria-label="文件" title="文件" aria-pressed={view !== 'change'} onClick={() => setView('preview')}><span className="file-viewer-mode-icon"><SourceGlyph /></span><span className="file-viewer-mode-label">文件</span></button>}
        {preview && !error && hasSource && !paged && <>
          <button type="button" className="file-viewer-button" aria-label="预览" title="预览" aria-pressed={view === 'preview'} onClick={() => setView('preview')}><span className="file-viewer-mode-icon"><PreviewGlyph /></span><span className="file-viewer-mode-label">预览</span></button>
          <button type="button" className="file-viewer-button" aria-label="源码" title="源码" aria-pressed={view === 'source'} onClick={() => setView('source')}><span className="file-viewer-mode-icon"><SourceGlyph /></span><span className="file-viewer-mode-label">源码</span></button>
        </>}
      </div>}
      {!!path && !compact && onRevealInTools && <button type="button" className="file-viewer-button file-viewer-reveal" aria-label="在文件面板中打开" title="在文件面板中打开" onClick={() => onRevealInTools(path)}><ToolIcon name="panel" size={16} /></button>}
      {!!path && !isExternalFilePath(path) && <button type="button" className="file-viewer-button file-viewer-download" aria-label="下载文件" title="下载文件" disabled={downloading} onClick={() => void download()}>{downloading ? <span className="file-viewer-download-spinner" aria-hidden="true" /> : <ToolIcon name="download" size={16} />}</button>}
      {!!path && <button type="button" className="file-viewer-button file-viewer-refresh" aria-label="重新加载文件" title="重新加载文件" onClick={retry}><ToolIcon name="refresh" size={16} /></button>}
    </header>
    {downloadError && <div className="file-viewer-download-error" role="alert">
      <span>{downloadError}</span>
      <button type="button" aria-label="关闭下载错误" onClick={() => setDownloadError('')}><ToolIcon name="close" size={11} /></button>
    </div>}
    <div className="file-viewer-body" key={`${path}:${revision}`}>
      {!path ? <ViewerNotice kind="empty" role="status" title="选择一个文件" detail="从左侧目录选择文件，或点击消息中的文件链接。" />
        : view === 'change' && change ? <DiffView change={change} />
        : error ? <ViewerNotice kind="error" role="alert" title="无法预览文件" detail={error} action={state.notFound && onSearchFile
          // A moved or renamed file is still findable by name; offer that instead of a dead end.
          ? <div className="file-viewer-notice-actions">
            <button type="button" className="file-viewer-notice-action is-primary" onClick={() => onSearchFile(folderName(path) || path)}><ToolIcon name="search" size={14} />按文件名搜索</button>
            <ViewerRetry label="重试" onClick={retry} />
          </div>
          : <ViewerRetry label="重试" onClick={retry} />} />
          : state.loading ? <ViewerNotice kind="loading" role="status" detail="正在打开文件…" />
            : preview && <>
              {(preview.kind === 'text' || paged || (hasSource && view === 'source'))
                ? preview.content?.trim() || (paged && preview.content)
                  ? <TextPreview preview={preview} line={line} onLoadMore={paged ? loadMore : undefined} loadingMore={loadingMore} />
                  : <ViewerNotice kind="blank" role="status" title="这个文件是空的" detail="文件里还没有内容，可以继续编辑或在对话中引用它。" />
                : null}
              {preview.kind === 'markdown' && !paged && view === 'preview' && (preview.content?.trim()
                ? <div className="file-viewer-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeSanitize, fileMarkdownSchema]]} urlTransform={url => resolveFileLink(url, project, path) || /^https?:\/\//i.test(url) ? url : ''} components={{
                a: ({ href, children }) => {
                  const local = href ? resolveFileLink(href, project, path) : null;
                  return local ? onOpenFile ? <button type="button" className="file-viewer-link" title={`预览 ${local}`} onClick={() => onOpenFile(fileLinkReference(href!, project, path)!)}>{children}</button> : <span title={local}>{children}</span> : href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
                },
                img: ({ src, alt }) => {
                  const local = typeof src === 'string' ? resolveFileLink(src, project, path) : null;
                  return local && onOpenFile ? <button type="button" className="file-viewer-link" onClick={() => onOpenFile(local)}>[图片：{alt || local}]</button> : <span className="file-viewer-image-alt">[图片：{alt || '不自动加载外部图片'}]</span>;
                },
              }}>{preview.content || ''}</ReactMarkdown></div>
                : <ViewerNotice kind="blank" role="status" title="这个文件是空的" detail="Markdown 文件里还没有内容。" />)}
              {preview.kind === 'html' && !paged && view === 'preview' && (preview.content?.trim()
                ? <HtmlPreview project={project} path={preview.path} />
                : <ViewerNotice kind="blank" role="status" title="这个文件是空的" detail="HTML 文件里还没有内容。" />)}
              {preview.kind === 'image' && state.url && <div className="file-viewer-image-wrap">
                <div className={`file-viewer-image-stage${zoom ? ' is-zoomed' : ''}${imageDragging ? ' is-dragging' : ''}`} ref={imageStage} tabIndex={0} aria-label="图片预览，可缩放、拖动与滚动" onTouchStart={startImagePinch} onTouchMove={moveImagePinch} onTouchEnd={endImagePinch} onTouchCancel={endImagePinch} onPointerDown={startImageDrag} onPointerMove={moveImageDrag} onPointerUp={endImageDrag} onPointerCancel={endImageDrag}><img ref={imageRef} src={state.url} alt={path} draggable={false} style={zoom && imageSize.width ? { width: imageSize.width * zoom / 100, height: imageSize.height * zoom / 100 } : undefined} onLoad={event => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setMediaError('图片无法解码或格式不受浏览器支持。')} /></div>
                <div className="file-viewer-pill" role="group" aria-label="图片缩放">
                  <button type="button" className="file-viewer-button" aria-label="缩小图片" disabled={zoom > 0 && zoom <= 25} onClick={() => zoomTo(Math.max(25, (zoom || 100) - 25))}>−</button>
                  <span aria-live="polite">{zoom ? `${zoom}%` : '适应'}</span>
                  <button type="button" className="file-viewer-button" aria-label="放大图片" disabled={zoom >= 400} onClick={() => zoomTo(Math.min(400, (zoom || 100) + 25))}>+</button>
                  <button type="button" className="file-viewer-button" aria-label="适应画布" title="适应画布" aria-pressed={zoom === 0} onClick={() => zoomTo(0)}><FitGlyph /></button>
                </div>
              </div>}
              {preview.kind === 'pdf' && state.url && <Suspense fallback={<ViewerNotice kind="loading" role="status" detail="正在加载 PDF 阅读器…" />}><PdfPreview url={state.url} title={path} onRetry={retry} /></Suspense>}
              {preview.kind === 'audio' && state.url && <div className="file-viewer-media"><span className="file-viewer-media-label">音频预览</span><audio src={state.url} controls preload="metadata" onError={() => setMediaError('浏览器无法播放此音频格式或文件已损坏。')} /></div>}
              {preview.kind === 'video' && state.url && <div className="file-viewer-media"><video src={state.url} controls playsInline preload="metadata" onError={() => setMediaError('浏览器无法播放此视频格式或文件已损坏。')} /></div>}
              {(!['text', 'markdown', 'html', 'image', 'pdf', 'audio', 'video'].includes(preview.kind)) && <ViewerNotice kind="unsupported" role="status" title="此文件暂不支持预览" detail={preview.reason || '支持文本、Markdown、HTML、图片、PDF、音频和视频。'} action={<ViewerRetry label="重新检查" onClick={retry} />} />}
            </>}
    </div>
    {(preview || change) && <footer className="file-viewer-meta">
      {preview && !paged && <span>{sizeLabel(preview.size)}</span>}
      {preview && typeof preview.content === 'string' && !paged && <span>{preview.content ? `${preview.content.split('\n').length} 行` : '空文件'}</span>}
      {paged && <span className="file-viewer-paged">{loadingMore ? '正在加载更多…' : preview.nextOffset === undefined ? `已全部加载 · ${sizeLabel(preview.size)}` : `已加载 ${sizeLabel(state.loadedBytes ?? 0)} / ${sizeLabel(preview.size)}`}</span>}
      {moreError && <button type="button" className="file-viewer-more-retry" onClick={() => void loadMore()}>继续加载失败，重试</button>}
      {change && <span className="file-viewer-change-stats"><span className="is-added">+{change.added}</span><span className="is-removed">−{change.removed}</span></span>}
    </footer>}
  </section>;
}

/** What one edit call changed, relative to the file before it; never a live diff against disk. */
function DiffView({ change }: { change: FileChange }) {
  const numbered = change.located !== false;
  return <div className="file-viewer-diff">
    <div className="file-viewer-diff-summary">
      <span className="is-added">+{change.added}</span>
      <span className="is-removed">−{change.removed}</span>
      {change.created && <span>新建文件</span>}
      {change.replacedAll && <span>替换全部</span>}
      <span className="file-viewer-diff-caption">本次编辑</span>
    </div>
    {change.truncated && <div className="file-viewer-diff-notice" role="status">变更较大，已截断；切到「文件」查看完整内容。</div>}
    <div className="file-viewer-diff-lines" role="group" aria-label="本次编辑的更改">
      {change.hunks.map((hunk, index) => <DiffHunkView key={index} hunk={hunk} numbered={numbered} />)}
    </div>
  </div>;
}

function DiffHunkView({ hunk, numbered }: { hunk: DiffHunk; numbered: boolean }) {
  // Line numbers only make sense for a native patch; an excerpt diff starts at its own first line.
  let oldLine = hunk.oldStart, newLine = hunk.newStart;
  return <div className="file-viewer-hunk">
    {numbered && <div className="file-viewer-diff-hunk-head">@@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</div>}
    {hunk.lines.map((line, index) => {
      const marked = line.startsWith('+') || line.startsWith('-') || line.startsWith(' ');
      const kind = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context';
      const oldNumber = kind === 'added' ? '' : String(oldLine++);
      const newNumber = kind === 'removed' ? '' : String(newLine++);
      return <div className={`file-viewer-diff-line is-${kind}`} key={index}>
        {numbered && <span className="file-viewer-diff-number" aria-hidden="true">{oldNumber}</span>}
        {numbered && <span className="file-viewer-diff-number" aria-hidden="true">{newNumber}</span>}
        <span className="file-viewer-diff-sign" aria-hidden="true">{kind === 'added' ? '+' : kind === 'removed' ? '−' : ''}</span>
        <code>{marked ? line.slice(1) : line}</code>
      </div>;
    })}
  </div>;
}

function TextPreview({ preview, line, onLoadMore, loadingMore }: { preview: FilePreview; line?: number; onLoadMore?: () => void; loadingMore?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const docRef = useRef('');
  const moreRef = useRef(onLoadMore);
  moreRef.current = onLoadMore;
  const busyRef = useRef(loadingMore);
  busyRef.current = loadingMore;
  const checkRef = useRef<() => void>(() => {});
  const markRef = useRef<((line: number) => boolean) | null>(null);
  const locatedRef = useRef(false);

  // Build the editor once per file; later pages are appended into the same document so the
  // reader keeps their scroll position instead of the preview being rebuilt.
  useLayoutEffect(() => {
    if (!host.current) return;
    const paged = preview.paged === true;
    const name = `${preview.language || ''} ${preview.path}`.toLowerCase();
    // A paged file is already too large to parse on open, so it stays plain text.
    const language = paged ? [] : /javascript|typescript|jsx|tsx|\.[cm]?[jt]sx?$/.test(name) ? javascript({ typescript: /typescript|\.[cm]?tsx?$/.test(name), jsx: /jsx|tsx/.test(name) }) : /json/.test(name) ? json() : /markdown|\.mdx?$/.test(name) ? markdown() : [];
    const doc = preview.content || '';
    docRef.current = doc;
    const targetLine = new Compartment();
    const extensions = [lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ 'aria-label': `${preview.path}，只读文件`, tabindex: '0' }), targetLine.of([])];
    if (!paged) extensions.push(syntaxHighlighting(defaultHighlightStyle), language);
    const editor = new EditorView({ parent: host.current, state: EditorState.create({ doc, extensions }) });
    editorRef.current = editor;
    locatedRef.current = false;
    const mark = (target: number) => {
      const data = editor.state.doc;
      if (!Number.isFinite(target) || target < 1 || target > data.lines) return false;
      const targetLineText = data.line(Math.floor(target));
      editor.dispatch({ effects: [targetLine.reconfigure(EditorView.decorations.of(Decoration.set([Decoration.line({ class: 'file-viewer-target-line' }).range(targetLineText.from)]))), EditorView.scrollIntoView(targetLineText.from, { y: 'center' })] });
      return true;
    };
    markRef.current = mark;
    const scroller = editor.scrollDOM;
    const onScroll = () => {
      if (!moreRef.current || busyRef.current) return;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 480) moreRef.current();
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    checkRef.current = onScroll;
    // A short first page may not fill the pane, so ask for the next one right away.
    requestAnimationFrame(onScroll);
    return () => { scroller.removeEventListener('scroll', onScroll); editor.destroy(); editorRef.current = null; markRef.current = null; };
  }, [preview.path, preview.paged, preview.language]);

  // Each page arrives as an extension of the current document.
  useEffect(() => {
    const editor = editorRef.current;
    const content = preview.content ?? '';
    if (!editor || content === docRef.current) return;
    if (content.startsWith(docRef.current)) editor.dispatch({ changes: { from: editor.state.doc.length, insert: content.slice(docRef.current.length) } });
    else editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: content } });
    docRef.current = content;
    requestAnimationFrame(() => checkRef.current());
  }, [preview.content]);

  // A linked line can only arrive after several pages; mark it once it has been loaded.
  useEffect(() => {
    if (locatedRef.current || !line) return;
    if (markRef.current?.(line)) locatedRef.current = true;
  }, [preview.content, line]);

  return <div className="file-viewer-code" ref={host} aria-busy={loadingMore} />;
}

function HtmlPreview({ project, path }: { project: Project; path: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setSrc('');
    setError('');
    // The iframe cannot send the Authorization header, so the server issues a ticket that
    // lives in the URL path; relative resources under the page keep using the same ticket.
    api<{ ticket: string }>(`/api/projects/${encodeURIComponent(project.id)}/site-ticket`, { method: 'POST', body: '{}' })
      .then(({ ticket }) => {
        if (!cancelled) setSrc(`/api/projects/${encodeURIComponent(project.id)}/site/${ticket}/${path.split(/[\\/]/).map(encodeURIComponent).join('/')}`);
      })
      .catch(cause => { if (!cancelled) setError(userErrorText(cause)); });
    return () => { cancelled = true; };
  }, [project.id, path]);
  if (error) return <ViewerNotice kind="error" role="alert" title="无法预览 HTML" detail={error} />;
  if (!src) return <ViewerNotice kind="loading" role="status" detail="正在准备 HTML 预览…" />;
  return <iframe className="file-viewer-frame" title="HTML 预览" sandbox="allow-scripts allow-forms allow-popups allow-modals" src={src} referrerPolicy="no-referrer" />;
}
