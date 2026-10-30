import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { animate, AnimatePresence, motion, MotionConfig, useAnimationControls, useDragControls, useMotionValue, useReducedMotion, useTransform, type PanInfo } from 'motion/react';
import type { Agent, AgentCapability, FileChange, FileEntry, Message, Panel, PanelUi, Project, Snapshot, StateEvent, UiState } from '../shared/types';
import { DEFAULT_PANEL_UI } from '../shared/types';
import { api, getAccessToken, listAgentCommands, setAccessToken, setCsrf } from './api';
import { userErrorText } from './error-copy';
import { KIND_LABELS } from './agent-kind';
import { createRequestId } from './id';
import { applyEvent } from './state';
import { resolveAgentId, resolvePanelId } from './selection';
import { loadToolUi, saveToolUi, toolUiView, type ToolUiView } from './tool-preference';
import { STATUS_TEXT } from './status-copy';
import { attentionAgents, countProjectUnread, countUnread, isUnread, needsAttention } from './unread';
import { childrenOf } from './subagents';
import { useScrimDismiss } from './scrim';
import { modalClassNames, useIsMobile } from './modal';
import { useHistoryDismiss } from './use-history-dismiss';
import { initialMobilePane, projectIsExpanded, sessionRowIsCurrent, shouldPopPane, usesEdgeBackGesture, type MobilePane } from './mobile-pane';
import { usePaneBackDrag } from './use-pane-back-drag';
import { agentDeepLinkTarget, parseAgentDeepLink } from './deep-link';
import { isNetworkError, sameDraft, shouldReportDraftSyncError } from './offline-send';
import { badgeCount, enablePush, setAppBadge, syncPushSubscription } from './push-client';
import { shareText } from './share';
import { ProjectPicker } from './components/ProjectPicker';
import { rememberRecentProject } from './recent-projects';
import { loadKeepKeyboard, saveKeepKeyboard } from './input-preference';
import { AgentMark } from './components/AgentMark';
import { SubagentSwitcher } from './components/SubagentSwitcher';
import { AgentSwitcher } from './components/AgentSwitcher';
import { AttentionBanner } from './components/AttentionBanner';
import { Wordmark } from './components/Wordmark';
import { Startup } from './components/Startup';
import { SettingsPage } from './components/SettingsPage';
import { NoticeStack, useNotices } from './components/Notices';
const FileViewer = lazy(() => import('./components/FileViewer').then(module => ({ default: module.FileViewer })));
import { Conversation } from './components/Conversation';
const Tools = lazy(() => import('./components/Tools').then(module => ({ default: module.Tools })));

type Draft = { text: string; contexts: string[] };
const emptyDraft: Draft = { text: '', contexts: [] };
function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    plus: <path d="M12 5v14M5 12h14" />, close: <path d="m6 6 12 12M18 6 6 18" />, menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    back: <path d="m15 6-6 6 6 6" />,
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />, chevron: <path d="m9 6 6 6-6 6" />,
    panel: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M15 3v18" /></>, branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>, check: <path d="m5 12 4 4L19 6" />, arrow: <path d="M7 17 17 7M7 7h10v10" />,
    gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 8 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
    refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.plus}</svg>;
}
// 主干分支保持安静，工作分支才需要在顶栏和侧栏里被一眼看到。
const quietBranches = new Set(['main', 'master', 'trunk', 'develop', 'development']);
const isWorkBranch = (branch: string) => Boolean(branch) && !quietBranches.has(branch);
/** Show the project path relative to the home directory, the way a repo list does. */
const displayProjectPath = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+/, '~');
const IOS_PAGE_PUSH = { duration: .42, ease: [.32, .72, 0, 1] as [number, number, number, number] };
/** Keep the phone navigation stack and the CSS push transition on the same curve. */
const PANE_EASE = 'cubic-bezier(.32,.72,0,1)';
/** The pane transition is 420ms; keep inline cleanup and history cleanup after it. */
const PANE_SETTLE_MS = 460;

function Modal({ title, children, onClose, wide = false, picker = false, settings = false, alert = false, focusInput = true }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; picker?: boolean; settings?: boolean; alert?: boolean; focusInput?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const dismiss = useScrimDismiss(onClose);
  const dragControls = useDragControls();
  const reducedMotion = useReducedMotion();
  // A dialog only mounts while it is open, so it always owns a history entry.
  useHistoryDismiss(true, onClose);
  // Presentation follows the viewport, so no call site can forget the phone layout.
  const mobile = useIsMobile();
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,[tabindex="0"]') ?? [])];
    // On phones, focusing a field would raise the keyboard before the user asks for it.
    // The picker has no first field; focus the dialog itself rather than the close button.
    if (mobile || picker) ref.current?.focus({ preventScroll: true });
    else ((focusInput ? focusable().find(el => el.tagName === 'INPUT') : undefined) ?? focusable()[0])?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') closeRef.current();
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!ref.current?.contains(document.activeElement) || document.activeElement === ref.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  // On phones a dialog rises from the bottom edge instead of scaling in. Alerts stay centered.
  const sheet = mobile && !alert;
  const draggableSheet = sheet && !wide;
  const sheetDrag = draggableSheet ? {
    drag: 'y' as const,
    dragControls,
    dragListener: false,
    dragSnapToOrigin: true,
    dragConstraints: { top: 0, bottom: 0 },
    dragElastic: { top: 0, bottom: 0.35 },
    onDragEnd: (_: unknown, info: PanInfo) => {
      if (info.offset.y > 90 || info.velocity.y > 600) onClose();
    },
  } : {};
  const enter = sheet ? { opacity: 0, y: '100%' } : { opacity: 0, scale: .97, y: 10 };
  const exit = sheet ? { opacity: 0, y: '100%' } : { opacity: 0, scale: .98, y: 6 };
  // The scrim keeps catching taps until AnimatePresence unmounts it, so the
  // release that closes it can never reach the content underneath.
  // iPhones put Cancel on the leading edge of a sheet and Done on the trailing edge of a full-screen view.
  // The desktop card keeps its corner close button.
  const headerAction = mobile
    ? sheet && !wide
      ? <button type="button" className="modal-nav-action is-leading" onClick={onClose}>取消</button>
      : !alert && <button type="button" className="modal-nav-action is-trailing" onClick={onClose}>完成</button>
    : <button className="icon-button" aria-label="关闭对话框" onClick={onClose}><Glyph name="close" /></button>;
  // Full-screen phone pages read as a navigation push, not a card or sheet:
  // a fixed 420ms decelerating slide. Draggable sheets keep the interruptible spring.
  const pageTransition = mobile && wide && !alert
    ? (reducedMotion ? { duration: 0 } : IOS_PAGE_PUSH)
    : { type: 'spring' as const, stiffness: sheet ? 330 : 420, damping: sheet ? 36 : 34 };
  return <motion.div className="modal-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} {...dismiss}><motion.div initial={enter} animate={{ opacity: 1, scale: 1, y: 0 }} exit={exit} transition={pageTransition} className={modalClassNames({ mobile, wide, alert, picker, settings })} role={alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label={title} ref={ref} tabIndex={-1} {...sheetDrag}><header>{draggableSheet && <div className="modal-sheet-grabber" aria-hidden="true" onPointerDown={event => dragControls.start(event)} />}<h2>{title}</h2>{headerAction}</header>{children}</motion.div></motion.div>;
}

