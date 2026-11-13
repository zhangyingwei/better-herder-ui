import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../shared/types';
import { apiBlob } from '../api';
import { previewReference } from '../file-links';
import './inline-image.css';

type ImageState = { status: 'idle' | 'loading' | 'ready' | 'error'; url?: string };

/** The file's own name is the alt text; the path is already in the button's label. */
function basename(path: string): string {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return name || path;
}

/**
 * A picture an Agent read from disk, shown in the transcript itself. The asset
 * route needs the Bearer token, so the bytes arrive as a blob; the reader opens
 * the existing file viewer instead of a second light box.
 */
export function InlineImage({ project, path, onOpen }: { project: Project; path: string; onOpen: (path: string) => void }) {
  const [state, setState] = useState<ImageState>({ status: 'idle' });
  const [nearViewport, setNearViewport] = useState(false);
  const shellRef = useRef<HTMLButtonElement>(null);
  // The server accepts a project-relative path for files inside the project and
  // keeps an absolute path for files outside it; the viewer gets the original.
  const serverPath = previewReference(path, project.path).path;

  // A new path is a new picture: drop the old bytes before the observer decides again.
  useEffect(() => { setState(current => current.status === 'idle' ? current : { status: 'idle' }); }, [project.id, serverPath]);

  useEffect(() => {
    if (nearViewport) return;
    const node = shellRef.current;
    if (!node) return;
    // Long transcripts only load bytes for pictures that are about to be seen.
    if (typeof IntersectionObserver === 'undefined') { setNearViewport(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '320px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nearViewport, project.id, serverPath]);

  useEffect(() => {
    if (!nearViewport) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setState({ status: 'loading' });
    apiBlob(`/api/projects/${encodeURIComponent(project.id)}/asset?path=${encodeURIComponent(serverPath)}`, { signal: controller.signal }).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ status: 'ready', url: objectUrl });
    }, () => {
      // A scope refusal or a missing file is a placeholder, never a broken image.
      if (!controller.signal.aborted) setState({ status: 'error' });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [nearViewport, project.id, serverPath]);

  const label = `放大查看图片：${path}`;
  const className = state.status === 'error' ? 'cv-image is-error' : state.status === 'ready' ? 'cv-image' : 'cv-image is-loading';
  return <button ref={shellRef} type="button" className={className} aria-label={label} title={path} onClick={() => onOpen(path)}>
    {state.status === 'ready' && state.url
      ? <img src={state.url} alt={basename(path)} loading="lazy" />
      : state.status === 'error'
        ? <span className="cv-image-error">无法预览图片 · 点击打开</span>
        : <span className="cv-image-skeleton" aria-hidden="true" />}
  </button>;
}
