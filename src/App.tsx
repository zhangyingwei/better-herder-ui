import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, MotionConfig, useIsPresent } from 'motion/react';
import type { Agent, AgentCapability, FileEntry, Panel, PanelUi, Project, Snapshot, StateEvent, UiState } from '../shared/types';
import { DEFAULT_PANEL_UI } from '../shared/types';
import { api, setAccessToken, setCsrf } from './api';
import { applyEvent } from './state';
import { ProjectForm } from './components/ProjectForm';
const FileViewer = lazy(() => import('./components/FileViewer').then(module => ({ default: module.FileViewer })));
import { Conversation } from './components/Conversation';
const Tools = lazy(() => import('./components/Tools').then(module => ({ default: module.Tools })));

type Draft = { text: string; contexts: string[] };
const emptyDraft: Draft = { text: '', contexts: [] };
const statusNames: Record<string, string> = { idle: '就绪', running: '进行中', queued: '等待中', done: '已完成', error: '出错', cancelled: '已停止' };
function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    plus: <path d="M12 5v14M5 12h14" />, close: <path d="m6 6 12 12M18 6 6 18" />, menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />, chevron: <path d="m9 6 6 6-6 6" />,
    panel: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M15 3v18" /></>, branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>, check: <path d="m5 12 4 4L19 6" />, arrow: <path d="M7 17 17 7M7 7h10v10" />,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.plus}</svg>;
}
function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,[tabindex="0"]') ?? [])];
    (focusable().find(el => el.tagName === 'INPUT') ?? focusable()[0])?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') closeRef.current();
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!ref.current?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <motion.div className="modal-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} style={{ pointerEvents: present ? 'auto' : 'none' }} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><motion.div initial={{ opacity: 0, scale: .97, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: .98, y: 6 }} transition={{ type: 'spring', stiffness: 420, damping: 34 }} className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}><header><h2>{title}</h2><button className="icon-button" aria-label="关闭对话框" onClick={onClose}><Glyph name="close" /></button></header>{children}</motion.div></motion.div>;
}
export default function App() {
  const [state, setState] = useState<Snapshot>();
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [preview, setPreview] = useState<{ project: Project; path: string; line?: number }>();
  const [busy, setBusy] = useState(false);
  const [menuProject, setMenuProject] = useState('');
  const [closingProject, setClosingProject] = useState('');
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [mobile, setMobile] = useState(window.innerWidth < 960);
  const stateRef = useRef(state); stateRef.current = state;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const draftTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const sendIds = useRef(new Map<string, string>());
  const mainRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  useEffect(() => { const m = matchMedia('(max-width: 959px)'); const resize = () => setMobile(m.matches); m.addEventListener('change', resize); return () => m.removeEventListener('change', resize); }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 4500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    const savePendingDrafts = () => {
      const pending: Record<string, Draft> = {};
      for (const key of draftTimers.current.keys()) { clearTimeout(draftTimers.current.get(key)); if (draftsRef.current[key]) pending[key] = draftsRef.current[key]; }
      if (Object.keys(pending).length) void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: pending }), keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', savePendingDrafts);
    return () => window.removeEventListener('pagehide', savePendingDrafts);
  }, []);
  const load = useCallback(async () => {
    const session = await api<{ csrf: string }>('/api/session', { credentials: 'same-origin' }); setCsrf(session.csrf);
    const snapshot = await api<Snapshot>('/api/state'); setState(snapshot); setDrafts(snapshot.ui.drafts); setAuthenticated(true); setError('');
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const initial = new URLSearchParams(location.hash.slice(1)).get('token');
        if (initial) { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token: initial }) }); setAccessToken(initial); history.replaceState(null, '', location.pathname + location.search); }
        if (!cancelled) await load();
      } catch (e) { if (!cancelled && (e as Error).message !== '请使用本地访问令牌登录') setError((e as Error).message); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [load]);
  useEffect(() => {
    if (!authenticated) return;
    let disposed = false; let everConnected = false; let socket: WebSocket | undefined; let timer: ReturnType<typeof setTimeout>;
    async function connect() {
      if (!navigator.onLine) { setConnected(false); timer = setTimeout(connect, 1500); return; }
      let ticket: string;
      try { ticket = (await api<{ ticket: string }>('/api/events-ticket', { method: 'POST', body: '{}' })).ticket; }
      catch { if (!disposed) { setConnected(false); timer = setTimeout(connect, 1500); } return; }
      if (disposed) return;
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/events?since=${stateRef.current?.seq ?? 0}&ticket=${encodeURIComponent(ticket)}`);
      socket.onopen = () => {
        if (disposed) return;
        setConnected(true);
        if (everConnected) void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: draftsRef.current }) }).catch(() => setToast('草稿同步失败，请稍后重试'));
        everConnected = true;
      };
      socket.onmessage = event => { try { const change = JSON.parse(event.data) as StateEvent; setState(s => s ? applyEvent(s, change) : s); } catch { setToast('实时事件读取失败，请刷新页面'); } };
      socket.onclose = () => { if (!disposed) { setConnected(false); timer = setTimeout(connect, 1500); } };
      socket.onerror = () => socket?.close();
    }
    const offline = () => { setConnected(false); socket?.close(); };
    const online = () => { clearTimeout(timer); void connect(); };
    window.addEventListener('offline', offline); window.addEventListener('online', online);
    void connect(); return () => { disposed = true; clearTimeout(timer); socket?.close(); window.removeEventListener('offline', offline); window.removeEventListener('online', online); };
  }, [authenticated]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) { setMenuProject(''); setSidebarOpen(false); if (mobile) patchPanelUi({ toolOpen: false }); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  const panel = state?.panels.find(p => p.id === state.ui.activePanelId) ?? state?.panels[0];
  const project = state?.projects.find(p => p.id === panel?.projectId);
  const panelUi = { ...DEFAULT_PANEL_UI, ...state?.ui.panels[panel?.id ?? ''] };
  const peers = state?.agents.filter(a => a.panelId === panel?.id && !a.parentAgentId) ?? [];
  const agent = peers.find(a => a.id === panelUi.activeAgentId) ?? peers[0];
  const detectedCapability = state?.capabilities.find(c => c.kind === agent?.kind);
  const capability = agent?.inputReady === false ? { ...(detectedCapability ?? { kind: agent.kind, name: agent.name, models: [], reasoning: [], commands: [], supportsSubagents: false }), available: false, reason: agent.readOnlyReason } : detectedCapability;
  const herdrConnected = connected && state?.runtime.status === 'ready';
  const running = state?.runs.filter(r => ['running', 'queued'].includes(r.status) && state.agents.some(a => a.id === r.agentId && !a.parentAgentId)) ?? [];
  useEffect(() => {
    if (!createOpen && panel && !state?.messages.some(m => m.panelId === panel.id)) {
      const frame = requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="消息"]')?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
  }, [panel?.id, createOpen]);
  async function updateUi(patch: Partial<UiState>) {
    setState(s => s ? { ...s, ui: { ...s.ui, ...patch, panels: { ...s.ui.panels, ...patch.panels }, drafts: { ...s.ui.drafts, ...patch.drafts }, lastPanels: { ...s.ui.lastPanels, ...patch.lastPanels } } } : s);
    try { await api('/api/ui', { method: 'PATCH', body: JSON.stringify(patch) }); } catch (e) { setToast((e as Error).message); }
  }
  function patchPanelUi(patch: Partial<PanelUi>) { if (panel) void updateUi({ panels: { [panel.id]: { ...panelUi, ...patch } } }); }
  async function selectPanel(next: Panel) { setSidebarOpen(false); await updateUi({ activePanelId: next.id, lastPanels: { [next.projectId]: next.id } }); }
  function changeDraft(next: Draft) {
    if (!agent) return;
    const key = agent.id;
    sendIds.current.delete(key);
    setDrafts(previous => ({ ...previous, [key]: next }));
    clearTimeout(draftTimers.current.get(key));
    draftTimers.current.set(key, setTimeout(() => { draftTimers.current.delete(key); void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [key]: next } }) }).catch(e => setToast(`草稿未同步：${e.message}`)); }, 250));
  }
  async function send() {
    if (!agent) return;
    const target = agent.id; const draft = draftsRef.current[target] ?? emptyDraft;
    const requestId = sendIds.current.get(target) ?? crypto.randomUUID(); sendIds.current.set(target, requestId);
    await api(`/api/agents/${target}/messages`, { method: 'POST', body: JSON.stringify({ content: draft.text, contexts: draft.contexts, requestId }) });
    sendIds.current.delete(target);
    if (draftsRef.current[target]?.text === draft.text) {
      clearTimeout(draftTimers.current.get(target));
      draftTimers.current.delete(target);
      setDrafts(previous => ({ ...previous, [target]: emptyDraft }));
      void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [target]: emptyDraft } }) }).catch(() => {});
    }
  }
  async function createProject(path: string) {
    setBusy(true); setError('');
    try { await api('/api/projects', { method: 'POST', body: JSON.stringify({ path }) }); setCreateOpen(false); setSidebarOpen(false); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function addAgent(kind: Agent['kind']) {
    if (!panel) return;
    setBusy(true);
    try { await api(`/api/panels/${panel.id}/agents`, { method: 'POST', body: JSON.stringify({ kind }) }); setAgentPickerOpen(false); }
    catch (e) { setToast((e as Error).message); } finally { setBusy(false); }
  }
  async function newPanel(projectId: string) { setMenuProject(''); try { await api(`/api/projects/${projectId}/panels`, { method: 'POST', body: '{}' }); setSidebarOpen(false); } catch (e) { setToast((e as Error).message); } }
  async function closeProject(force: boolean) {
    setBusy(true);
    try { await api(`/api/projects/${closingProject}`, { method: 'DELETE', body: JSON.stringify({ force }) }); setClosingProject(''); setToast('Herdr 工作区已关闭，磁盘文件已保留'); } catch (e) { setToast((e as Error).message); } finally { setBusy(false); }
  }
  function openFile(input: string) {
    if (!project) return;
    let path = input.replace(/^file:\/\//, '');
    try { path = decodeURIComponent(path); } catch { /* Keep literal file names. */ }
    const suffix = path.match(/(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?|#line=(\d+))$/i);
    const line = suffix ? Number(suffix[1] || suffix[2] || suffix[3]) : undefined;
    if (suffix) path = path.slice(0, suffix.index);
    if (path.startsWith(project.path + '/')) path = path.slice(project.path.length + 1);
    if (path.startsWith('/') || path.split('/').includes('..')) { setToast('只能预览当前项目内的文件'); return; }
    setPreview({ project, path: path.replace(/^\.\//, ''), line });
  }
  function resizeRight(event: React.PointerEvent<HTMLDivElement>) {
    if (mobile) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    const start = event.clientX, width = rightRef.current?.getBoundingClientRect().width ?? panelUi.toolWidth;
    const target = event.currentTarget;
    const maxWidth = () => Math.max(280, Math.min(720, (mainRef.current?.getBoundingClientRect().width ?? 1140) - 420));
    let next = width;
    const move = (e: PointerEvent) => { next = Math.max(280, Math.min(maxWidth(), width + start - e.clientX)); rightRef.current?.style.setProperty('--tool-width', `${next}px`); };
    const end = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', end); target.removeEventListener('pointercancel', end); patchPanelUi({ toolWidth: next }); };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', end); target.addEventListener('pointercancel', end);
  }
  useEffect(() => {
    if (!mobile || createOpen || closingProject || diagnosticsOpen || agentPickerOpen || preview) return;
    const overlay = panelUi.toolOpen ? rightRef.current : sidebarOpen ? document.querySelector<HTMLElement>('.sidebar') : null;
    if (!overlay) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => overlay.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { cancelAnimationFrame(frame); if (previous?.isConnected) previous.focus(); };
  }, [mobile, panelUi.toolOpen, sidebarOpen, createOpen, closingProject, diagnosticsOpen, agentPickerOpen, preview]);
  useEffect(() => {
    const trap = (event: KeyboardEvent) => {
      if (createOpen || closingProject || diagnosticsOpen || agentPickerOpen || preview) return;
      const overlay = mobile ? (panelUi.toolOpen ? rightRef.current : sidebarOpen ? document.querySelector<HTMLElement>('.sidebar') : null) : null;
      if (!overlay || event.key !== 'Tab') return;
      const items = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]')]; const first = items[0], last = items.at(-1);
      if (!overlay.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first?.focus(); } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    };
    document.addEventListener('keydown', trap); return () => document.removeEventListener('keydown', trap);
  }, [mobile, panelUi.toolOpen, sidebarOpen, createOpen, closingProject, diagnosticsOpen, agentPickerOpen, preview]);
  if (loading) return <div className="startup"><span className="wordmark">better herdr<span>•</span></span><p>正在连接本地工作台…</p></div>;
  if (!authenticated) return <div className="startup"><div className="login-card"><span className="wordmark">better herdr<span>•</span></span><h1>连接你的工作台</h1><p>输入本地服务提供的访问令牌。令牌保存在项目的 <code>.better-herdr/access-token</code>。</p><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token }) }); setAccessToken(token); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}><label htmlFor="access-token">访问令牌</label><input id="access-token" type="password" value={token} autoComplete="off" onChange={e => setToken(e.target.value)} required />{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy || !token.trim()}>{busy ? '连接中…' : '连接工作台'}</button></form></div></div>;
  return <MotionConfig reducedMotion="user" transition={{ duration: .2, ease: [.22, 1, .36, 1] }}><div className="workbench">
    <AnimatePresence>{sidebarOpen && <motion.button initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="drawer-scrim" aria-label="关闭项目导航" onClick={() => setSidebarOpen(false)} />}</AnimatePresence>
    <aside className={`sidebar ${sidebarOpen ? 'is-open' : ''}`} aria-label="项目与会话" inert={mobile && (!sidebarOpen || panelUi.toolOpen)} aria-hidden={mobile && (!sidebarOpen || panelUi.toolOpen) || undefined} role={mobile && sidebarOpen ? 'dialog' : undefined} aria-modal={mobile && sidebarOpen || undefined}>
      <div className="brand-line"><span className="wordmark">better herdr<span>•</span></span><button className="icon-button mobile-only" aria-label="关闭项目导航" onClick={() => setSidebarOpen(false)}><Glyph name="close" /></button></div>
      <button className="new-project" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" /><span>新建项目</span><kbd>本地工作区</kbd></button>
      <div className="threads-heading"><span>THREADS</span>{running.length > 0 && <span className="running-summary"><i />{running.length} 进行中</span>}</div>
      <nav className="project-list" aria-label="项目列表">
        {state?.projects.map(p => {
          const panels = state.panels.filter(t => t.projectId === p.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          const collapsed = state.ui.collapsed.includes(p.id);
          const projectRunning = running.some(r => panels.some(t => t.id === r.panelId));
          return <section className="project-group" key={p.id}><div className="project-heading"><button className="project-toggle" aria-expanded={!collapsed} onClick={() => void updateUi({ collapsed: collapsed ? state.ui.collapsed.filter(x => x !== p.id) : [...state.ui.collapsed, p.id] })}><span className={`chevron ${collapsed ? '' : 'expanded'}`}><Glyph name="chevron" size={12} /></span><Glyph name="folder" size={15} /><span className="project-name">{p.name}</span>{projectRunning && <i className="project-running" aria-label="有任务进行中" />}<span className="project-count">{panels.length}</span></button><button className="project-action" title="新建会话" aria-label={`在 ${p.name} 新建会话`} onClick={() => void newPanel(p.id)}><Glyph name="plus" size={14} /></button><button className="project-action" title="项目操作" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={() => setMenuProject(menuProject === p.id ? '' : p.id)}><Glyph name="more" size={15} /></button></div>
          {menuProject === p.id && <><button className="menu-scrim" aria-label="关闭项目菜单" onClick={() => setMenuProject('')} /><div className="project-menu" role="menu"><button role="menuitem" onClick={() => void newPanel(p.id)}>新建会话</button><button role="menuitem" onClick={() => { navigator.clipboard.writeText(p.path).then(() => setToast('项目路径已复制'), () => setToast('浏览器不允许复制，请在新建项目表单中查看路径')); setMenuProject(''); }}>复制路径</button><button role="menuitem" disabled={state.projects.length <= 1} className="danger-text" onClick={() => { setMenuProject(''); setClosingProject(p.id); }}>关闭项目{state.projects.length <= 1 ? '（至少保留一个）' : ''}</button></div></>}
          <AnimatePresence initial={false}>{!collapsed && <motion.div className="panel-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>{panels.map(pnl => {
            const isRunning = running.some(r => r.panelId === pnl.id);
            return <button key={pnl.id} className={`panel-row ${panel?.id === pnl.id ? 'selected' : ''}`} aria-current={panel?.id === pnl.id ? 'page' : undefined} onClick={() => void selectPanel(pnl)}><span className={`panel-state ${isRunning ? 'spinning' : ''}`}>{!isRunning && <Glyph name="check" size={9} />}</span><span className="panel-name">{pnl.title}</span><span className={isRunning ? 'running-label' : 'panel-time'}>{isRunning ? '进行中' : new Date(pnl.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span></button>;
          })}</motion.div>}</AnimatePresence></section>;
        })}
        {!state?.projects.length && <div className="navigation-empty">你的项目会显示在这里。<br />接入一个本地目录，开始协作。</div>}
      </nav>
      <button className={`connection-status ${herdrConnected ? '' : 'offline'}`} onClick={() => setDiagnosticsOpen(true)}><i /><span>{herdrConnected ? 'Herdr 已实时连接' : 'Herdr 尚未连接'}</span><Glyph name="arrow" size={12} /></button>
    </aside>
    <main className="main-workspace" ref={mainRef}>
      <header className="topbar" inert={mobile && (sidebarOpen || panelUi.toolOpen)}><button className="icon-button mobile-only" aria-label="打开项目导航" onClick={() => setSidebarOpen(true)}><Glyph name="menu" /></button><div className="title-group"><h1>{panel?.title ?? '你的 Agent 工作台'}</h1>{panel && <span className="branch-label"><Glyph name="branch" size={11} />{panel.branch || '未关联 Git 分支'}</span>}</div>{!connected && <span className="offline-label" role="status">离线</span>}{panel && <button className="icon-button" title="添加 Agent" aria-label="添加 Agent" onClick={() => setAgentPickerOpen(true)}><Glyph name="plus" /></button>}{panel && <button className={`icon-button ${panelUi.toolOpen ? 'active' : ''}`} title={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-label={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-expanded={panelUi.toolOpen} onClick={() => patchPanelUi({ toolOpen: !panelUi.toolOpen })}><Glyph name="panel" /></button>}</header>
      <div className="workspace-body">
        <section className="conversation-column" aria-label="Agent 对话" inert={mobile && (sidebarOpen || panelUi.toolOpen)}>
          {state?.runtime.status !== 'ready' && <div className="herdr-notice is-offline" role="status">{state?.runtime.detail}</div>}
          {agent?.source === 'herdr' && <div className="herdr-notice">实时来自 Herdr · {agent.historySource === 'terminal' ? '原生终端输出' : '原生会话记录'}<span>不在工作台另存消息</span></div>}
          {peers.length > 1 && <div className="agent-tabs" role="tablist" aria-label="Agent">{peers.map(a => <button key={a.id} id={`agent-${a.id}`} role="tab" aria-selected={agent?.id === a.id} className={agent?.id === a.id ? 'active' : ''} onClick={() => patchPanelUi({ activeAgentId: a.id })}><span className={`agent-dot ${a.status}`} /><span>{a.name}</span><span className="agent-status-text">{statusNames[a.status]}</span></button>)}</div>}
          {agent && panel ? <Conversation key={agent.id} agent={agent} messages={state!.messages.filter(m => m.agentId === agent.id)} runs={state!.runs.filter(r => r.agentId === agent.id)} capability={capability} draft={drafts[agent.id] ?? emptyDraft} connected={herdrConnected} onDraft={changeDraft} onSend={send} onStop={async runId => { await api(`/api/runs/${runId}/stop`, { method: 'POST', body: '{}' }); }} onRetry={async runId => { await api(`/api/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({ requestId: crypto.randomUUID() }) }); }} onConfigure={patch => { void api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify(patch) }).catch(e => setToast(e.message)); }} onOpenFile={openFile} searchFiles={query => api<FileEntry[]>(`/api/projects/${project!.id}/search?q=${encodeURIComponent(query)}`)} suggestionsDismissed={state!.ui.suggestionsDismissed.includes(panel.id)} onDismissSuggestions={() => void updateUi({ suggestionsDismissed: [...state!.ui.suggestionsDismissed, panel.id] })} /> : panel ? <div className="agent-welcome view-enter"><span className="eyebrow">{project?.name}</span><h2>在 Herdr 中启动 Agent。</h2><p>此 Herdr 标签页尚无 Agent。启动后会实时显示它的真实会话。</p><AgentChoices capabilities={state!.capabilities} busy={busy} onChoose={kind => void addAgent(kind)} /></div> : <div className="welcome"><div className="welcome-symbol"><Glyph name="folder" size={30} /></div><p className="eyebrow">A LITTLE SPACE FOR BIG IDEAS</p><h2>把项目放在手边，<br />让工作向前。</h2><p>多项目并行，多个 Agent 协作。<br />对话、文件和项目预览，在同一个工作台。</p><button className="primary-button" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={16} />接入第一个项目</button><span className="local-note">本地优先 · 文件保留在你的机器上</span></div>}
        </section>
        <AnimatePresence initial={false}>{panelUi.toolOpen && project && panel && <motion.aside initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 32 }} transition={{ duration: .2 }} ref={rightRef} className="right-tools" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined} aria-label="工具面板" style={{ '--tool-width': `${panelUi.toolWidth}px` } as React.CSSProperties}><div className="resize-handle" role="separator" tabIndex={0} aria-label="调整工具面板宽度" aria-orientation="vertical" aria-valuemin={280} aria-valuemax={720} aria-valuenow={panelUi.toolWidth} onPointerDown={resizeRight} onDoubleClick={() => patchPanelUi({ toolWidth: 420 })} onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); patchPanelUi({ toolWidth: Math.min(720, Math.max(280, panelUi.toolWidth + (e.key === 'ArrowLeft' ? 20 : -20))) }); } }} /><Suspense fallback={<div className="tools-notice" role="status">正在打开工具面板…</div>}><Tools project={project} panel={panel} agent={agent} agents={state!.agents} messages={state!.messages} runs={state!.runs} ui={panelUi} onUi={patchPanelUi} onClose={() => patchPanelUi({ toolOpen: false })} onOpenFile={openFile} /></Suspense></motion.aside>}</AnimatePresence>
      </div>
    </main>
    <AnimatePresence>{toast && <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="toast" role="status">{toast}<button aria-label="关闭提示" onClick={() => setToast('')}><Glyph name="close" size={13} /></button></motion.div>}</AnimatePresence>
    <AnimatePresence>
    {createOpen && <Modal key="create" title="接入本地项目" onClose={() => { setCreateOpen(false); setError(''); }}><ProjectForm busy={busy} error={error} onSubmit={path => void createProject(path)} onCancel={() => setCreateOpen(false)} /></Modal>}
    {agentPickerOpen && <Modal key="agents" title="添加 Agent" onClose={() => setAgentPickerOpen(false)}><p className="form-description">在当前 Herdr 标签页启动可用 Agent；已运行的同类 Agent 会直接切换。</p><AgentChoices capabilities={state!.capabilities} busy={busy} onChoose={kind => void addAgent(kind)} /></Modal>}
    {preview && <Modal key="file-preview" wide title={preview.path.split('/').at(-1) || '文件预览'} onClose={() => setPreview(undefined)}><Suspense fallback={<p role="status">正在打开文件…</p>}><FileViewer project={preview.project} path={preview.path} line={preview.line} onOpenFile={openFile} /></Suspense></Modal>}
    {closingProject && <Modal key="close-project" title="关闭项目" onClose={() => setClosingProject('')}><p>将在 Herdr 中关闭工作区「{state?.projects.find(p => p.id === closingProject)?.name}」及其标签页，其中的终端进程也会结束。磁盘文件保留。</p>{running.some(r => state?.panels.some(p => p.id === r.panelId && p.projectId === closingProject)) && <p className="inline-warning">这个 Herdr 工作区有 Agent 正在运行。关闭工作区会终止它们。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingProject('')}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closeProject(true)}>{busy ? '关闭中…' : '确认关闭'}</button></div></Modal>}
    {diagnosticsOpen && <Modal key="diagnostics" title="本地服务状态" onClose={() => setDiagnosticsOpen(false)}><div className="diagnostics"><p><strong>连接</strong><span>{connected ? '实时连接正常' : '离线，自动重连中'}</span></p><p><strong>运行时</strong><span>{state?.runtime.name} · {state?.runtime.version}</span></p><p className="runtime-detail">{state?.runtime.detail}</p>{state?.capabilities.map(c => <p key={c.kind}><strong>{c.name}</strong><span>{c.available ? '可用' : c.reason || '不可用'}</span></p>)}<p><strong>运行任务</strong><span>{running.length} / 8</span></p><p><strong>事件序号</strong><span>{state?.seq}</span></p><p><strong>数据</strong><span>界面偏好 · 无会话或消息存储</span></p></div><div className="modal-actions"><button className="secondary-button" onClick={async () => { await api('/api/runtime/refresh', { method: 'POST', body: '{}' }); const snapshot = await api<Snapshot>('/api/state'); setState(snapshot); setToast('运行时能力已刷新'); }}>重新检测</button><button className="primary-button" onClick={() => setDiagnosticsOpen(false)}>完成</button></div></Modal>}
    </AnimatePresence>
  </div></MotionConfig>;
}

function AgentChoices({ capabilities, busy, onChoose }: { capabilities: AgentCapability[]; busy: boolean; onChoose: (kind: Agent['kind']) => void }) {
  return <div className="agent-choices">{capabilities.map(cap => <button key={cap.kind} disabled={!cap.available || busy} title={cap.reason} onClick={() => onChoose(cap.kind)}><span className={`agent-choice-mark ${cap.kind}`}>{cap.kind === 'claude' ? '✳' : cap.kind === 'codex' ? '⌘' : 'π'}</span><span><strong>{cap.name}</strong><small>{cap.available ? '在 Herdr 启动' : cap.reason || '当前不可用'}</small></span><span>→</span></button>)}{!capabilities.length && <p className="field-hint">尚未检测到可用 Agent，请在本地服务状态中重新检测。</p>}</div>;
}
