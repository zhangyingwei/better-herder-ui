import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { DirectoryListing, Project } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { useIsMobile } from '../modal';
import { breadcrumbs, folderName, isWithin, loadLastFolder, loadRecentProjects, mergeRecentProjects, parentPath, rememberLastFolder } from '../recent-projects';
import { EmptyState } from './EmptyState';
import './project-picker.css';

function Icon({ name, size = 18 }: { name: 'folder' | 'folder-plus' | 'chevron' | 'back' | 'clock' | 'go' | 'close'; size?: number }) {
  const paths: Record<string, ReactNode> = {
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />,
    'folder-plus': <><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" /><path d="M12 11v6M9 14h6" /></>,
    chevron: <path d="m9 6 6 6-6 6" />,
    back: <path d="m15 6-6 6 6 6" />,
    clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
    go: <path d="M4 12h15M13 6l6 6-6 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export interface ProjectPickerProps {
  busy: boolean;
  error: string;
  projects: Project[];
  activeProjectId?: string;
  onSubmit: (path: string) => void | Promise<void>;
  onClearError?: () => void;
  onCancel: () => void;
}

/**
 * The new-project dialog is a folder picker, not a form: open projects are one
 * click, folders are one click, and a name only appears when creating a folder.
 */
export function ProjectPicker({ busy, error, projects, activeProjectId, onSubmit, onClearError, onCancel }: ProjectPickerProps) {
  const mobile = useIsMobile();
  // Rotation may cross the phone breakpoint, but it must not reset the folder the dialog opened in.
  const mobileAtMount = useRef(mobile).current;
  const [view, setView] = useState<'locations' | 'folder'>(() => (mobile ? 'locations' : 'folder'));
  const [listing, setListing] = useState<DirectoryListing>();
  const [roots, setRoots] = useState<DirectoryListing['roots']>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [mode, setMode] = useState<'browse' | 'new' | 'go'>('browse');
  const [newName, setNewName] = useState('');
  const [newError, setNewError] = useState('');
  const [creating, setCreating] = useState(false);
  const [goPath, setGoPath] = useState('');
  const [goError, setGoError] = useState('');
  const [pendingPath, setPendingPath] = useState('');
  const recents = useMemo(() => loadRecentProjects(), []);
  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const attemptRef = useRef('');
  const newInputRef = useRef<HTMLInputElement>(null);
  const goInputRef = useRef<HTMLInputElement>(null);
  const clearErrorRef = useRef(onClearError);
  clearErrorRef.current = onClearError;

  const browse = useCallback(async (next: string, options: { quiet?: boolean; reveal?: boolean } = {}): Promise<string | null> => {
    attemptRef.current = next;
    clearErrorRef.current?.();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const serial = ++requestRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const result = await api<DirectoryListing>(`/api/directories?path=${encodeURIComponent(next)}`, { signal: controller.signal });
      if (serial !== requestRef.current) return null;
      setListing(result);
      setRoots(result.roots);
      rememberLastFolder(result.path);
      setMode('browse');
      setActionError('');
      if (options.reveal !== false) setView('folder');
      return null;
    } catch (caught) {
      if (serial !== requestRef.current || controller.signal.aborted) return null;
      const message = userErrorText(caught);
      if (!options.quiet) setLoadError(message);
      return message;
    } finally {
      if (serial === requestRef.current) setLoading(false);
    }
  }, []);

  // Start on the last visited folder; fall back to the default root when it moved away.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const last = loadLastFolder();
      if (last) {
        const failure = await browse(last, { quiet: true, reveal: !mobileAtMount });
        if (!alive || !failure) return;
      }
      await browse('', { reveal: !mobileAtMount });
    })();
    return () => {
      alive = false;
      requestRef.current += 1;
      abortRef.current?.abort();
    };
    // The dialog is short-lived; only the first render should choose its starting folder.
  }, [browse]);

  useEffect(() => { if (!mobile) setView('folder'); }, [mobile]);
  useEffect(() => { if (mode === 'new') newInputRef.current?.focus(); }, [mode]);
  useEffect(() => { if (mode === 'go') goInputRef.current?.focus(); }, [mode]);
  useEffect(() => {
    if (mobile) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'g') return;
      event.preventDefault();
      setMode(current => (current === 'go' ? 'browse' : 'go'));
      setGoPath('');
      setGoError('');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobile]);

  const currentPath = listing?.path ?? '';
  const activeRoot = useMemo(
    () => roots.filter(root => isWithin(root.path, currentPath)).sort((a, b) => b.path.length - a.path.length)[0],
    [roots, currentPath],
  );
  const crumbs = useMemo(() => (activeRoot ? [{ name: activeRoot.name, path: activeRoot.path }, ...breadcrumbs(activeRoot.path, currentPath)] : []), [activeRoot, currentPath]);
  const openProject = useMemo(() => projects.find(project => project.path === currentPath), [projects, currentPath]);
  const activePath = useMemo(() => projects.find(project => project.id === activeProjectId)?.path ?? '', [projects, activeProjectId]);
  const recentItems = useMemo(
    () => mergeRecentProjects(projects, recents, { roots: roots.map(root => root.path), activePath }),
    [projects, recents, roots, activePath],
  );
  const submitting = busy || Boolean(pendingPath);
  const displayName = openProject?.name ?? folderName(currentPath);
  const commitLabel = !listing
    ? '正在读取…'
    : submitting
      ? '正在接入…'
      : openProject
        ? `打开「${displayName}」`
        : `接入「${displayName}」`;

  function openFolder(path: string) {
    setMode('browse');
    if (listing?.path === path) { setView('folder'); return; }
    void browse(path);
  }
  function openGo() {
    clearErrorRef.current?.();
    setMode('go');
    setGoPath('');
    setGoError('');
  }
  function retry() {
    void browse(attemptRef.current, { reveal: !mobile || Boolean(listing) });
  }
  function cancelMode(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setMode('browse');
    setNewError('');
    setGoError('');
  }
  async function submit(path = currentPath) {
    if (!path || submitting) return;
    setPendingPath(path);
    setActionError('');
    try {
      await onSubmit(path);
    } catch (caught) {
      setActionError(userErrorText(caught));
    } finally {
      setPendingPath('');
    }
  }
  async function createFolder(event: FormEvent) {
    event.preventDefault();
    if (!listing || creating) return;
    const folder = newName.trim();
    if (!folder) { setNewError('请输入文件夹名称'); return; }
    setCreating(true);
    setNewError('');
    try {
      const created = await api<{ name: string; path: string }>('/api/directories', { method: 'POST', body: JSON.stringify({ path: listing.path, name: folder }) });
      setNewName('');
      setMode('browse');
      await browse(created.path);
    } catch (caught) {
      setNewError(userErrorText(caught));
    } finally {
      setCreating(false);
    }
  }
  async function go(event: FormEvent) {
    event.preventDefault();
    const target = goPath.trim();
    if (!target) { setGoError('请输入文件夹路径'); return; }
    setGoError('');
    const failure = await browse(target, { quiet: true });
    if (failure) setGoError(failure);
    else setGoPath('');
  }

  const recentRow = (item: (typeof recentItems)[number]) => <button type="button" key={item.path} className="picker-row picker-recent-row" onClick={() => void submit(item.path)} disabled={submitting} title={item.path}>
    <span className="picker-row-icon is-recent"><Icon name={item.open ? 'folder' : 'clock'} size={17} /></span>
    <span className="picker-row-text"><strong>{item.name}</strong><small>{parentPath(item.path)}</small></span>
    <span className={`picker-row-action${pendingPath === item.path ? ' is-busy' : ''}`}>{pendingPath === item.path ? '接入中…' : item.active ? '当前' : item.open ? '打开' : '接入'}</span>
  </button>;
  const locationRow = (root: DirectoryListing['roots'][number]) => <button type="button" key={root.path} className="picker-row" onClick={() => openFolder(root.path)} disabled={loading} title={root.path}>
    <span className="picker-row-icon"><Icon name="folder" size={17} /></span>
    <span className="picker-row-text"><strong>{root.name}</strong><small>{root.path}</small></span>
    <span className="picker-chevron"><Icon name="chevron" size={13} /></span>
  </button>;
  const goBar = <form className="picker-inline-bar" onSubmit={go} onKeyDown={cancelMode}>
    <span className="picker-inline-icon"><Icon name="go" size={16} /></span>
    <input ref={goInputRef} value={goPath} onChange={event => { setGoPath(event.target.value); setGoError(''); }} placeholder="输入绝对路径，如 ~/Developer/project" aria-label="文件夹路径" autoComplete="off" spellCheck={false} />
    <button type="submit" className="picker-inline-button" disabled={!goPath.trim()}>前往</button>
    <button type="button" className="picker-inline-cancel" aria-label="取消前往文件夹" onClick={() => { setMode('browse'); setGoError(''); }}><Icon name="close" size={14} /></button>
    {goError && <p className="picker-inline-error" role="alert">{goError}</p>}
  </form>;
  const newBar = <form className="picker-inline-bar" onSubmit={createFolder} onKeyDown={cancelMode}>
    <span className="picker-inline-icon"><Icon name="folder-plus" size={17} /></span>
    <input ref={newInputRef} value={newName} onChange={event => { setNewName(event.target.value); setNewError(''); }} placeholder="文件夹名称" aria-label="新文件夹名称" maxLength={80} autoComplete="off" spellCheck={false} disabled={creating} />
    <button type="submit" className="picker-inline-button" disabled={creating || !newName.trim()}>{creating ? '创建中…' : '创建'}</button>
    <button type="button" className="picker-inline-cancel" aria-label="取消新建文件夹" onClick={() => { setMode('browse'); setNewError(''); }}><Icon name="close" size={14} /></button>
    {newError && <p className="picker-inline-error" role="alert">{newError}</p>}
  </form>;
  const errorBanner = (message: string, extra?: ReactNode) => <div className="picker-banner is-error" role="alert"><span>{message}</span>{extra}</div>;

  return <div className={`project-picker${mobile ? ' is-mobile' : ' is-desktop'}`}>
    {!mobile && <aside className="picker-sidebar" aria-label="位置与最近项目">
      <section className="picker-side-section">
        <h3>位置</h3>
        {roots.map(root => <button type="button" key={root.path} className={`picker-side-item${activeRoot?.path === root.path ? ' is-current' : ''}`} onClick={() => openFolder(root.path)} disabled={loading} title={root.path}>
          <span className="picker-side-icon"><Icon name="folder" size={15} /></span>
          <span className="picker-side-text"><strong>{root.name}</strong><small>{root.path}</small></span>
        </button>)}
        {!roots.length && (loading
          ? <EmptyState loading icon="folder" role="status" variant="inline" title="正在读取位置…" />
          : <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="检查服务器允许访问的根目录。" />)}
      </section>
      {recentItems.length > 0 && <section className="picker-side-section">
        <h3>最近使用</h3>
        {recentItems.map(item => <button type="button" key={item.path} className="picker-side-item" onClick={() => void submit(item.path)} disabled={submitting} title={item.path}>
          <span className="picker-side-icon">{item.open ? <Icon name="folder" size={15} /> : <Icon name="clock" size={15} />}</span>
          <span className="picker-side-text"><strong>{item.name}</strong><small>{parentPath(item.path)}</small></span>
          <span className="picker-current">{pendingPath === item.path ? '接入中…' : item.active ? '当前' : item.open ? '已打开' : ''}</span>
        </button>)}
      </section>}
    </aside>}

    <section className="picker-main" aria-label="文件夹">
      {mobile && view === 'locations' ? <div className="picker-locations">
        {mode === 'go' && goBar}
        {recentItems.length > 0 && <section className="picker-group">
          <h3>最近使用</h3>
          <div className="picker-card">{recentItems.map(recentRow)}</div>
        </section>}
        <section className="picker-group">
          <h3>位置</h3>
          <div className="picker-card">
            {roots.map(locationRow)}
            {!roots.length && (loading
              ? <EmptyState loading icon="folder" role="status" variant="inline" title="正在读取位置…" />
              : <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="检查服务器允许访问的根目录。" />)}
          </div>
        </section>
        <button type="button" className="picker-goto-row" onClick={openGo}><span className="picker-row-icon is-quiet"><Icon name="go" size={16} /></span><span className="picker-row-text"><strong>前往文件夹…</strong><small>输入绝对路径</small></span><span className="picker-chevron"><Icon name="chevron" size={13} /></span></button>
        {loadError && errorBanner(loadError, <button type="button" onClick={retry}>重试</button>)}
        {(error || actionError) && errorBanner(error || actionError)}
      </div> : <div className="picker-folder-view">
        <header className="picker-nav">
          <button type="button" className="picker-back" aria-label={listing?.parent ? '返回上一级' : mobile ? '返回位置' : '已在最上层'} onClick={() => { if (listing?.parent) void browse(listing.parent); else if (mobile) setView('locations'); }} disabled={!listing?.parent && !mobile}><Icon name="back" size={18} /></button>
          <div className="picker-heading"><strong>{listing ? displayName : '正在读取…'}</strong><span>{listing ? `${listing.entries.length} 个文件夹` : ''}</span></div>
          {mobile
            ? <button type="button" className="picker-icon-button" aria-label="新建文件夹" onClick={() => { setMode('new'); setNewName(''); setNewError(''); }} disabled={!listing || loading}><Icon name="folder-plus" size={20} /></button>
            : <button type="button" className="picker-quiet-button picker-nav-new" onClick={() => { setMode('new'); setNewName(''); setNewError(''); }} disabled={!listing || loading}>新建文件夹</button>}
        </header>
        {mode === 'go' && goBar}
        {mode === 'new' && newBar}
        {loadError && errorBanner(loadError, <button type="button" onClick={retry}>重试</button>)}
        <div className={`picker-list${loading ? ' is-loading' : ''}`} aria-busy={loading} aria-label="子文件夹">
          {listing?.entries.map(entry => <button type="button" key={entry.path} className="picker-folder-row" onClick={() => openFolder(entry.path)} disabled={loading}>
            <span className="picker-row-icon"><Icon name="folder" size={17} /></span>
            <span className="picker-folder-name">{entry.name}</span>
            <span className="picker-chevron"><Icon name="chevron" size={13} /></span>
          </button>)}
          {listing && !listing.entries.length && !loading && <EmptyState icon="folder" title="没有子文件夹" detail="可以直接接入当前文件夹。" />}
          {!listing && loading && <EmptyState loading icon="folder" role="status" title="正在读取文件夹…" />}
        </div>
        {mobile && listing && <p className="picker-pathline" title={listing.path}>{listing.path}</p>}
        {(error || actionError) && errorBanner(error || actionError)}
        <footer className="picker-footer">
          {!mobile && <div className="picker-pathbar" aria-label="当前路径">
            {crumbs.map((crumb, index) => <Fragment key={crumb.path}>
              {index > 0 && <span className="picker-path-sep">/</span>}
              <button type="button" onClick={() => openFolder(crumb.path)} disabled={loading || crumb.path === listing?.path} title={crumb.path}>{crumb.name}</button>
            </Fragment>)}
          </div>}
          <div className="picker-footer-row">
            {!mobile && <div className="picker-footer-actions">
              <button type="button" className="picker-quiet-button" onClick={openGo} disabled={!listing}>前往文件夹…</button>
            </div>}
            <div className="picker-footer-buttons">
              {!mobile && <button type="button" className="secondary-button" onClick={onCancel}>取消</button>}
              <button type="button" className="primary-button picker-commit" onClick={() => void submit()} disabled={!listing || loading || submitting}>{commitLabel}</button>
            </div>
          </div>
        </footer>
      </div>}
    </section>
  </div>;
}
