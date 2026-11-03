import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { DirectoryListing, LocationGroup, LocationsResponse, PickerLocation, Project } from '../../shared/types';
import { api, isTrustRequired } from '../api';
import { userErrorText } from '../error-copy';
import { useIsMobile } from '../modal';
import { breadcrumbs, folderName, isWithin, loadLastFolder, loadRecentProjects, mergeRecentProjects, parentPath, rememberLastFolder } from '../recent-projects';
import { filesystemRoot, pathSeparator, samePath } from '../path-utils';
import { EmptyState } from './EmptyState';
import { Button, Field, Icon, ListRow } from '../ui';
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
export function breadcrumbAnchor(locations: PickerLocation[], currentPath: string): PickerLocation | undefined {
  return locations.filter(location => isWithin(location.path, currentPath)).sort((a, b) => b.path.length - a.path.length)[0];
}

/** Breadcrumb segments from the nearest location, or from the filesystem root. */
export function breadcrumbTrail(locations: PickerLocation[], currentPath: string): { name: string; path: string }[] {
  if (!currentPath) return [];
  const anchor = breadcrumbAnchor(locations, currentPath);
  const root = anchor?.path ?? filesystemRoot(currentPath);
  return [{ name: anchor?.name ?? root, path: root }, ...breadcrumbs(root, currentPath)];
}

/** Creation is allowed only inside a root the user has trusted. */
export function isTrustedLocation(locations: PickerLocation[], path: string): boolean {
  return locations.some(location => location.trusted && isWithin(location.path, path));
}

/** Main-button copy: open beats attach, attach beats choosing an untrusted folder. */
export function pickerCommitLabel({ listing, submitting, open, trusted, name }: {
  listing: boolean;
  submitting: boolean;
  open: boolean;
  trusted: boolean;
  name: string;
}): string {
  if (!listing) return '正在读取…';
  if (submitting) return '正在接入…';
  if (open) return `打开「${name}」`;
  if (trusted) return `接入「${name}」`;
  return '选择此文件夹';
}

export type PickerBackAction = 'up' | 'locations' | 'none';
/** The phone back button's visible label when it returns to the locations page. */
export const BACK_TO_LOCATIONS_LABEL = '位置';

/** At a drive/volume root the phone returns to locations; the desktop sidebar changes drives instead. */
export function pickerBackAction(parent: string | null, mobile: boolean): PickerBackAction {
  if (parent) return 'up';
  return mobile ? 'locations' : 'none';
}

export function pickerBackLabel(action: PickerBackAction): string {
  return action === 'up' ? '返回上一级' : action === 'locations' ? '返回位置' : '已在最上层';
}

export type PickerBrowseErrorAction = 'retry' | 'locations';
export interface PickerBrowseErrorActionSpec { key: PickerBrowseErrorAction; label: string }

/** A phone browse failure also offers the way back to the locations page; desktop changes drives in the sidebar. */
export function pickerBrowseErrorActions(mobile: boolean): PickerBrowseErrorActionSpec[] {
  return mobile
    ? [{ key: 'retry', label: '重试' }, { key: 'locations', label: '返回位置' }]
    : [{ key: 'retry', label: '重试' }];
}

export type PickerSectionKey = 'recent' | LocationGroup;
export interface PickerSection { key: PickerSectionKey; title: string; locations: PickerLocation[] }

const GROUP_TITLES: Record<LocationGroup, string> = { places: '位置', volumes: '驱动器与卷', trusted: '已信任目录' };
const GROUP_ORDER: LocationGroup[] = ['places', 'volumes', 'trusted'];

/**
 * Sidebar and phone sections in reading order. Empty groups are dropped, so the
 * server decides which locations exist and the client only keeps their order.
 * Phones put recents first; the desktop sidebar puts them last.
 */
