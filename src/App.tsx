import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { animate, AnimatePresence, motion, MotionConfig, useAnimationControls, useIsPresent, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import type { Agent, AgentCapability, FileEntry, Panel, PanelUi, Project, Snapshot, StateEvent, UiState } from '../shared/types';
import { DEFAULT_PANEL_UI } from '../shared/types';
import { api, getAccessToken, setAccessToken, setCsrf } from './api';
import { userErrorText } from './error-copy';
import { createRequestId } from './id';
import { applyEvent } from './state';
import { STATUS_TEXT } from './status-copy';
import { shouldCloseDrawer, shouldOpenDrawer } from './edge-gestures';
import { useEdgeDrawers, useSidebarCloseDrag } from './use-edge-drawers';
import { ProjectForm } from './components/ProjectForm';
import { Wordmark } from './components/Wordmark';
import { BrowserOriginsSettings } from './components/BrowserOriginsSettings';
import { PreviewScopeSettings } from './components/PreviewScopeSettings';
const FileViewer = lazy(() => import('./components/FileViewer').then(module => ({ default: module.FileViewer })));
import { Conversation } from './components/Conversation';
const Tools = lazy(() => import('./components/Tools').then(module => ({ default: module.Tools })));

type Draft = { text: string; contexts: string[] };
const emptyDraft: Draft = { text: '', contexts: [] };
type PanelState = 'blocked' | 'error' | 'running' | 'done' | 'idle';
/** A panel's state is its busiest Agent: waiting for the user first, then failures and work. */
function panelState(agents: Agent[], panelId: string): PanelState {
  const statuses = agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId).map(agent => agent.status);
  if (statuses.includes('queued')) return 'blocked';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('running')) return 'running';
  if (statuses.includes('done')) return 'done';
  return 'idle';
}
function PanelStateIcon({ state }: { state: PanelState }) {
  const mark = state === 'blocked' ? '!' : state === 'error' ? '!' : state === 'done' ? '✓' : '';
  return <span className={`panel-switch-icon is-${state}`} aria-hidden="true">{mark}</span>;
}
function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    plus: <path d="M12 5v14M5 12h14" />, close: <path d="m6 6 12 12M18 6 6 18" />, menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />, chevron: <path d="m9 6 6 6-6 6" />,
    panel: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M15 3v18" /></>, branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>, check: <path d="m5 12 4 4L19 6" />, arrow: <path d="M7 17 17 7M7 7h10v10" />,
    gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 8 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.plus}</svg>;
}
function Modal({ title, children, onClose, wide = false, sheet = false, focusInput = true }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; sheet?: boolean; focusInput?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,[tabindex="0"]') ?? [])];
    ((focusInput ? focusable().find(el => el.tagName === 'INPUT') : undefined) ?? focusable()[0])?.focus();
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
  // On phones a wide dialog is an iOS page sheet: it rises from the bottom edge instead of scaling in.
  const enter = sheet ? { opacity: 0, y: '100%' } : { opacity: 0, scale: .97, y: 10 };
  const exit = sheet ? { opacity: 0, y: '100%' } : { opacity: 0, scale: .98, y: 6 };
  return <motion.div className="modal-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} style={{ pointerEvents: present ? 'auto' : 'none' }} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><motion.div initial={enter} animate={{ opacity: 1, scale: 1, y: 0 }} exit={exit} transition={{ type: 'spring', stiffness: sheet ? 330 : 420, damping: sheet ? 36 : 34 }} className={`modal ${wide ? 'modal-wide' : ''}${sheet ? ' modal-sheet' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}><header><h2>{title}</h2><button className="icon-button" aria-label="关闭对话框" onClick={onClose}><Glyph name="close" /></button></header>{children}</motion.div></motion.div>;
}
const IOS_DRAWER_SPRING = { type: 'spring' as const, stiffness: 380, damping: 42 };

