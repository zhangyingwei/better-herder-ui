import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { DirectoryListing, Project } from '../../shared/types';
import { api, isTrustRequired } from '../api';
import { userErrorText } from '../error-copy';
import { useIsMobile } from '../modal';
import { breadcrumbs, folderName, isWithin, loadLastFolder, loadRecentProjects, mergeRecentProjects, parentPath, rememberLastFolder } from '../recent-projects';
import { filesystemRoot, pathSeparator, samePath } from '../path-utils';
import { EmptyState } from './EmptyState';
import './project-picker.css';

/** A create attempt that must wait for an explicit trust decision. */
type TrustRequest = { path: string; retry: 'project' } | { path: string; retry: 'folder'; name: string };

/** Copy for the trust step; creating a folder makes a narrower promise. */
export function trustPromptCopy(retry: 'project' | 'folder'): string {
  return retry === 'folder'
    ? '信任后，可以在这个目录下新建文件夹。'
    : '接入后，Better Herdr 可以在这里创建 Workspace，并读取这个项目内的文件。';
}

/** The most specific location that can anchor the breadcrumb, trusted or not. */
export function breadcrumbAnchor(roots: DirectoryListing['roots'], currentPath: string): DirectoryListing['roots'][number] | undefined {
  return roots.filter(root => isWithin(root.path, currentPath)).sort((a, b) => b.path.length - a.path.length)[0];
}

/** Breadcrumb segments from the nearest location, or from the filesystem root. */
export function breadcrumbTrail(roots: DirectoryListing['roots'], currentPath: string): { name: string; path: string }[] {
  if (!currentPath) return [];
  const anchor = breadcrumbAnchor(roots, currentPath);
  const root = anchor?.path ?? filesystemRoot(currentPath);
  return [{ name: anchor?.name ?? root, path: root }, ...breadcrumbs(root, currentPath)];
}

/** Creation is allowed only inside a root the user has trusted. */
export function isTrustedLocation(roots: DirectoryListing['roots'], path: string): boolean {
  return roots.some(root => root.trusted && isWithin(root.path, path));
}

