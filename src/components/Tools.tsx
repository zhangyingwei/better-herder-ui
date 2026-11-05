import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Agent, BackgroundTaskInfo, FileEntry, Message, Panel, PanelUi, Project, Run, ToolTab } from '../../shared/types';
import { FILE_SEARCH_RESULT_LIMIT } from '../../shared/file-search';
import { api } from '../api';
import { orderBackgroundTasks } from '../background-tasks';
import { downloadProjectPath } from '../download';
import { fileInsideDirectory } from '../file-tree';
import {
  FILE_TREE_DEFAULT_WIDTH, FILE_TREE_KEYBOARD_STEP, FILE_TREE_MAX_WIDTH, FILE_TREE_MIN_WIDTH,
  FILE_TREE_VIEWER_MIN_WIDTH, clampFileTreeWidth, fileTreeRange,
} from '../file-tree-width';
import { userErrorText } from '../error-copy';
import { STATUS_TEXT } from '../status-copy';
import { Button, Field, IconButton, ListRow } from '../ui';
import { BackgroundTasksPane } from './BackgroundTasks';
import { EmptyState } from './EmptyState';
import { FileViewer } from './FileViewer';
import { LiveBrowser } from './LiveBrowser';
import { SubagentDetail } from './SubagentView';
import { ToolIcon as Icon } from './ToolIcon';
import './tools.css';
import './download.css';

export interface ToolsProps {
  project: Project;
  panel: Panel;
  agent?: Agent;
  agents: Agent[];
  messages: Message[];
  runs: Run[];
  backgroundTasks: BackgroundTaskInfo[];
  /** Set when an inline shell icon asked this rail to reveal one task. */
  focusTask?: { agentId: string; taskId: string; at: number } | null;
  onFocusHandled?: () => void;
  /** Bumped when the conversation preview asked the file tree to reveal its selection. */
  revealAt?: number;
  /** A missing file asked the file panel to search for this name. */
  fileSearch?: { projectId: string; query: string; at: number };
  onFileSearchHandled?: () => void;
  /** Width of the file tree column; absent until this view drags it. */
  fileTreeWidth?: number;
  onFileTreeWidth?: (width: number | undefined) => void;
  ui: PanelUi;
  onUi: (patch: Partial<PanelUi>) => void;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  mobile: boolean;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/FILE_TOO_LARGE|too large|exceeds|2\s*MB|超限|过大/i.test(text)) return '文件超过 2 MB，暂不支持预览。';
  if (/BINARY|binary|二进制|unsupported encoding/i.test(text)) return '这是二进制文件，暂不支持文本预览。';
  return userErrorText(error, '请求失败，请重试。');
}