export function pickerSections(locations: PickerLocation[], { mobile, hasRecents }: { mobile: boolean; hasRecents: boolean }): PickerSection[] {
  const groups = GROUP_ORDER
    .map(group => ({ key: group, title: GROUP_TITLES[group], locations: locations.filter(location => location.group === group) }))
    .filter(section => section.locations.length > 0);
  const recent: PickerSection = { key: 'recent', title: mobile ? '最近使用' : '最近项目', locations: [] };
  return mobile
    ? [...(hasRecents ? [recent] : []), ...groups]
    : [...groups, ...(hasRecents ? [recent] : [])];
}

/**
 * Local stand-in for a location refresh that failed after trust: mark what the
 * new root covers, drop nested trusted entries it replaces, and add the root.
 */
export function withTrustedLocation(locations: PickerLocation[], path: string): PickerLocation[] {
  if (locations.some(location => location.trusted && isWithin(location.path, path))) return locations;
  const mark = (location: PickerLocation): PickerLocation => (isWithin(path, location.path) ? { ...location, trusted: true } : location);
  if (locations.some(location => samePath(location.path, path))) return locations.map(mark);
  const rest = locations.filter(location => !(location.group === 'trusted' && isWithin(path, location.path)));
  return [...rest.map(mark), { name: folderName(path), path, group: 'trusted', kind: 'trusted', trusted: true }];
}

/** Whether the path is a drive/volume root, which widens what a trust grant covers. */
export function isVolumeRoot(locations: PickerLocation[], path: string): boolean {
  return locations.some(location => samePath(location.path, path) && (location.kind === 'drive' || location.kind === 'volume' || location.kind === 'root'));
}

/** The extra warning the trust step shows for an entire drive or volume. */
export function trustScopeNote(locations: PickerLocation[], path: string): string {
  return isVolumeRoot(locations, path) ? '这是整个驱动器，信任后其中任何目录都可以创建 Workspace。' : '';
}