function Icon({ name, size = 18 }: { name: 'folder' | 'folder-plus' | 'chevron' | 'back' | 'clock' | 'go' | 'close' | 'lock' | 'check'; size?: number }) {
  const paths: Record<string, ReactNode> = {
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />,
    'folder-plus': <><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" /><path d="M12 11v6M9 14h6" /></>,
    chevron: <path d="m9 6 6 6-6 6" />,
    back: <path d="m15 6-6 6 6 6" />,
    clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
    go: <path d="M4 12h15M13 6l6 6-6 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    lock: <><path d="M7 10V8a5 5 0 0 1 10 0v2" /><rect x="5" y="10" width="14" height="10" rx="2.5" /></>,
    check: <path d="m5 12 4 4L19 6" />,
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
 * Typing a path is a secondary mode for deep or unusual locations.
 */
export function ProjectPicker({ busy, error, projects, activeProjectId, onSubmit, onClearError, onCancel }: ProjectPickerProps) {
  const mobile = useIsMobile();
  // Rotation may cross the phone breakpoint, but it must not reset the folder the dialog opened in.
  const mobileAtMount = useRef(mobile).current;
  const [view, setView] = useState<'locations' | 'folder'>(() => (mobile ? 'locations' : 'folder'));
  const [pickerMode, setPickerMode] = useState<'browse' | 'input'>('browse');
  const [listing, setListing] = useState<DirectoryListing>();
  const [roots, setRoots] = useState<DirectoryListing['roots']>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [mode, setMode] = useState<'browse' | 'new'>('browse');
  const [newName, setNewName] = useState('');
  const [newError, setNewError] = useState('');
  const [creating, setCreating] = useState(false);
  const [goPath, setGoPath] = useState('');
  const [goError, setGoError] = useState('');
  const [pendingPath, setPendingPath] = useState('');
  const [trustRequest, setTrustRequest] = useState<TrustRequest>();
  const [trusting, setTrusting] = useState(false);
  const [trustError, setTrustError] = useState('');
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
    // Navigating away abandons a pending trust decision: it names one folder only.
    setTrustRequest(undefined);
    setTrustError('');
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
  useEffect(() => { if (pickerMode === 'input') goInputRef.current?.focus(); }, [pickerMode]);
  useEffect(() => {
    if (mobile) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (pickerMode === 'input') { setPickerMode('browse'); setGoError(''); }
      else openInput();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobile, pickerMode]);

  const currentPath = listing?.path ?? '';
  // Any quick location can anchor the breadcrumb; trust is a separate decision.
  const activeRoot = useMemo(() => breadcrumbAnchor(roots, currentPath), [roots, currentPath]);
  const crumbs = useMemo(() => breadcrumbTrail(roots, currentPath), [roots, currentPath]);
  const openProject = useMemo(() => projects.find(project => samePath(project.path, currentPath)), [projects, currentPath]);
  const activePath = useMemo(() => projects.find(project => project.id === activeProjectId)?.path ?? '', [projects, activeProjectId]);
  const recentItems = useMemo(
    () => mergeRecentProjects(projects, recents, { activePath }),
    [projects, recents, activePath],
  );
  const submitting = busy || Boolean(pendingPath);
  const displayName = openProject?.name ?? folderName(currentPath);
  const trustedHere = isTrustedLocation(roots, currentPath);
  const commitLabel = !listing
    ? '正在读取…'
    : submitting
      ? '正在接入…'
      : openProject
        ? `打开「${displayName}」`
        : trustedHere
          ? `接入「${displayName}」`
          : '选择此文件夹';

  function openInput() {
    setMode('browse');
    setPickerMode('input');
    setGoPath('');
    setGoError('');
  }
  function closeInput() {
    setPickerMode('browse');
    setGoError('');
  }
  function openFolder(path: string) {
    setMode('browse');
    if (samePath(listing?.path ?? '', path)) { setView('folder'); return; }
    void browse(path);
  }
  function retry() {
    void browse(attemptRef.current, { reveal: !mobile || Boolean(listing) });
  }
  function cancelMode(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setMode('browse');
    setNewError('');
  }
  async function submit(path = currentPath) {
    if (!path || submitting) return;
    clearErrorRef.current?.();
    setActionError('');
    const existing = projects.find(project => samePath(project.path, path));
    if (!existing && !isTrustedLocation(roots, path)) {
      setTrustRequest({ path, retry: 'project' });
      return;
    }
    setPendingPath(path);
    try {
      await onSubmit(path);
    } catch (caught) {
      if (isTrustRequired(caught)) setTrustRequest({ path, retry: 'project' });
      else setActionError(userErrorText(caught));
    } finally {
      setPendingPath('');
    }
  }
  async function createFolder(event: FormEvent) {
    event.preventDefault();
    if (!listing || creating) return;
    const folder = newName.trim();
    if (!folder) { setNewError('请输入文件夹名称'); return; }
    if (!isTrustedLocation(roots, listing.path)) {
      setTrustRequest({ path: listing.path, retry: 'folder', name: folder });
      return;
    }
    setCreating(true);
    setNewError('');
    try {
      const created = await api<{ name: string; path: string }>('/api/directories', { method: 'POST', body: JSON.stringify({ path: listing.path, name: folder }) });
      setNewName('');
      setMode('browse');
      await browse(created.path);
    } catch (caught) {
      if (isTrustRequired(caught)) setTrustRequest({ path: listing.path, retry: 'folder', name: folder });
      else setNewError(userErrorText(caught));
    } finally {
      setCreating(false);
    }
  }
  function cancelTrust() {
    setTrustRequest(undefined);
    setTrustError('');
  }
  /** Trust the named folder, update the local quick locations, then replay the action. */
  async function trustAndRetry() {
    const request = trustRequest;
    if (!request || trusting) return;
    setTrusting(true);
    setTrustError('');
    try {
      try {
        await api<{ trustedRoots: string[] }>('/api/trusted-roots', { method: 'POST', body: JSON.stringify({ path: request.path }) });
      } catch (caught) {
        setTrustError(userErrorText(caught));
        return;
      }
      setRoots(current => {
        if (current.some(root => root.trusted && isWithin(root.path, request.path))) return current;
        const next = current.filter(root => !isWithin(request.path, root.path));
        return [...next, { name: folderName(request.path), path: request.path, trusted: true }];
      });
      if (request.retry === 'project') {
        setPendingPath(request.path);
        try {
          await onSubmit(request.path);
          setTrustRequest(undefined);
          setTrustError('');
        } catch (caught) {
          if (isTrustRequired(caught)) setTrustError('目录已加入信任列表，但服务仍拒绝创建，请稍后重试。');
          else { setActionError(userErrorText(caught)); setTrustRequest(undefined); }
        } finally {
          setPendingPath('');
        }
        return;
      }
      setCreating(true);
      try {
        const created = await api<{ name: string; path: string }>('/api/directories', { method: 'POST', body: JSON.stringify({ path: request.path, name: request.name }) });
        setTrustRequest(undefined);
        setNewName('');
        setMode('browse');
        await browse(created.path);
      } catch (caught) {
        if (isTrustRequired(caught)) setTrustError('目录已加入信任列表，但服务仍拒绝创建，请稍后重试。');
        else { setTrustRequest(undefined); setMode('new'); setNewError(userErrorText(caught)); }
      } finally {
        setCreating(false);
      }
    } finally {
      setTrusting(false);
    }
  }
  async function go(event: FormEvent) {
    event.preventDefault();
    const target = goPath.trim();
    if (!target) { setGoError('请输入文件夹路径'); return; }
    setGoError('');
    const failure = await browse(target, { quiet: true });
    if (failure) setGoError(failure);
    else { setGoPath(''); setPickerMode('browse'); }
  }
  function cancelInput(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    closeInput();
  }
  async function pastePath() {
    try {
      const text = await navigator.clipboard?.readText();
      if (text?.trim()) { setGoPath(text.trim()); setGoError(''); return; }
    } catch { /* Clipboard permission is optional. */ }
    goInputRef.current?.focus();
    setGoError('浏览器没有允许读取剪贴板，请长按输入框粘贴。');
  }

  const recentRow = (item: (typeof recentItems)[number]) => <button type="button" key={item.path} className="picker-row picker-recent-row" onClick={() => void submit(item.path)} disabled={submitting} title={item.path}>
    <span className="picker-row-icon is-recent"><Icon name={item.open ? 'folder' : 'clock'} size={17} /></span>
    <span className="picker-row-text"><strong>{item.name}</strong><small>{parentPath(item.path)}</small></span>
    <span className={`picker-row-action${samePath(pendingPath, item.path) ? ' is-busy' : ''}`}>{samePath(pendingPath, item.path) ? '接入中…' : item.active ? '当前' : item.open ? '打开' : '接入'}</span>
  </button>;
  const locationRow = (root: DirectoryListing['roots'][number]) => <button type="button" key={root.path} className="picker-row" onClick={() => openFolder(root.path)} disabled={loading} title={root.path}>
    <span className="picker-row-icon"><Icon name="folder" size={17} /></span>
    <span className="picker-row-text"><strong>{root.name}</strong><small>{root.path}</small></span>
    <span className="picker-chevron"><Icon name="chevron" size={13} /></span>
  </button>;
  const newBar = <form className="picker-inline-bar" onSubmit={createFolder} onKeyDown={cancelMode}>
    <span className="picker-inline-icon"><Icon name="folder-plus" size={17} /></span>
    <input ref={newInputRef} value={newName} onChange={event => { setNewName(event.target.value); setNewError(''); }} placeholder="文件夹名称" aria-label="新文件夹名称" maxLength={80} autoComplete="off" spellCheck={false} disabled={creating} />
    <button type="submit" className="picker-inline-button" disabled={creating || !newName.trim()}>{creating ? '创建中…' : '创建'}</button>
    <button type="button" className="picker-inline-cancel" aria-label="取消新建文件夹" onClick={() => { setMode('browse'); setNewError(''); }}><Icon name="close" size={14} /></button>
    {newError && <p className="picker-inline-error" role="alert">{newError}</p>}
  </form>;
  const errorBanner = (message: string, extra?: ReactNode) => <div className="picker-banner is-error" role="alert"><span>{message}</span>{extra}</div>;

  if (trustRequest) {
    const folder = trustRequest.retry === 'folder';
    return <div className={`project-picker is-trust-step${mobile ? ' is-mobile' : ' is-desktop'}`}>
      <div className="picker-trust-step">
        <button type="button" className="picker-trust-back" onClick={cancelTrust}>
          <Icon name="back" size={16} />
          返回选择文件夹
        </button>
        <div className="picker-trust-panel">
          <span className="picker-trust-mark"><Icon name="lock" size={23} /></span>
          <h3>信任这个目录？</h3>
          <p className="picker-trust-lede">{trustPromptCopy(trustRequest.retry)}</p>
          <div className="picker-trust-path">
            <Icon name="folder" size={16} />
            <code title={trustRequest.path}>{trustRequest.path}</code>
            <span>尚未信任</span>
          </div>
          <div className="picker-trust-permissions">
            <div><Icon name="check" size={14} /><span>{folder ? '在这个目录下新建文件夹' : '创建 Workspace 和文件夹'}</span></div>
            {!folder && <div><Icon name="check" size={14} /><span>读取这个项目内的文件</span></div>}
          </div>
          <p className="picker-trust-note">只影响这个目录及其子目录。已有 Herdr 项目读取不受影响。</p>
          {trustError && <p className="picker-trust-error" role="alert">{trustError}</p>}
          <div className="picker-trust-actions">
            <button type="button" className="primary-button" onClick={() => void trustAndRetry()} disabled={trusting}>{trusting ? '正在信任…' : folder ? '信任并创建文件夹' : '信任并接入'}</button>
          </div>
        </div>
      </div>
    </div>;
  }

  return <div className={`project-picker${mobile ? ' is-mobile' : ' is-desktop'}${pickerMode === 'input' ? ' is-input-mode' : ''}`}>
    {!mobile && pickerMode === 'browse' && <aside className="picker-sidebar" aria-label="位置与最近项目">
      <section className="picker-side-section">
        <h3>位置</h3>
        {roots.map(root => <button type="button" key={root.path} className={`picker-side-item${samePath(activeRoot?.path ?? '', root.path) ? ' is-current' : ''}`} onClick={() => openFolder(root.path)} disabled={loading} title={root.path}>
          <span className="picker-side-icon"><Icon name="folder" size={15} /></span>
          <span className="picker-side-text"><strong>{root.name}</strong><small>{root.path}</small></span>
        </button>)}
        {!roots.length && (loading
          ? <EmptyState loading icon="folder" role="status" variant="inline" title="正在读取位置…" />
          : <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="可以直接输入路径。" />)}
      </section>
      {recentItems.length > 0 && <section className="picker-side-section">
        <h3>最近使用</h3>
        {recentItems.map(item => <button type="button" key={item.path} className="picker-side-item" onClick={() => void submit(item.path)} disabled={submitting} title={item.path}>
          <span className="picker-side-icon">{item.open ? <Icon name="folder" size={15} /> : <Icon name="clock" size={15} />}</span>
          <span className="picker-side-text"><strong>{item.name}</strong><small>{parentPath(item.path)}</small></span>
          <span className="picker-current">{samePath(pendingPath, item.path) ? '接入中…' : item.active ? '当前' : item.open ? '已打开' : ''}</span>
        </button>)}
      </section>}
    </aside>}

    <section className="picker-main" aria-label="文件夹">
      <div className="picker-mode">
        <div className="picker-segmented" role="tablist" aria-label="选择方式">
          <button type="button" role="tab" aria-selected={pickerMode === 'browse'} className={`picker-segment${pickerMode === 'browse' ? ' is-active' : ''}`} onClick={() => { setPickerMode('browse'); setGoError(''); }}>浏览</button>
          <button type="button" role="tab" aria-selected={pickerMode === 'input'} className={`picker-segment${pickerMode === 'input' ? ' is-active' : ''}`} onClick={openInput}>输入路径</button>
        </div>
        <span className="picker-mode-hint">点文件夹浏览，或直接输入路径</span>
      </div>

      {pickerMode === 'input' ? <div className="picker-input-view">
        <div className="picker-input-card">
          <h3>输入文件夹路径</h3>
          <p>支持 ~、绝对路径，也可以直接从剪贴板粘贴。</p>
          <form onSubmit={go} onKeyDown={cancelInput}>
            <div className="picker-path-input">
              <Icon name="folder" size={16} />
              <input ref={goInputRef} value={goPath} onChange={event => { setGoPath(event.target.value); setGoError(''); }} placeholder="~/Developer/project 或 C:\Users\me\project" aria-label="文件夹路径" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              <button type="button" className="picker-paste" onClick={() => void pastePath()}>粘贴</button>
            </div>
            <div className="picker-input-actions">
              <button type="submit" className="primary-button" disabled={!goPath.trim()}>前往</button>
            </div>
          </form>
          {goError && <p className="picker-input-error" role="alert">{goError}</p>}
          <p className="picker-input-hint">不知道该填什么？<button type="button" onClick={closeInput}>切回浏览</button>，按文件夹点选。</p>
        </div>
      </div> : mobile && view === 'locations' ? <div className="picker-locations">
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
              : <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="可以直接输入路径。" />)}
          </div>
        </section>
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
        {mode === 'new' && newBar}
        {(loadError || error || actionError) && errorBanner(loadError || error || actionError, loadError ? <button type="button" onClick={retry}>重试</button> : undefined)}
        <div className={`picker-list${loading ? ' is-loading' : ''}`} aria-busy={loading} aria-label="子文件夹">
          {listing?.entries.map(entry => <button type="button" key={entry.path} className="picker-folder-row" onClick={() => openFolder(entry.path)} disabled={loading}>
            <span className="picker-row-icon"><Icon name="folder" size={17} /></span>
            <span className="picker-folder-name">{entry.name}</span>
            <span className="picker-chevron"><Icon name="chevron" size={13} /></span>
          </button>)}
          {listing && !listing.entries.length && !loading && <EmptyState icon="folder" title="没有子文件夹" detail="可以直接选择当前文件夹。" />}
          {!listing && loading && <EmptyState loading icon="folder" role="status" title="正在读取文件夹…" />}
        </div>
        {mobile && listing && <p className="picker-pathline" title={listing.path}>{listing.path}</p>}
        <footer className="picker-footer">
          {!mobile && <div className="picker-pathbar" aria-label="当前路径">
            {crumbs.map((crumb, index) => <Fragment key={crumb.path}>
              {index > 0 && <span className="picker-path-sep">{pathSeparator(currentPath)}</span>}
              <button type="button" onClick={() => openFolder(crumb.path)} disabled={loading || samePath(crumb.path, listing?.path ?? '')} title={crumb.path}>{crumb.name}</button>
            </Fragment>)}
          </div>}
          <div className="picker-footer-row">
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