function fileSize(size: number): string {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`;
}

/** A file downloads as-is; a folder downloads as a ZIP built on the server. */
function TreeDownloadButton({ projectId, path, label, onError }: { projectId: string; path: string; label: string; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  return <button type="button" className="tools-tree-action" aria-label={label} title={label} disabled={busy} onClick={async event => {
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    try { await downloadProjectPath(projectId, path); }
    catch (error) { onError(userErrorText(error, '下载失败，请重试。')); }
    finally { setBusy(false); }
  }}>{busy ? <span className="tools-spinner tools-tree-spinner" /> : <Icon name="download" size={13} />}</button>;
}

export function Tools(props: ToolsProps) {
  const { project, panel, agent, agents, messages, ui, onUi, onClose, onOpenFile, mobile, backgroundTasks, focusTask, onFocusHandled, revealAt, fileSearch, onFileSearchHandled, fileTreeWidth, onFileTreeWidth } = props;
  const id = useId();
  const children = agent ? agents.filter(child => child.parentAgentId === agent.id) : [];
  const previousFile = useRef({ panel: panel.id, path: ui.selectedFile });
  useEffect(() => {
    const previous = previousFile.current;
    previousFile.current = { panel: panel.id, path: ui.selectedFile };
    if (previous.panel === panel.id && previous.path !== ui.selectedFile && ui.selectedFile && ui.toolTab !== 'files') onUi({ toolTab: 'files' });
  }, [panel.id, ui.selectedFile, ui.toolTab, onUi]);

  const selectFile = (path: string) => onUi({ selectedFile: path, toolTab: 'files' });
  // Completed tasks stay here after the transcript moved on. Loaded messages cover a task whose
  // start record survives on an older page; the ledger wins for anything it has seen more recently.
  const background = useMemo(() => {
    if (!agent) return [];
    const tasks = new Map<string, BackgroundTaskInfo>();
    for (const message of messages) {
      if (message.agentId !== agent.id) continue;
      for (const block of message.blocks) {
        if (block.type !== 'tool' || !block.background) continue;
        tasks.set(block.background.id, { ...block.background, agentId: agent.id, panelId: agent.panelId, ...(block.id ? { toolId: block.id } : {}), name: block.name, target: block.target });
      }
    }
    for (const task of backgroundTasks) if (task.agentId === agent.id) tasks.set(task.id, task);
    return orderBackgroundTasks([...tasks.values()]);
  }, [agent, messages, backgroundTasks]);
  const runningBackground = background.filter(task => task.status === 'running').length;
  // Phones reach subagents from the header avatar stack, so the rail only needs two tabs there.
  const allTabs: { tab: ToolTab; label: string }[] = [
    { tab: 'files', label: '文件' },
    { tab: 'subagents', label: '子代理' },
    // No tasks, no tab: the rail never carries an empty destination.
    ...(background.length ? [{ tab: 'background' as const, label: '后台' }] : []),
    { tab: 'browser', label: '浏览器' },
  ];
  const ordered = mobile ? allTabs.filter(item => item.tab !== 'subagents') : allTabs;
  // A tab saved on desktop can still be active after rotating to a phone layout.
  const activeTab = ordered.some(item => item.tab === ui.toolTab) ? ui.toolTab : 'browser';
  return <div className="tools" aria-label="工具">
    <header className="tools-header">
      <div className="tools-tabs" role="tablist" aria-label="工具标签">
        {ordered.map(({ tab, label }, index) => <button type="button" role="tab" id={`${id}-${tab}`} aria-controls={`${id}-body`} aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1} className={`tools-tab${activeTab === tab ? ' is-active' : ''}`} key={tab} onClick={() => onUi({ toolTab: tab })} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? ordered.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + ordered.length) % ordered.length;
          onUi({ toolTab: ordered[next].tab });
          document.getElementById(`${id}-${ordered[next].tab}`)?.focus();
        }}>{label}{tab === 'subagents' && (agent?.source !== 'herdr' || children.length > 0) && <span className="tools-count">{children.length}</span>}{tab === 'background' && runningBackground > 0 && <span className="tools-count">{runningBackground}</span>}</button>)}
      </div>
      {/* iPhone navigation bars dismiss a full-screen tool with a trailing Done action, not a corner close glyph. */}
      {mobile
        ? <Button variant="plain" size="md" className="tools-nav-done" aria-label="完成，关闭工具面板" onClick={onClose}>完成</Button>
        : <IconButton icon="close" label="关闭工具栏" size="sm" expandedHitArea={false} className="tools-icon-button tools-close-button" onClick={onClose} />}
    </header>
    <div className="tools-body" id={`${id}-body`} role="tabpanel" aria-labelledby={`${id}-${activeTab}`}>
      {activeTab === 'browser' && <LiveBrowser key={panel.id} project={project} panel={panel} ui={ui} onUi={onUi} mobile={mobile} />}
      {activeTab === 'files' && <Files key={project.id} project={project} selectedFile={ui.selectedFile} revealAt={revealAt} searchRequest={fileSearch?.projectId === project.id ? fileSearch : undefined} onSearchHandled={onFileSearchHandled} onSelectFile={selectFile} onOpenFile={onOpenFile} mobile={mobile} fileTreeWidth={fileTreeWidth} onFileTreeWidth={onFileTreeWidth} />}
      {activeTab === 'subagents' && (agent ? <Subagents key={panel.id} project={project} parent={agent} agents={children} messages={props.messages} runs={props.runs} onOpenFile={onOpenFile} /> : <EmptyState icon="agents" role="status" title="还没有 Agent" detail="启动 Agent 后，子代理的运行进度会显示在这里。" />)}
      {activeTab === 'background' && (agent ? <div className="tools-background">
        <BackgroundTasksPane tasks={background} agentId={agent.id} emptyText="还没有后台任务" focusTask={focusTask?.agentId === agent.id ? focusTask.taskId : null} onFocusHandled={onFocusHandled} />
      </div> : <EmptyState icon="task" role="status" title="还没有 Agent" detail="启动 Agent 后，后台任务会显示在这里。" />)}
    </div>
  </div>;
}

function Directory({ projectId, path, depth, label, selectedFile, revealAt, onOpenFile, onDownloadError, mobile, initialOpen = false }: { projectId: string; path: string; depth: number; label?: string; selectedFile: string; revealAt?: number; onOpenFile: (path: string) => void; onDownloadError: (message: string) => void; mobile: boolean; initialOpen?: boolean }) {
  // Revealing a file from the preview opens every directory above it.
  const inBranch = Boolean(revealAt) && fileInsideDirectory(path, selectedFile);
  const [open, setOpen] = useState(initialOpen || inBranch);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inBranch) setOpen(true);
  }, [inBranch, revealAt]);
  // Loading runs one directory at a time, so only the file's own folder scrolls its row.
  useEffect(() => {
    if (!entries?.some(entry => entry.path === selectedFile)) return;
    const row = group.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row) return;
    const frame = requestAnimationFrame(() => row.scrollIntoView({ block: 'center' }));
    return () => cancelAnimationFrame(frame);
  }, [entries, selectedFile, revealAt]);
  useEffect(() => {
    if (!open || entries) return;
    const controller = new AbortController();
    setError('');
    api<FileEntry[]>(`/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(path)}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEntries([...result].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))); })
      .catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [projectId, path, open, entries, revision]);
  // Tree states stay under their folder so a nested empty directory reads in place.
  const indent = !mobile && depth ? { paddingLeft: 12 + depth * 13 } : undefined;
  // The guide sits under the folder's chevron, one step per directory level.
  const folderLeft = (mobile ? 12 : 8) + depth * (mobile ? 16 : 13);
  const guideLeft = folderLeft + (mobile ? 6 : 5);
  return <div className="tools-directory">
    {label && <div className="tools-tree-item">
      <ListRow size="sm" className="tools-tree-row tools-folder" style={{ paddingLeft: folderLeft }} aria-expanded={open} onClick={() => setOpen(value => !value)} title={<span title={path}>{label}</span>} leading={<><span className={`tools-chevron${open ? ' is-open' : ''}`}><Icon name="chevron" size={11} /></span><Icon name="folder" size={14} /></>} />
      <TreeDownloadButton projectId={projectId} path={path} label={`打包下载 ${label}`} onError={onDownloadError} />
    </div>}
    {label && open && <span className="tools-tree-guide" aria-hidden="true" style={{ left: guideLeft }} />}
    {open && <div role="group" aria-label={label || '项目文件'} ref={group}>
      {error ? <EmptyState style={indent} tone="error" icon="alert" role="alert" variant={mobile ? 'panel' : 'inline'} title="读取目录失败" detail={error} action={<button type="button" className="empty-state-action" onClick={() => setRevision(value => value + 1)}>重试</button>} />
        : !entries ? <EmptyState style={indent} loading icon="folder" role="status" variant={mobile ? 'panel' : 'inline'} title="正在读取目录…" />
        : entries.length === 0 ? <EmptyState style={indent} icon="folder" role="status" variant={mobile ? 'panel' : 'inline'} title="这个目录是空的" detail={mobile ? '这里还没有文件。' : undefined} /> : entries.map(entry => entry.type === 'directory'
        ? <Directory key={entry.path} projectId={projectId} path={entry.path} depth={label ? depth + 1 : depth} label={entry.name} selectedFile={selectedFile} revealAt={revealAt} onOpenFile={onOpenFile} onDownloadError={onDownloadError} mobile={mobile} />
        : <div key={entry.path} className={`tools-tree-item${selectedFile === entry.path ? ' is-selected' : ''}`}>
          <ListRow size="sm" className="tools-tree-row" style={{ paddingLeft: mobile ? 30 + depth * 16 : (label ? 37 : 24) + depth * 13 }} aria-current={selectedFile === entry.path ? 'true' : undefined} selected={selectedFile === entry.path} onClick={() => onOpenFile(entry.path)} title={<span title={`${entry.path} · ${fileSize(entry.size)}`}>{entry.name}</span>} leading={<Icon name="file" size={14} />} />
          <TreeDownloadButton projectId={projectId} path={entry.path} label={`下载 ${entry.name}`} onError={onDownloadError} />
        </div>)}
    </div>}
  </div>;
}

