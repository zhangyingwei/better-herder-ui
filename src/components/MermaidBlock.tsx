import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CopyCodeButton } from './CopyCodeButton';
import { MermaidPreview } from './MermaidPreview';
import { mermaidErrorText, renderMermaid } from '../mermaid-render';

type RenderState =
  | { source: string; status: 'loading' }
  | { source: string; status: 'ready'; svg: string }
  | { source: string; status: 'error'; error: string };

/**
 * A fenced mermaid block: shows the source while the answer is still streaming
 * or when the diagram is invalid, and otherwise the rendered diagram. The
 * Mermaid runtime is fetched lazily only once a block comes near the viewport.
 */
export function MermaidBlock({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [state, setState] = useState<RenderState>({ source, status: 'loading' });

  useEffect(() => {
    if (streaming || nearViewport) return;
    const node = rootRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') { setNearViewport(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '320px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [streaming, nearViewport]);

  useEffect(() => {
    if (streaming || !nearViewport) return;
    let cancelled = false;
    setState(current => current.source === source && current.status === 'ready' ? current : { source, status: 'loading' });
    renderMermaid(source).then(svg => {
      if (!cancelled) setState({ source, status: 'ready', svg });
    }, error => {
      if (!cancelled) setState({ source, status: 'error', error: mermaidErrorText(error) });
    });
    return () => { cancelled = true; };
  }, [source, streaming, nearViewport]);

  const current = state.source === source ? state : null;
  const ready = !streaming && current?.status === 'ready' ? current : null;
  const failed = !streaming && current?.status === 'error' ? current : null;
  const diagramVisible = !!ready && !showSource;
  const firstLine = source.trim().split('\n', 1)[0]?.trim() ?? '';
  const label = firstLine ? `Mermaid 图表：${firstLine.slice(0, 48)}` : 'Mermaid 图表';

  let body: ReactNode;
  if (streaming) {
    body = <pre><code>{source}</code></pre>;
  } else if (failed) {
    body = <>
      <p className="cv-mermaid-error" role="alert">无法渲染图表：{failed.error}</p>
      <pre><code>{source}</code></pre>
    </>;
  } else if (showSource && ready) {
    body = <pre><code>{source}</code></pre>;
  } else if (ready) {
    body = <button
      type="button"
      className="cv-mermaid-body cv-mermaid-open"
      aria-label={`放大预览 ${label}`}
      title="点击放大预览"
      onClick={() => setPreviewOpen(true)}
      dangerouslySetInnerHTML={{ __html: ready.svg }}
    />;
  } else {
    body = <div className="cv-mermaid-body cv-mermaid-loading" role="status"><span className="cv-spinner" />正在渲染图表…</div>;
  }

  return <div ref={rootRef} className={`cv-code-block cv-mermaid${diagramVisible ? ' is-diagram' : ''}`}>
    <div className="cv-code-bar">
      <span className="cv-mermaid-title">
        <span className="cv-code-lang">mermaid</span>
        {diagramVisible && <span className="cv-mermaid-open-hint">点击放大</span>}
      </span>
      <div className="cv-mermaid-actions">
        {ready && <button type="button" className="cv-code-toggle" aria-pressed={showSource} onClick={() => setShowSource(value => !value)}>{showSource ? '图表' : '源码'}</button>}
        <CopyCodeButton text={source} />
      </div>
    </div>
    {body}
    {previewOpen && ready && <MermaidPreview key={ready.svg} svg={ready.svg} onClose={() => setPreviewOpen(false)} />}
  </div>;
}
