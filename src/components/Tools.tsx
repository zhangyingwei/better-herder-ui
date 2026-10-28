import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import type { Agent, BrowserPreview, FileEntry, Message, MessageBlock, Panel, PanelUi, Project, Run, ToolTab } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { STATUS_TEXT, statusLabel } from '../status-copy';
import { FileViewer, fileLinkReference, fileMarkdownSchema, resolveFileLink } from './FileViewer';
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

const VIEWPORTS = ['375x812', '768x1024', '1280x800', '1440x900'] as const;
const ZOOMS = [50, 75, 100, 125, 150];
const KIND_LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };

function Icon({ name, size = 15 }: { name: 'close' | 'refresh' | 'search' | 'file' | 'folder' | 'chevron' | 'globe' | 'agents' | 'lock' | 'tool'; size?: number }) {
  const paths: Record<typeof name, ReactNode> = {
    close: <path d="m6 6 12 12M18 6 6 18" />,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6.1A8 8 0 0 1 19.8 11M4.2 13A8 8 0 0 0 17.9 17.9" /></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
    file: <><path d="M14 3H6v18h12V7zM14 3v5h4M9 12h6M9 16h6" /></>,
    folder: <path d="M3 6h7l2 2h9v12H3z" />,
    chevron: <path d="m9 5 7 7-7 7" />,
    globe: <><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></>,
    agents: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 15a5 5 0 0 1 4 5" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    tool: <path d="m14 5 5 5M4 20l7-7a6 6 0 0 0 8-8l-4 4-3-3 4-4a6 6 0 0 0-8 8l-7 7z" />,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function StateNotice({ children, error = false, loading = false, retry }: { children: ReactNode; error?: boolean; loading?: boolean; retry?: () => void }) {
  return <div className={`tools-notice${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>
    {loading && <span className="tools-spinner" aria-hidden="true" />}
    <span>{children}</span>
    {retry && <button type="button" className="tools-text-button" onClick={retry}>重试</button>}
  </div>;
}

function ReadOnly() { return <span className="tools-readonly"><Icon name="lock" size={11} />只读</span>; }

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
  const tabs: { tab: ToolTab; label: string }[] = [{ tab: 'browser', label: '浏览器' }, { tab: 'files', label: '文件' }, { tab: 'subagents', label: '子代理' }];
  return <div className="tools" aria-label="工具">
    <header className="tools-header">
      <div className="tools-tabs" role="tablist" aria-label="工具标签">
        {tabs.map(({ tab, label }, index) => <button type="button" role="tab" id={`${id}-${tab}`} aria-controls={`${id}-body`} aria-selected={ui.toolTab === tab} tabIndex={ui.toolTab === tab ? 0 : -1} className={`tools-tab${ui.toolTab === tab ? ' is-active' : ''}`} key={tab} onClick={() => onUi({ toolTab: tab })} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
          onUi({ toolTab: tabs[next].tab });
          document.getElementById(`${id}-${tabs[next].tab}`)?.focus();
        }}>{label}{tab === 'subagents' && (agent?.source !== 'herdr' || children.length > 0) && <span className="tools-count">{children.length}</span>}</button>)}
      </div>
      <button type="button" className="tools-icon-button tools-close-button" onClick={onClose} aria-label="关闭工具栏" title="关闭工具栏"><Icon name="close" /></button>
    </header>
    <div className="tools-body" id={`${id}-body`} role="tabpanel" aria-labelledby={`${id}-${ui.toolTab}`}>
      {ui.toolTab === 'browser' && <Browser key={panel.id} project={project} panel={panel} ui={ui} onUi={onUi} running={props.runs.some(run => run.panelId === panel.id && run.status === 'running') || agent?.status === 'running'} />}
      {ui.toolTab === 'files' && <Files key={project.id} project={project} selectedFile={ui.selectedFile} onSelectFile={selectFile} onOpenFile={onOpenFile} mobile={mobile} />}
      {ui.toolTab === 'subagents' && (agent ? <Subagents key={panel.id} project={project} parent={agent} agents={children} messages={props.messages} runs={props.runs} onOpenFile={onOpenFile} /> : <StateNotice>此会话尚无 Agent。启动 Agent 后可在这里查看子代理进度。</StateNotice>)}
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

function Browser({ project, panel, ui, onUi, running }: { project: Project; panel: Panel; ui: PanelUi; onUi: ToolsProps['onUi']; running: boolean }) {
  const url = ui.browserUrl || project.browserUrl || '';
  const [address, setAddress] = useState(url);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => { setAddress(url); setError(''); }, [url]);
  const viewport = VIEWPORTS.find(value => value === ui.viewport) || VIEWPORTS[0];
  const [width, height] = viewport.split('x').map(Number);
  const zoom = ZOOMS.includes(ui.zoom) ? ui.zoom : 100;
  function navigate(event?: FormEvent) {
    event?.preventDefault();
    if (!address.trim()) { setError('输入项目预览地址。'); return; }
    try {
      const candidate = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address.trim()) ? address.trim() : `http://${address.trim()}`);
      if (!['http:', 'https:'].includes(candidate.protocol) || candidate.username || candidate.password) throw new Error();
      setError('');
      setAddress(candidate.href);
      onUi({ browserUrl: candidate.href });
      setRevision(value => value + 1);
    } catch { setError('请输入有效的 http 或 https 地址。'); }
  }
  return <div className="tools-browser">
    <form className="tools-browser-address" onSubmit={navigate}>
      <Icon name="globe" size={14} />
      <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="项目预览地址" placeholder="http://localhost:3000" value={address} onChange={event => setAddress(event.target.value)} />
      <button type="submit" className="tools-icon-button" aria-label="刷新预览" title="打开或刷新预览"><Icon name="refresh" size={14} /></button>
    </form>
    <div className="tools-browser-controls">
      <label>视口<select aria-label="预览视口" value={viewport} onChange={event => onUi({ viewport: event.target.value })}>{VIEWPORTS.map(value => <option key={value} value={value}>{value.replace('x', ' × ')}</option>)}</select></label>
      <label>缩放<select aria-label="预览缩放" value={zoom} onChange={event => onUi({ zoom: Number(event.target.value) })}>{ZOOMS.map(value => <option key={value} value={value}>{value}%</option>)}</select></label>
      <ReadOnly />
    </div>
    {error && <StateNotice error>{error}</StateNotice>}
    {url ? <Screenshot key={`${panel.id}-${url}-${viewport}`} panelId={panel.id} url={url} width={width} height={height} zoom={zoom} running={running} revision={revision} /> : <StateNotice>输入项目地址后按 Enter，查看真实页面截图。</StateNotice>}
    <div className="tools-browser-footer"><Icon name="lock" size={11} /><span>只读截图 · 可滚动查看页面</span></div>
  </div>;
}