export default function App() {
  const [state, setState] = useState<Snapshot>();
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [offlineVisible, setOfflineVisible] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [bootError, setBootError] = useState('');
  const { notices, reportError, dismiss } = useNotices();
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
  const [agentLaunching, setAgentLaunching] = useState<Agent['kind'] | null>(null);
  const [agentError, setAgentError] = useState('');
  const [copiedProject, setCopiedProject] = useState('');
  const [draftSyncError, setDraftSyncError] = useState('');
  const copiedTimer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<{ project: Project; path: string; line?: number; change?: FileChange }>();
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [menuProject, setMenuProject] = useState('');
  // This view's own selection. It is sent to the server as the default for the next
  // window, but a remote change never moves it (see selection.ts).
  const [localPanelId, setLocalPanelId] = useState('');
  const [localAgents, setLocalAgents] = useState<Record<string, string>>({});
  // The rail (open, tab, width, file) is per device and survives a reload.
  const [localToolUi, setLocalToolUi] = useState<Record<string, ToolUiView>>(loadToolUi);
  // The menu is portalled out of the sidebar, so it anchors to the button's viewport rect.
  // It opens downward unless the button is close to the bottom edge, then flips up.
  const [menuAnchor, setMenuAnchor] = useState<{ top?: number; bottom?: number; right: number }>();
  const [closingProject, setClosingProject] = useState('');
  const [closingPanel, setClosingPanel] = useState<Panel>();
  const [closingAgent, setClosingAgent] = useState<Agent>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [keepKeyboardOpen, setKeepKeyboardOpen] = useState(loadKeepKeyboard);
  function changeKeepKeyboard(next: boolean) { setKeepKeyboardOpen(next); saveKeepKeyboard(next); }
  const [mobile, setMobile] = useState(window.innerWidth < 960);
  // Phones are a two-page navigation stack: the project list is home, the
  // conversation is pushed on top. Desktop keeps the two-pane workbench.
  const [mobilePane, setMobilePane] = useState<MobilePane>(() => initialMobilePane(typeof window === 'undefined' ? '' : location.search));
  // Which project card is open on the phone list. `undefined` follows the
  // active project; `null` means every project is collapsed.
  const [mobileOpenProject, setMobileOpenProject] = useState<string | null | undefined>(undefined);
  const bootRetry = useRef(false);
  const stateRef = useRef(state); stateRef.current = state;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const draftTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const sendIds = useRef(new Map<string, string>());
  /** Messages that failed because the network dropped; retried when it returns. */
  const offlineSends = useRef(new Map<string, { draft: Draft; requestId: string }>());
  const [offlineQueued, setOfflineQueued] = useState<string[]>([]);
  const retryingOffline = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  const listPageRef = useRef<HTMLElement>(null);
  const listDimRef = useRef<HTMLDivElement>(null);
  const paneSettleTimer = useRef<number | undefined>(undefined);
  const paneOpenRef = useRef(false);
  const paneClosingRef = useRef(false);
  const rightRef = useRef<HTMLElement>(null);
  const closingTools = useRef(false);
  const reducedMotion = useReducedMotion();
  // A full-screen panel is navigation, so it uses the same push curve as wide dialogs.
  const pageTransition = reducedMotion ? { duration: 0 } : IOS_PAGE_PUSH;
  const toolsX = useMotionValue(window.innerWidth);
  useEffect(() => { const m = matchMedia('(max-width: 959px)'); const resize = () => setMobile(m.matches); m.addEventListener('change', resize); return () => m.removeEventListener('change', resize); }, []);
  // A brief drop should not flash a bar; a sustained one should be unmistakable.
  useEffect(() => {
    if (connected || !authenticated) { setOfflineVisible(false); return; }
    const timer = setTimeout(() => setOfflineVisible(true), 1000);
    return () => clearTimeout(timer);
  }, [connected, authenticated]);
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
    const snapshot = await api<Snapshot>('/api/state'); setState(snapshot); setDrafts(snapshot.ui.drafts); setAuthenticated(true); setError(''); setBootError('');
  }, []);
  const handleBootFailure = useCallback((error: unknown) => {
    const message = userErrorText(error);
    if (message === '请使用本地访问令牌登录') {
      setAccessToken('');
      setBootError('');
      setError('保存的令牌已失效，请重新输入。');
      return;
    }
    setBootError(message);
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
        } else if (!cancelled) {
          // A stored token plus a transport failure is an offline/reconnect state,
          // not a reason to show the login form and ask for the token again.
          if (getAccessToken()) setBootError(message);
          else setError(message);
        }
      }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [load]);
  // The application shell is cached, so an offline reload can keep retrying
  // without a manual refresh once the network comes back.
  useEffect(() => {
    if (authenticated || !bootError || !getAccessToken()) return;
    const timer = setInterval(() => {
      if (bootRetry.current) return;
      bootRetry.current = true;
      void load().catch(handleBootFailure).finally(() => { bootRetry.current = false; });
    }, 3000);
    return () => clearInterval(timer);
  }, [authenticated, bootError, load, handleBootFailure]);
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
        if (everConnected) void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: draftsRef.current }) }).then(() => setDraftSyncError('')).catch(() => setDraftSyncError('草稿同步失败，请稍后重试'));
        everConnected = true;
      };
      socket.onmessage = event => { try { const change = JSON.parse(event.data) as StateEvent; setState(s => s ? applyEvent(s, change) : s); } catch { reportError('实时事件读取失败，请刷新页面'); } };
      socket.onclose = () => { if (!disposed) { setConnected(false); timer = setTimeout(connect, 1500); } };
      socket.onerror = () => socket?.close();
    }
    const offline = () => { setConnected(false); socket?.close(); };
    const online = () => { clearTimeout(timer); void connect(); };
    window.addEventListener('offline', offline); window.addEventListener('online', online);
    void connect(); return () => { disposed = true; clearTimeout(timer); socket?.close(); window.removeEventListener('offline', offline); window.removeEventListener('online', online); };
  }, [authenticated]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) { setMenuProject(''); setSwipedPanel(''); if (mobile) patchPanelUi({ toolOpen: false }); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  // The shared ui state is the default a new view opens at, not a cursor that drags
  // this view around when a phone or a notification picks another conversation.
  const panelId = state ? resolvePanelId(state.panels, localPanelId, state.ui.activePanelId) : '';
  const panel = state?.panels.find(p => p.id === panelId) ?? state?.panels[0];
  const project = state?.projects.find(p => p.id === panel?.projectId);
  // The rail is this view's own too: a panel opens with the default rail here, and
  // only this device's own remembered choice changes it. The live browser's
  // url/viewport/zoom stay shared because they describe one server-side page.
  const sharedPanelUi = { ...DEFAULT_PANEL_UI, ...state?.ui.panels[panel?.id ?? ''] };
  const panelUi = { ...sharedPanelUi, ...(panel ? localToolUi[panel.id] : undefined) };
  useEffect(() => {
    if (!panel) return;
    // A device that has never seen this panel starts from the default rail, not from
    // whatever another device left open on the server.
    setLocalToolUi(previous => previous[panel.id] ? previous : { ...previous, [panel.id]: toolUiView(DEFAULT_PANEL_UI) });
  }, [panel?.id]);
  useEffect(() => { saveToolUi(localToolUi); }, [localToolUi]);
  // The first snapshot seeds this view; after that its selection is its own.
  const seededPanel = useRef(false);
  useEffect(() => {
    if (!state || seededPanel.current) return;
    // Herdr may still be loading: wait for a snapshot that actually has a panel.
    const seed = resolvePanelId(state.panels, '', state.ui.activePanelId);
    if (!seed) return;
    seededPanel.current = true;
    setLocalPanelId(seed);
  }, [state]);
  useEffect(() => {
    if (!mobile || !panelUi.toolOpen) return;
    const width = window.innerWidth;
    toolsX.set(width);
    const controls = animate(toolsX, 0, pageTransition);
    return () => controls.stop();
  }, [mobile, panelUi.toolOpen, reducedMotion]);
  const peers = state?.agents.filter(a => a.panelId === panel?.id && !a.parentAgentId) ?? [];
  // A panel visited here keeps its own Agent tab, seeded from the shared value once.
  useEffect(() => {
    if (!panel || !peers.length) return;
    setLocalAgents(previous => previous[panel.id] ? previous : { ...previous, [panel.id]: resolveAgentId(peers, undefined, panelUi.activeAgentId) });
  }, [panel?.id, peers.length, panelUi.activeAgentId]);
  const agent = peers.find(a => a.id === resolveAgentId(peers, localAgents[panel?.id ?? ''], panelUi.activeAgentId)) ?? peers[0];
  // The header stack follows the active Agent, so it also follows the selected tab.
  const subagents = childrenOf(state?.agents ?? [], agent?.id);
  const completionSeen = state?.ui.completionSeen ?? {};
  const attentionSeen = state?.ui.attentionSeen ?? {};
  const waiting = attentionAgents(state?.agents ?? [], attentionSeen);
  const unreadCount = (state?.agents ?? []).filter(item => !item.parentAgentId && isUnread(item, completionSeen)).length;
  // The badge is a per-device convenience; unsupported browsers reject silently.
  useEffect(() => {
    void setAppBadge(authenticated ? badgeCount(waiting.length, unreadCount) : 0);
  }, [authenticated, waiting.length, unreadCount]);
  // Re-upload a still-valid browser subscription after a server data reset.
  useEffect(() => {
    if (!authenticated) return;
    void syncPushSubscription(api);
  }, [authenticated]);
  // A rotated push subscription must be recreated; the service worker asks the
  // page because only the page can call PushManager.subscribe.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const resubscribe = (event: MessageEvent) => {
      if (event.data?.type === 'better-herdr:push-resubscribe') void enablePush(api).catch(() => undefined);
    };
    navigator.serviceWorker.addEventListener('message', resubscribe);
    return () => navigator.serviceWorker.removeEventListener('message', resubscribe);
  }, []);
  // A hidden tab is not "looked at": the watermark only advances while the page is visible.
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const sync = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  // stateRef holds the newest watermarks so this effect does not need the whole snapshot in its deps.
  useEffect(() => {
    if (!agent || !pageVisible) return;
    const current = stateRef.current;
    if (!current) return;
    const patch: Partial<UiState> = {};
    if (agent.completedSeq !== undefined && (current.ui.completionSeen[agent.id] ?? -1) < agent.completedSeq) patch.completionSeen = { [agent.id]: agent.completedSeq };
    if (agent.attentionSeq !== undefined && (current.ui.attentionSeen[agent.id] ?? -1) < agent.attentionSeq) patch.attentionSeen = { [agent.id]: agent.attentionSeq };
    if (patch.completionSeen || patch.attentionSeen) void updateUi(patch);
  }, [agent?.id, agent?.completedSeq, agent?.attentionSeq, pageVisible]);
  // Keys re-render App for every draft change. Keep these slices stable so the message list can skip re-parsing.
  const agentId = agent?.id;
  const activeMessages = useMemo(() => state?.messages.filter(message => message.agentId === agentId) ?? [], [state?.messages, agentId]);
  const activeRuns = useMemo(() => state?.runs.filter(run => run.agentId === agentId) ?? [], [state?.runs, agentId]);
  const activePending = useMemo(() => state?.pending.filter(item => item.agentId === agentId) ?? [], [state?.pending, agentId]);
  const detectedCapability = state?.capabilities.find(c => c.kind === agent?.kind);
  const capability = agent?.inputReady === false ? { ...(detectedCapability ?? { kind: agent.kind, name: agent.name, models: [], reasoning: [], commands: [], supportsSubagents: false }), available: false, reason: agent.readOnlyReason } : detectedCapability;
  const herdrConnected = connected && state?.runtime.status === 'ready';
  const running = state?.runs.filter(r => ['running', 'queued'].includes(r.status) && state.agents.some(a => a.id === r.agentId && !a.parentAgentId)) ?? [];
  // On phones the tools panel is a right-hand drawer driven by toolsX; desktop keeps its rail entrance.
  const toolsMotion = { initial: { opacity: 0, x: 24 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: 32 }, transition: { duration: .2 } };
  useEffect(() => {
    if (!createOpen && keepKeyboardOpen && panel && !state?.messages.some(m => m.panelId === panel.id)) {
      const frame = requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="消息"]')?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
  }, [panel?.id, createOpen, keepKeyboardOpen]);
  async function updateUi(patch: Partial<UiState>) {
    setState(s => s ? { ...s, ui: { ...s.ui, ...patch, panels: { ...s.ui.panels, ...patch.panels }, drafts: { ...s.ui.drafts, ...patch.drafts }, lastPanels: { ...s.ui.lastPanels, ...patch.lastPanels }, completionSeen: { ...s.ui.completionSeen, ...patch.completionSeen }, attentionSeen: { ...s.ui.attentionSeen, ...patch.attentionSeen } } } : s);
    try { await api('/api/ui', { method: 'PATCH', body: JSON.stringify(patch) }); } catch { /* Local state already shows the change; the next edit retries the save. */ }
  }
  function patchPanelUi(patch: Partial<PanelUi>) {
    if (!panel) return;
    // The rail moves here first. The shared copy of these fields is kept in step for
    // older tabs still running the previous build, but this view never reads it back.
    setLocalToolUi(previous => ({ ...previous, [panel.id]: toolUiView({ ...panelUi, ...patch }) }));
    void updateUi({ panels: { [panel.id]: { ...sharedPanelUi, ...patch } } });
  }
  // The Agent tab switch is this view's own move before it reaches the shared default.
  function chooseAgent(id: string) { if (!panel) return; setLocalAgents(previous => ({ ...previous, [panel.id]: id })); patchPanelUi({ activeAgentId: id }); }
  function closeTools() {
    if (!panelUi.toolOpen) return;
    if (!mobile) { patchPanelUi({ toolOpen: false }); return; }
    if (closingTools.current) return;
    closingTools.current = true;
    void animate(toolsX, window.innerWidth, pageTransition).finished.then(() => {
      patchPanelUi({ toolOpen: false });
      closingTools.current = false;
    }).catch(() => { closingTools.current = false; });
  }
  // The view moves first; the server copy only matters to the next window that opens.
  async function selectPanel(next: Panel) { setSwipedPanel(''); if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobilePane('conversation'); } setLocalPanelId(next.id); await updateUi({ activePanelId: next.id, lastPanels: { [next.projectId]: next.id } }); }
  // One patch moves the workspace, selects the Agent and clears its wait mark together.
  function jumpToAgent(target: Agent): boolean {
    const current = stateRef.current;
    if (!current) return false;
    const targetPanel = current.panels.find(item => item.id === target.panelId);
    if (!targetPanel) return false;
    // A notification is an explicit request to look at this conversation, so
    // remove anything that would otherwise cover it.
    if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobilePane('conversation'); }
    setSwipedPanel('');
    setCreateOpen(false);
    setAgentPickerOpen(false);
    setPreview(undefined);
    setMenuProject('');
    setClosingProject('');
    setClosingPanel(undefined);
    setClosingAgent(undefined);
    setSettingsOpen(false);
    setLocalPanelId(targetPanel.id);
    setLocalAgents(previous => ({ ...previous, [targetPanel.id]: target.id }));
    void updateUi({
      activePanelId: targetPanel.id,
      lastPanels: { [targetPanel.projectId]: targetPanel.id },
      panels: {
        [targetPanel.id]: { ...DEFAULT_PANEL_UI, ...current.ui.panels[targetPanel.id], activeAgentId: target.id, toolOpen: false },
      },
      ...(target.attentionSeq !== undefined ? { attentionSeen: { [target.id]: target.attentionSeq } } : {}),
    });
    return true;
  }
  // A push notification may arrive before the first snapshot (login) or after it.
  // Keep the id until the workspace can resolve it, then consume the query so a
  // refresh does not reopen an old Agent.
  const jumpToAgentRef = useRef(jumpToAgent);
  jumpToAgentRef.current = jumpToAgent;
  const pendingAgentLink = useRef<string | null>(typeof window === 'undefined' ? null : parseAgentDeepLink(location.search));
  const clearAgentQuery = () => {
    if (typeof window !== 'undefined' && location.search) {
      history.replaceState(history.state, '', location.pathname + location.hash);
    }
  };
  useEffect(() => {
    if (!state) return;
    const agentId = pendingAgentLink.current;
    if (!agentId) return;
    const target = agentDeepLinkTarget(state, agentId);
    // The target can be missing from the first snapshot while Herdr is still
    // loading; keep waiting instead of losing the notification's destination.
    if (!target) return;
    if (!jumpToAgentRef.current(target.agent)) return;
    pendingAgentLink.current = null;
    clearAgentQuery();
  }, [state]);
  useEffect(() => {
    const open = (event: Event) => {
      const agentId = (event as CustomEvent<{ agentId?: string }>).detail?.agentId;
      if (!agentId) return;
      const current = stateRef.current;
      const target = current ? agentDeepLinkTarget(current, agentId) : null;
      if (!target || !jumpToAgentRef.current(target.agent)) {
        pendingAgentLink.current = agentId;
        return;
      }
      pendingAgentLink.current = null;
      clearAgentQuery();
    };
    window.addEventListener('better-herdr:open-agent', open);
    return () => window.removeEventListener('better-herdr:open-agent', open);
  }, []);
  function setOfflineQueueState(target: string, queued: boolean) {
    setOfflineQueued(previous => queued
      ? (previous.includes(target) ? previous : [...previous, target])
      : previous.filter(id => id !== target));
  }
  function changeDraft(next: Draft) {
    if (!agent) return;
    const key = agent.id;
    const queued = offlineSends.current.get(key);
    // Editing means the user no longer wants the old text sent automatically.
    if (queued && !sameDraft(next, queued.draft)) {
      offlineSends.current.delete(key);
      setOfflineQueueState(key, false);
    }
    sendIds.current.delete(key);
    setDrafts(previous => ({ ...previous, [key]: next }));
    clearTimeout(draftTimers.current.get(key));
    draftTimers.current.set(key, setTimeout(() => { draftTimers.current.delete(key); void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [key]: next } }) }).then(() => setDraftSyncError('')).catch(e => { setDraftSyncError(shouldReportDraftSyncError(e, navigator.onLine) ? `草稿未同步：${userErrorText(e)}` : ''); }); }, 250));
  }
  async function submitDraft(target: string, draft: Draft, requestId: string, confirm: boolean): Promise<void> {
    // A sent message leaves the composer the instant you send it: the round-trip must not hold the
    // draft hostage while the text still reads as typed. A failure puts it straight back below.
    const clearDraft = () => {
      clearTimeout(draftTimers.current.get(target));
      draftTimers.current.delete(target);
      setDrafts(previous => ({ ...previous, [target]: emptyDraft }));
      void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [target]: emptyDraft } }) }).catch(() => {});
    };
    if (sameDraft(draftsRef.current[target] ?? emptyDraft, draft)) clearDraft();
    try {
      await api(`/api/agents/${target}/messages`, { method: 'POST', body: JSON.stringify({ content: draft.text, contexts: draft.contexts, requestId, ...(confirm ? { confirm: true } : {}) }) });
    } catch (error) {
      // Restore only when nothing new was typed meanwhile, so a second draft is never clobbered.
      const current = draftsRef.current[target];
      if (!current || (!current.text && !current.contexts.length)) {
        setDrafts(previous => ({ ...previous, [target]: draft }));
        void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [target]: draft } }) }).catch(() => {});
      }
      throw error;
    }
  }
  async function sendTo(target: string, confirm = false): Promise<void> {
    const draft = draftsRef.current[target] ?? emptyDraft;
    const requestId = sendIds.current.get(target) ?? createRequestId();
    sendIds.current.set(target, requestId);
    offlineSends.current.delete(target);
    setOfflineQueueState(target, false);
    try {
      await submitDraft(target, draft, requestId, confirm);
      sendIds.current.delete(target);
    } catch (error) {
      if (isNetworkError(error) && (draft.text.trim() || draft.contexts.length)) {
        // Keep the same requestId so a reconnect can retry idempotently. The composer's
        // status line and the offline bar already say the message is waiting.
        offlineSends.current.set(target, { draft, requestId });
        setOfflineQueueState(target, true);
      }
      throw error;
    }
  }
  async function send(confirm = false): Promise<void> {
    if (!agent) return;
    await sendTo(agent.id, confirm);
  }
  const sendToRef = useRef(sendTo);
  sendToRef.current = sendTo;
  useEffect(() => {
    if (!authenticated) return;
    const retry = () => {
      if (retryingOffline.current || typeof navigator === 'undefined' || !navigator.onLine) return;
      const entries = [...offlineSends.current.entries()];
      if (!entries.length) return;
      retryingOffline.current = true;
      void (async () => {
        for (const [target, entry] of entries) {
          const current = draftsRef.current[target] ?? emptyDraft;
          if (!sameDraft(current, entry.draft)) {
            offlineSends.current.delete(target);
            setOfflineQueueState(target, false);
            continue;
          }
          try {
            await sendToRef.current(target);
          } catch {
            // Still offline: keep the entry and wait for the next online/reconnect event.
            if (navigator.onLine) break;
          }
        }
      })().finally(() => { retryingOffline.current = false; });
    };
    window.addEventListener('online', retry);
    const timer = setInterval(retry, 3000);
    if (connected) retry();
    return () => {
      window.removeEventListener('online', retry);
      clearInterval(timer);
    };
  }, [authenticated, connected]);
  /** Store a pasted or picked attachment beside the project; the draft references it as a context path. */
  async function uploadFile(target: string, file: File) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('无法读取文件'));
      reader.readAsDataURL(file);
    });
    const result = await api<{ path: string; relativePath: string }>(`/api/agents/${target}/attachments`, { method: 'POST', body: JSON.stringify({ name: file.name, content_type: file.type, data_base64: dataUrl.slice(dataUrl.indexOf(',') + 1) }) });
    return result.relativePath;
  }
  async function createProject(path: string) {
    setBusy(true); setError('');
    try {
      const opened = await api<{ project: Project; panel?: Panel }>('/api/projects', { method: 'POST', body: JSON.stringify({ path }) });
      // Landing in the project is the point of the action, so this view follows the new panel.
      if (opened.panel) {
        setLocalPanelId(opened.panel.id);
        if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobilePane('conversation'); }
      }
      rememberRecentProject(opened.project.name, opened.project.path);
      setCreateOpen(false);
    }
    catch (e) { setError(userErrorText(e)); } finally { setBusy(false); }
  }
  async function addAgent(kind: Agent['kind'], config: { model?: string; reasoning?: string } = {}) {
    if (!panel) return;
    setBusy(true);
    setAgentError('');
    setAgentLaunching(kind);
    try {
      // The new tab appears selected as soon as the server answers; that is the confirmation.
      const created = await api<Agent>(`/api/panels/${panel.id}/agents`, { method: 'POST', body: JSON.stringify({ kind, ...config }) });
      setLocalAgents(previous => ({ ...previous, [panel.id]: created.id }));
      setAgentPickerOpen(false);
    } catch (e) {
      // The picker is still on screen, so the failure belongs beside the option that caused it.
      setAgentError(userErrorText(e));
    } finally { setAgentLaunching(null); setBusy(false); }
  }
  async function newPanel(projectId: string) {
    setMenuProject('');
    try {
      const created = await api<Panel>(`/api/projects/${projectId}/panels`, { method: 'POST', body: '{}' });
      setLocalPanelId(created.id);
      setSwipedPanel('');
      if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobilePane('conversation'); }
    } catch (e) { reportError(userErrorText(e)); }
  }
  async function shareProject(target: Project) {
    const outcome = await shareText({ title: target.name, text: target.path }).catch(() => 'unavailable' as const);
    if (outcome === 'shared' || outcome === 'cancelled') { setMenuProject(''); return; }
    // Web Share is unavailable on this device, so fall back to copying the path and
    // confirm on the menu row itself instead of raising a banner.
    await copyProjectPath(target);
  }
  async function copyProjectPath(target: Project) {
    try {
      await navigator.clipboard.writeText(target.path);
      setCopiedProject(target.id);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => {
        setCopiedProject('');
        setMenuProject(current => current === target.id ? '' : current);
      }, 1400);
    } catch { reportError('无法复制路径，请在项目表单中查看'); }
  }
  async function closeProject(force: boolean) {
    setBusy(true);
    try { await api(`/api/projects/${closingProject}`, { method: 'DELETE', body: JSON.stringify({ force }) }); if (mobile && mobileOpenProject === closingProject) setMobileOpenProject(undefined); setClosingProject(''); } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  async function closePanel(force: boolean) {
    if (!closingPanel) return;
    setBusy(true);
    try { await api(`/api/panels/${closingPanel.id}`, { method: 'DELETE', body: JSON.stringify({ force }) }); setClosingPanel(undefined); } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  async function closeAgent() {
    if (!closingAgent) return;
    setBusy(true);
    const panelId = closingAgent.panelId;
    try {
      await api(`/api/agents/${closingAgent.id}`, { method: 'DELETE', body: JSON.stringify({ force: true }) });
      // Dropping the view's choice lets the server's neighbour take over on the next render.
      setLocalAgents(previous => { const next = { ...previous }; delete next[panelId]; return next; });
      setClosingAgent(undefined);
    } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  async function refreshCapabilities() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await api('/api/runtime/refresh', { method: 'POST', body: '{}' });
      const snapshot = await api<Snapshot>('/api/state');
      setState(snapshot);
      // The connection list below already shows the fresh result.
    } catch (e) { reportError(userErrorText(e)); }
    finally { setRefreshing(false); }
  }
  const openFile = useCallback((input: string, change?: FileChange) => {
    if (!project) return;
    let path = input.replace(/^file:\/\//, '');
    try { path = decodeURIComponent(path); } catch { /* Keep literal file names. */ }
    const suffix = path.match(/(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?|#line=(\d+))$/i);
    const changeLine = change?.located !== false ? change?.hunks.find(hunk => hunk.newStart > 0)?.newStart : undefined;
    const line = suffix ? Number(suffix[1] || suffix[2] || suffix[3]) : changeLine;
    if (suffix) path = path.slice(0, suffix.index);
    if (path.startsWith(project.path + '/')) path = path.slice(project.path.length + 1);
    // Absolute paths are forwarded to the server, which decides by the preview scope setting.
    // A path with `..` is rejected silently: these links are generated by us, so this only
    // guards against a malformed one and has nowhere useful to report it.
    if (path.split('/').includes('..')) return;
    setPreview({ project, path: path.replace(/^\.\//, ''), line, ...(change ? { change } : {}) });
  }, [project]);
  async function loadEarlier(agentId: string) {
    const before = stateRef.current?.agents.find(item => item.id === agentId)?.history?.cursor;
    if (!before) return;
    // On failure the conversation shows an inline "加载失败，点击重试" above the first message.
    const page = await api<{ messages: Message[]; cursor: number; hasMore: boolean }>(`/api/agents/${encodeURIComponent(agentId)}/history?before=${before}`);
    setState(current => {
      if (!current) return current;
      const seen = new Set(current.messages.map(message => message.id));
      const messages = [...page.messages.filter(message => !seen.has(message.id)), ...current.messages];
      return { ...current, messages, agents: current.agents.map(item => item.id === agentId ? { ...item, history: { cursor: page.cursor, hasMore: page.hasMore } } : item) };
    });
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
  // Dialogs own focus and the tab loop themselves. This only covers the tools rail.
  useEffect(() => {
    if (!mobile || !panelUi.toolOpen || createOpen || closingProject || settingsOpen || agentPickerOpen || preview) return;
    const overlay = rightRef.current;
    if (!overlay) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => overlay.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { cancelAnimationFrame(frame); if (previous?.isConnected) previous.focus(); };
  }, [mobile, panelUi.toolOpen, createOpen, closingProject, settingsOpen, agentPickerOpen, preview]);
  useEffect(() => {
    const trap = (event: KeyboardEvent) => {
      if (createOpen || closingProject || settingsOpen || agentPickerOpen || preview) return;
      const overlay = mobile && panelUi.toolOpen ? rightRef.current : null;
      if (!overlay || event.key !== 'Tab') return;
      const items = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]')]; const first = items[0], last = items.at(-1);
      if (!overlay.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first?.focus(); } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    };
    document.addEventListener('keydown', trap); return () => document.removeEventListener('keydown', trap);
  }, [mobile, panelUi.toolOpen, createOpen, closingProject, settingsOpen, agentPickerOpen, preview]);
  const toolsVisible = panelUi.toolOpen;
  const overlayOpen = Boolean(createOpen || closingProject || closingPanel || closingAgent || settingsOpen || agentPickerOpen || preview || menuProject);
  const conversationOpen = mobile && mobilePane === 'conversation';
  paneOpenRef.current = conversationOpen;
  function blurActiveElement() {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  // A drag writes inline transforms; any exit that is not a drag settle must
  // clear them first, or a quick back press would show the frozen offset.
  function clearPaneDrag() {
    window.clearTimeout(paneSettleTimer.current);
    paneClosingRef.current = false;
    for (const element of [mainRef.current, listPageRef.current, listDimRef.current]) {
      if (!element) continue;
      element.style.transition = '';
      element.style.transform = '';
      element.style.opacity = '';
    }
  }
  // Leaving the conversation also drops the composer's focus so iOS puts the
  // keyboard away before the list page is revealed.
  function leaveConversation() {
    // A drag close already owns the transition; do not clear its inline
    // transforms while the class is still on the conversation page.
    if (paneOpenRef.current) { paneSettle(false); return; }
    if (paneClosingRef.current) { setMobilePane('list'); return; }
    clearPaneDrag();
    blurActiveElement();
    setMobilePane('list');
  }
  // Safari and Android already animate the system back navigation. Snap the
  // internal stack instead of running a second exit animation underneath it.
  function closeConversationFromHistory() {
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    window.clearTimeout(paneSettleTimer.current);
    paneOpenRef.current = false;
    paneClosingRef.current = false;
    if (main) { main.style.transition = 'none'; main.style.transform = 'translate3d(100%, 0, 0)'; }
    if (list) { list.style.transition = 'none'; list.style.transform = 'translate3d(0, 0, 0)'; }
    if (dim) { dim.style.transition = 'none'; dim.style.opacity = '0'; }
    blurActiveElement();
    setMobilePane('list');
    // Drop the inline closed state only after React has switched the classes.
    // Opening another conversation cancels this through clearPaneDrag().
    paneSettleTimer.current = window.setTimeout(() => {
      paneSettleTimer.current = undefined;
      clearPaneDrag();
    }, PANE_SETTLE_MS);
  }
  // System back closes the topmost overlay instead of leaving the app. These
  // run before the early returns so the hook order stays stable while loading.
  useHistoryDismiss(Boolean(menuProject), () => setMenuProject(''));
  // The conversation page owns one entry below any overlay, so system back
  // closes sheets first and then returns to the project list.
  useHistoryDismiss(conversationOpen, closeConversationFromHistory, PANE_SETTLE_MS + 20);
  // The portalled menu is anchored to a viewport rect; a resize would leave it detached.
  useEffect(() => {
    if (!menuProject) return;
    const dismiss = () => setMenuProject('');
    window.addEventListener('resize', dismiss);
    return () => window.removeEventListener('resize', dismiss);
  }, [menuProject]);
  useHistoryDismiss(Boolean(panelUi.toolOpen), closeTools);
  // The phone conversation page and the list below it stay mounted. The edge
  // drag writes inline transforms on the main thread; release hands the same
  // curve back to CSS, exactly like the old drawer's close gesture.
  function paneStart() {
    window.clearTimeout(paneSettleTimer.current);
    paneClosingRef.current = false;
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    main.style.transition = 'none';
    list.style.transition = 'none';
    if (dim) dim.style.transition = 'none';
  }
  function paneMove(offset: number) {
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    const width = main.offsetWidth || window.innerWidth || 1;
    const progress = Math.min(1, Math.max(0, offset / width));
    main.style.transform = `translate3d(${offset}px, 0, 0)`;
    list.style.transform = `translate3d(${-28 + 28 * progress}%, 0, 0)`;
    if (dim) dim.style.opacity = String(1 - progress);
  }
  function paneSettle(open: boolean) {
    // A late cancel/end can arrive after the pane already closed. Never let it
    // write the open transform over the list, and never reverse a close midway.
    if (open && (paneClosingRef.current || !paneOpenRef.current)) return;
    if (!open) { paneOpenRef.current = false; paneClosingRef.current = true; }
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    const width = main.offsetWidth || window.innerWidth || 1;
    main.style.transition = `transform .42s ${PANE_EASE}`;
    list.style.transition = `transform .42s ${PANE_EASE}`;
    main.style.transform = open ? 'translate3d(0, 0, 0)' : `translate3d(${width}px, 0, 0)`;
    list.style.transform = open ? 'translate3d(-28%, 0, 0)' : 'translate3d(0, 0, 0)';
    if (dim) {
      dim.style.transition = `opacity .42s ${PANE_EASE}`;
      dim.style.opacity = open ? '1' : '0';
    }
    window.clearTimeout(paneSettleTimer.current);
    paneSettleTimer.current = window.setTimeout(() => {
      paneClosingRef.current = false;
      for (const element of [main, list, dim]) {
        if (!element) continue;
        element.style.transition = '';
        element.style.transform = '';
        element.style.opacity = '';
      }
    }, PANE_SETTLE_MS);
    if (!open) {
      blurActiveElement();
      setMobilePane('list');
    }
  }
  usePaneBackDrag({
    target: mainRef,
    enabled: conversationOpen && usesEdgeBackGesture() && !panelUi.toolOpen && !overlayOpen,
    edge: 24,
    onStart: paneStart,
    onMove: paneMove,
    onEnd: (offset, velocity) => paneSettle(!shouldPopPane(offset, mainRef.current?.offsetWidth ?? window.innerWidth, velocity)),
    onCancel: () => paneSettle(true),
  });
  function openProjectMenu(projectId: string, trigger: HTMLElement) {
    if (menuProject === projectId) { setMenuProject(''); return; }
    const rect = trigger.getBoundingClientRect();
    const right = window.innerWidth - rect.right;
    const room = window.innerHeight - rect.bottom;
    setMenuAnchor(room < 180 ? { bottom: window.innerHeight - rect.top + 4, right } : { top: rect.bottom + 4, right });
    setCopiedProject('');
    setMenuProject(projectId);
  }
  const connectionStatus = (
    <button className={`connection-status ${herdrConnected ? '' : 'offline'}`} onClick={() => setSettingsOpen(true)} title="设置" aria-label={`设置，Herdr ${herdrConnected ? '已连接' : '未连接'}`}><i /><span>{herdrConnected ? 'Herdr 已连接' : 'Herdr 未连接'}</span><Glyph name="gear" size={13} /></button>
  );
  if (loading) return <Startup />;
  if (!authenticated && bootError) return <div className="startup"><div className="login-card boot-reconnect"><Wordmark /><h1>正在重新连接</h1><p>{bootError}</p><button className="primary-button" disabled={busy} onClick={() => { setBusy(true); setBootError(''); void load().catch(handleBootFailure).finally(() => setBusy(false)); }}>{busy ? '重试中…' : '立即重试'}</button><button className="secondary-button" onClick={() => { setAccessToken(''); setBootError(''); setError(''); }}>使用其他令牌</button></div></div>;
  if (!authenticated) return <div className="startup"><div className="login-card"><Wordmark /><h1>连接你的工作台</h1><p>输入本地服务提供的访问令牌。</p><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token }) }); setAccessToken(token); await load(); } catch (e) { setError(userErrorText(e)); } finally { setBusy(false); } }}><label htmlFor="access-token">访问令牌</label><input id="access-token" type="password" value={token} autoComplete="off" onChange={e => setToken(e.target.value)} required />{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy || !token.trim()}>{busy ? '连接中…' : '连接工作台'}</button></form></div></div>;
  return <MotionConfig reducedMotion="user" transition={{ duration: .2, ease: [.22, 1, .36, 1] }}><div className={`workbench${conversationOpen ? ' is-conversation' : ''}`}>
    <aside ref={listPageRef} className={`sidebar${mobile ? ' mobile-list-page' : ''}`} aria-label="项目与会话" inert={mobile && mobilePane === 'conversation'} aria-hidden={mobile && mobilePane === 'conversation' ? true : undefined}>
      {mobile
        ? <div className="list-heading">
            <div className="list-title-row">
              <h1>项目</h1>
              <button type="button" className="list-new-project" aria-label="新建项目" title="新建项目" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={20} /></button>
            </div>
            <p>{state?.projects.length ?? 0} 个项目 · {state?.panels.length ?? 0} 个会话{running.length > 0 && <>{' '}<span className="list-running"><i aria-hidden="true" />{running.length} 个进行中</span></>}</p>
          </div>
        : <div className="brand-line"><Wordmark /></div>}
      {!mobile && <button className="new-project" onClick={() => { setError(''); setCreateOpen(true); }}><span className="new-project-icon"><Glyph name="plus" /></span><span>新建项目</span><kbd>本地项目</kbd></button>}
      {!mobile && <div className="threads-heading"><span>会话</span>{running.length > 0 && <span className="running-summary"><i />{running.length} 进行中</span>}</div>}
      <nav className="project-list" aria-label="项目列表">
        {state?.projects.map(p => {
          const panels = state.panels.filter(t => t.projectId === p.id);
          const collapsed = state.ui.collapsed.includes(p.id);
          // Phones show one project at a time: the active one opens by default,
          // and tapping another project closes the previous card.
          const expanded = mobile ? projectIsExpanded(mobileOpenProject, p.id, project?.id) : !collapsed;
          const projectRunning = running.some(r => panels.some(t => t.id === r.panelId));
          const projectUnread = countProjectUnread(state.agents, state.panels, p.id, completionSeen);
          return <section className="project-group" key={p.id}>
            <div className="project-heading">
              <button className="project-toggle" aria-expanded={expanded} onClick={() => {
                if (mobile) {
                  setMenuProject('');
                  setSwipedPanel('');
                  setMobileOpenProject(expanded ? null : p.id);
                  return;
                }
                void updateUi({ collapsed: collapsed ? state.ui.collapsed.filter(x => x !== p.id) : [...state.ui.collapsed, p.id] });
              }}>
                {mobile
                  ? <span className="project-tile" aria-hidden="true"><Glyph name="folder" size={18} /></span>
                  : <><span className={`chevron ${expanded ? 'expanded' : ''}`}><Glyph name="chevron" size={12} /></span><Glyph name="folder" size={15} /></>}
                <span className="project-text">
                  <span className="project-title-line">
                    <span className="project-name">{p.name}</span>
                    {projectUnread > 0 && <i className="unread-dot" role="img" aria-label={`${projectUnread} 个已完成未读`} />}
                    {projectRunning && <i className="project-running" aria-label="有任务进行中" />}
                  </span>
                  {mobile && <span className="project-subline"><span className="project-path">{displayProjectPath(p.path)}</span><span className="project-count">{panels.length} 个会话</span></span>}
                </span>
                {!mobile && <span className="project-count">{panels.length}</span>}
                {mobile && <span className={`project-chevron ${expanded ? 'is-open' : ''}`} aria-hidden="true"><Glyph name="chevron" size={12} /></span>}
              </button>
              {!mobile && <>
                <button className="project-action project-new" title="新建会话" aria-label={`在 ${p.name} 新建会话`} onClick={() => void newPanel(p.id)}><Glyph name="plus" size={14} /></button>
                <button className="project-action project-more" title="项目操作" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={event => openProjectMenu(p.id, event.currentTarget)}><Glyph name="more" size={15} /></button>
              </>}
            </div>
            {menuProject === p.id && createPortal(<><button className="menu-scrim" aria-label="关闭项目菜单" onClick={() => setMenuProject('')} /><div className="project-menu" role="menu" aria-label={`${p.name} 项目操作`} style={mobile ? undefined : { top: menuAnchor?.top, bottom: menuAnchor?.bottom, right: menuAnchor?.right }}><div className="action-sheet-group"><span className="action-sheet-title">{p.name}</span><button role="menuitem" onClick={() => void newPanel(p.id)}>新建会话</button><button role="menuitem" onClick={() => void shareProject(p)}>分享项目路径</button><button role="menuitem" onClick={() => void copyProjectPath(p)}>{copiedProject === p.id ? '已复制' : '复制路径'}</button><button role="menuitem" disabled={state.projects.length <= 1} className="danger-text" onClick={() => { setMenuProject(''); setClosingProject(p.id); }}>关闭项目{state.projects.length <= 1 ? '（至少保留一个）' : ''}</button></div><button className="action-sheet-cancel" role="menuitem" onClick={() => setMenuProject('')}>取消</button></div></>, document.body)}
            <AnimatePresence initial={false}>{expanded && <motion.div className="panel-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>{panels.map(pnl => <SessionRow key={pnl.id} panel={pnl} selected={sessionRowIsCurrent(mobile, panel?.id === pnl.id)} running={running.some(r => r.panelId === pnl.id)} unread={countUnread(state.agents, pnl.id, completionSeen)} attention={state.agents.some(item => item.panelId === pnl.id && !item.parentAgentId && needsAttention(item, attentionSeen))} canClose={panels.length > 1} mobile={mobile} open={swipedPanel === pnl.id} onOpenChange={open => setSwipedPanel(open ? pnl.id : '')} onSelect={() => void selectPanel(pnl)} onClose={() => setClosingPanel(pnl)} />)}{mobile && <div className="project-actions"><button type="button" className="project-add" onClick={() => void newPanel(p.id)}><Glyph name="plus" size={15} />新建会话</button><button type="button" className="project-actions-more" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={event => openProjectMenu(p.id, event.currentTarget)}><Glyph name="more" size={15} /></button></div>}</motion.div>}</AnimatePresence>
          </section>;
        })}
        {!state?.projects.length && (mobile
          ? <div className="list-empty"><span className="list-empty-icon"><Glyph name="folder" size={26} /></span><strong>还没有项目</strong><p>接入一个本地目录，开始协作。</p><button type="button" className="list-empty-action" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={15} />接入第一个项目</button></div>
          : <div className="navigation-empty">你的项目会显示在这里。<br />接入一个本地目录，开始协作。</div>)}
      </nav>
      {mobile
        ? <div className="list-footer">
            <span className={`connection-line ${herdrConnected ? '' : 'offline'}`}><i aria-hidden="true" />{herdrConnected ? 'Herdr 已连接' : 'Herdr 未连接'}</span>
            <button type="button" className="list-settings-link" onClick={() => setSettingsOpen(true)} aria-label="设置" title="设置"><Glyph name="gear" size={15} /><span>设置</span></button>
          </div>
        : connectionStatus}
      {mobile && <div ref={listDimRef} className="mobile-list-dim" aria-hidden="true" />}
    </aside>
    <main className={`main-workspace${mobile ? ' mobile-conversation-page' : ''}`} ref={mainRef} tabIndex={mobile ? -1 : undefined} inert={mobile && mobilePane === 'list'} aria-hidden={mobile && mobilePane === 'list' ? true : undefined}>
      <header className="topbar" inert={mobile && panelUi.toolOpen}><button className="icon-button mobile-only" aria-label="返回项目列表" onClick={leaveConversation}><Glyph name="back" /></button><div className="title-group"><h1>{panel?.title ?? '你的 Agent 工作台'}</h1>{panel && <span className={`branch-label ${panel.branch ? (isWorkBranch(panel.branch) ? 'is-work' : '') : 'is-empty'}`} title={panel.branch ? `Git 分支：${panel.branch}` : '这个目录没有关联 Git 仓库'}><Glyph name="branch" size={11} /><span className="branch-name">{panel.branch || '未关联 Git 分支'}</span></span>}</div>{mobile && panel && project && subagents.length > 0 && <SubagentSwitcher key={`${panel.id}:${agent?.id ?? ''}`} subagents={subagents} messages={state?.messages ?? []} runs={state?.runs ?? []} project={project} onOpenFile={openFile} />}{panel && <button className="icon-button" title="添加 Agent" aria-label="添加 Agent" onClick={() => { setAgentError(''); setAgentPickerOpen(true); }}><Glyph name="plus" /></button>}{panel && <button className={`icon-button ${panelUi.toolOpen ? 'active' : ''}`} title={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-label={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-expanded={panelUi.toolOpen} onClick={() => { if (panelUi.toolOpen) closeTools(); else patchPanelUi({ toolOpen: true }); }}><Glyph name="panel" /></button>}</header>
      <AttentionBanner agents={waiting} projects={state?.projects ?? []} panels={state?.panels ?? []} onJump={jumpToAgent} />
      {offlineVisible && <div className="offline-notice" role="status"><i aria-hidden="true" /><span>离线，正在重连…</span><span className="offline-notice-hint">草稿会保留</span></div>}
      <div className="workspace-body">
        <section className="conversation-column" aria-label="Agent 对话" inert={mobile && panelUi.toolOpen}>
          {connected && state?.runtime.status !== 'ready' && <div className="herdr-notice is-offline" role="status">Herdr 连接已断开，正在重连…</div>}
          {peers.length > 1 && (mobile ? <AgentSwitcher key={panel?.id} agents={peers} activeId={agent?.id ?? ''} completionSeen={completionSeen} attentionSeen={attentionSeen} onSelect={id => chooseAgent(id)} onCloseAgent={item => setClosingAgent(item)} /> : <div className="agent-tabs" role="tablist" aria-label="Agent" data-edge-swipe="ignore">{peers.map(a => {
            const unread = isUnread(a, completionSeen);
            const attention = needsAttention(a, attentionSeen);
            const label = [STATUS_TEXT[a.status], unread ? '未读' : '', attention ? '等待你的回答' : ''].filter(Boolean).join('，');
            return <div key={a.id} className={`agent-tab${agent?.id === a.id ? ' active' : ''}`} role="presentation"><button id={`agent-${a.id}`} role="tab" aria-selected={agent?.id === a.id} aria-label={`${KIND_LABELS[a.kind] ?? a.kind}：${a.name}，${label}`} title={`${KIND_LABELS[a.kind] ?? a.kind} · ${a.name} · ${label}`} className="agent-tab-switch" onClick={() => chooseAgent(a.id)}><span className="agent-kind" aria-hidden="true"><AgentMark kind={a.kind} size={14} /></span><span className="agent-tab-name">{a.name}</span>{attention && <i className="attention-dot" aria-hidden="true" />}{unread && <i className="unread-dot" aria-hidden="true" />}<span className={`agent-dot ${a.status}`} aria-hidden="true" /><span className="agent-status-text">{STATUS_TEXT[a.status]}</span></button><button type="button" className="agent-tab-close" aria-label={`关闭 ${a.name} 标签页`} title="关闭标签页" onClick={() => setClosingAgent(a)}><Glyph name="close" size={11} /></button></div>;
          })}</div>)}
          {agent && panel ? <Conversation key={agent.id} agent={agent} messages={activeMessages} runs={activeRuns} capability={capability} draft={drafts[agent.id] ?? emptyDraft} connected={herdrConnected} offlineQueued={offlineQueued.includes(agent.id)} draftSyncError={draftSyncError} keepKeyboardOpen={keepKeyboardOpen} onDraft={changeDraft} onSend={send} onUploadFile={file => uploadFile(agent.id, file)} onStop={async runId => { await api(`/api/runs/${runId}/stop`, { method: 'POST', body: '{}' }); }} onRetry={async runId => { await api(`/api/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({ requestId: createRequestId() }) }); }} onAnswer={async input => { await api(`/api/agents/${agent.id}/input`, { method: 'POST', body: JSON.stringify(input) }); }} pending={activePending} onPendingSend={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/send`, { method: 'POST', body: '{}' }); }} onPendingDiscard={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/discard`, { method: 'POST', body: '{}' }); }} onConfigure={patch => api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify(patch) }).then(() => undefined)} onOpenFile={openFile} searchFiles={query => api<FileEntry[]>(`/api/projects/${project!.id}/search?q=${encodeURIComponent(query)}`)} listProjectFiles={path => api<FileEntry[]>(`/api/projects/${project!.id}/files?path=${encodeURIComponent(path)}`)} suggestionsDismissed={state!.ui.suggestionsDismissed.includes(panel.id)} onDismissSuggestions={() => void updateUi({ suggestionsDismissed: [...state!.ui.suggestionsDismissed, panel.id] })} onLoadEarlier={() => loadEarlier(agent.id)} listCommands={listAgentCommands} /> : panel ? <div className="agent-welcome view-enter"><span className="eyebrow">{project?.name}</span><h2>启动一个 Agent。</h2><p>当前会话还没有 Agent。启动后，它的对话会显示在这里。</p><AgentChoices capabilities={state!.capabilities} busy={busy} launching={agentLaunching} error={agentError} onChoose={kind => void addAgent(kind)} /></div> : <div className="welcome"><div className="welcome-symbol"><Glyph name="folder" size={30} /></div><p className="eyebrow">给好想法留一点空间</p><h2>把项目放在手边，<br />让工作向前。</h2><p>多项目并行，多个 Agent 协作。<br />对话、文件和项目预览，在同一个工作台。</p><button className="primary-button" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={16} />接入第一个项目</button><span className="local-note">本地优先 · 文件保留在你的机器上</span></div>}
        </section>
        <AnimatePresence initial={false}>{toolsVisible && project && panel && <motion.aside initial={mobile ? false : toolsMotion.initial} animate={mobile ? undefined : toolsMotion.animate} exit={mobile ? undefined : toolsMotion.exit} transition={mobile ? undefined : toolsMotion.transition} ref={rightRef} className="right-tools" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined} aria-label="工具面板" style={{ '--tool-width': `${panelUi.toolWidth}px`, ...(mobile ? { x: toolsX } : {}) } as React.CSSProperties}><div className="resize-handle" role="separator" tabIndex={0} aria-label="调整工具面板宽度" aria-orientation="vertical" aria-valuemin={280} aria-valuemax={720} aria-valuenow={panelUi.toolWidth} onPointerDown={resizeRight} onDoubleClick={() => patchPanelUi({ toolWidth: 420 })} onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); patchPanelUi({ toolWidth: Math.min(720, Math.max(280, panelUi.toolWidth + (e.key === 'ArrowLeft' ? 20 : -20))) }); } }} />{panelUi.toolOpen ? <Suspense fallback={<div className="tools-notice" role="status">正在打开工具面板…</div>}><Tools project={project} panel={panel} agent={agent} agents={state!.agents} messages={state!.messages} runs={state!.runs} ui={panelUi} onUi={patchPanelUi} onClose={closeTools} onOpenFile={openFile} mobile={mobile} /></Suspense> : <div className="tools-drag-shell" aria-hidden="true" />}</motion.aside>}</AnimatePresence>
      </div>
    </main>
    <NoticeStack notices={notices} mobile={mobile} inset={!mobile && toolsVisible && panel ? panelUi.toolWidth : 0} onDismiss={dismiss} />
    <AnimatePresence>
    {createOpen && <Modal key="create" title="新建项目" picker onClose={() => { setCreateOpen(false); setError(''); }}><ProjectPicker busy={busy} error={error} projects={state?.projects ?? []} activeProjectId={project?.id} onSubmit={createProject} onClearError={() => setError('')} onCancel={() => { setCreateOpen(false); setError(''); }} /></Modal>}
    {agentPickerOpen && <Modal key="agents" title="添加 Agent" onClose={() => setAgentPickerOpen(false)}><p className="form-description">在当前会话中添加一个 Agent，已有 Agent 不受影响。</p><AgentChoices capabilities={state!.capabilities} busy={busy} launching={agentLaunching} error={agentError} onChoose={kind => void addAgent(kind)} /></Modal>}
    {preview && <Modal key="file-preview" wide title={preview.path.split('/').at(-1) || '文件预览'} onClose={() => setPreview(undefined)}><Suspense fallback={<p role="status">正在打开文件…</p>}><FileViewer project={preview.project} path={preview.path} line={preview.line} change={preview.change} onOpenFile={openFile} /></Suspense></Modal>}
    {closingProject && <Modal key="close-project" alert title="关闭项目" onClose={() => setClosingProject('')}><p>将关闭项目「{state?.projects.find(p => p.id === closingProject)?.name}」及其所有会话。磁盘上的文件会保留。</p>{running.some(r => state?.panels.some(p => p.id === r.panelId && p.projectId === closingProject)) && <p className="inline-warning">关闭项目会立即终止仍在运行的 Agent。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingProject('')}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closeProject(true)}>{busy ? '关闭中…' : '关闭项目'}</button></div></Modal>}
    {closingPanel && <Modal key="close-panel" alert title="关闭会话" onClose={() => setClosingPanel(undefined)}><p>将关闭会话「{closingPanel.title}」，其中的终端和 Agent 也会一并关闭。</p>{state?.agents.some(a => a.panelId === closingPanel.id && ['running', 'queued'].includes(a.status)) && <p className="inline-warning">关闭会话会立即终止仍在运行的 Agent。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingPanel(undefined)}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closePanel(true)}>{busy ? '关闭中…' : '关闭会话'}</button></div></Modal>}
    {closingAgent && <Modal key="close-agent" alert title={mobile ? '关闭 Agent' : '关闭 Agent 标签页'} onClose={() => setClosingAgent(undefined)}><p>将关闭「{closingAgent.name}」，它的终端进程也会结束。</p>{['running', 'queued'].includes(state?.agents.find(a => a.id === closingAgent.id)?.status ?? closingAgent.status) && <p className="inline-warning">这个 Agent 正在运行，关闭会立即终止它。</p>}<div className="modal-actions"><button className="secondary-button" onClick={() => setClosingAgent(undefined)}>取消</button><button className="danger-button" disabled={busy} onClick={() => void closeAgent()}>{busy ? '关闭中…' : mobile ? '关闭 Agent' : '关闭标签页'}</button></div></Modal>}
    {settingsOpen && <Modal key="settings" title="设置" wide={mobile} settings focusInput={false} onClose={() => setSettingsOpen(false)}><SettingsPage connected={connected} capabilities={state?.capabilities ?? []} runningCount={running.length} refreshing={refreshing} onRefresh={() => void refreshCapabilities()} keepKeyboardOpen={keepKeyboardOpen} onKeepKeyboardChange={changeKeepKeyboard} /></Modal>}
    </AnimatePresence>
  </div></MotionConfig>;
}

function SessionRow({ panel, selected, running, unread, attention, canClose, mobile, open, onOpenChange, onSelect, onClose }: {
  panel: Panel; selected: boolean; running: boolean; unread: number; attention: boolean; canClose: boolean; mobile: boolean; open: boolean;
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
        <span className={`panel-state ${running ? 'spinning' : ''}`} role="img" aria-label={running ? '进行中' : '已完成'}>{!running && <Glyph name="check" size={9} />}</span>
        <span className="panel-text">
          <span className="panel-title-line">
            <span className="panel-name">{panel.title}</span>
            {attention && <i className="attention-dot" role="img" aria-label="等待你的回答" />}
            {unread === 1 && <i className="unread-dot" role="img" aria-label="有已完成未读" />}
            {unread > 1 && <span className="unread-count" role="img" aria-label={`${unread} 个已完成未读`}>{unread}</span>}
          </span>
          <span className="panel-meta">
            {isWorkBranch(panel.branch) && <span className="panel-branch" title={`Git 分支：${panel.branch}`}><Glyph name="branch" size={10} /><span className="panel-branch-name">{panel.branch}</span></span>}
            <span className="panel-time">{time}</span>
          </span>
        </span>
      </button>
      {canClose && <button type="button" className="panel-close" aria-label={`关闭 ${panel.title}`} title="关闭会话" onClick={onClose}><Glyph name="close" size={12} /></button>}
    </motion.div>
  </div>;
}

function AgentChoices({ capabilities, busy, launching, error, onChoose }: {
  capabilities: AgentCapability[]; busy: boolean; launching?: Agent['kind'] | null; error?: string; onChoose: (kind: Agent['kind']) => void;
}) {
  // Model and effort are chosen after launch, from the composer's picker.
  return <div className="agent-choices">{capabilities.map(cap => <div className="agent-choice-row" key={cap.kind}>
    <button disabled={!cap.available || busy} data-launching={launching === cap.kind || undefined} title={cap.reason} onClick={() => onChoose(cap.kind)}><span className={`agent-choice-mark ${cap.kind}`}><AgentMark kind={cap.kind} size={20} /></span><span><strong>{cap.name}</strong><small>{launching === cap.kind ? '正在启动…' : cap.available ? '启动新对话' : cap.reason || '当前不可用'}</small></span><span>{launching === cap.kind ? <span className="notice-spinner" role="status" aria-label={`正在启动 ${cap.name}`} /> : '→'}</span></button>
  </div>)}{error && <p className="inline-error" role="alert">{error}</p>}{!capabilities.length && <p className="field-hint">没有可用的 Agent。可在「设置 → 连接状态」重新检测。</p>}</div>;
}