function Files({ project, selectedFile, revealAt, searchRequest, onSearchHandled, onSelectFile, onOpenFile, mobile, fileTreeWidth, onFileTreeWidth }: { project: Project; selectedFile: string; revealAt?: number; searchRequest?: { query: string; at: number }; onSearchHandled?: () => void; onSelectFile: (path: string) => void; onOpenFile: (path: string) => void; mobile: boolean; fileTreeWidth?: number; onFileTreeWidth?: (width: number | undefined) => void }) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ entries: FileEntry[]; loading: boolean; error: string }>({ entries: [], loading: false, error: '' });
  const [revision, setRevision] = useState(0);
  const [fileRevision, setFileRevision] = useState(0);
  const [downloadError, setDownloadError] = useState('');
  const searching = Boolean(query.trim());
  const treeRef = useRef<HTMLElement>(null);
  const [treeWidth, setTreeWidth] = useState(fileTreeWidth ?? FILE_TREE_DEFAULT_WIDTH);
  // The persisted width is this view's own; the measured default only feeds the handle's value.
  useEffect(() => { setTreeWidth(fileTreeWidth ?? FILE_TREE_DEFAULT_WIDTH); }, [fileTreeWidth]);
  const measureTreeWidth = () => {
    const measured = treeRef.current?.getBoundingClientRect().width;
    if (measured) setTreeWidth(Math.round(measured));
  };
  useEffect(() => { if (!mobile) measureTreeWidth(); }, [mobile, project.id]);
  /** Dragging is desktop-only: phones keep the full-width tree and hand off to the preview. */
  function resizeTree(event: React.PointerEvent<HTMLDivElement>) {
    if (mobile) return;
    const tree = treeRef.current;
    const workspace = tree?.parentElement;
    if (!tree || !workspace) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const target = event.currentTarget;
    const start = event.clientX;
    const startWidth = tree.getBoundingClientRect().width;
    const containerWidth = workspace.getBoundingClientRect().width;
    let moved = false;
    let next = Math.round(startWidth);
    const move = (pointer: PointerEvent) => {
      if (pointer.clientX === start) return;
      moved = true;
      next = clampFileTreeWidth(startWidth + pointer.clientX - start, containerWidth);
      tree.style.width = `${next}px`;
      tree.style.maxWidth = `calc(100% - ${FILE_TREE_VIEWER_MIN_WIDTH}px)`;
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      if (!moved) return;
      setTreeWidth(next);
      onFileTreeWidth?.(next);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }
  function stepTreeWidth(step: number | 'min' | 'max') {
    const tree = treeRef.current;
    const workspace = tree?.parentElement;
    if (!tree || !workspace) return;
    const containerWidth = workspace.getBoundingClientRect().width;
    const range = fileTreeRange(containerWidth);
    const current = tree.getBoundingClientRect().width;
    const next = step === 'min' ? range.min : step === 'max' ? range.max : clampFileTreeWidth(current + step, containerWidth);
    tree.style.width = `${next}px`;
    tree.style.maxWidth = `calc(100% - ${FILE_TREE_VIEWER_MIN_WIDTH}px)`;
    setTreeWidth(next);
    onFileTreeWidth?.(next);
  }
  function resetTreeWidth() {
    const tree = treeRef.current;
    if (!tree) return;
    tree.style.width = '';
    tree.style.maxWidth = '';
    onFileTreeWidth?.(undefined);
    requestAnimationFrame(measureTreeWidth);
  }
  // A failed download is actionable in the file panel, so it sits here instead of the
  // app-wide error banner; clear it once it has been read.
  useEffect(() => {
    if (!downloadError) return;
    const timer = window.setTimeout(() => setDownloadError(''), 8000);
    return () => window.clearTimeout(timer);
  }, [downloadError]);
  // A jump from the file preview starts from the tree, not from stale search results.
  useEffect(() => { if (revealAt) setQuery(''); }, [revealAt]);
  // A missing file's name arrives from the conversation preview; seed the search once.
  useEffect(() => {
    if (!searchRequest) return;
    setQuery(searchRequest.query);
    onSearchHandled?.();
  }, [searchRequest?.at]);
  // On phones the tree is full width; tapping a file hands off to the iOS full-screen preview.
  const chooseFile = (path: string) => { onSelectFile(path); if (mobile) onOpenFile(path); };
  useEffect(() => {
    if (!query.trim()) { setSearch({ entries: [], loading: false, error: '' }); return; }
    const controller = new AbortController();
    setSearch({ entries: [], loading: true, error: '' });
    const timer = window.setTimeout(() => {
      api<FileEntry[]>(`/api/projects/${encodeURIComponent(project.id)}/search?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
        .then(entries => { if (!controller.signal.aborted) setSearch({ entries, loading: false, error: '' }); })
        .catch(error => { if (!controller.signal.aborted) setSearch({ entries: [], loading: false, error: errorText(error) }); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [project.id, query, revision]);
  return <div className="tools-files">
    <div className="tools-file-toolbar">
      <Field className="tools-search" action={query ? <button type="button" className="tools-search-clear" aria-label="清除搜索" onClick={() => setQuery('')}><Icon name="close" size={9} /></button> : undefined}>
        <input type="search" aria-label="搜索项目文件" placeholder="搜索文件…" value={query} onChange={event => setQuery(event.target.value)} />
      </Field>
      <IconButton icon="refresh" label="刷新文件" size="sm" className="tools-icon-button" onClick={() => { setRevision(value => value + 1); setFileRevision(value => value + 1); }} />
    </div>
    {downloadError && <div className="tools-download-error" role="alert">
      <span>{downloadError}</span>
      <button type="button" aria-label="关闭下载错误" onClick={() => setDownloadError('')}><Icon name="close" size={10} /></button>
    </div>}
    <div className="tools-file-workspace">
      <nav ref={treeRef} className="tools-file-tree" style={!mobile && fileTreeWidth !== undefined ? { width: `${fileTreeWidth}px`, maxWidth: `calc(100% - ${FILE_TREE_VIEWER_MIN_WIDTH}px)` } : undefined} aria-label="文件目录">
        <div className="tools-tree-heading" title={searching ? undefined : project.path}>
          <span>{searching ? '搜索结果' : project.name}</span>
          {!searching && <TreeDownloadButton projectId={project.id} path="" label="打包下载项目" onError={setDownloadError} />}
        </div>
        <div className="tools-tree-scroll">
          {searching ? search.loading ? <EmptyState loading icon="search" role="status" variant={mobile ? 'panel' : 'inline'} title="正在搜索文件…" /> : search.error ? <EmptyState tone="error" icon="alert" role="alert" variant={mobile ? 'panel' : 'inline'} title="搜索失败" detail={search.error} action={<button type="button" className="empty-state-action" onClick={() => setRevision(value => value + 1)}>重试</button>} /> : !search.entries.length ? <EmptyState icon="search" role="status" variant={mobile ? 'panel' : 'inline'} title="没有匹配的文件" detail={mobile ? '换个关键词试试。' : undefined} /> : <>{search.entries.length >= FILE_SEARCH_RESULT_LIMIT && <p className="tools-search-hint" role="status">结果较多，仅显示前 {FILE_SEARCH_RESULT_LIMIT} 项，继续输入更精确的关键词。</p>}{search.entries.map(entry => entry.type === 'directory'
            ? <Directory key={entry.path} projectId={project.id} path={entry.path} label={entry.name} depth={0} selectedFile={selectedFile} onOpenFile={chooseFile} onDownloadError={setDownloadError} mobile={mobile} />
            : <div key={entry.path} className={`tools-tree-item${selectedFile === entry.path ? ' is-selected' : ''}`}>
              <ListRow size="sm" className="tools-tree-row tools-search-result" selected={selectedFile === entry.path} onClick={() => chooseFile(entry.path)} title={<><span title={entry.path}>{entry.name}</span><small>{entry.path}</small></>} leading={<Icon name="file" size={14} />} />
              <TreeDownloadButton projectId={project.id} path={entry.path} label={`下载 ${entry.name}`} onError={setDownloadError} />
            </div>)}</>
            : <Directory key={revision} projectId={project.id} path="" depth={0} selectedFile={selectedFile} revealAt={revealAt} onOpenFile={chooseFile} onDownloadError={setDownloadError} mobile={mobile} initialOpen />}
        </div>
      </nav>
      {!mobile && <div
        className="tools-file-resizer"
        role="separator"
        aria-label="调整文件树宽度"
        aria-orientation="vertical"
        aria-valuemin={FILE_TREE_MIN_WIDTH}
        aria-valuemax={FILE_TREE_MAX_WIDTH}
        aria-valuenow={treeWidth}
        tabIndex={0}
        onPointerDown={resizeTree}
        onDoubleClick={resetTreeWidth}
        onFocus={measureTreeWidth}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          if (event.key === 'Home') stepTreeWidth('min');
          else if (event.key === 'End') stepTreeWidth('max');
          else stepTreeWidth(event.key === 'ArrowRight' ? FILE_TREE_KEYBOARD_STEP : -FILE_TREE_KEYBOARD_STEP);
        }}
      />}
      {!mobile && <section className="tools-file-view" aria-label="选中文件预览">
        <FileViewer key={fileRevision} project={project} path={selectedFile} compact onOpenFile={onOpenFile} />
      </section>}
    </div>
  </div>;
}

function Subagents({ project, parent, agents, messages, runs, onOpenFile }: { project: Project; parent: Agent; agents: Agent[]; messages: Message[]; runs: Run[]; onOpenFile: (path: string) => void }) {
  const [selection, setSelection] = useState<{ parentId: string; id?: string }>({ parentId: parent.id, id: agents[0]?.id });
  const selected = (selection.parentId === parent.id && agents.find(agent => agent.id === selection.id)) || agents[0];
  useEffect(() => { setSelection({ parentId: parent.id, id: undefined }); }, [parent.id]);
  if (!selected) return <EmptyState icon="agents" title="还没有子代理" detail="Claude 子代理开始工作后，它们的进度会显示在这里。" />;
  return <div className="tools-subagents">
    <div className="tools-agent-list" aria-label="选择子代理">{agents.map(agent => <button type="button" key={agent.id} className={`tools-agent-chip${selected.id === agent.id ? ' is-active' : ''}`} aria-pressed={selected.id === agent.id} onClick={() => setSelection({ parentId: parent.id, id: agent.id })}><span className={`tools-status-dot is-${agent.status}`} /><span>{agent.name}</span><small>{STATUS_TEXT[agent.status]}</small></button>)}</div>
    <SubagentDetail agent={selected} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} />
    <div className="tools-agent-footer">只读查看子代理进度，在主对话中继续交流。</div>
  </div>;
}
