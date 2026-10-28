import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers } from '@codemirror/view';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import type { FilePreview, Project } from '../../shared/types';
import { api, apiBlob } from '../api';
import { userErrorText } from '../error-copy';
import './file-viewer.css';

const PdfPreview = lazy(() => import('./PdfPreview').then(module => ({ default: module.PdfPreview })));

export interface FileViewerProps {
  project: Project;
  path: string;
  line?: number;
  onOpenFile?: (path: string) => void;
  compact?: boolean;
}

export const fileMarkdownSchema = { ...defaultSchema, protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href || []), 'file'] } };

// Resolve links against the document, never against the workbench's own URL.
export function resolveFileLink(href: string, project: Project, sourcePath = ''): string | null {
  let value = href.trim();
  try { value = decodeURIComponent(value); } catch { return null; }
  if (!value || value.startsWith('#') || value.startsWith('//') || /[\0\r\n\\]/.test(value)) return null;
  const root = project.path.replace(/\/$/, '');
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return null;
      value = decodeURIComponent(url.pathname);
      if (!value.startsWith(`${root}/`)) return null;
    } catch { return null; }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(value.replace(/:\d+(?::\d+)?$/, ''))) return null;
  value = value.split(/[?#]/, 1)[0].replace(/:\d+(?::\d+)?$/, '');
  const absolute = value.startsWith('/');
  if (value.startsWith(`${root}/`)) value = value.slice(root.length + 1);
  else if (absolute) value = value.slice(1);
  const documentPath = sourcePath.startsWith(`${root}/`) ? sourcePath.slice(root.length + 1) : sourcePath;
  const parts = absolute ? [] : documentPath.split('/').slice(0, -1);
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

export function fileLinkReference(href: string, project: Project, sourcePath = ''): string | null {
  const path = resolveFileLink(href, project, sourcePath);
  if (!path) return null;
  const location = decodeURIComponent(href.trim()).match(/(?:#L\d+(?:C\d+)?(?:-L\d+)?|:\d+(?::\d+)?)$/)?.[0] || '';
  return `${path}${location}`;
}

function sizeLabel(size: number) {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
}

function errorLabel(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (/FILE_TOO_LARGE|too large|exceed|超限|过大|超过|413/i.test(text)) return /超过|超限|过大/.test(text) ? text : '文件超过预览大小限制，请选择较小的文件。';
  return userErrorText(error, '无法读取文件，请重试。');
}

export function FileViewer(props: FileViewerProps) {
  const path = props.path ? resolveFileLink(props.path, props.project) : '';
  const location = props.path.match(/(?:#L|:)(\d+)(?:(?:C|:)\d+)?(?:-L\d+)?$/);
  return <Viewer key={`${props.project.id}:${path ?? props.path}`} {...props} path={path ?? props.path} line={props.line ?? (location ? Number(location[1]) : undefined)} />;
}

function Viewer({ project, path, line, onOpenFile, compact = false }: FileViewerProps) {
  const [state, setState] = useState<{ preview?: FilePreview; url?: string; error?: string; loading: boolean }>({ loading: Boolean(path) });
  const [revision, setRevision] = useState(0);
  const [source, setSource] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [zoom, setZoom] = useState(0);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setState({ loading: true });
    setMediaError('');
    setZoom(0);
    async function load() {
      const query = `path=${encodeURIComponent(path)}`;
      const base = `/api/projects/${encodeURIComponent(project.id)}`;
      const preview = await api<FilePreview>(`${base}/preview?${query}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (['text', 'markdown', 'html'].includes(preview.kind)) {
        if (typeof preview.content !== 'string') throw new Error(preview.reason || '服务未返回可读取的文本内容。');
        if (preview.size > 2 * 1024 * 1024 || new TextEncoder().encode(preview.content).byteLength > 2 * 1024 * 1024) throw new Error('文本超过 2 MB，暂不支持预览。');
      } else if (['image', 'pdf', 'audio', 'video'].includes(preview.kind)) {
        const blob = await apiBlob(`${base}/asset?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: preview.mime }));
      }
      setState({ preview, url: objectUrl, loading: false });
    }
    void load().catch(error => { if (!controller.signal.aborted) setState({ loading: false, error: errorLabel(error) }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [project.id, path, revision]);

  const preview = state.preview;
  const error = state.error || mediaError;
  const retry = () => setRevision(value => value + 1);
  const hasSource = preview?.kind === 'markdown' || preview?.kind === 'html';
  const kindLabel = { text: '文本', markdown: 'Markdown', html: 'HTML · 静态', image: '图片', pdf: 'PDF', audio: '音频', video: '视频', unsupported: '暂不支持' };
  return <section className={`file-viewer${compact ? ' is-compact' : ''}`} aria-label="文件预览" aria-busy={state.loading}>
    <header className="file-viewer-header">
      <span className="file-viewer-path" title={path}>{path || '选择文件'}</span>
      <span className="file-viewer-readonly">只读</span>
      {!!path && <button type="button" className="file-viewer-button file-viewer-refresh" aria-label="重新加载文件" title="重新加载文件" onClick={retry}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 14 6M4 12a8 8 0 0 0 14 6" /></svg></button>}
    </header>
    {preview && !error && <div className="file-viewer-toolbar">
      <span>{kindLabel[preview.kind] || '暂不支持'}</span>
      {hasSource && <div className="file-viewer-modes" aria-label="显示方式"><button type="button" className="file-viewer-button" aria-pressed={!source} onClick={() => setSource(false)}>预览</button><button type="button" className="file-viewer-button" aria-pressed={source} onClick={() => setSource(true)}>源码</button></div>}
      {preview.kind === 'image' && <div className="file-viewer-zoom" aria-label="图片缩放">
        <button type="button" className="file-viewer-button" aria-label="缩小图片" disabled={zoom > 0 && zoom <= 25} onClick={() => setZoom(value => Math.max(25, (value || 100) - 25))}>−</button>
        <span aria-live="polite">{zoom ? `${zoom}%` : '适应'}</span>
        <button type="button" className="file-viewer-button" aria-label="放大图片" disabled={zoom >= 400} onClick={() => setZoom(value => Math.min(400, (value || 100) + 25))}>+</button>
        <button type="button" className="file-viewer-button" aria-pressed={zoom === 0} onClick={() => setZoom(0)}>适应</button>
      </div>}
    </div>}
    <div className="file-viewer-body" key={`${path}:${revision}`}>
      {!path ? <div className="file-viewer-notice" role="status">从目录选择文件，或点击消息中的文件链接。</div>
        : error ? <div className="file-viewer-notice is-error" role="alert"><strong>无法预览文件</strong><span>{error}</span><button type="button" className="file-viewer-button" onClick={retry}>重试</button></div>
          : state.loading ? <div className="file-viewer-notice" role="status"><span className="file-viewer-spinner" aria-hidden="true" />正在打开文件…</div>
            : preview && <>
              {(preview.kind === 'text' || (hasSource && source)) && <TextPreview preview={preview} line={line} />}
              {preview.kind === 'markdown' && !source && <div className="file-viewer-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeSanitize, fileMarkdownSchema]]} urlTransform={url => resolveFileLink(url, project, path) || /^https?:\/\//i.test(url) ? url : ''} components={{
                a: ({ href, children }) => {
                  const local = href ? resolveFileLink(href, project, path) : null;
                  return local ? onOpenFile ? <button type="button" className="file-viewer-link" title={`预览 ${local}`} onClick={() => onOpenFile(fileLinkReference(href!, project, path)!)}>{children}</button> : <span title={local}>{children}</span> : href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
                },
                img: ({ src, alt }) => {
                  const local = typeof src === 'string' ? resolveFileLink(src, project, path) : null;
                  return local && onOpenFile ? <button type="button" className="file-viewer-link" onClick={() => onOpenFile(local)}>[图片：{alt || local}]</button> : <span className="file-viewer-image-alt">[图片：{alt || '不自动加载外部图片'}]</span>;
                },
              }}>{preview.content || ''}</ReactMarkdown></div>}
              {preview.kind === 'html' && !source && <StaticHtml content={preview.content || ''} />}
              {preview.kind === 'image' && state.url && <div className={`file-viewer-image-stage${zoom ? ' is-zoomed' : ''}`} tabIndex={0} aria-label="图片预览，可缩放与滚动"><img src={state.url} alt={path} draggable={false} style={zoom && imageSize.width ? { width: imageSize.width * zoom / 100, height: imageSize.height * zoom / 100 } : undefined} onLoad={event => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setMediaError('图片无法解码或格式不受浏览器支持。')} /></div>}
              {preview.kind === 'pdf' && state.url && <Suspense fallback={<div className="file-viewer-notice" role="status">正在加载 PDF 阅读器…</div>}><PdfPreview url={state.url} title={path} onRetry={retry} /></Suspense>}
              {preview.kind === 'audio' && state.url && <div className="file-viewer-media"><span className="file-viewer-media-label">音频预览</span><audio src={state.url} controls preload="metadata" onError={() => setMediaError('浏览器无法播放此音频格式或文件已损坏。')} /></div>}
              {preview.kind === 'video' && state.url && <div className="file-viewer-media"><video src={state.url} controls playsInline preload="metadata" onError={() => setMediaError('浏览器无法播放此视频格式或文件已损坏。')} /></div>}
              {(!['text', 'markdown', 'html', 'image', 'pdf', 'audio', 'video'].includes(preview.kind)) && <div className="file-viewer-notice" role="status"><strong>此文件暂不支持预览</strong><span>{preview.reason || '支持文本、Markdown、静态 HTML、图片、PDF、音频和视频。'}</span><button type="button" className="file-viewer-button" onClick={retry}>重新检查</button></div>}
            </>}
    </div>
    {preview && <footer className="file-viewer-meta"><span>{sizeLabel(preview.size)}</span>{typeof preview.content === 'string' && <span>{preview.content ? `${preview.content.split('\n').length} 行` : '空文件'}</span>}{preview.kind === 'html' && <span>脚本与外部资源已禁用</span>}</footer>}
  </section>;
}

function TextPreview({ preview, line }: { preview: FilePreview; line?: number }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    const name = `${preview.language || ''} ${preview.path}`.toLowerCase();
    const language = /javascript|typescript|jsx|tsx|\.[cm]?[jt]sx?$/.test(name) ? javascript({ typescript: /typescript|\.[cm]?tsx?$/.test(name), jsx: /jsx|tsx/.test(name) }) : /json/.test(name) ? json() : /markdown|\.mdx?$/.test(name) ? markdown() : [];
    const doc = preview.content || '';
    const extensions = [lineNumbers(), syntaxHighlighting(defaultHighlightStyle), language, EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ 'aria-label': `${preview.path}，只读文件`, tabindex: '0' })];
    const state = EditorState.create({ doc, extensions });
    const target = line && Number.isFinite(line) ? state.doc.line(Math.max(1, Math.min(state.doc.lines, Math.floor(line)))) : undefined;
    if (target) extensions.push(EditorView.decorations.of(Decoration.set([Decoration.line({ class: 'file-viewer-target-line' }).range(target.from)])));
    const editor = new EditorView({ parent: host.current, state: target ? EditorState.create({ doc, extensions }) : state });
    if (target) editor.dispatch({ effects: EditorView.scrollIntoView(target.from, { y: 'center' }) });
    return () => editor.destroy();
  }, [preview, line]);
  return <div className="file-viewer-code" ref={host} />;
}

function StaticHtml({ content }: { content: string }) {
  const document = useMemo(() => {
    const template = window.document.createElement('template');
    template.innerHTML = content;
    template.content.querySelectorAll('script,iframe,frame,frameset,object,embed,link,base,meta,animate,set').forEach(node => node.remove());
    template.content.querySelectorAll('*').forEach(node => {
      for (const attribute of [...node.attributes]) {
        if (/^on|^(?:srcdoc|ping|action|formaction|autofocus)$/i.test(attribute.name) || (/^(?:href|xlink:href)$/i.test(attribute.name) && !attribute.value.startsWith('#'))) node.removeAttribute(attribute.name);
      }
    });
    return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:light}body{margin:20px;font-family:system-ui,sans-serif;overflow-wrap:anywhere}img,video,svg{max-width:100%}</style></head><body>${template.innerHTML}</body></html>`;
  }, [content]);
  return <iframe className="file-viewer-frame" title="HTML 静态预览（脚本与外部资源已禁用）" sandbox="" srcDoc={document} referrerPolicy="no-referrer" />;
}
