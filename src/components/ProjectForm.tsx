import { useEffect, useState } from 'react';
import type { DirectoryListing, WorkspaceInfo } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';

export function ProjectForm({ busy, error, onSubmit, onCancel }: { busy: boolean; error: string; onSubmit: (path: string) => void; onCancel: () => void }) {
  const [path, setPath] = useState('');
  const [info, setInfo] = useState<{ path: string; name: string }>();
  const [pathError, setPathError] = useState('');
  const [checking, setChecking] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [listing, setListing] = useState<DirectoryListing>();
  const [directoryPath, setDirectoryPath] = useState('');
  const [directoryError, setDirectoryError] = useState('');
  const [directoryBusy, setDirectoryBusy] = useState(false);
  useEffect(() => { let alive = true; void api<{ workspaces: WorkspaceInfo[] }>('/api/workspaces').then(r => { if (alive) setWorkspaces(r.workspaces); }).catch(() => {}); return () => { alive = false; }; }, []);
  useEffect(() => {
    setInfo(undefined); setPathError('');
    if (!path.trim()) { setChecking(false); return; }
    const controller = new AbortController(); setChecking(true);
    const timer = setTimeout(() => {
      void api<{ path: string; name: string }>(`/api/project-info?path=${encodeURIComponent(path.trim())}`, { signal: controller.signal }).then(setInfo).catch(e => { if (!controller.signal.aborted) setPathError(userErrorText(e)); }).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path]);
  async function browse(next = '') {
    setBrowsing(true); setDirectoryBusy(true); setDirectoryError('');
    try { const result = await api<DirectoryListing>(`/api/directories?path=${encodeURIComponent(next)}`); setListing(result); setDirectoryPath(result.path); }
    catch (e) { setDirectoryError(userErrorText(e)); }
    finally { setDirectoryBusy(false); }
  }
  if (browsing) return <div className="directory-picker view-enter">
    <p className="form-description">选择这台电脑上的实际文件夹。</p>
    <form className="path-entry" onSubmit={e => { e.preventDefault(); void browse(directoryPath); }}><input aria-label="浏览目录路径" value={directoryPath} onChange={e => setDirectoryPath(e.target.value)} placeholder="输入绝对路径" /><button className="secondary-button" disabled={directoryBusy}>前往</button></form>
    {!!listing?.roots.length && <div className="directory-roots">{listing.roots.map(root => <button type="button" key={root.path} disabled={directoryBusy} title={root.path} onClick={() => void browse(root.path)}>{root.name}</button>)}</div>}
    {directoryError && <p className="inline-error" role="alert">{directoryError}</p>}
    <div className={`directory-list ${directoryBusy ? 'is-loading' : ''}`} aria-label="电脑文件夹" aria-busy={directoryBusy}>
      {listing?.parent && <button disabled={directoryBusy} onClick={() => void browse(listing.parent!)}><span>↑</span><span>上一级</span></button>}
      {listing?.entries.map(entry => <button key={entry.path} disabled={directoryBusy} onClick={() => void browse(entry.path)}><span>▱</span><span>{entry.name}</span><span>›</span></button>)}
      {!listing?.entries.length && !directoryBusy && <p>此目录下没有可选择的子文件夹，可以直接使用当前目录。</p>}
      {directoryBusy && !listing && <p role="status">正在读取文件夹…</p>}
    </div>
    {listing && <p className="selected-directory" title={listing.path}>{listing.path}</p>}
    <div className="modal-actions"><button className="secondary-button" onClick={() => setBrowsing(false)}>返回</button><button className="primary-button" disabled={!listing || directoryBusy} onClick={() => { setPath(listing!.path); setBrowsing(false); }}>选择此文件夹</button></div>
  </div>;
  return <form className="project-form view-enter" onSubmit={e => { e.preventDefault(); if (info && !checking) onSubmit(info.path); }}>
    <p className="form-description">接入本地目录，项目名称会自动识别。</p>
    {!!workspaces.length && <><label>已打开的项目</label><div className="workspace-choices">{workspaces.map(w => <button type="button" className={path === w.path ? 'selected' : ''} key={w.id} title={w.path} onClick={() => setPath(w.path)}><strong>{w.name}</strong><span>{w.path}</span></button>)}</div></>}
    <label htmlFor="project-path">本地路径</label><div className="path-entry"><input id="project-path" value={path} onChange={e => setPath(e.target.value)} placeholder="~/Developer/my-project" required autoComplete="off" /><button type="button" className="secondary-button" onClick={() => void browse(path.trim())}>选择文件夹</button></div>
    <p className="field-hint">支持直接输入路径，也可以浏览电脑文件夹。</p>
    <label htmlFor="project-name">项目名称 <span>自动识别</span></label><input id="project-name" value={info?.name ?? ''} placeholder={checking ? '正在识别…' : '选择目录后自动识别'} readOnly />
    {(error || pathError) && <p className="inline-error" role="alert">{error || pathError}</p>}
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={onCancel}>取消</button><button className="primary-button" disabled={busy || checking || !info}>{busy ? '接入中…' : checking ? '正在识别…' : '接入项目'}</button></div>
  </form>;
}
