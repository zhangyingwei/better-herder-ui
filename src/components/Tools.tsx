import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Agent, FileEntry, Message, Panel, PanelUi, Project, Run, ToolTab } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { STATUS_TEXT } from '../status-copy';
import { FileViewer } from './FileViewer';
import { LiveBrowser } from './LiveBrowser';
import { InlineNotice } from './Notices';
import { SubagentDetail } from './SubagentView';
import { ToolIcon as Icon } from './ToolIcon';
import './tools.css';

export interface ToolsProps {
  project: Project;
  panel: Panel;
  agent?: Agent;
  agents: Agent[];
  messages: Message[];
  runs: Run[];
  ui: PanelUi;
  onUi: (patch: Partial<PanelUi>) => void;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  mobile: boolean;
}

function StateNotice({ children, error = false, loading = false, retry }: { children: ReactNode; error?: boolean; loading?: boolean; retry?: () => void }) {
  return <InlineNotice tone={error ? 'error' : 'info'} loading={loading} retry={retry}>{children}</InlineNotice>;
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

export function Tools(props: ToolsProps) {
  const { project, panel, agent, agents, ui, onUi, onClose, onOpenFile, mobile } = props;
  const id = useId();
  const children = agent ? agents.filter(child => child.parentAgentId === agent.id) : [];
  const previousFile = useRef({ panel: panel.id, path: ui.selectedFile });
  useEffect(() => {
    const previous = previousFile.current;
    previousFile.current = { panel: panel.id, path: ui.selectedFile };
    if (previous.panel === panel.id && previous.path !== ui.selectedFile && ui.selectedFile && ui.toolTab !== 'files') onUi({ toolTab: 'files' });
  }, [panel.id, ui.selectedFile, ui.toolTab, onUi]);

  const selectFile = (path: string) => onUi({ selectedFile: path, toolTab: 'files' });
  // Phones reach subagents from the header avatar stack, so the rail only needs two tabs there.
  const allTabs: { tab: ToolTab; label: string }[] = [{ tab: 'files', label: '文件' }, { tab: 'subagents', label: '子代理' }, { tab: 'browser', label: '浏览器' }];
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
        }}>{label}{tab === 'subagents' && (agent?.source !== 'herdr' || children.length > 0) && <span className="tools-count">{children.length}</span>}</button>)}
      </div>
      {/* iPhone navigation bars dismiss a full-screen tool with a trailing Done action, not a corner close glyph. */}
      {mobile
        ? <button type="button" className="tools-nav-done" aria-label="完成，关闭工具面板" onClick={onClose}>完成</button>
        : <button type="button" className="tools-icon-button tools-close-button" onClick={onClose} aria-label="关闭工具栏" title="关闭工具栏"><Icon name="close" /></button>}
    </header>
    <div className="tools-body" id={`${id}-body`} role="tabpanel" aria-labelledby={`${id}-${activeTab}`}>
      {activeTab === 'browser' && <LiveBrowser key={panel.id} project={project} panel={panel} ui={ui} onUi={onUi} mobile={mobile} />}
      {activeTab === 'files' && <Files key={project.id} project={project} selectedFile={ui.selectedFile} onSelectFile={selectFile} onOpenFile={onOpenFile} mobile={mobile} />}
      {activeTab === 'subagents' && (agent ? <Subagents key={panel.id} project={project} parent={agent} agents={children} messages={props.messages} runs={props.runs} onOpenFile={onOpenFile} /> : <StateNotice>此会话尚无 Agent。启动 Agent 后可在这里查看子代理进度。</StateNotice>)}
    </div>
  </div>;
}