function Screenshot({ panelId, url, width, height, zoom, running, revision }: { panelId: string; url: string; width: number; height: number; zoom: number; running: boolean; revision: number }) {
  const [preview, setPreview] = useState<BrowserPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [scrollY, setScrollY] = useState(0);
  const [tick, setTick] = useState(0);
  const busy = useRef(false);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    busy.current = true;
    setLoading(true);
    setError('');
    api<BrowserPreview>(`/api/browser/${encodeURIComponent(panelId)}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, viewport: { width, height }, scrollY }), signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (!/^(data:image\/(png|jpe?g|webp);base64,|\/(?!\/))/.test(result.image)) throw new Error('预览未返回有效截图，请刷新重试。');
        setPreview(result);
      })
      .catch(error => { if (!controller.signal.aborted) setError(errorText(error)); })
      .finally(() => { if (!controller.signal.aborted) { busy.current = false; setLoading(false); } });
    return () => { controller.abort(); busy.current = false; };
  }, [panelId, url, width, height, scrollY, revision, tick]);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { if (!busy.current) setTick(value => value + 1); }, 3000);
    return () => window.clearInterval(timer);
  }, [running]);
  useEffect(() => () => { if (scrollTimer.current) clearTimeout(scrollTimer.current); }, []);
  const scale = zoom / 100;
  return <div className="tools-browser-canvas" aria-busy={loading}>
    {loading && <div className="tools-preview-loading" role="status"><span className="tools-spinner" />{preview ? '更新截图…' : '正在加载页面…'}</div>}
    {error && <StateNotice error retry={() => setTick(value => value + 1)}>{error}</StateNotice>}
    {preview && <>
      <div className="tools-preview-title" title={preview.url}>{preview.title || preview.url}</div>
      <div className="tools-device" style={{ width: width * scale, height: height * scale }}>
        <div className="tools-device-page" style={{ width, height, transform: `scale(${scale})` }}>
          <div className="tools-preview-scroll" ref={scroller} style={{ width, height }} tabIndex={0} aria-label="只读页面截图，可滚动" onScroll={event => {
            const top = Math.round(event.currentTarget.scrollTop);
            if (scrollTimer.current) clearTimeout(scrollTimer.current);
            scrollTimer.current = setTimeout(() => setScrollY(top), 220);
          }}>
            <div className="tools-preview-document" style={{ height: Math.max(height, preview.scrollHeight) }}>
              <img className="tools-preview-image" src={preview.image} alt={`${preview.title || '项目页面'}，滚动位置 ${preview.scrollY}px`} draggable={false} style={{ width, height }} onError={() => setError('截图无法显示，请刷新重试。')} />
            </div>
          </div>
          {loading && <div className="tools-preview-pending" aria-hidden="true" />}
        </div>
      </div>
    </>}
  </div>;
}

function Subagents({ project, parent, agents, messages, runs, onOpenFile }: { project: Project; parent: Agent; agents: Agent[]; messages: Message[]; runs: Run[]; onOpenFile: (path: string) => void }) {
  const [selection, setSelection] = useState<{ parentId: string; id?: string }>({ parentId: parent.id, id: agents[0]?.id });
  const selected = (selection.parentId === parent.id && agents.find(agent => agent.id === selection.id)) || agents[0];
  useEffect(() => { setSelection({ parentId: parent.id, id: undefined }); }, [parent.id]);
  if (!selected) return <StateNotice>{parent.source === 'herdr' ? '暂无可查看的子代理记录，子代理的输出会显示在主对话中。' : '当前 Agent 还没有子代理。子代理启动后会显示在这里。'}</StateNotice>;
  const thread = messages.filter(message => message.agentId === selected.id && message.panelId === selected.panelId);
  const activity = runs.filter(run => run.agentId === selected.id && run.panelId === selected.panelId);
  const live = selected.status === 'running' || activity.some(run => run.status === 'running');
  return <div className="tools-subagents">
    <div className="tools-agent-list" aria-label="选择子代理">{agents.map(agent => <button type="button" key={agent.id} className={`tools-agent-chip${selected.id === agent.id ? ' is-active' : ''}`} aria-pressed={selected.id === agent.id} onClick={() => setSelection({ parentId: parent.id, id: agent.id })}><span className={`tools-status-dot is-${agent.status}`} /><span>{agent.name}</span><small>{STATUS_TEXT[agent.status]}</small></button>)}</div>
    <div className="tools-agent-heading"><Icon name="agents" size={14} /><strong>{selected.name}</strong><span>{STATUS_TEXT[selected.status]}</span>{live && <span className="tools-live"><span className="tools-status-dot is-running" />实时</span>}<ReadOnly /></div>
    <div className="tools-agent-model">{[KIND_LABELS[selected.kind] ?? selected.kind, selected.model, selected.reasoning].filter(Boolean).join(' · ')}</div>
    <SubagentThread key={selected.id} project={project} messages={thread} runs={activity} live={live} onOpenFile={onOpenFile} />
    <div className="tools-agent-footer">只读查看子代理进度，在主对话中继续交流。</div>
  </div>;
}

function SubagentThread({ project, messages, runs, live, onOpenFile }: { project: Project; messages: Message[]; runs: Run[]; live: boolean; onOpenFile: (path: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => { if (follow.current && host.current) host.current.scrollTop = host.current.scrollHeight; }, [messages, runs]);
  return <div className="tools-agent-thread" ref={host} onScroll={event => { const element = event.currentTarget; follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64; }}>
    {!messages.length && !runs.length && <StateNotice>{live ? '子代理正在开始工作…' : '暂无消息与运行记录。'}</StateNotice>}
    {messages.map(message => <article className={`tools-message is-${message.role}`} key={message.id}>
      <div className="tools-message-heading"><span>{message.role === 'user' ? '任务' : message.role === 'system' ? '系统' : '子代理'}</span><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time></div>
      {message.blocks.map((block, index) => <MessageContent project={project} block={block} key={index} onOpenFile={onOpenFile} />)}
    </article>)}
    {runs.map(run => <section className="tools-run" aria-label="运行步骤" key={run.id}>
      <div className="tools-run-heading"><strong>运行步骤</strong><span className={`tools-status-label is-${run.status}`}>{STATUS_TEXT[run.status]}</span></div>
      {run.steps.length ? <ol>{run.steps.map(step => <li key={step.id}><span className={`tools-status-dot is-${step.status}`} /><span>{step.label}</span><small>{STATUS_TEXT[step.status]}</small></li>)}</ol> : <p>暂无步骤记录</p>}
      {run.error && <div className="tools-run-error" role="alert">{run.error}</div>}
    </section>)}
    {live && <div className="tools-streaming" role="status"><span className="tools-spinner" />正在接收子代理进度…</div>}
  </div>;
}

function MessageContent({ project, block, onOpenFile }: { project: Project; block: MessageBlock; onOpenFile: (path: string) => void }) {
  if (block.type === 'text') return <div className="tools-markdown"><ReactMarkdown skipHtml rehypePlugins={[[rehypeSanitize, fileMarkdownSchema]]} urlTransform={url => resolveFileLink(url, project) || /^https?:\/\//i.test(url) ? url : ''} components={{ a: ({ children, href }) => {
    const path = href ? resolveFileLink(href, project) : null;
    return path ? <button type="button" className="tools-file-link" title={`预览 ${path}`} onClick={() => onOpenFile(fileLinkReference(href!, project)!)}>{children}</button> : href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
  }, img: ({ alt }) => <span className="tools-image-alt">{alt ? `[图片：${alt}]` : '[图片]'}</span> }}>{block.text}</ReactMarkdown></div>;
  if (block.type === 'thinking') return <details className="tools-thinking"><summary>思考过程{block.seconds != null && <span>{block.seconds} 秒</span>}</summary><div>{block.text}</div></details>;
  if (block.type === 'interaction') return <div className="tools-tool-call"><Icon name="tool" size={13} /><span><strong>询问</strong><code>{block.questions.map(question => question.question).join(' · ')}</code></span>{block.answered !== false && <small>已回答</small>}</div>;
  if (block.type === 'tool') {
    const path = block.target && /^(?:file:\/\/|\/|\.\.?\/|[^\s/]+\/|[^\s/]+\.[a-z\d]+(?::\d+(?::\d+)?)?$)/i.test(block.target) ? resolveFileLink(block.target, project) : null;
    return <div className="tools-tool-call"><Icon name="tool" size={13} /><span><strong>{block.name}</strong>{block.target && (path ? <button type="button" className="tools-tool-path" title={`预览 ${path}`} onClick={() => onOpenFile(fileLinkReference(block.target, project)!)}><code>{block.target}</code></button> : <code>{block.target}</code>)}</span>{block.status && <small>{statusLabel(block.status)}</small>}</div>;
  }
  return <button type="button" className="tools-file-card" onClick={() => onOpenFile(block.path)} title={`打开 ${block.path}`}><Icon name="file" size={17} /><span>{block.path}<small>{block.applied ? '已应用 · 点击只读查看' : '点击只读查看'}</small></span>{(block.added != null || block.removed != null) && <span className="tools-file-changes">{block.added != null && <span className="is-added">+{block.added}</span>}{block.removed != null && <span className="is-removed">−{block.removed}</span>}</span>}</button>;
}