export default function App() {
  const [state, setState] = useState<Snapshot>();
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [swipedPanel, setSwipedPanel] = useState('');
  // Mobile keyboards change only the visual viewport; follow it so the header stays pinned.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const sync = () => {
      root.style.setProperty('--app-height', `${Math.round(viewport.height)}px`);
      root.style.setProperty('--app-top', `${Math.round(viewport.offsetTop)}px`);
      root.dataset.keyboard = Math.abs(window.innerHeight - viewport.height) > 120 ? 'open' : 'closed';
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      root.style.removeProperty('--app-height');
      root.style.removeProperty('--app-top');
      delete root.dataset.keyboard;
    };
  }, []);
  // The workbench is a fixed layout; page-level pinch zoom would scale the whole UI. Lock it at 1:1.
  useEffect(() => {
    const block = (event: Event) => event.preventDefault();
    const blockPinch = (event: TouchEvent) => { if (event.touches.length > 1) event.preventDefault(); };
    document.addEventListener('gesturestart', block, { passive: false });
    document.addEventListener('gesturechange', block, { passive: false });
    document.addEventListener('touchmove', blockPinch, { passive: false });
    return () => {
      document.removeEventListener('gesturestart', block);
      document.removeEventListener('gesturechange', block);
      document.removeEventListener('touchmove', blockPinch);
    };
  }, []);
  const [createOpen, setCreateOpen] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [preview, setPreview] = useState<{ project: Project; path: string; line?: number }>();
  const [busy, setBusy] = useState(false);
  const [menuProject, setMenuProject] = useState('');
  const [closingProject, setClosingProject] = useState('');
  const [closingPanel, setClosingPanel] = useState<Panel>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [mobile, setMobile] = useState(window.innerWidth < 960);
  const stateRef = useRef(state); stateRef.current = state;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const draftTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const sendIds = useRef(new Map<string, string>());
  const mainRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarHeaderRef = useRef<HTMLDivElement>(null);
  const sidebarWidth = useRef(Math.min(window.innerWidth - 48, 360));
  const toolsWidth = useRef(window.innerWidth);
  const [sidebarDragging, setSidebarDragging] = useState(false);
  const [toolsDragging, setToolsDragging] = useState(false);
  const closingTools = useRef(false);
  const reducedMotion = useReducedMotion();
  const drawerTransition = reducedMotion ? { duration: 0 } : IOS_DRAWER_SPRING;
  const sidebarX = useMotionValue(-window.innerWidth);
  const toolsX = useMotionValue(window.innerWidth);
  const sidebarScrimOpacity = useTransform(sidebarX, x => {
    const width = sidebarWidth.current || 1;
    return Math.max(0, Math.min(1, 1 + x / Math.max(width, 1)));
  });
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
      } catch (e) {
        const message = userErrorText(e);
        if (!cancelled && message === '请使用本地访问令牌登录') {
          // A stored token that no longer works is cleared so the next visit asks again.
          if (getAccessToken()) { setAccessToken(''); setError('保存的令牌已失效，请重新输入。'); }
        } else if (!cancelled) setError(message);
      }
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
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) { setMenuProject(''); setSidebarOpen(false); setSwipedPanel(''); if (mobile) patchPanelUi({ toolOpen: false }); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  const panel = state?.panels.find(p => p.id === state.ui.activePanelId) ?? state?.panels[0];
  const project = state?.projects.find(p => p.id === panel?.projectId);
  const switchPanels = state?.panels.filter(item => item.projectId === panel?.projectId) ?? [];
  const switchBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // With many panels the switcher scrolls; keep the panel you are viewing in sight.
    const active = switchBarRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [panel?.id, switchPanels.length]);
  const panelUi = { ...DEFAULT_PANEL_UI, ...state?.ui.panels[panel?.id ?? ''] };
  useEffect(() => {
    if (!mobile || sidebarDragging) return;
    const width = sidebarRef.current?.offsetWidth ?? sidebarWidth.current;
    sidebarWidth.current = width;
    const controls = animate(sidebarX, sidebarOpen ? 0 : -width, drawerTransition);
    return () => controls.stop();
  }, [mobile, sidebarOpen, sidebarDragging, reducedMotion]);
  useEffect(() => {
    if (!mobile || !panelUi.toolOpen || toolsDragging) return;
    const width = window.innerWidth;
    toolsX.set(width);
    const controls = animate(toolsX, 0, drawerTransition);
    return () => controls.stop();
  }, [mobile, panelUi.toolOpen, reducedMotion]);
  useEffect(() => { if (!sidebarOpen) setSwipedPanel(''); }, [sidebarOpen]);
  const peers = state?.agents.filter(a => a.panelId === panel?.id && !a.parentAgentId) ?? [];
  const agent = peers.find(a => a.id === panelUi.activeAgentId) ?? peers[0];
  const detectedCapability = state?.capabilities.find(c => c.kind === agent?.kind);
  const capability = agent?.inputReady === false ? { ...(detectedCapability ?? { kind: agent.kind, name: agent.name, models: [], reasoning: [], commands: [], supportsSubagents: false }), available: false, reason: agent.readOnlyReason } : detectedCapability;
  const herdrConnected = connected && state?.runtime.status === 'ready';
  const running = state?.runs.filter(r => ['running', 'queued'].includes(r.status) && state.agents.some(a => a.id === r.agentId && !a.parentAgentId)) ?? [];
  // On phones the tools panel is a right-hand drawer driven by toolsX; desktop keeps its rail entrance.
  const toolsMotion = { initial: { opacity: 0, x: 24 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: 32 }, transition: { duration: .2 } };
  useEffect(() => {
    if (!createOpen && panel && !state?.messages.some(m => m.panelId === panel.id)) {
      const frame = requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="消息"]')?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
  }, [panel?.id, createOpen]);
  async function updateUi(patch: Partial<UiState>) {
    setState(s => s ? { ...s, ui: { ...s.ui, ...patch, panels: { ...s.ui.panels, ...patch.panels }, drafts: { ...s.ui.drafts, ...patch.drafts }, lastPanels: { ...s.ui.lastPanels, ...patch.lastPanels } } } : s);
    try { await api('/api/ui', { method: 'PATCH', body: JSON.stringify(patch) }); } catch (e) { setToast(userErrorText(e)); }
  }
  function patchPanelUi(patch: Partial<PanelUi>) { if (panel) void updateUi({ panels: { [panel.id]: { ...panelUi, ...patch } } }); }
  function closeTools() {
    if (!panelUi.toolOpen && !toolsDragging) return;
    if (!mobile) { patchPanelUi({ toolOpen: false }); return; }
    if (closingTools.current) return;
    closingTools.current = true;
    void animate(toolsX, window.innerWidth, drawerTransition).finished.then(() => {
      patchPanelUi({ toolOpen: false });
      setToolsDragging(false);
      closingTools.current = false;
    }).catch(() => { closingTools.current = false; });
  }
  async function selectPanel(next: Panel) { setSidebarOpen(false); setSwipedPanel(''); await updateUi({ activePanelId: next.id, lastPanels: { [next.projectId]: next.id } }); }
  function changeDraft(next: Draft) {
    if (!agent) return;
    const key = agent.id;
    sendIds.current.delete(key);
    setDrafts(previous => ({ ...previous, [key]: next }));
    clearTimeout(draftTimers.current.get(key));
    draftTimers.current.set(key, setTimeout(() => { draftTimers.current.delete(key); void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [key]: next } }) }).catch(e => setToast(`草稿未同步：${userErrorText(e)}`)); }, 250));
  }
  async function send() {
    if (!agent) return;
    const target = agent.id; const draft = draftsRef.current[target] ?? emptyDraft;
    const requestId = sendIds.current.get(target) ?? createRequestId(); sendIds.current.set(target, requestId);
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
    catch (e) { setError(userErrorText(e)); } finally { setBusy(false); }
  }
  async function addAgent(kind: Agent['kind']) {
    if (!panel) return;
    setBusy(true);
    try { await api(`/api/panels/${panel.id}/agents`, { method: 'POST', body: JSON.stringify({ kind }) }); setAgentPickerOpen(false); }
    catch (e) { setToast(userErrorText(e)); } finally { setBusy(false); }
  }
  async function newPanel(projectId: string) { setMenuProject(''); try { await api(`/api/projects/${projectId}/panels`, { method: 'POST', body: '{}' }); setSidebarOpen(false); } catch (e) { setToast(userErrorText(e)); } }
  async function closeProject(force: boolean) {
    setBusy(true);
    try { await api(`/api/projects/${closingProject}`, { method: 'DELETE', body: JSON.stringify({ force }) }); setClosingProject(''); setToast('项目已关闭，文件已保留。'); } catch (e) { setToast(userErrorText(e)); } finally { setBusy(false); }
  }
  async function closePanel(force: boolean) {
    if (!closingPanel) return;
    setBusy(true);
    try { await api(`/api/panels/${closingPanel.id}`, { method: 'DELETE', body: JSON.stringify({ force }) }); setClosingPanel(undefined); setToast('Panel 已关闭。'); } catch (e) { setToast(userErrorText(e)); } finally { setBusy(false); }
  }
  function openFile(input: string) {
    if (!project) return;
    let path = input.replace(/^file:\/\//, '');
    try { path = decodeURIComponent(path); } catch { /* Keep literal file names. */ }
    const suffix = path.match(/(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?|#line=(\d+))$/i);
    const line = suffix ? Number(suffix[1] || suffix[2] || suffix[3]) : undefined;
    if (suffix) path = path.slice(0, suffix.index);
    if (path.startsWith(project.path + '/')) path = path.slice(project.path.length + 1);
    // Absolute paths are forwarded to the server, which decides by the preview scope setting.
    if (path.split('/').includes('..')) { setToast('文件路径不能包含 ..'); return; }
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
    if (!mobile || createOpen || closingProject || settingsOpen || agentPickerOpen || preview) return;
    const overlay = panelUi.toolOpen ? rightRef.current : sidebarOpen ? document.querySelector<HTMLElement>('.sidebar') : null;
    if (!overlay) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => overlay.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { cancelAnimationFrame(frame); if (previous?.isConnected) previous.focus(); };
  }, [mobile, panelUi.toolOpen, sidebarOpen, createOpen, closingProject, settingsOpen, agentPickerOpen, preview]);
  useEffect(() => {
    const trap = (event: KeyboardEvent) => {
      if (createOpen || closingProject || settingsOpen || agentPickerOpen || preview) return;
      const overlay = mobile ? (panelUi.toolOpen ? rightRef.current : sidebarOpen ? document.querySelector<HTMLElement>('.sidebar') : null) : null;
      if (!overlay || event.key !== 'Tab') return;
      const items = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]')]; const first = items[0], last = items.at(-1);
      if (!overlay.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first?.focus(); } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    };
    document.addEventListener('keydown', trap); return () => document.removeEventListener('keydown', trap);
  }, [mobile, panelUi.toolOpen, sidebarOpen, createOpen, closingProject, settingsOpen, agentPickerOpen, preview]);
  const toolsVisible = panelUi.toolOpen || toolsDragging;
  const overlayOpen = Boolean(createOpen || closingProject || closingPanel || settingsOpen || agentPickerOpen || preview || menuProject);
  const canOpenSidebar = mobile && !sidebarOpen && !panelUi.toolOpen && !overlayOpen;
  const canOpenTools = mobile && !sidebarOpen && !panelUi.toolOpen && !overlayOpen && Boolean(panel && project);
  useEdgeDrawers({
    enabled: canOpenSidebar || canOpenTools,
    canOpenSidebar,
    canOpenTools,
    onSidebarStart: () => {
      const width = sidebarRef.current?.offsetWidth ?? sidebarWidth.current;
      sidebarWidth.current = width;
      sidebarX.set(-width);
      setSidebarDragging(true);
    },
    onSidebarMove: offset => {
      const width = sidebarWidth.current;
      sidebarX.set(Math.min(0, Math.max(-width, -width + offset)));
    },
    onSidebarEnd: (offset, velocity) => {
      const width = sidebarWidth.current;
      setSidebarOpen(shouldOpenDrawer(offset, width, velocity));
      setSidebarDragging(false);
    },
    onSidebarCancel: () => {
      setSidebarOpen(false);
      setSidebarDragging(false);
    },
    onToolsStart: () => {
      toolsWidth.current = window.innerWidth;
      toolsX.set(toolsWidth.current);
      setToolsDragging(true);
      // Warm the lazy Tools chunk while the finger is still moving.
      void import('./components/Tools').catch(() => {});
    },
    onToolsMove: offset => {
      toolsX.set(Math.max(0, toolsWidth.current - offset));
    },
    onToolsEnd: (offset, velocity) => {
      const width = toolsWidth.current;
      if (shouldOpenDrawer(offset, width, velocity)) {
        patchPanelUi({ toolOpen: true });
        void animate(toolsX, 0, drawerTransition).finished.then(() => setToolsDragging(false)).catch(() => {});
      } else {
        void animate(toolsX, width, drawerTransition).finished.then(() => setToolsDragging(false)).catch(() => {});
      }
    },
    onToolsCancel: () => {
      void animate(toolsX, toolsWidth.current, drawerTransition).finished.then(() => setToolsDragging(false)).catch(() => {});
    },
  });
  useSidebarCloseDrag({
    target: sidebarHeaderRef,
    enabled: mobile && sidebarOpen && !panelUi.toolOpen && !overlayOpen,
    onStart: () => { sidebarX.set(0); setSidebarDragging(true); },
    onMove: offset => { const width = sidebarWidth.current; sidebarX.set(-Math.min(width, Math.max(0, offset))); },
    onEnd: (offset, velocity) => { const width = sidebarWidth.current; setSidebarDragging(false); setSidebarOpen(!shouldCloseDrawer(offset, width, velocity)); },
    onCancel: () => { setSidebarDragging(false); setSidebarOpen(true); },
  });
  if (loading) return <div className="startup"><Wordmark /><p>正在连接本地工作台…</p></div>;
  if (!authenticated) return <div className="startup"><div className="login-card"><Wordmark /><h1>连接你的工作台</h1><p>输入本地服务提供的访问令牌。</p><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token }) }); setAccessToken(token); await load(); } catch (e) { setError(userErrorText(e)); } finally { setBusy(false); } }}><label htmlFor="access-token">访问令牌</label><input id="access-token" type="password" value={token} autoComplete="off" onChange={e => setToken(e.target.value)} required />{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy || !token.trim()}>{busy ? '连接中…' : '连接工作台'}</button></form></div></div>;
  return <MotionConfig reducedMotion="user" transition={{ duration: .2, ease: [.22, 1, .36, 1] }}><div className="workbench">
    {mobile && !panelUi.toolOpen && <motion.button className="drawer-scrim" style={{ opacity: sidebarScrimOpacity, pointerEvents: sidebarOpen ? 'auto' : 'none' }} aria-label="关闭项目导航" aria-hidden={sidebarOpen ? undefined : true} tabIndex={sidebarOpen ? 0 : -1} onClick={() => setSidebarOpen(false)} />}
    <motion.aside ref={sidebarRef} style={mobile ? { x: sidebarX } : undefined} className={`sidebar ${sidebarOpen ? 'is-open' : ''}`} aria-label="项目与会话" inert={mobile && (!sidebarOpen || panelUi.toolOpen)} aria-hidden={mobile && (!sidebarOpen || panelUi.toolOpen) || undefined} role={mobile && sidebarOpen ? 'dialog' : undefined} aria-modal={mobile && sidebarOpen || undefined}>
      <div className="sidebar-drag-zone" ref={sidebarHeaderRef}>
        <div className="brand-line"><Wordmark /><button className="icon-button mobile-only" aria-label="关闭项目导航" onClick={() => setSidebarOpen(false)}><Glyph name="close" /></button></div>
        <div className="sidebar-grabber mobile-only" aria-hidden="true" />
        <div className="sidebar-mobile-heading mobile-only"><h1>项目</h1><p>{state?.projects.length ?? 0} 个项目 · {state?.panels.length ?? 0} 个会话{running.length > 0 ? ` · ${running.length} 个进行中` : ''}</p></div>
      </div>
      <button className="new-project" onClick={() => { setError(''); setCreateOpen(true); }}><span className="new-project-icon"><Glyph name="plus" /></span><span>新建项目</span><kbd>本地项目</kbd></button>
      <div className="threads-heading"><span>会话</span>{running.length > 0 && <span className="running-summary"><i />{running.length} 进行中</span>}</div>
      <nav className="project-list" aria-label="项目列表">
        {state?.projects.map(p => {
          const panels = state.panels.filter(t => t.projectId === p.id);
          const collapsed = state.ui.collapsed.includes(p.id);
          const projectRunning = running.some(r => panels.some(t => t.id === r.panelId));
          return <section className="project-group" key={p.id}><div className="project-heading"><button className="project-toggle" aria-expanded={!collapsed} onClick={() => void updateUi({ collapsed: collapsed ? state.ui.collapsed.filter(x => x !== p.id) : [...state.ui.collapsed, p.id] })}><span className={`chevron ${collapsed ? '' : 'expanded'}`}><Glyph name="chevron" size={12} /></span><Glyph name="folder" size={15} /><span className="project-name">{p.name}</span>{projectRunning && <i className="project-running" aria-label="有任务进行中" />}<span className="project-count">{panels.length}</span></button><button className="project-action project-new" title="新建会话" aria-label={`在 ${p.name} 新建会话`} onClick={() => void newPanel(p.id)}><Glyph name="plus" size={14} /></button><button className="project-action project-more" title="项目操作" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={() => setMenuProject(menuProject === p.id ? '' : p.id)}><Glyph name="more" size={15} /></button></div>
          {menuProject === p.id && <><button className="menu-scrim" aria-label="关闭项目菜单" onClick={() => setMenuProject('')} /><div className="project-menu" role="menu" aria-label={`${p.name} 项目操作`}><span className="action-sheet-title">{p.name}</span><div className="action-sheet-group"><button role="menuitem" onClick={() => void newPanel(p.id)}>新建会话</button><button role="menuitem" onClick={() => { navigator.clipboard.writeText(p.path).then(() => setToast('项目路径已复制'), () => setToast('无法复制路径，请在项目表单中查看')); setMenuProject(''); }}>复制路径</button><button role="menuitem" disabled={state.projects.length <= 1} className="danger-text" onClick={() => { setMenuProject(''); setClosingProject(p.id); }}>关闭项目{state.projects.length <= 1 ? '（至少保留一个）' : ''}</button></div><button className="action-sheet-cancel" role="menuitem" onClick={() => setMenuProject('')}>取消</button></div></>}
          <AnimatePresence initial={false}>{!collapsed && <motion.div className="panel-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>{panels.map(pnl => <SessionRow key={pnl.id} panel={pnl} selected={panel?.id === pnl.id} running={running.some(r => r.panelId === pnl.id)} canClose={panels.length > 1} mobile={mobile} open={swipedPanel === pnl.id} onOpenChange={open => setSwipedPanel(open ? pnl.id : '')} onSelect={() => void selectPanel(pnl)} onClose={() => setClosingPanel(pnl)} />)}</motion.div>}</AnimatePresence></section>;
        })}
        {!state?.projects.length && <div className="navigation-empty">你的项目会显示在这里。<br />接入一个本地目录，开始协作。</div>}
      </nav>
      <button className={`connection-status ${herdrConnected ? '' : 'offline'}`} onClick={() => setSettingsOpen(true)} title="设置" aria-label={`设置，Herdr ${herdrConnected ? '已连接' : '未连接'}`}><i /><span>{herdrConnected ? 'Herdr 已连接' : 'Herdr 未连接'}</span><Glyph name="gear" size={13} /></button>
    </motion.aside>
    <main className="main-workspace" ref={mainRef}>
      <header className="topbar" inert={mobile && (sidebarOpen || panelUi.toolOpen)}><button className="icon-button mobile-only" aria-label="打开项目导航" onClick={() => { setSwipedPanel(''); setSidebarOpen(true); }}><Glyph name="menu" /></button><div className="title-group"><h1>{panel?.title ?? '你的 Agent 工作台'}</h1>{panel && <span className="branch-label"><Glyph name="branch" size={11} />{panel.branch || '未关联 Git 分支'}</span>}</div>{!connected && <span className="offline-label" role="status">离线</span>}{panel && <button className="icon-button" title="添加 Agent" aria-label="添加 Agent" onClick={() => setAgentPickerOpen(true)}><Glyph name="plus" /></button>}{panel && <button className={`icon-button ${panelUi.toolOpen ? 'active' : ''}`} title={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-label={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-expanded={panelUi.toolOpen} onClick={() => { if (panelUi.toolOpen) closeTools(); else patchPanelUi({ toolOpen: true }); }}><Glyph name="panel" /></button>}</header>
      <div className="workspace-body">
        {panel && switchPanels.length > 1 && <div className="panel-switch-bar" role="tablist" aria-label="切换会话" ref={switchBarRef}>
          {switchPanels.map(item => <button key={item.id} role="tab" aria-selected={item.id === panel.id} className={item.id === panel.id ? 'active' : ''} onClick={() => void selectPanel(item)}><PanelStateIcon state={panelState(state?.agents ?? [], item.id)} /><span>{item.title}</span></button>)}
        </div>}
        <section className="conversation-column" aria-label="Agent 对话" inert={mobile && (sidebarOpen || panelUi.toolOpen)}>
          {state?.runtime.status !== 'ready' && <div className="herdr-notice is-offline" role="status">Herdr 连接已断开，正在重连…</div>}
          {peers.length > 1 && <div className="agent-tabs" role="tablist" aria-label="Agent">{peers.map(a => <button key={a.id} id={`agent-${a.id}`} role="tab" aria-selected={agent?.id === a.id} className={agent?.id === a.id ? 'active' : ''} onClick={() => patchPanelUi({ activeAgentId: a.id })}><span className={`agent-dot ${a.status}`} /><span>{a.name}</span><span className="agent-status-text">{STATUS_TEXT[a.status]}</span></button>)}</div>}
          {agent && panel ? <Conversation key={agent.id} agent={agent} messages={state!.messages.filter(m => m.agentId === agent.id)} runs={state!.runs.filter(r => r.agentId === agent.id)} capability={capability} draft={drafts[agent.id] ?? emptyDraft} connected={herdrConnected} onDraft={changeDraft} onSend={send} onStop={async runId => { await api(`/api/runs/${runId}/stop`, { method: 'POST', body: '{}' }); }} onRetry={async runId => { await api(`/api/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({ requestId: createRequestId() }) }); }} onAnswer={async input => { await api(`/api/agents/${agent.id}/input`, { method: 'POST', body: JSON.stringify(input) }); }} pending={state!.pending.filter(item => item.agentId === agent.id)} onPendingSend={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/send`, { method: 'POST', body: '{}' }); }} onPendingDiscard={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/discard`, { method: 'POST', body: '{}' }); }} onConfigure={patch => { void api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify(patch) }).catch(e => setToast(userErrorText(e))); }} onOpenFile={openFile} searchFiles={query => api<FileEntry[]>(`/api/projects/${project!.id}/search?q=${encodeURIComponent(query)}`)} suggestionsDismissed={state!.ui.suggestionsDismissed.includes(panel.id)} onDismissSuggestions={() => void updateUi({ suggestionsDismissed: [...state!.ui.suggestionsDismissed, panel.id] })} /> : panel ? <div className="agent-welcome view-enter"><span className="eyebrow">{project?.name}</span><h2>启动一个 Agent。</h2><p>当前会话还没有 Agent。启动后，它的对话会显示在这里。</p><AgentChoices capabilities={state!.capabilities} busy={busy} onChoose={kind => void addAgent(kind)} /></div> : <div className="welcome"><div className="welcome-symbol"><Glyph name="folder" size={30} /></div><p className="eyebrow">给好想法留一点空间</p><h2>把项目放在手边，<br />让工作向前。</h2><p>多项目并行，多个 Agent 协作。<br />对话、文件和项目预览，在同一个工作台。</p><button className="primary-button" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={16} />接入第一个项目</button><span className="local-note">本地优先 · 文件保留在你的机器上</span></div>}
        </section>
        <AnimatePresence initial={false}>{toolsVisible && project && panel && <motion.aside initial={mobile ? false : toolsMotion.initial} animate={mobile ? undefined : toolsMotion.animate} exit={mobile ? undefined : toolsMotion.exit} transition={mobile ? undefined : toolsMotion.transition} ref={rightRef} className="right-tools" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined} aria-label="工具面板" style={{ '--tool-width': `${panelUi.toolWidth}px`, ...(mobile ? { x: toolsX } : {}) } as React.CSSProperties}><div className="resize-handle" role="separator" tabIndex={0} aria-label="调整工具面板宽度" aria-orientation="vertical" aria-valuemin={280} aria-valuemax={720} aria-valuenow={panelUi.toolWidth} onPointerDown={resizeRight} onDoubleClick={() => patchPanelUi({ toolWidth: 420 })} onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); patchPanelUi({ toolWidth: Math.min(720, Math.max(280, panelUi.toolWidth + (e.key === 'ArrowLeft' ? 20 : -20))) }); } }} />{panelUi.toolOpen ? <Suspense fallback={<div className="tools-notice" role="status">正在打开工具面板…</div>}><Tools project={project} panel={panel} agent={agent} agents={state!.agents} messages={state!.messages} runs={state!.runs} ui={panelUi} onUi={patchPanelUi} onClose={closeTools} onOpenFile={openFile} mobile={mobile} /></Suspense> : <div className="tools-drag-shell" aria-hidden="true" />}</motion.aside>}</AnimatePresence>
      </div>
    </main>
    <AnimatePresence>{toast && <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="toast" role="status">{toast}<button aria-label="关闭提示" onClick={() => setToast('')}><Glyph name="close" size={13} /></button></motion.div>}</AnimatePresence>
    <AnimatePresence>
    {createOpen && <Modal key="create" title="接入本地项目" onClose={() => { setCreateOpen(false); setError(''); }}><ProjectForm busy={busy} error={error} onSubmit={path => void createProject(path)} onCancel={() => setCreateOpen(false)} /></Modal>}
    {agentPickerOpen && <Modal key="agents" title="添加 Agent" onClose={() => setAgentPickerOpen(false)}><p className="form-description">在当前会话中启动可用的 Agent；已有同类 Agent 时会直接切换。</p><AgentChoices capabilities={state!.capabilities} busy={busy} onChoose={kind => void addAgent(kind)} /></Modal>}
    {preview && <Modal key="file-preview" wide sheet={mobile} title={preview.path.split('/').at(-1) || '文件预览'} onClose={() => setPreview(undefined)}><Suspense fallback={<p role="status">正在打开文件…</p>}><FileViewer project={preview.project} path={preview.path} line={preview.line} onOpenFile={openFile} /></Suspense></Modal>}
    {closingProject && <Modal key="close-project" title="关闭项目" onClose={() => setClosingProject('')}><p>将关闭项目「{state?.projects.find(p => p.id === closingProject)?.name}」及其会话，正在运行的 Agent 也会停止。项目文件会保留。</p>{running.some(r => state?.panels.some(p => p.id === r.panelId && p.projectId === closingProject)) && <p className="inline-warning">这个项目有 Agent 正在运行。关闭项目会终止它们。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingProject('')}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closeProject(true)}>{busy ? '关闭中…' : '确认关闭'}</button></div></Modal>}
    {closingPanel && <Modal key="close-panel" title="关闭 Panel" onClose={() => setClosingPanel(undefined)}><p>将关闭 Panel「{closingPanel.title}」，其中的终端和 Agent 进程也会结束。</p>{state?.agents.some(a => a.panelId === closingPanel.id && ['running', 'queued'].includes(a.status)) && <p className="inline-warning">这个 Panel 中有 Agent 正在运行。关闭会终止它。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingPanel(undefined)}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closePanel(true)}>{busy ? '关闭中…' : '确认关闭'}</button></div></Modal>}
    {settingsOpen && <Modal key="settings" title="设置" wide={mobile} sheet={mobile} focusInput={false} onClose={() => setSettingsOpen(false)}><div className="settings-page"><BrowserOriginsSettings onToast={setToast} /><PreviewScopeSettings onToast={setToast} /><section className="settings-section"><h3>连接状态</h3><div className="diagnostics"><p><strong>连接</strong><span>{connected ? '已连接' : '正在重连'}</span></p>{state?.capabilities.map(c => <p key={c.kind}><strong>{c.name}</strong><span>{c.available ? '可用' : c.reason || '不可用'}</span></p>)}{running.length > 0 && <p><strong>正在运行</strong><span>{running.length} 个任务</span></p>}</div></section><div className="modal-actions"><button className="secondary-button" onClick={async () => { await api('/api/runtime/refresh', { method: 'POST', body: '{}' }); const snapshot = await api<Snapshot>('/api/state'); setState(snapshot); setToast('已重新检测可用的 Agent'); }}>重新检测</button><button className="primary-button" onClick={() => setSettingsOpen(false)}>完成</button></div></div></Modal>}
    </AnimatePresence>
  </div></MotionConfig>;
}

function SessionRow({ panel, selected, running, canClose, mobile, open, onOpenChange, onSelect, onClose }: {
  panel: Panel; selected: boolean; running: boolean; canClose: boolean; mobile: boolean; open: boolean;
  onOpenChange: (open: boolean) => void; onSelect: () => void; onClose: () => void;
}) {
  const controls = useAnimationControls();
  const draggedAt = useRef(0);
  // The revealed action is 76pt wide; the spring keeps the row attached to the finger.
  useEffect(() => {
    void controls.start({ x: mobile && open ? -76 : 0, transition: { type: 'spring', stiffness: 460, damping: 42 } });
  }, [controls, mobile, open]);
  const time = new Date(panel.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return <div className={`panel-item ${selected ? 'selected' : ''}`}>
    {canClose && <div className="panel-swipe-action"><button type="button" aria-label={`关闭 ${panel.title}`} onClick={onClose} onFocus={() => { if (!open) onOpenChange(true); }}>关闭</button></div>}
    <motion.div className="panel-swipe-content" drag={mobile && canClose ? 'x' : false} dragDirectionLock dragConstraints={{ left: -76, right: 0 }} dragElastic={0.08} dragMomentum={false} style={mobile ? { touchAction: 'pan-y' } : undefined} animate={controls} onDragStart={() => { draggedAt.current = Date.now(); }} onDragEnd={(_, info) => { draggedAt.current = Date.now(); onOpenChange(info.offset.x < -36 || info.velocity.x < -420); }}>
      <button className={`panel-row ${selected ? 'selected' : ''}`} aria-current={selected ? 'page' : undefined} onClick={() => { if (Date.now() - draggedAt.current < 220) return; if (mobile && open) { onOpenChange(false); return; } onSelect(); }}>
        <span className={`panel-state ${running ? 'spinning' : ''}`}>{!running && <Glyph name="check" size={9} />}</span>
        <span className="panel-name">{panel.title}</span>
        <span className={running ? 'running-label' : 'panel-time'}>{running ? '进行中' : time}</span>
      </button>
      {canClose && <button type="button" className="panel-close" aria-label={`关闭 ${panel.title}`} title="关闭 Panel" onClick={onClose}><Glyph name="close" size={12} /></button>}
    </motion.div>
  </div>;
}

function AgentChoices({ capabilities, busy, onChoose }: { capabilities: AgentCapability[]; busy: boolean; onChoose: (kind: Agent['kind']) => void }) {
  return <div className="agent-choices">{capabilities.map(cap => <button key={cap.kind} disabled={!cap.available || busy} title={cap.reason} onClick={() => onChoose(cap.kind)}><span className={`agent-choice-mark ${cap.kind}`}>{cap.kind === 'claude' ? '✳' : cap.kind === 'codex' ? '⌘' : 'π'}</span><span><strong>{cap.name}</strong><small>{cap.available ? '在 Herdr 启动' : cap.reason || '当前不可用'}</small></span><span>→</span></button>)}{!capabilities.length && <p className="field-hint">尚未检测到可用 Agent，请在连接状态中重新检测。</p>}</div>;
}