function Directory({ projectId, path, depth, label, selectedFile, onOpenFile, mobile, initialOpen = false }: { projectId: string; path: string; depth: number; label?: string; selectedFile: string; onOpenFile: (path: string) => void; mobile: boolean; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open || entries) return;
    const controller = new AbortController();
    setError('');
    api<FileEntry[]>(`/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(path)}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEntries([...result].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))); })
      .catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [projectId, path, open, entries, revision]);
  return <div className="tools-directory">
    {label && <button type="button" className="tools-tree-row tools-folder" style={{ paddingLeft: (mobile ? 12 : 8) + depth * (mobile ? 16 : 13) }} aria-expanded={open} onClick={() => setOpen(value => !value)} title={path}><span className={`tools-chevron${open ? ' is-open' : ''}`}><Icon name="chevron" size={11} /></span><Icon name="folder" size={13} /><span>{label}</span></button>}
    {open && <div role="group" aria-label={label || '项目文件'}>
      {error ? <StateNotice error retry={() => setRevision(value => value + 1)}>{error}</StateNotice> : !entries ? <StateNotice loading>加载目录…</StateNotice> : entries.length === 0 ? <div className="tools-tree-empty" style={{ paddingLeft: (mobile ? 16 : 12) + depth * (mobile ? 16 : 13) }}>空目录</div> : entries.map(entry => entry.type === 'directory'
        ? <Directory key={entry.path} projectId={projectId} path={entry.path} depth={label ? depth + 1 : depth} label={entry.name} selectedFile={selectedFile} onOpenFile={onOpenFile} mobile={mobile} />
        : <button type="button" key={entry.path} className={`tools-tree-row${selectedFile === entry.path ? ' is-selected' : ''}`} style={{ paddingLeft: mobile ? 30 + depth * 16 : (label ? 34 : 21) + depth * 13 }} aria-current={selectedFile === entry.path ? 'true' : undefined} onClick={() => onOpenFile(entry.path)} title={`${entry.path} · ${fileSize(entry.size)}`}><Icon name="file" size={13} /><span>{entry.name}</span></button>)}
    </div>}
  </div>;
}

function Files({ project, selectedFile, onSelectFile, onOpenFile, mobile }: { project: Project; selectedFile: string; onSelectFile: (path: string) => void; onOpenFile: (path: string) => void; mobile: boolean }) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ entries: FileEntry[]; loading: boolean; error: string }>({ entries: [], loading: false, error: '' });
  const [revision, setRevision] = useState(0);
  const [fileRevision, setFileRevision] = useState(0);
  const searching = Boolean(query.trim());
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
      <label className="tools-search"><Icon name="search" size={13} /><input type="search" aria-label="搜索项目文件" placeholder="搜索文件…" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button type="button" className="tools-icon-button" aria-label="刷新文件" title="刷新文件" onClick={() => { setRevision(value => value + 1); setFileRevision(value => value + 1); }}><Icon name="refresh" size={14} /></button>
    </div>
    <div className="tools-file-workspace">
      <nav className="tools-file-tree" aria-label="文件目录">
        <div className="tools-tree-heading" title={project.path}>{searching ? '搜索结果' : project.name}</div>
        <div className="tools-tree-scroll">
          {searching ? search.loading ? <StateNotice loading>搜索中…</StateNotice> : search.error ? <StateNotice error retry={() => setRevision(value => value + 1)}>{search.error}</StateNotice> : !search.entries.length ? <StateNotice>没有匹配的文件</StateNotice> : search.entries.map(entry => entry.type === 'directory'
            ? <Directory key={entry.path} projectId={project.id} path={entry.path} label={entry.name} depth={0} selectedFile={selectedFile} onOpenFile={chooseFile} mobile={mobile} />
            : <button key={entry.path} type="button" className={`tools-tree-row tools-search-result${selectedFile === entry.path ? ' is-selected' : ''}`} title={entry.path} onClick={() => chooseFile(entry.path)}><Icon name="file" size={13} /><span>{entry.name}<small>{entry.path}</small></span></button>)
            : <Directory key={revision} projectId={project.id} path="" depth={0} selectedFile={selectedFile} onOpenFile={chooseFile} mobile={mobile} initialOpen />}
        </div>
      </nav>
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
  if (!selected) return <StateNotice>尚未读取到可显示的子代理内容。Claude 子代理写入原生记录后会显示在这里。</StateNotice>;
  return <div className="tools-subagents">
    <div className="tools-agent-list" aria-label="选择子代理">{agents.map(agent => <button type="button" key={agent.id} className={`tools-agent-chip${selected.id === agent.id ? ' is-active' : ''}`} aria-pressed={selected.id === agent.id} onClick={() => setSelection({ parentId: parent.id, id: agent.id })}><span className={`tools-status-dot is-${agent.status}`} /><span>{agent.name}</span><small>{STATUS_TEXT[agent.status]}</small></button>)}</div>
    <SubagentDetail agent={selected} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} />
    <div className="tools-agent-footer">只读查看子代理进度，在主对话中继续交流。</div>
  </div>;
}