/** Drives and volumes read as hardware; everything else stays a folder. */
function locationIconName(location: PickerLocation): 'disk' | 'folder' {
  return location.group === 'volumes' ? 'disk' : 'folder';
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
  const [locations, setLocations] = useState<PickerLocation[]>([]);
  const [locationsLoading, setLocationsLoading] = useState(true);
  const [locationsError, setLocationsError] = useState('');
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

  /** Load the grouped entry points; browsing and typed paths keep working without them. */
  const loadLocations = useCallback(async (): Promise<boolean> => {
    setLocationsLoading(true);
    setLocationsError('');
    try {
      const result = await api<LocationsResponse>('/api/locations');
      setLocations(result.locations);
      return true;
    } catch (caught) {
      setLocationsError(userErrorText(caught));
      return false;
    } finally {
      setLocationsLoading(false);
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

  // Locations load alongside the starting folder, not after it.
  useEffect(() => { void loadLocations(); }, [loadLocations]);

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
  const activeLocation = useMemo(() => breadcrumbAnchor(locations, currentPath), [locations, currentPath]);
  const crumbs = useMemo(() => breadcrumbTrail(locations, currentPath), [locations, currentPath]);
  const openProject = useMemo(() => projects.find(project => samePath(project.path, currentPath)), [projects, currentPath]);
  const activePath = useMemo(() => projects.find(project => project.id === activeProjectId)?.path ?? '', [projects, activeProjectId]);
  const recentItems = useMemo(
    () => mergeRecentProjects(projects, recents, { activePath }),
    [projects, recents, activePath],
  );
  const sections = useMemo(
    () => pickerSections(locations, { mobile, hasRecents: recentItems.length > 0 }),
    [locations, mobile, recentItems.length],
  );
  const submitting = busy || Boolean(pendingPath);
  const displayName = openProject?.name ?? (activeLocation && samePath(activeLocation.path, currentPath) ? activeLocation.name : folderName(currentPath));
  const trustedHere = isTrustedLocation(locations, currentPath);
  // While the list is unknown (loading or failed) the server still refuses untrusted creation with 409.
  const trustKnown = !locationsLoading && !locationsError;
  const commitLabel = pickerCommitLabel({ listing: Boolean(listing), submitting, open: Boolean(openProject), trusted: trustedHere, name: displayName });
  const backAction = pickerBackAction(listing?.parent ?? null, mobile);
  const browseErrorActions = pickerBrowseErrorActions(mobile);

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
    if (!existing && trustKnown && !isTrustedLocation(locations, path)) {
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
    if (trustKnown && !isTrustedLocation(locations, listing.path)) {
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
  /** Trust the named folder, refresh the entry points, then replay the action. */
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
      // A stale list must not block the action the user just approved.
      const refreshed = await loadLocations();
      if (!refreshed) {
        setLocations(current => withTrustedLocation(current, request.path));
        setLocationsError('已加入信任，但位置列表暂时无法刷新。');
      }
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

  const recentRow = (item: (typeof recentItems)[number]) => <ListRow
    key={item.path}
    className="picker-row picker-recent-row"
    leading={<span className="picker-row-icon is-recent"><Icon name={item.open ? 'folder' : 'clock'} size={17} strokeWidth={1.6} /></span>}
    title={<span title={item.path}>{item.name}</span>}
    detail={parentPath(item.path)}
    trailing={<span className={`picker-row-action${samePath(pendingPath, item.path) ? ' is-busy' : ''}`}>{samePath(pendingPath, item.path) ? '接入中…' : item.active ? '当前' : item.open ? '打开' : '接入'}</span>}
    onClick={() => void submit(item.path)}
    disabled={submitting}
  />;
  const locationRow = (location: PickerLocation) => <ListRow
    key={location.path}
    className="picker-row"
    leading={<span className="picker-row-icon"><Icon name={locationIconName(location)} size={17} strokeWidth={1.6} /></span>}
    title={<span title={location.path}>{location.name}</span>}
    detail={location.path}
    trailing={<span className="picker-chevron"><Icon name="chevron" size={13} strokeWidth={1.6} /></span>}
    onClick={() => openFolder(location.path)}
    disabled={loading}
  />;
  const sidebarLocationRow = (location: PickerLocation) => <ListRow
    key={location.path}
    size="sm"
    className={`picker-side-item${samePath(activeLocation?.path ?? '', location.path) ? ' is-current' : ''}`}
    leading={<span className="picker-side-icon"><Icon name={locationIconName(location)} size={15} strokeWidth={1.6} /></span>}
    title={<span title={location.path}>{location.name}</span>}
    detail={location.group === 'volumes' ? location.path : undefined}
    onClick={() => openFolder(location.path)}
    disabled={loading}
  />;
  const recentSideRow = (item: (typeof recentItems)[number]) => <ListRow
    key={item.path}
    size="sm"
    className="picker-side-item"
    leading={<span className="picker-side-icon">{item.open ? <Icon name="folder" size={15} strokeWidth={1.6} /> : <Icon name="clock" size={15} strokeWidth={1.6} />}</span>}
    title={<span title={item.path}>{item.name}</span>}
    detail={parentPath(item.path)}
    trailing={<span className="picker-current">{samePath(pendingPath, item.path) ? '接入中…' : item.active ? '当前' : item.open ? '已打开' : ''}</span>}
    onClick={() => void submit(item.path)}
    disabled={submitting}
  />;
  const newBar = <form className="picker-inline-bar" onSubmit={createFolder} onKeyDown={cancelMode}>
    <span className="picker-inline-icon"><Icon name="folder-plus" size={17} strokeWidth={1.6} /></span>
    <Field className="picker-inline-field">
      <input ref={newInputRef} value={newName} onChange={event => { setNewName(event.target.value); setNewError(''); }} placeholder="文件夹名称" aria-label="新文件夹名称" maxLength={80} autoComplete="off" spellCheck={false} disabled={creating} />
    </Field>
    <Button type="submit" size="sm" className="picker-inline-button" disabled={creating || !newName.trim()}>{creating ? '创建中…' : '创建'}</Button>
    <Button variant="ghost" className="picker-inline-cancel" aria-label="取消新建文件夹" onClick={() => { setMode('browse'); setNewError(''); }}><Icon name="close" size={14} strokeWidth={1.6} /></Button>
    {newError && <p className="picker-inline-error" role="alert">{newError}</p>}
  </form>;
  const errorBanner = (message: string, extra?: ReactNode) => <div className="picker-banner is-error" role="alert"><span>{message}</span>{extra}</div>;
  const locationsEmpty = !locationsLoading && !locationsError && !locations.length;

  if (trustRequest) {
    const folder = trustRequest.retry === 'folder';
    const scopeNote = trustScopeNote(locations, trustRequest.path);
    return <div className={`project-picker is-trust-step${mobile ? ' is-mobile' : ' is-desktop'}`}>
      <div className="picker-trust-step">
        <Button variant="plain" className="picker-trust-back" leading={<Icon name="back" size={16} strokeWidth={1.6} />} onClick={cancelTrust}>
          返回选择文件夹
        </Button>
        <div className="picker-trust-panel">
          <span className="picker-trust-mark"><Icon name="lock" size={23} strokeWidth={1.6} /></span>
          <h3>信任这个目录？</h3>
          <p className="picker-trust-lede">{trustPromptCopy(trustRequest.retry)}</p>
          <div className="picker-trust-path">
            <Icon name="folder" size={16} strokeWidth={1.6} />
            <code title={trustRequest.path}>{trustRequest.path}</code>
            <span>尚未信任</span>
          </div>
          {scopeNote && <p className="picker-trust-scope" role="note">{scopeNote}</p>}
          <div className="picker-trust-permissions">
            <div><Icon name="check" size={14} strokeWidth={1.6} /><span>{folder ? '在这个目录下新建文件夹' : '创建 Workspace 和文件夹'}</span></div>
            {!folder && <div><Icon name="check" size={14} strokeWidth={1.6} /><span>读取这个项目内的文件</span></div>}
          </div>
          <p className="picker-trust-note">只影响这个目录及其子目录。已有 Herdr 项目读取不受影响。</p>
          {trustError && <p className="picker-trust-error" role="alert">{trustError}</p>}
          <div className="picker-trust-actions">
            <Button className="primary-button" onClick={() => void trustAndRetry()} disabled={trusting}>{trusting ? '正在信任…' : folder ? '信任并创建文件夹' : '信任并接入'}</Button>
          </div>
        </div>
      </div>
    </div>;
  }

  const locationGroups = sections.filter(section => section.key !== 'recent');
  const recentSection = sections.find(section => section.key === 'recent');

  return <div className={`project-picker${mobile ? ' is-mobile' : ' is-desktop'}${pickerMode === 'input' ? ' is-input-mode' : ''}`}>
    {!mobile && pickerMode === 'browse' && <aside className="picker-sidebar" aria-label="位置与最近项目">
      {locationGroups.map(section => <section key={section.key} className="picker-side-section" aria-labelledby={`picker-side-${section.key}`}>
        <h3 id={`picker-side-${section.key}`}>{section.title}</h3>
        {section.locations.map(sidebarLocationRow)}
      </section>)}
      {recentSection && <section className="picker-side-section" aria-labelledby="picker-side-recent">
        <h3 id="picker-side-recent">{recentSection.title}</h3>
        {recentItems.map(recentSideRow)}
      </section>}
      {locationsLoading && !locations.length && <EmptyState loading icon="folder" role="status" variant="inline" title="正在读取位置…" />}
      {locationsEmpty && <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="可以直接输入路径。" />}
      {locationsError && <div className="picker-side-error" role="alert"><span>{locationsError}</span><button type="button" onClick={() => void loadLocations()}>重试</button></div>}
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
              <Icon name="folder" size={16} strokeWidth={1.6} />
              <Field className="picker-path-field">
                <input ref={goInputRef} value={goPath} onChange={event => { setGoPath(event.target.value); setGoError(''); }} placeholder="~/Developer/project 或 C:\Users\me\project" aria-label="文件夹路径" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              </Field>
              <Button variant="plain" className="picker-paste" onClick={() => void pastePath()}>粘贴</Button>
            </div>
            <div className="picker-input-actions">
              <Button type="submit" className="primary-button" disabled={!goPath.trim()}>前往</Button>
            </div>
          </form>
          {goError && <p className="picker-input-error" role="alert">{goError}</p>}
          <p className="picker-input-hint">不知道该填什么？<button type="button" onClick={closeInput}>切回浏览</button>，按文件夹点选。</p>
        </div>
      </div> : mobile && view === 'locations' ? <div className="picker-locations">
        {sections.map(section => <section key={section.key} className="picker-group" aria-labelledby={`picker-group-${section.key}`}>
          <h3 id={`picker-group-${section.key}`}>{section.title}</h3>
          <div className="picker-card">
            {section.key === 'recent' ? recentItems.map(recentRow) : section.locations.map(locationRow)}
          </div>
        </section>)}
        {locationsLoading && !locations.length && <EmptyState loading icon="folder" role="status" variant="inline" title="正在读取位置…" />}
        {locationsEmpty && <EmptyState icon="folder" variant="inline" title="没有可浏览的位置" detail="可以直接输入路径。" />}
        {locationsError && errorBanner(locationsError, <button type="button" onClick={() => void loadLocations()}>重试</button>)}
        {loadError && errorBanner(loadError, <button type="button" onClick={retry}>重试</button>)}
        {(error || actionError) && errorBanner(error || actionError)}
      </div> : <div className="picker-folder-view">
        <header className="picker-nav">
          <Button variant="ghost" className={`picker-back${backAction === 'locations' ? ' is-locations' : ''}`} aria-label={pickerBackLabel(backAction)} leading={<Icon name="back" size={18} strokeWidth={1.6} />} onClick={() => { if (listing?.parent) void browse(listing.parent); else if (mobile) setView('locations'); }} disabled={backAction === 'none'}>{backAction === 'locations' ? BACK_TO_LOCATIONS_LABEL : ''}</Button>
          <div className="picker-heading"><strong>{listing ? displayName : '正在读取…'}</strong><span>{listing ? `${listing.entries.length} 个文件夹` : ''}</span></div>
          {mobile
            ? <Button variant="ghost" className="picker-icon-button" aria-label="新建文件夹" onClick={() => { setMode('new'); setNewName(''); setNewError(''); }} disabled={!listing || loading}><Icon name="folder-plus" size={20} strokeWidth={1.6} /></Button>
            : <Button variant="ghost" className="picker-quiet-button picker-nav-new" onClick={() => { setMode('new'); setNewName(''); setNewError(''); }} disabled={!listing || loading}>新建文件夹</Button>}
        </header>
        {mode === 'new' && newBar}
        {(loadError || error || actionError) && errorBanner(loadError || error || actionError, loadError
          ? <span className="picker-banner-actions">{browseErrorActions.map(action => <button key={action.key} type="button" onClick={action.key === 'locations' ? () => setView('locations') : retry}>{action.label}</button>)}</span>
          : undefined)}
        <div className={`picker-list${loading ? ' is-loading' : ''}`} aria-busy={loading} aria-label="子文件夹">
          {listing?.entries.map(entry => <ListRow
            key={entry.path}
            className="picker-folder-row"
            leading={<span className="picker-row-icon"><Icon name="folder" size={17} strokeWidth={1.6} /></span>}
            title={<span title={entry.path}>{entry.name}</span>}
            trailing={<span className="picker-chevron"><Icon name="chevron" size={13} strokeWidth={1.6} /></span>}
            onClick={() => openFolder(entry.path)}
            disabled={loading}
          />)}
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
              {!mobile && <Button variant="secondary" className="secondary-button" onClick={onCancel}>取消</Button>}
              <Button className="primary-button picker-commit" onClick={() => void submit()} disabled={!listing || loading || submitting}>{commitLabel}</Button>
            </div>
          </div>
        </footer>
      </div>}
    </section>
  </div>;
}
