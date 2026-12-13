import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { animate, AnimatePresence, motion, MotionConfig, useAnimationControls, useMotionValue, usePresence, useReducedMotion } from 'motion/react';
import type { Agent, AgentCapability, AnswerResponse, ArchivedProject, FileChange, FileEntry, Message, Panel, PendingMessage, Project, RestoredArchive, Run, Session, Snapshot, StateEvent, TeamMemberView, TeamView, UiState, WorktreeListing } from '../shared/types';
import { DEFAULT_PANEL_UI } from '../shared/types';
import type { ClaudePermissionMode } from '../shared/permission-modes';
import { CLAUDE_PERMISSION_MODES } from '../shared/permission-modes';
import { groupProjects, isWorkBranch, projectBranch, suggestWorktreeBranch } from './worktree';
import { buildMentionTargets } from './mentions';
import { api, getAccessToken, isTrustRequired, listAgentCommands, setAccessToken, setCsrf } from './api';
import { userErrorText } from './error-copy';
import { createRequestId } from './id';
import { isExternalFilePath } from './file-tree';
import { samePath } from './path-utils';
import { addAgent as addAgentRecord, addPanel, addSession, applyEvent, mergeMessage, rebaseSnapshot } from './state';
import { resolveAgentId, resolvePanelId, resolveSessionId, siblingPanelId, siblingSessionId } from './selection';
import { conversationCards, panelsOfSession, sessionStats } from './conversations';
import { loadToolUi, saveToolUi, toolUiView, type ToolUiInput, type ToolUiView } from './tool-preference';
import { attentionAgents, countProjectUnread, countUnread, isUnread, needsAttention } from './unread';
import { sessionActivity, type SessionActivity } from './session-activity';
import { archiveMeta, restoreOutcomeNotice, type RestoreOutcomeNotice } from './archive';
import { buildAgentInbox } from './agent-inbox';
import { timeAgo } from './time-ago';
import { childrenOf } from './subagents';
import { modalClassNames, useIsMobile, useMediaQuery } from './modal';
import { AlertDialog, Button, Icon, ListRow, Overlay, Popover, SegmentedControl, Sheet, StateView, useOverlayOpen, type IconName } from './ui';
import { MOTION_DURATION, MOTION_EASE, PANE_SETTLE_MS, cssEase } from './ui/motion';
import { useHistoryDismiss } from './use-history-dismiss';
import { useAutoHideScrollbar } from './use-auto-hide-scrollbar';
import { initialMobilePane, projectCardExpanded, sessionCardExpanded, sessionRowIsCurrent, shouldPopPane, usesEdgeBackGesture, type MobilePane } from './mobile-pane';
import { usePaneBackDrag } from './use-pane-back-drag';
import { useTabSwipe } from './use-tab-swipe';
import { useRowSwipeGuard } from './use-row-swipe';
import { agentDeepLinkTarget, parseAgentDeepLink } from './deep-link';
import { isNetworkError, sameDraft, shouldReportDraftSyncError } from './offline-send';
import { readOfflineSends, saveOfflineSends, type OfflineSend } from './offline-queue';
import { badgeCount, enablePush, setAppBadge, syncPushSubscription } from './push-client';
const ProjectPicker = lazy(() => import('./components/ProjectPicker').then(module => ({ default: module.ProjectPicker })));
import { TitleMeta } from './components/TitleMeta';
import { folderName, forgetRecentProject, rememberRecentProject } from './recent-projects';
import { previewReference } from './file-links';
import { loadKeepKeyboard, saveKeepKeyboard } from './input-preference';
import {
  SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH,
  clampSidebarWidth, clearSidebarWidth, loadSidebarWidth, saveSidebarWidth,
} from './sidebar-width';
import {
  PANEL_KEYBOARD_STEP, PANEL_OVERLAY_BREAKPOINT,
  clampPanelWidth, defaultPanelRatio, panelWidthFromRatio, panelWidthRange, ratioFromPanelWidth,
} from './panel-width';
import { AgentMark } from './components/AgentMark';
import { SubagentSwitcher } from './components/SubagentSwitcher';
import { SessionRail } from './components/SessionRail';
import { SplitStack } from './components/SplitStack';
import { SplitMenu } from './components/SplitMenu';
import { PaneTabs } from './components/PaneTabs';
const BrowserPaneView = lazy(() => import('./components/BrowserPaneView').then(module => ({ default: module.BrowserPaneView })));
const TerminalPaneView = lazy(() => import('./components/TerminalPaneView').then(module => ({ default: module.TerminalPaneView })));
import { isStalePaneId, mergePaneEntries, neighbourPaneId, paneTabsVisible, resolvePaneSelection, type ClosablePaneEntry } from './panes';
import { AttentionBanner } from './components/AttentionBanner';
import { EmptyState, PanelLoading } from './components/EmptyState';
import { Wordmark } from './components/Wordmark';
import { Startup } from './components/Startup';
const SettingsPage = lazy(() => import('./components/SettingsPage').then(module => ({ default: module.SettingsPage })));
import { NoticeStack, useNotices } from './components/Notices';
import { RestoreNotice } from './components/RestoreNotice';
const FileViewer = lazy(() => import('./components/FileViewer').then(module => ({ default: module.FileViewer })));
import { Conversation, type ConversationProps } from './components/Conversation';
import { MemberPanel } from './components/MemberPanel';
import { TeamCapsule } from './components/TeamCapsule';
import { AgentInbox } from './components/AgentInbox';
const Tools = lazy(() => import('./components/Tools').then(module => ({ default: module.Tools })));

type Draft = { text: string; contexts: string[] };
/** The identity every member write carries; the server re-reads run.json for it. */
type MemberClaim = { runId: string; memberKey: string; expectedSession: string };
/**
 * The right rail's member conversation is transient: it lives only in this view
 * and is captured with the native session the person approved. A reused pane
 * can change the Agent behind the id; `expectedSession` is what the server
 * compares against before admitting anything.
 */
type MemberTarget = MemberClaim & { leadAgentId: string; agentId: string; panelId: string; projectId: string };
type SidebarView = 'projects' | 'agents' | 'archive';
const emptyDraft: Draft = { text: '', contexts: [] };
/**
 * App's 15 line icons now render from the shared registry. The local names and
 * the 18px default stay so no call site changes; `folderOpen` is the one name
 * the shared set spells with a dash. Geometry is identical (see icon.tsx).
 */
const GLYPH_ICONS: Record<'plus' | 'close' | 'menu' | 'back' | 'folder' | 'folderOpen' | 'chevron' | 'panel' | 'branch' | 'more' | 'check' | 'alert' | 'arrow' | 'gear' | 'refresh' | 'archive', IconName> = {
  plus: 'plus', close: 'close', menu: 'menu', back: 'back', folder: 'folder', folderOpen: 'folder-open',
  chevron: 'chevron', panel: 'panel', branch: 'branch', more: 'more', check: 'check', alert: 'alert',
  arrow: 'arrow', gear: 'gear', refresh: 'refresh', archive: 'archive',
};
type GlyphName = keyof typeof GLYPH_ICONS;
function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }) {
  return <Icon name={GLYPH_ICONS[name]} size={size} />;
}
/** Show the project path relative to the home directory, the way a repo list does. */
const displayProjectPath = (path: string) => path
  .replace(/^\/(?:Users|home)\/[^/]+/i, '~')
  .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, '~');
/** A stable, quiet project tint; the projects themselves have no brand colour. */
function projectTone(index: number) {
  return `tone-${(index % 3) + 1}`;
}
/** Project rows only need a rough sense of recency; exact clock times live on sessions. */
const IOS_PAGE_PUSH = { duration: MOTION_DURATION.pane, ease: MOTION_EASE.pane };
/** Keep the phone navigation stack and the CSS push transition on the same curve. */
const PANE_EASE = cssEase(MOTION_EASE.pane);

/** Keep the last non-empty value so a confirmation can still describe what it
 *  is closing while its exit animation runs (the state is already cleared). */
function useRetained<T>(value: T | undefined): T | undefined {
  const ref = useRef(value);
  if (value !== undefined) ref.current = value;
  return value ?? ref.current;
}

/**
 * The shared dialog is now a thin presentation map over the overlay engine.
 * Its signature and `modalClassNames` output are unchanged for this stage, so
 * call sites, CSS hooks and tests keep working while the engine owns history,
 * Esc, the Tab trap, sheet dragging and focus restore.
 *
 * Presentation follows the viewport, so no call site can forget the phone
 * layout: a desktop card, an ordinary phone sheet, or the wide/settings
 * full-screen page (which is the same card size on the desktop).
 */
function Modal({ title, children, onClose, wide = false, picker = false, settings = false, alert = false, focusInput = true, maximizable = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; picker?: boolean; settings?: boolean; alert?: boolean; focusInput?: boolean; maximizable?: boolean }) {
  const mobile = useIsMobile();
  const [maximized, setMaximized] = useState(false);
  // Call sites render the dialog conditionally. AnimatePresence keeps this
  // component mounted for the exit; the engine animates once `open` drops, and
  // the outer presence is released after the longest surface exit so the
  // portal does not linger (it is already empty by then).
  const [isPresent, safeToRemove] = usePresence();
  useEffect(() => {
    if (isPresent) return;
    const timer = window.setTimeout(() => safeToRemove?.(), 600);
    return () => window.clearTimeout(timer);
  }, [isPresent, safeToRemove]);
  const presentation = settings || wide ? 'fullscreen' : alert ? 'alert' : 'dialog';
  // The picker's Finder-sized card is a desktop shape; phones use the sheet.
  const size = settings ? 'settings' : picker && !mobile && !wide && !alert ? 'picker' : undefined;
  // The old rules: phones and the picker focus the dialog itself (no keyboard
  // before the user asks for it), a form starts in its first field, and a
  // no-input dialog starts on its first control.
  const initialFocus = mobile || picker ? 'self' : focusInput ? 'auto' : 'first';
  return <Overlay
    open={isPresent}
    presentation={presentation}
    size={size}
    title={title}
    onClose={onClose}
    className={modalClassNames({ mobile, wide, alert, picker, settings, maximized })}
    scrimClassName="modal-scrim"
    // The desktop card keeps its corner close button (and the settings/picker
    // header rules keyed on .icon-button); phones get Cancel/Done from the engine.
    navTrailing={mobile ? undefined : <div className="modal-head-actions">
      {maximizable && wide && <button type="button" className="icon-button modal-maximize" title={maximized ? '还原预览窗口' : '最大化预览窗口'} aria-label={maximized ? '还原预览窗口' : '最大化预览窗口'} aria-pressed={maximized} onClick={() => setMaximized(value => !value)}><Icon name={maximized ? 'collapse' : 'expand'} size={17} /></button>}
      <button type="button" className="icon-button ui-overlay-close" aria-label="关闭对话框" onClick={onClose}><Icon name="close" size={18} /></button>
    </div>}
    initialFocus={initialFocus}
    description={alert ? children : undefined}
  >{children}</Overlay>;
}

/** Projects have no Herdr rename; the workbench keeps a display alias for the checkout. */
function RenameProjectDialog({ project, onClose, onRenamed }: { project: Project; onClose: () => void; onRenamed: (project: Project) => void }) {
  const mobile = useIsMobile();
  const [name, setName] = useState(project.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function rename(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError('名称不能为空'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await api<{ project: Project }>(`/api/projects/${project.id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
      onRenamed(result.project);
      onClose();
    } catch (caught) {
      setError(userErrorText(caught));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="重命名项目" onClose={onClose}>
    <p className="form-description">只修改工作台里显示的项目名称。磁盘文件夹、路径、Git 仓库和 Herdr 中的名称都不会变动。</p>
    <form onSubmit={rename}>
      <label htmlFor="project-display-name">项目名称</label>
      <input id="project-display-name" value={name} maxLength={80} autoComplete="off" spellCheck={false} placeholder={project.name} onChange={event => { setName(event.target.value); setError(''); }} />
      <p className="field-hint">名称保存在本机的工作台设置里。</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {!mobile && <button type="button" className="secondary-button" onClick={onClose}>取消</button>}
        <button type="submit" className="primary-button" disabled={busy || !name.trim()}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form>
  </Modal>;
}

function RenameSessionDialog({ session, onClose, onRenamed }: { session: Session; onClose: () => void; onRenamed: (session: Session) => void }) {
  const mobile = useIsMobile();
  const [name, setName] = useState(session.title);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function rename(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError('名称不能为空'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await api<{ session: Session }>(`/api/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
      onRenamed(result.session);
      onClose();
    } catch (caught) {
      setError(userErrorText(caught));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="重命名工作区" onClose={onClose}>
    <p className="form-description">会修改 Herdr 中的 Workspace 名称，Herdr 和其他客户端会同步显示。文件夹、路径和 Git 分支不会变动。</p>
    <form onSubmit={rename}>
      <label htmlFor="session-display-name">工作区名称</label>
      <input id="session-display-name" value={name} maxLength={80} autoComplete="off" spellCheck={false} placeholder={session.title} onChange={event => { setName(event.target.value); setError(''); }} />
      <p className="field-hint">名称会直接写入 Herdr。</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {!mobile && <button type="button" className="secondary-button" onClick={onClose}>取消</button>}
        <button type="submit" className="primary-button" disabled={busy || !name.trim()}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form>
  </Modal>;
}

/** Herdr tabs are the workbench's conversations; their name is the tab label. */
function RenamePanelDialog({ panel, onClose, onRenamed }: { panel: Panel; onClose: () => void; onRenamed: (panel: Panel) => void }) {
  const mobile = useIsMobile();
  const [name, setName] = useState(panel.title);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function rename(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError('名称不能为空'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await api<{ panel: Panel }>(`/api/panels/${panel.id}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
      onRenamed(result.panel);
      onClose();
    } catch (caught) {
      setError(userErrorText(caught));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="重命名对话" onClose={onClose}>
    <p className="form-description">会修改 Herdr 中的 Tab 名称，Herdr 和其他客户端会同步显示。分屏和 Agent 不会变动。</p>
    <form onSubmit={rename}>
      <label htmlFor="panel-display-name">对话名称</label>
      <input id="panel-display-name" value={name} maxLength={80} autoComplete="off" spellCheck={false} placeholder={panel.title} onChange={event => { setName(event.target.value); setError(''); }} />
      <p className="field-hint">名称会直接写入 Herdr。</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {!mobile && <button type="button" className="secondary-button" onClick={onClose}>取消</button>}
        <button type="submit" className="primary-button" disabled={busy || !name.trim()}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form>
  </Modal>;
}

function WorktreeCreateDialog({ project, panels, onClose, onEnter }: {
  project: Project; panels: Panel[]; onClose: () => void; onEnter: (result: { project: Project; panel?: Panel }) => void;
}) {
  const mobile = useIsMobile();
  const title = panels.find(panel => panel.projectId === project.id)?.title ?? project.name;
  const suggestion = useRef(suggestWorktreeBranch(title));
  const [branch, setBranch] = useState(suggestion.current);
  const [base, setBase] = useState(projectBranch(project, panels));
  const [branches, setBranches] = useState<string[]>([]);
  const [listing, setListing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [label, setLabel] = useState('');
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  useEffect(() => {
    let alive = true;
    void api<WorktreeListing>(`/api/projects/${project.id}/worktrees`)
      .then(result => {
        if (!alive) return;
        setBranches(Array.from(new Set([...(result.currentBranch ? [result.currentBranch] : []), ...result.branches])));
        // The checkout's own branch is authoritative; a panel may have moved elsewhere.
        setBase(previous => result.currentBranch || previous);
      })
      .catch(caught => { if (alive) setLoadError(userErrorText(caught)); })
      .finally(() => { if (alive) setListing(false); });
    setListing(true);
    return () => { alive = false; };
  }, [project.id]);
  function shuffle() {
    attempt.current += 1;
    setBranch(suggestWorktreeBranch(title, new Date(), attempt.current));
  }
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (busy || listing || loadError) return;
    setBusy(true); setError('');
    try {
      const result = await api<{ project: Project; panel?: Panel }>(`/api/projects/${project.id}/worktrees`, {
        method: 'POST',
        body: JSON.stringify({ branch: branch.trim(), base: base.trim(), label: label.trim(), path: destination.trim() }),
      });
      onEnter(result);
    } catch (caught) { setError(userErrorText(caught)); }
    finally { setBusy(false); }
  }
  const baseOptions = Array.from(new Set([...(base ? [base] : []), ...branches]));
  return <Modal title="新建 Worktree" onClose={onClose}>
    <p className="form-description">在一个独立目录里工作，不影响「{project.name}」当前的改动。</p>
    <form onSubmit={create}>
      <label htmlFor="worktree-branch">分支 <span>可修改</span></label>
      <div className="field-with-action">
        <input id="worktree-branch" value={branch} autoComplete="off" spellCheck={false} onChange={event => { setBranch(event.target.value); setError(''); }} />
        <button type="button" className="field-action" title="换一个建议" aria-label="换一个分支名建议" onClick={shuffle}><Glyph name="refresh" size={14} /></button>
      </div>
      <p className="field-hint">已根据当前工作区建议一个名字，直接创建也可以。留空则由 Herdr 自动命名。</p>
      <label htmlFor="worktree-base">基于</label>
      <select id="worktree-base" value={base} disabled={listing || Boolean(loadError)} onChange={event => { setBase(event.target.value); setError(''); }}>
        {baseOptions.length === 0 && <option value="">当前分支</option>}
        {baseOptions.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      <button type="button" className="advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>
        <span className={`chevron ${advanced ? 'expanded' : ''}`}><Glyph name="chevron" size={11} /></span>
        <span>高级选项</span><small>目录、显示名称</small>
      </button>
      {advanced && <div className="advanced-fields">
        <label htmlFor="worktree-path">目录 <span>可选</span></label>
        <input id="worktree-path" value={destination} autoComplete="off" spellCheck={false} placeholder="默认由 Herdr 决定；需要时填绝对路径" onChange={event => { setDestination(event.target.value); setError(''); }} />
        <label htmlFor="worktree-label">显示名称 <span>可选</span></label>
        <input id="worktree-label" value={label} autoComplete="off" spellCheck={false} placeholder="默认使用分支名" onChange={event => { setLabel(event.target.value); setError(''); }} />
      </div>}
      {listing && <p className="field-hint" role="status">正在读取仓库分支…</p>}
      {loadError && <p className="inline-error" role="alert">{loadError}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {!mobile && <button type="button" className="secondary-button" onClick={onClose}>取消</button>}
        <button type="submit" className="primary-button" disabled={busy || listing || Boolean(loadError)}>{busy ? '创建中…' : '创建 Worktree'}</button>
      </div>
    </form>
  </Modal>;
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
  const [agentLaunching, setAgentLaunching] = useState<Agent['kind'] | null>(null);
  const [agentError, setAgentError] = useState('');
  // Launch-only: the mode of the next Claude Code Agent, kept for this page session.
  const [launchPermissionMode, setLaunchPermissionMode] = useState<ClaudePermissionMode>('default');
  const [copiedProject, setCopiedProject] = useState('');
  const [draftSyncError, setDraftSyncError] = useState('');
  const copiedTimer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<{ project: Project; path: string; line?: number; change?: FileChange }>();
  // The modal preview and the tools rail keep separate state; this token hands one path across.
  const [revealAt, setRevealAt] = useState(0);
  // A missing file hands its name to the file panel's search; `at` makes repeated searches fire.
  const [fileSearch, setFileSearch] = useState<{ projectId: string; query: string; at: number }>();
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // A catalog read that failed once at server startup leaves only "CLI 默认" in the picker.
  // Re-read once on the first snapshot that shows an installed Agent without any model.
  const catalogRetried = useRef(false);
  useEffect(() => {
    if (!state || catalogRetried.current) return;
    const missing = state.capabilities.some(capability => capability.available && !capability.models.some(model => model.id));
    if (!missing) return;
    catalogRetried.current = true;
    void refreshCapabilities();
  }, [state]);
  const [menuProject, setMenuProject] = useState('');
  /** The project whose new session is being created; its row shows the wait instead of the menu. */
  const [creatingSessionFor, setCreatingSessionFor] = useState('');
  /** The session whose new conversation is being created; its `+` shows the wait. */
  const [creatingConversationFor, setCreatingConversationFor] = useState('');
  // The sidebar has two views; archives live on the server, so the choice is this view's own.
  const [sidebarView, setSidebarView] = useState<SidebarView>('projects');
  const [archivingProject, setArchivingProject] = useState<Project>();
  /** Ids are server-generated UUIDs; the row under the pointer owns the spinner. */
  const [restoringArchiveId, setRestoringArchiveId] = useState('');
  const [archiveErrors, setArchiveErrors] = useState<Record<string, string>>({});
  /** A restore that recreated sessions or lost checkouts keeps its result beside the project list. */
  const [restoreNotice, setRestoreNotice] = useState<(RestoreOutcomeNotice & { projectId: string })>();
  // This view's own selection. It is sent to the server as the default for the next
  // window, but a remote change never moves it (see selection.ts). The session is
  // the navigation level above the conversation.
  const [localSessionId, setLocalSessionId] = useState('');
  const [localPanelId, setLocalPanelId] = useState('');
  const [localAgents, setLocalAgents] = useState<Record<string, string>>({});
  // The rail (open, tab, width, file) is per device and survives a reload.
  const [localToolUi, setLocalToolUi] = useState<Record<string, ToolUiView>>(loadToolUi);
  // Desktop only: null keeps the responsive CSS default, a number is this device's drag.
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() => loadSidebarWidth());
  const [resizingSidebar, setResizingSidebar] = useState(false);
  // The menu is portalled and anchored to the button's viewport rect, so the
  // popover engine can own placement, the outside click and the focus trap.
  const [menuAnchor, setMenuAnchor] = useState<{ top: number; bottom: number; left: number; right: number; width: number; height: number }>();
  const [closingProject, setClosingProject] = useState('');
  const [purgingProject, setPurgingProject] = useState<Project>();
  const [purgeAcknowledged, setPurgeAcknowledged] = useState(false);
  const [renamingProject, setRenamingProject] = useState<Project>();
  const [renamingSession, setRenamingSession] = useState<Session>();
  const [deleteWorktreeOnClose, setDeleteWorktreeOnClose] = useState(false);
  const [worktreeCreateFor, setWorktreeCreateFor] = useState<Project>();
  /** A worktree row follows the active project by default; tapping it records an explicit choice. */
  const [worktreeExpanded, setWorktreeExpanded] = useState<Record<string, boolean>>({});
  const [closingPanel, setClosingPanel] = useState<Panel>();
  const [closingSession, setClosingSession] = useState<Session>();
  /** A session row's action sheet (new conversation / close session). */
  const [sessionMenu, setSessionMenu] = useState<{ id: string; anchor: HTMLElement }>();
  /** The current conversation's action sheet, opened from the mobile topbar ⋯. */
  const [panelMenu, setPanelMenu] = useState<{ panelId: string; anchor: HTMLElement }>();
  const [renamingPanel, setRenamingPanel] = useState<Panel>();
  /** The conversation whose split menu is open. The topbar `+` uses the old
   *  centred dialog; the rail's split `+` stays anchored (iPad popover). */
  const [splitTarget, setSplitTarget] = useState<{ panelId: string; anchor?: HTMLElement; dialog?: boolean }>();
  const [closingAgent, setClosingAgent] = useState<Agent>();
  const [closingPane, setClosingPane] = useState<ClosablePaneEntry>();
  // Stays set for the pane's whole close: the request, then the snapshot that
  // finally drops it. Its tab/card shows a spinner until then.
  const [closingPaneId, setClosingPaneId] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  // An inline shell icon opens the rail on this task; the value is transient, not persisted.
  const [backgroundFocus, setBackgroundFocus] = useState<{ agentId: string; taskId: string; at: number } | null>(null);
  // Every avatar click returns the desktop rail to its list, including from an open detail.
  const [subagentListRequest, setSubagentListRequest] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  /** The active lead conversation's open weeco team; null when it has none. */
  const [team, setTeam] = useState<TeamView | null>(null);
  /** Bumped when an open-member check finds the roster stale; the poll runs now. */
  const [teamRefresh, setTeamRefresh] = useState(0);
  /** A member conversation shown beside the lead; transient, never persisted. */
  const [memberTarget, setMemberTarget] = useState<MemberTarget | null>(null);
  const [keepKeyboardOpen, setKeepKeyboardOpen] = useState(loadKeepKeyboard);
  function changeKeepKeyboard(next: boolean) { setKeepKeyboardOpen(next); saveKeepKeyboard(next); }
  const mobile = useIsMobile();
  // Phones are a two-page navigation stack: the project list is home, the
  // conversation is pushed on top. Desktop keeps the two-pane workbench.
  const [mobilePane, setMobilePane] = useState<MobilePane>(() => initialMobilePane(typeof window === 'undefined' ? '' : location.search));
  // Which project card is open on the phone list. `undefined` follows the
  // active project; `null` means every project is collapsed.
  const [mobileOpenProject, setMobileOpenProject] = useState<string | null | undefined>(undefined);
  // Inside an open project card, which session shows its conversations.
  const [mobileOpenSession, setMobileOpenSession] = useState<string | null | undefined>(undefined);
  /** The conversation that should fade in after a phone tab switch. */
  const [tabSwitchId, setTabSwitchId] = useState<string>();
  const tablet = useMediaQuery('(min-width: 600px)');
  const bootRetry = useRef(false);
  const stateRef = useRef(state); stateRef.current = state;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const draftTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const sendIds = useRef(new Map<string, string>());
  /** Failed sends survive a reload; the same requestId makes the retry idempotent server-side. */
  const [offlineSends] = useState(() => readOfflineSends());
  const [offlineQueued, setOfflineQueued] = useState<string[]>(() => [...offlineSends.keys()]);
  const retryingOffline = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  const listPageRef = useRef<HTMLElement>(null);
  const projectListRef = useRef<HTMLElement>(null);
  const listDimRef = useRef<HTMLDivElement>(null);
  const paneSettleTimer = useRef<number | undefined>(undefined);
  const paneOpenRef = useRef(false);
  const paneClosingRef = useRef(false);
  /** A swipe is in progress; its last finger offset decides a lost release. */
  const paneDraggingRef = useRef(false);
  const paneOffsetRef = useRef(0);
  const rightRef = useRef<HTMLElement>(null);
  /** Width of the sidebar-free workspace, kept out of state so sidebar drags stay smooth. */
  const workspaceWidthRef = useRef(0);
  const [workspaceMeasured, setWorkspaceMeasured] = useState(0);
  /** Too narrow for the rail and a readable conversation side by side: the rail overlays. */
  const [narrowTools, setNarrowTools] = useState(false);
  const closingTools = useRef(false);
  const reducedMotion = useReducedMotion();
  // A full-screen panel is navigation, so it uses the same push curve as wide dialogs.
  const pageTransition = reducedMotion ? { duration: 0 } : IOS_PAGE_PUSH;
  const toolsX = useMotionValue(window.innerWidth);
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
    const snapshot = await api<Snapshot>('/api/state'); setState(current => !current ? snapshot : snapshot.seq < current.seq ? current : rebaseSnapshot(current, snapshot)); setDrafts(snapshot.ui.drafts); setAuthenticated(true); setError(''); setBootError('');
  }, []);
  /**
   * The event socket is the live path, but a frozen PWA can miss frames while HTTP still works.
   * Re-fetching the snapshot on resume (and after an admitted send shows nothing) keeps the
   * conversation truthful without reloading the page or re-sending the message.
   */
  const syncState = useCallback(async () => {
    try {
      const snapshot = await api<Snapshot>('/api/state');
      setState(current => !current ? snapshot : snapshot.seq < current.seq ? current : rebaseSnapshot(current, snapshot));
    } catch { /* The socket reconnect loop owns recovery; keep the last known state. */ }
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
        // Keep the history state: the mobile page/overlay stack may already own
        // a `bhOverlay` token here, and replacing it with null makes the next
        // overlay close look like a system back that leaves the conversation.
        if (initial) { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token: initial }) }); setAccessToken(initial); history.replaceState(history.state, '', location.pathname + location.search); }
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
    let disposed = false; let everConnected = false; let connecting = false;
    let socket: WebSocket | undefined; let timer: ReturnType<typeof setTimeout>;
    let hiddenAt = 0;
    let lastMessageAt = Date.now();
    async function connect() {
      if (disposed || connecting) return;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
      if (!navigator.onLine) { setConnected(false); timer = setTimeout(connect, 1500); return; }
      connecting = true;
      let ticket: string;
      try { ticket = (await api<{ ticket: string }>('/api/events-ticket', { method: 'POST', body: '{}' })).ticket; }
      catch { if (!disposed) { setConnected(false); timer = setTimeout(connect, 1500); } return; }
      finally { connecting = false; }
      if (disposed) return;
      const peer = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/events?since=${stateRef.current?.seq ?? 0}&ticket=${encodeURIComponent(ticket)}`);
      socket = peer;
      // Every handler belongs to this peer. A replaced socket's late close must never clear
      // the reference to its successor or schedule a second connection.
      peer.onopen = () => {
        if (disposed || socket !== peer) return;
        lastMessageAt = Date.now();
        setConnected(true);
        if (everConnected) void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: draftsRef.current }) }).then(() => setDraftSyncError('')).catch(() => setDraftSyncError('草稿同步失败，请稍后重试'));
        everConnected = true;
      };
      peer.onmessage = event => {
        if (disposed || socket !== peer) return;
        lastMessageAt = Date.now();
        try { const change = JSON.parse(event.data) as StateEvent; setState(s => s ? applyEvent(s, change) : s); } catch { reportError('实时事件读取失败，请刷新页面'); }
      };
      peer.onclose = () => {
        if (socket !== peer) return;
        socket = undefined;
        if (!disposed) { setConnected(false); timer = setTimeout(connect, 1500); }
      };
      peer.onerror = () => peer.close();
    }
    const offline = () => { setConnected(false); socket?.close(); };
    const online = () => { clearTimeout(timer); void connect(); };
    /**
     * iOS freezes pages without closing their sockets: the first send after returning used to
     * vanish because the page believed it was still connected. On resume, re-fetch the snapshot
     * and replace a socket that was frozen underneath the app.
     */
    const resume = (pageResume = false) => {
      if (disposed || document.visibilityState === 'hidden') return;
      const wasHidden = hiddenAt > 0;
      const wasFrozen = hiddenAt > 0 && Date.now() - hiddenAt > 30_000;
      // A half-open socket can still report OPEN. A long quiet period plus a page resume is the
      // client-side signal to replace it; the server's pong check would otherwise take 40s.
      const quiet = pageResume && Date.now() - lastMessageAt > 45_000;
      hiddenAt = 0;
      let replaced = false;
      if (!socket || socket.readyState !== WebSocket.OPEN || wasFrozen || quiet) {
        clearTimeout(timer);
        const previous = socket;
        socket = undefined;
        try { previous?.close(); } catch { /* already closed */ }
        void connect();
        replaced = true;
      }
      // A plain desktop focus on a healthy socket has nothing to catch up on. A page resume or
      // a replaced socket means events may have been missed while the page was frozen.
      if (everConnected && (replaced || wasHidden || pageResume)) void syncState();
    };
    const pageResume = () => resume(true);
    const focusResume = () => resume();
    const visibility = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      resume(true);
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', pageResume);
    window.addEventListener('focus', focusResume);
    window.addEventListener('offline', offline); window.addEventListener('online', online);
    void connect();
    return () => {
      disposed = true; clearTimeout(timer); socket?.close();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', pageResume);
      window.removeEventListener('focus', focusResume);
      window.removeEventListener('offline', offline); window.removeEventListener('online', online);
    };
  }, [authenticated, syncState]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]:not(.right-tools)')) { setMenuProject(''); setSwipedPanel(''); if (mobile || narrowTools) patchPanelUi({ toolOpen: false }); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  // The shared ui state is the default a new view opens at, not a cursor that drags
  // this view around when a phone or a notification picks another conversation.
  // Archiving is logical: Herdr does not know about it, so hide archived project
  // groups here and keep their still-running conversations out of selection.
  const archivedProjects = state?.ui.archivedProjects ?? [];
  const hiddenProjectIds = useMemo(() => {
    const records = state?.ui.archivedProjects ?? [];
    const projects = state?.projects ?? [];
    if (!records.length) return new Set<string>();
    // A Worktree opened after archiving still belongs to the same hidden repo.
    const repoKeys = new Set(records.flatMap(record => {
      const main = projects.find(item => samePath(item.path, record.path));
      return main?.worktree?.repoKey ? [main.worktree.repoKey] : [];
    }));
    return new Set(projects.filter(item =>
      records.some(record => samePath(item.path, record.path) || record.worktrees.some(worktree => samePath(worktree.path, item.path)))
      || Boolean(item.worktree?.repoKey && repoKeys.has(item.worktree.repoKey))
    ).map(item => item.id));
  }, [state?.projects, state?.ui.archivedProjects]);
  const visibleProjects = useMemo(() => (state?.projects ?? []).filter(item => !hiddenProjectIds.has(item.id)), [state?.projects, hiddenProjectIds]);
  const sessions = useMemo(() => state?.sessions ?? [], [state?.sessions]);
  const visibleSessions = useMemo(() => sessions.filter(item => !hiddenProjectIds.has(item.projectId)), [sessions, hiddenProjectIds]);
  const visiblePanels = useMemo(() => (state?.panels ?? []).filter(item => !hiddenProjectIds.has(item.projectId)), [state?.panels, hiddenProjectIds]);
  const visiblePanelIds = useMemo(() => new Set(visiblePanels.map(item => item.id)), [visiblePanels]);
  // A conversation always belongs to a session; the session is the navigation
  // level. The shared active panel only seeds a session this view has never
  // chosen, so another device cannot drag this window to another conversation.
  const seedPanel = state ? (visiblePanels.find(p => p.id === localPanelId) ?? visiblePanels.find(p => p.id === state.ui.activePanelId)) : undefined;
  const sessionId = state ? resolveSessionId(visibleSessions, localSessionId, seedPanel?.sessionId, state.ui.activeSessionId) : '';
  const session = visibleSessions.find(item => item.id === sessionId);
  const sessionPanels = useMemo(() => panelsOfSession(visiblePanels, sessionId), [visiblePanels, sessionId]);
  const lastSessionPanel = sessionId && state ? state.ui.lastPanels[sessionId] : undefined;
  const panelId = state && sessionId
    ? resolvePanelId(sessionPanels, localPanelId, lastSessionPanel)
    : '';
  const panel = visiblePanels.find(p => p.id === panelId);
  const project = state?.projects.find(p => p.id === (panel?.projectId ?? session?.projectId));
  // The repo display name follows the main project's workbench name, so a rename
  // is reflected on every worktree of that repo.
  const projectRepo = project?.worktree ? state?.projects.find(item => item.worktree?.repoKey === project.worktree!.repoKey && !item.worktree.isLinked) : undefined;
  const projectGroups = useMemo(() => groupProjects(visibleProjects), [visibleProjects]);
  const shownClosingProject = useRetained(closingProject || undefined);
  const closingTarget = state?.projects.find(item => item.id === shownClosingProject);
  // A main checkout closes together with the worktree workspaces Herdr grouped with it.
  const closingWorktrees = closingTarget?.worktree && !closingTarget.worktree.isLinked
    ? (state?.projects ?? []).filter(item => item.worktree?.isLinked && item.worktree.repoKey === closingTarget.worktree!.repoKey)
    : [];
  const closingProjectIds = new Set([shownClosingProject ?? '', ...closingWorktrees.map(item => item.id)]);
  // A purge takes every open checkout of the repo with it; the dialog names the
  // exact directories so the destructive action is never abstract.
  const shownPurging = useRetained(purgingProject);
  const purgingWorktrees = shownPurging?.worktree && !shownPurging.worktree.isLinked
    ? (state?.projects ?? []).filter(item => item.worktree?.isLinked && item.worktree.repoKey === shownPurging.worktree!.repoKey)
    : [];
  const purgingProjectIds = new Set([shownPurging?.id ?? '', ...purgingWorktrees.map(item => item.id)]);
  const purgePaths = [shownPurging?.path ?? '', ...purgingWorktrees.map(item => item.path)].filter(Boolean);
  // The confirmation keeps its subject while its exit animation runs.
  const shownArchiving = useRetained(archivingProject);
  // A main checkout archives together with the worktrees Herdr grouped with it.
  const archivingWorktrees = shownArchiving?.worktree && !shownArchiving.worktree.isLinked
    ? (state?.projects ?? []).filter(item => item.worktree?.isLinked && item.worktree.repoKey === shownArchiving.worktree!.repoKey)
    : [];
  const archivingProjectIds = new Set([shownArchiving?.id ?? '', ...archivingWorktrees.map(item => item.id)]);
  // The panel/agent confirmations keep their subject while animating out.
  const shownClosingPanel = useRetained(closingPanel);
  const shownClosingSession = useRetained(closingSession);
  const shownClosingAgent = useRetained(closingAgent);
  const closingPaneTitle = closingPane
    ? closingPane.kind === 'terminal' ? closingPane.terminal.title || '终端' : closingPane.browser.title || '浏览器分屏'
    : '';
  const closingPanelId = closingPane
    ? closingPane.kind === 'terminal' ? closingPane.terminal.panelId : closingPane.browser.panelId
    : '';
  const closingPaneIsLast = closingPane ? [
    ...(state?.agents ?? []).filter(item => item.panelId === closingPanelId && !item.parentAgentId),
    ...(state?.browserPanes ?? []).filter(item => item.panelId === closingPanelId),
    ...(state?.terminalPanes ?? []).filter(item => item.panelId === closingPanelId),
  ].length <= 1 : false;
  // An external close removes the subject of an open menu; drop the menu
  // instead of leaving an invisible overlay owning focus and back.
  useEffect(() => {
    if (splitTarget && !visiblePanels.some(item => item.id === splitTarget.panelId)) setSplitTarget(undefined);
    if (sessionMenu && !visibleSessions.some(item => item.id === sessionMenu.id)) setSessionMenu(undefined);
    if (panelMenu && !visiblePanels.some(item => item.id === panelMenu.panelId)) setPanelMenu(undefined);
  }, [panelMenu, splitTarget, sessionMenu, visiblePanels, visibleSessions]);
  // The pane leaves the snapshot a moment after the request returns; keep its
  // tab marked as closing until the server agrees it is gone.
  useEffect(() => {
    if (!closingPaneId) return;
    const present = (state?.terminalPanes ?? []).some(item => item.id === closingPaneId)
      || (state?.browserPanes ?? []).some(item => item.id === closingPaneId);
    if (!present) setClosingPaneId('');
  }, [closingPaneId, state?.terminalPanes, state?.browserPanes]);
  // A close whose snapshot never lands must not pin a spinner forever.
  useEffect(() => {
    if (!closingPaneId) return;
    const timer = window.setTimeout(() => setClosingPaneId(''), 10_000);
    return () => window.clearTimeout(timer);
  }, [closingPaneId]);
  // The rail is this view's own too: a panel opens with the default rail here, and
  // only this device's own remembered choice changes it.
  const sharedPanelUi = { ...DEFAULT_PANEL_UI, ...state?.ui.panels[panel?.id ?? ''] };
  const panelUi = { ...sharedPanelUi, ...(panel ? localToolUi[panel.id] : undefined) };
  useEffect(() => {
    if (!panel) return;
    // A device that has never seen this panel starts from the default rail, not from
    // whatever another device left open on the server.
    setLocalToolUi(previous => previous[panel.id] ? previous : { ...previous, [panel.id]: toolUiView(DEFAULT_PANEL_UI) });
  }, [panel?.id]);
  useEffect(() => { saveToolUi(localToolUi); }, [localToolUi]);
  // The rail's range follows the workspace, not the viewport: the sidebar can be
  // dragged at any time. Phones keep their full-screen drawer and never ask this.
  useEffect(() => {
    if (mobile) { setNarrowTools(false); return; }
    const node = mainRef.current;
    if (!node) return;
    const sync = (width: number) => {
      workspaceWidthRef.current = width;
      const narrow = width > 0 && width < PANEL_OVERLAY_BREAKPOINT;
      setNarrowTools(previous => previous === narrow ? previous : narrow);
    };
    const initial = node.getBoundingClientRect().width;
    sync(initial);
    if (initial > 0) setWorkspaceMeasured(previous => previous || initial);
    const observer = new ResizeObserver(entries => sync(entries[0].contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, [mobile, panel?.id, loading, state !== null]);
  const localToolEntry = panel ? localToolUi[panel.id] : undefined;
  const localToolRatio = localToolEntry?.toolWidthRatio;
  // A rail remembered as pixels (an older build, or the shared default) is converted
  // once. After that the ratio is what survives window and sidebar resizing.
  useEffect(() => {
    if (mobile || !panel || workspaceMeasured <= 0 || localToolRatio !== undefined) return;
    const ratio = ratioFromPanelWidth(localToolEntry?.toolWidth ?? panelUi.toolWidth, workspaceMeasured);
    setLocalToolUi(previous => {
      const entry = previous[panel.id];
      if (!entry || entry.toolWidthRatio !== undefined) return previous;
      return { ...previous, [panel.id]: { ...entry, toolWidthRatio: ratio } };
    });
  }, [mobile, panel?.id, workspaceMeasured, localToolRatio, localToolEntry?.toolWidth, panelUi.toolWidth]);
  // Before the first measurement (and before the migration effect lands) the same
  // pixel width still renders, so the rail never jumps on open.
  const panelWorkspaceWidth = workspaceMeasured
    || (typeof window === 'undefined' ? 0 : Math.max(0, window.innerWidth - (sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH)));
  const panelRatio = localToolRatio ?? ratioFromPanelWidth(panelUi.toolWidth, panelWorkspaceWidth);
  // The first snapshot seeds this view; after that its selection is its own.
  const seededPanel = useRef(false);
  useEffect(() => {
    if (!state || seededPanel.current || !visibleSessions.length) return;
    const sharedPanel = visiblePanels.find(item => item.id === state.ui.activePanelId);
    const seedSession = resolveSessionId(visibleSessions, '', sharedPanel?.sessionId, state.ui.activeSessionId);
    if (!seedSession) return;
    const seed = resolvePanelId(panelsOfSession(visiblePanels, seedSession), '', sharedPanel?.sessionId === seedSession ? sharedPanel.id : undefined);
    seededPanel.current = true;
    setLocalSessionId(seedSession);
    if (seed) setLocalPanelId(seed);
  }, [state, visibleSessions, visiblePanels]);
  useEffect(() => {
    if (!mobile || !panelUi.toolOpen) return;
    const width = window.innerWidth;
    toolsX.set(width);
    const controls = animate(toolsX, 0, pageTransition);
    return () => controls.stop();
  }, [mobile, panelUi.toolOpen, reducedMotion]);
  const peers = state?.agents.filter(a => a.panelId === panel?.id && !a.parentAgentId) ?? [];
  // A tab's browser and terminal panes are siblings of its Agents; all three
  // are interleaved in Herdr's pane order.
  const panelBrowsers = state?.browserPanes.filter(pane => pane.panelId === panel?.id) ?? [];
  const panelTerminals = state?.terminalPanes.filter(pane => pane.panelId === panel?.id) ?? [];
  const panes = mergePaneEntries(peers, panelBrowsers, panelTerminals, state?.paneOrder ?? []);
  // A panel visited here keeps its own Agent tab, seeded from the shared value once.
  useEffect(() => {
    if (!panel || !peers.length) return;
    setLocalAgents(previous => previous[panel.id] ? previous : { ...previous, [panel.id]: resolveAgentId(peers, undefined, panelUi.activeAgentId) });
  }, [panel?.id, peers.length, panelUi.activeAgentId]);
  const agent = peers.find(a => a.id === resolveAgentId(peers, localAgents[panel?.id ?? ''], panelUi.activeAgentId)) ?? peers[0];
  // The tab selection is the remembered non-Agent pane, then the Agent that was
  // showing before it, then the first Agent.
  const selectedPane = resolvePaneSelection(panes, panelUi.activePaneId, agent?.id);
  const browserPane = selectedPane?.kind === 'browser' ? selectedPane.browser : undefined;
  const terminalPane = selectedPane?.kind === 'terminal' ? selectedPane.terminal : undefined;
  // The CLI is a view mode of the selected Agent tab, not another Herdr pane.
  // The transcript and the real TUI describe the same process, so switching
  // here never creates or closes anything on the Herdr side.
  const cliOpen = Boolean(agent && panel && !browserPane && !terminalPane && panelUi.cliOpen);
  const selectedPaneId = selectedPane?.id ?? '';
  // Desktop has one `+` in the topbar and it adds a split. Conversation
  // creation stays on the sidebar's session row; phones keep the topbar `+`
  // for conversations because their split entry lives on the rail card.
  const topbarAddsSplit = !mobile && Boolean(panel);
  // With no Agent and no explicit choice the launch screen offers both; the
  // tab's own shell is the terminal branch of that choice.
  const launchTerminal = selectedPane ? undefined : panes.find(entry => entry.kind === 'terminal');
  // A browser or terminal pane can disappear with its pane. The stale selection
  // must fall back to the Agent rather than leaving the conversation column blank.
  useEffect(() => {
    if (!panel) return;
    if (!isStalePaneId(panes, panelUi.activePaneId)) return;
    patchPanelUi({ activePaneId: '' });
  }, [panel?.id, panelUi.activePaneId, panes]);
  // The header stack follows the active Agent, so it also follows the selected tab.
  const subagents = childrenOf(state?.agents ?? [], agent?.id);
  const completionSeen = state?.ui.completionSeen ?? {};
  const attentionSeen = state?.ui.attentionSeen ?? {};
  const waiting = attentionAgents(state?.agents ?? [], attentionSeen).filter(item => visiblePanelIds.has(item.panelId));
  const unreadCount = (state?.agents ?? []).filter(item => !item.parentAgentId && visiblePanelIds.has(item.panelId) && isUnread(item, completionSeen)).length;
  // One grouped list feeds both shells; subagents and archived projects stay out.
  const inbox = useMemo(() => buildAgentInbox({
    agents: (state?.agents ?? []).filter(agentItem => visiblePanelIds.has(agentItem.panelId)),
    panels: visiblePanels,
    sessions: visibleSessions,
    projects: visibleProjects,
    messages: state?.messages ?? [],
    runs: state?.runs ?? [],
    completionSeen: state?.ui.completionSeen ?? {},
    attentionSeen: state?.ui.attentionSeen ?? {},
  }), [state?.agents, state?.messages, state?.runs, state?.ui.completionSeen, state?.ui.attentionSeen, visiblePanels, visibleSessions, visibleProjects, visiblePanelIds]);
  const inboxCount = inbox.reduce((total, section) => total + section.rows.length, 0);
  const inboxRunning = inbox.find(section => section.key === 'running')?.rows.length ?? 0;
  const inboxWaiting = inbox.find(section => section.key === 'waiting')?.rows.length ?? 0;
  const currentStats = sessionStats(
    sessionPanels,
    state?.agents ?? [],
    state?.browserPanes ?? [],
    state?.terminalPanes ?? [],
    state?.runs ?? [],
    completionSeen,
    attentionSeen,
  );
  const railCards = session && state ? conversationCards({
    panels: sessionPanels,
    agents: state.agents,
    browsers: state.browserPanes,
    terminals: state.terminalPanes,
    paneOrder: state.paneOrder,
    runs: state.runs,
    ui: state.ui,
    activePanelId: panel?.id,
    activePaneOverride: selectedPaneId,
    completionSeen,
    attentionSeen,
  }) : [];
  const activeRailCard = panel ? railCards.find(card => card.panel.id === panel.id) : undefined;
  const splitPanel = splitTarget ? visiblePanels.find(item => item.id === splitTarget.panelId) : undefined;
  const panelMenuTarget = panelMenu ? visiblePanels.find(item => item.id === panelMenu.panelId) : undefined;
  const splitPaneCount = splitPanel && state ? mergePaneEntries(
    state.agents.filter(item => item.panelId === splitPanel.id && !item.parentAgentId),
    state.browserPanes.filter(item => item.panelId === splitPanel.id),
    state.terminalPanes.filter(item => item.panelId === splitPanel.id),
    state.paneOrder,
  ).length : 0;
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
  // `@` in the composer can reference any other conversation in this project group.
  const mentionTargets = useMemo(() => state && project && panel
    ? buildMentionTargets({ projects: state.projects, panels: state.panels, agents: state.agents, runs: state.runs, currentProjectId: project.id, currentPanelId: panel.id })
    : [], [state?.projects, state?.panels, state?.agents, state?.runs, project?.id, panel?.id]);
  const detectedCapability = state?.capabilities.find(c => c.kind === agent?.kind);
  const capability = agent?.inputReady === false ? { ...(detectedCapability ?? { kind: agent.kind, name: agent.name, models: [], reasoning: [], commands: [], supportsSubagents: false }), available: false, reason: agent.readOnlyReason } : detectedCapability;
  const herdrConnected = connected && state?.runtime.status === 'ready';
  // The team strip belongs to the lead conversation. Poll while it is open: the
  // server resolves run.json against the same live snapshot, and a member's
  // workflow state changes without any Agent event of its own.
  useEffect(() => {
    if (!authenticated || !agent || agent.parentAgentId) { setTeam(null); return; }
    let cancelled = false;
    let inFlight = false;
    const load = async () => {
      // A hidden PWA keeps burning battery/network on a poll nobody reads; an
      // overlapping response must not overwrite a newer roster either.
      if (inFlight || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
      inFlight = true;
      try {
        const result = await api<{ team: TeamView | null }>(`/api/weeco/team?agentId=${encodeURIComponent(agent.id)}`);
        if (!cancelled) setTeam(result.team);
      } catch { /* A team lookup must never break the conversation it decorates. */ }
      finally { inFlight = false; }
    };
    void load();
    const timer = window.setInterval(load, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [authenticated, agent?.id, agent?.sessionId, agent?.parentAgentId, teamRefresh]);
  // The member surface is meaningful only while its lead, run and native session
  // still match. Anything else closes it instead of offering a stale write path.
  useEffect(() => {
    if (!memberTarget) return;
    if (memberTarget.leadAgentId !== agent?.id) { setMemberTarget(null); return; }
    // A team that disappeared (closed, tied mtimes, lead unbound) must not keep
    // a member surface alive; the next poll with a real team starts clean.
    if (!team || team.runId !== memberTarget.runId) { setMemberTarget(null); return; }
    const current = team.members.find(member => member.key === memberTarget.memberKey);
    if (!current?.canRead || current.agentId !== memberTarget.agentId) setMemberTarget(null);
  }, [agent?.id, team, memberTarget]);
  // The rail can be closed from the topbar or by navigation; a member surface
  // must never survive it and reappear on the next unrelated open.
  useEffect(() => {
    if (memberTarget && !panelUi.toolOpen) setMemberTarget(null);
  }, [memberTarget, panelUi.toolOpen]);
  const teamMember: TeamMemberView | undefined = memberTarget && team?.runId === memberTarget.runId
    ? team.members.find(member => member.key === memberTarget.memberKey)
    : undefined;
  const memberAgent = memberTarget ? state?.agents.find(item => item.id === memberTarget.agentId && !item.parentAgentId) : undefined;
  const memberPanel = memberTarget ? state?.panels.find(item => item.id === memberTarget.panelId) : undefined;
  const memberProject = memberTarget ? state?.projects.find(item => item.id === memberTarget.projectId) : undefined;
  // Pane ids are reused. Only the session captured when the member was opened
  // may receive this surface's writes; the server checks the same field.
  const memberSessionValid = Boolean(memberAgent && memberTarget && memberAgent.sessionId === memberTarget.expectedSession);
  const memberUsable = Boolean(memberTarget && teamMember?.canRead && memberAgent && memberSessionValid && memberPanel && memberProject);
  const memberBlockReason = memberTarget && !memberUsable
    ? memberAgent && teamMember?.canRead && !memberSessionValid ? '成员会话已变化，请重新打开团队' : teamMember?.reason ?? '成员当前不可操作'
    : '';
  const memberMessages = useMemo(() => memberTarget && state ? state.messages.filter(message => message.agentId === memberTarget.agentId) : [], [state?.messages, memberTarget?.agentId]);
  const memberRuns = useMemo(() => memberTarget && state ? state.runs.filter(run => run.agentId === memberTarget.agentId) : [], [state?.runs, memberTarget?.agentId]);
  const memberPending = useMemo(() => memberTarget && state ? state.pending.filter(item => item.agentId === memberTarget.agentId) : [], [state?.pending, memberTarget?.agentId]);
  const memberMentionTargets = useMemo(() => state && memberPanel && memberProject
    ? buildMentionTargets({ projects: state.projects, panels: state.panels, agents: state.agents, runs: state.runs, currentProjectId: memberProject.id, currentPanelId: memberPanel.id })
    : [], [state?.projects, state?.panels, state?.agents, state?.runs, memberPanel?.id, memberProject?.id]);
  // `queued` means Herdr has the Agent blocked on the reader, not working; the
  // session row marks it as waiting so a spinner never stands for a stale wait.
  const liveRuns = state?.runs.filter(r => ['running', 'queued'].includes(r.status) && state.agents.some(a => a.id === r.agentId && !a.parentAgentId)) ?? [];
  // Archived conversations still run in Herdr, but they are not part of this view's counts.
  const visibleLiveRuns = liveRuns.filter(run => visiblePanelIds.has(run.panelId));
  const running = visibleLiveRuns.filter(r => r.status === 'running');
  const waitingRuns = visibleLiveRuns.filter(r => r.status === 'queued');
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
  function patchPanelUiFor(targetId: string, patch: ToolUiInput) {
    // The rail moves here first. The shared copy of these fields is kept in step for
    // older tabs still running the previous build, but this view never reads it back.
    const shared = { ...DEFAULT_PANEL_UI, ...stateRef.current?.ui.panels[targetId] };
    const current = localToolUi[targetId] ?? toolUiView(shared);
    setLocalToolUi(previous => ({ ...previous, [targetId]: toolUiView({ ...current, ...patch }) }));
    void updateUi({ panels: { [targetId]: { ...shared, ...patch } } });
  }
  function patchPanelUi(patch: ToolUiInput) {
    if (panel) patchPanelUiFor(panel.id, patch);
    // The member conversation is a transient mode of the rail: every other
    // destination (files, subagents, background) or a close leaves it.
    if (patch.toolTab !== undefined || patch.selectedFile !== undefined || patch.toolOpen === false) setMemberTarget(null);
  }
  // The Agent tab switch is this view's own move before it reaches the shared
  // default. Both ids are written so a later browser selection knows where to
  // return when the mirror goes away. `chooseAgentIn` lets the phone split
  // stack pick an Agent without the transcript staying on the previous one.
  function chooseAgentIn(targetPanelId: string, id: string) {
    setLocalAgents(previous => ({ ...previous, [targetPanelId]: id }));
    patchPanelUiFor(targetPanelId, { activeAgentId: id, activePaneId: id });
  }
  function chooseAgent(id: string) { if (panel) chooseAgentIn(panel.id, id); }
  // Non-Agent panes (a browser mirror or a plain terminal) are selected by pane
  // id alone; `activeAgentId` stays put as the fallback to return to.
  function choosePane(id: string) {
    if (!panel) return;
    const entry = panes.find(item => item.id === id);
    if (entry && entry.kind !== 'agent') { patchPanelUi({ activePaneId: id }); return; }
    chooseAgent(id);
  }
  /**
   * Open a team member in the rail. The native session is captured now: a later
   * pane reuse changes the Agent behind this id, and the server refuses writes
   * to any session other than the one recorded here.
   */
  async function openMember(key: string) {
    if (!team || !agent || team.leadPaneId !== agent.id) return;
    const member = team.members.find(item => item.key === key);
    if (!member) return;
    if (!member.canRead || !member.agentId) {
      reportError(member.reason ?? '成员当前不可打开', 'weeco-member-open');
      setTeamRefresh(previous => previous + 1);
      return;
    }
    const live = member.agentId
      ? stateRef.current?.agents.find(item => item.id === member.agentId && !item.parentAgentId)
      : undefined;
    const tab = live ? stateRef.current?.panels.find(item => item.id === live.panelId) : undefined;
    const owner = tab ? stateRef.current?.projects.find(item => item.id === tab.projectId) : undefined;
    if (!live?.sessionId || !tab || !owner) {
      reportError('成员会话已变化，请重新打开团队', 'weeco-member-open');
      setTeamRefresh(previous => previous + 1);
      return;
    }
    // The roster can be one poll old. Prove the recorded member session still
    // owns this pane before reading its transcript, not only before writing.
    try {
      await api(`/api/weeco/member?runId=${encodeURIComponent(team.runId)}&memberKey=${encodeURIComponent(key)}&agentId=${encodeURIComponent(live.id)}&expectedSession=${encodeURIComponent(live.sessionId)}`);
    } catch (error) {
      reportError(userErrorText(error), 'weeco-member-open');
      setTeamRefresh(previous => previous + 1);
      return;
    }
    patchPanelUi({ toolOpen: true });
    setMemberTarget({ leadAgentId: agent.id, runId: team.runId, memberKey: key, agentId: live.id, panelId: tab.id, projectId: owner.id, expectedSession: live.sessionId });
  }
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
  /** Local navigation into a conversation; the server copy is written separately. */
  function showPanel(next: Panel) {
    setMemberTarget(null);
    setSwipedPanel('');
    setLocalSessionId(next.sessionId);
    setLocalPanelId(next.id);
    if (mobile) {
      clearPaneDrag();
      setMobileOpenProject(undefined);
      setMobileOpenSession(next.sessionId);
      setMobilePane('conversation');
    }
  }
  // The view moves first; the server copy only matters to the next window that opens.
  async function selectPanel(next: Panel) {
    // Only a tab switch already inside the phone conversation page fades in;
    // opening it from the list still uses the page push. Clearing the stale id
    // keeps a later list → conversation return from replaying it.
    setTabSwitchId(mobile && mobilePane === 'conversation' && panel && panel.id !== next.id ? next.id : undefined);
    showPanel(next);
    await updateUi({ activePanelId: next.id, activeSessionId: next.sessionId, lastPanels: { [next.sessionId]: next.id } });
  }
  /** Pick the conversation a session should show, preferring its last one this view read. */
  function panelForSession(targetSession: Session): Panel | undefined {
    const candidates = panelsOfSession(visiblePanels, targetSession.id);
    const remembered = state ? state.ui.lastPanels[targetSession.id] : undefined;
    return candidates.find(item => item.id === remembered) ?? candidates[0];
  }
  // One patch moves the workspace, selects the Agent and clears its wait mark together.
  function jumpToAgent(target: Agent): boolean {
    const current = stateRef.current;
    if (!current) return false;
    const targetPanel = current.panels.find(item => item.id === target.panelId);
    if (!targetPanel) return false;
    // A notification is an explicit request to look at this conversation, so
    // remove anything that would otherwise cover it.
    if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobileOpenSession(targetPanel.sessionId); setMobilePane('conversation'); }
    setSwipedPanel('');
    setCreateOpen(false);
    setPreview(undefined);
    setMenuProject('');
    setSessionMenu(undefined);
    setSplitTarget(undefined);
    setClosingProject('');
    setDeleteWorktreeOnClose(false);
    setClosingPanel(undefined);
    setClosingSession(undefined);
    setClosingAgent(undefined);
    setSettingsOpen(false);
    setLocalSessionId(targetPanel.sessionId);
    setLocalPanelId(targetPanel.id);
    setLocalAgents(previous => ({ ...previous, [targetPanel.id]: target.id }));
    // The rail's device-local copy wins over the shared snapshot, so the jump must
    // write it too; otherwise an open rail (or a stale terminal/browser pane)
    // survives the navigation and still covers the conversation.
    setMemberTarget(null);
    patchPanelUiFor(targetPanel.id, { activeAgentId: target.id, activePaneId: target.id, toolOpen: false });
    void updateUi({
      activePanelId: targetPanel.id,
      activeSessionId: targetPanel.sessionId,
      lastPanels: { [targetPanel.sessionId]: targetPanel.id },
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
  function changeDraftFor(target: string, next: Draft) {
    const queued = offlineSends.get(target);
    // Editing means the user no longer wants the old text sent automatically.
    if (queued && !sameDraft(next, queued.draft)) {
      offlineSends.delete(target);
      saveOfflineSends(offlineSends);
      setOfflineQueueState(target, false);
    }
    sendIds.current.delete(target);
    setDrafts(previous => ({ ...previous, [target]: next }));
    clearTimeout(draftTimers.current.get(target));
    draftTimers.current.set(target, setTimeout(() => { draftTimers.current.delete(target); void api('/api/ui', { method: 'PATCH', body: JSON.stringify({ drafts: { [target]: next } }) }).then(() => setDraftSyncError('')).catch(e => { setDraftSyncError(shouldReportDraftSyncError(e, navigator.onLine) ? `草稿未同步：${userErrorText(e)}` : ''); }); }, 250));
  }
  function changeDraft(next: Draft) {
    if (!agent) return;
    changeDraftFor(agent.id, next);
  }
  async function submitDraft(target: string, draft: Draft, requestId: string, confirm: boolean, claim?: MemberClaim): Promise<void> {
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
      // Admission is fast; the timeout only matters when the page was frozen and fetch never
      // settles. It is treated as a network error, so the same requestId is retried later.
      const accepted = await api<{ pendingId?: string }>(`/api/agents/${target}/messages`, { method: 'POST', body: JSON.stringify({ content: draft.text, contexts: draft.contexts, requestId, ...(confirm ? { confirm: true } : {}), ...(claim ? { expectedSession: claim.expectedSession, runId: claim.runId, memberKey: claim.memberKey } : {}) }), timeoutMs: 30000 });
      if (accepted?.pendingId) {
        const pendingId = accepted.pendingId;
        window.setTimeout(() => {
          const latest = stateRef.current;
          const visible = latest?.pending.some(item => item.id === pendingId)
            || latest?.messages.some(message => message.pendingId === pendingId);
          // The server accepted the message but the event frame never arrived (a frozen or
          // half-open socket). One snapshot fetch shows the bubble without sending again.
          if (!visible) void syncState();
        }, 1200);
      }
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
  async function sendTo(target: string, confirm = false, stored?: OfflineSend, claim = stored?.claim): Promise<void> {
    const draft = stored?.draft ?? draftsRef.current[target] ?? emptyDraft;
    const requestId = stored?.requestId ?? sendIds.current.get(target) ?? createRequestId();
    sendIds.current.set(target, requestId);
    offlineSends.delete(target);
    saveOfflineSends(offlineSends);
    setOfflineQueueState(target, false);
    try {
      await submitDraft(target, draft, requestId, confirm, claim);
      sendIds.current.delete(target);
    } catch (error) {
      if (isNetworkError(error) && (draft.text.trim() || draft.contexts.length)) {
        // Keep the same requestId so a reconnect can retry idempotently. The composer's
        // status line and the offline bar already say the message is waiting.
        offlineSends.set(target, { draft, requestId, ...(claim ? { claim } : {}) });
        saveOfflineSends(offlineSends);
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
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  useEffect(() => {
    if (!authenticated) return;
    const retry = () => {
      if (retryingOffline.current || typeof navigator === 'undefined' || !navigator.onLine) return;
      const entries = [...offlineSends.entries()];
      if (!entries.length) return;
      retryingOffline.current = true;
      void (async () => {
        for (const [target, entry] of entries) {
          const current = draftsRef.current[target] ?? emptyDraft;
          const untouched = !current.text.trim() && !current.contexts.length;
          // A restored queue can arrive before its draft; send the persisted draft directly.
          // If the user typed something new instead, their text wins and the old entry is dropped.
          if (!untouched && !sameDraft(current, entry.draft)) {
            offlineSends.delete(target);
            saveOfflineSends(offlineSends);
            setOfflineQueueState(target, false);
            continue;
          }
          try {
            await sendToRef.current(target, false, entry);
          } catch (error) {
            // The member's pane now belongs to another session: the retry can
            // never succeed, so drop it instead of hammering the server.
            if ((error as { code?: unknown })?.code === 'session_mismatch') {
              offlineSends.delete(target);
              saveOfflineSends(offlineSends);
              setOfflineQueueState(target, false);
              continue;
            }
            // Still offline: keep the entry and wait for the next online/reconnect event.
            if (isNetworkError(error) || !navigator.onLine) break;
            // The server rejected a queued message for a reason a retry cannot fix
            // (validation, changed prompt, gone Agent). Drop the queue entry and say
            // why; silently breaking here looked like a successful auto-send.
            offlineSends.delete(target);
            saveOfflineSends(offlineSends);
            setOfflineQueueState(target, false);
            reportErrorRef.current(userErrorText(error), 'offline-send');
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
  async function uploadFile(target: string, file: File, claim?: MemberClaim) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('无法读取文件'));
      reader.readAsDataURL(file);
    });
    const result = await api<{ path: string; relativePath: string }>(`/api/agents/${target}/attachments`, { method: 'POST', body: JSON.stringify({ name: file.name, content_type: file.type, data_base64: dataUrl.slice(dataUrl.indexOf(',') + 1), ...(claim ? { expectedSession: claim.expectedSession, runId: claim.runId, memberKey: claim.memberKey } : {}) }) });
    return result.relativePath;
  }
  /** A create route may answer with the Panel itself or wrap it; both are the same record. */
  function normalizePanel(value: Panel | { panel?: Panel } | undefined, sessionId: string): Panel | undefined {
    if (!value) return undefined;
    const raw = ('panel' in value ? value.panel : value) as Panel | undefined;
    if (!raw?.id) return undefined;
    return { ...raw, sessionId: raw.sessionId || sessionId };
  }
  async function createProject(path: string) {
    setBusy(true); setError('');
    try {
      const opened = await api<{ project: Project; panel?: Panel; session?: Session }>('/api/projects', { method: 'POST', body: JSON.stringify({ path }) });
      if (opened.session) setState(previous => previous ? addSession(previous, opened.session!) : previous);
      const created = normalizePanel(opened.panel, opened.session?.id ?? opened.panel?.sessionId ?? '');
      if (created) {
        setState(previous => previous ? addPanel(previous, created) : previous);
        // Landing in the project is the point of the action, so this view follows the new conversation.
        showPanel(created);
      } else if (opened.session) {
        setLocalSessionId(opened.session.id);
        if (mobile) { setMobileOpenProject(opened.project.id); setMobileOpenSession(opened.session.id); }
      }
      rememberRecentProject(opened.project.name, opened.project.path);
      setCreateOpen(false);
    }
    catch (e) {
      // The picker owns the trust confirmation; everything else stays in the shared banner.
      if (isTrustRequired(e)) throw e;
      setError(userErrorText(e));
    } finally { setBusy(false); }
  }
  async function enterWorktree(result: { project: Project; panel?: Panel; session?: Session }) {
    if (result.session) setState(previous => previous ? addSession(previous, result.session!) : previous);
    const created = normalizePanel(result.panel, result.session?.id ?? result.panel?.sessionId ?? '');
    if (created) {
      setState(previous => previous ? addPanel(previous, created) : previous);
      showPanel(created);
    } else if (result.session) {
      setLocalSessionId(result.session.id);
    }
    rememberRecentProject(result.project.name, result.project.path);
    // A new checkout inside a collapsed repository must reveal its group.
    const repoKey = result.project.worktree?.repoKey;
    const mainId = repoKey ? state?.projects.find(item => item.worktree?.repoKey === repoKey && !item.worktree.isLinked)?.id : undefined;
    if (state) {
      const collapsed = state.ui.collapsed.filter(id => id !== result.project.id && id !== mainId);
      if (collapsed.length !== state.ui.collapsed.length) void updateUi({ collapsed });
    }
    setWorktreeCreateFor(undefined);
  }
  /**
   * Start an Agent in an existing conversation. This is the split path: the
   * server splits the tab right; the returned Agent is inserted here so the
   * pane row / facepile show it before the next snapshot.
   */
  async function addAgent(kind: Agent['kind'], config: { model?: string; reasoning?: string; permissionMode?: ClaudePermissionMode } = {}, targetPanelId = panel?.id, split = false) {
    if (!targetPanelId) return;
    const targetId = targetPanelId;
    const target = stateRef.current?.panels.find(item => item.id === targetId);
    setBusy(true);
    setAgentError('');
    setAgentLaunching(kind);
    try {
      const created = await api<Agent>(`/api/panels/${targetId}/agents`, { method: 'POST', body: JSON.stringify({ kind, ...config, ...(split ? { split: true } : {}) }) });
      setState(previous => previous ? addAgentRecord(previous, created) : previous);
      setLocalAgents(previous => ({ ...previous, [targetId]: created.id }));
      patchPanelUiFor(targetId, { activeAgentId: created.id, activePaneId: created.id });
      if (target) showPanel(target);
      setSplitTarget(undefined);
    } catch (e) {
      // The picker/menu is still on screen, so the failure belongs beside the option that caused it.
      setAgentError(userErrorText(e));
    } finally { setAgentLaunching(null); setBusy(false); }
  }
  /** New session = Herdr workspace; the server also returns its root conversation. */
  async function newSession(target: Project) {
    if (creatingSessionFor) return;
    setMenuProject('');
    setSessionMenu(undefined);
    setCreatingSessionFor(target.id);
    try {
      const created = await api<{ session: Session; panel?: Panel }>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ projectId: target.id, path: target.path }),
      });
      const createdPanel = normalizePanel(created.panel, created.session.id);
      setState(previous => {
        if (!previous) return previous;
        const next = addSession(previous, created.session);
        return createdPanel ? addPanel(next, createdPanel) : next;
      });
      setLocalSessionId(created.session.id);
      if (createdPanel) {
        setLocalPanelId(createdPanel.id);
        setSwipedPanel('');
        if (mobile) { clearPaneDrag(); setMobileOpenProject(undefined); setMobileOpenSession(created.session.id); setMobilePane('conversation'); }
      }
      await updateUi({
        activeSessionId: created.session.id,
        ...(createdPanel ? { activePanelId: createdPanel.id, lastPanels: { [created.session.id]: createdPanel.id } } : {}),
      });
    } catch (e) { reportError(userErrorText(e)); } finally { setCreatingSessionFor(''); }
  }
  /** New conversation = Herdr tab; it never splits. */
  async function newConversation(targetSessionId: string) {
    if (creatingConversationFor) return;
    setCreatingConversationFor(targetSessionId);
    try {
      const raw = await api<Panel | { panel?: Panel }>(`/api/sessions/${targetSessionId}/panels`, { method: 'POST', body: '{}' });
      const created = normalizePanel(raw, targetSessionId);
      if (!created) throw new Error('服务端没有返回新对话');
      // Open the new conversation now. Waiting for the next snapshot put a 7.5 MB
      // reset in front of this page on phones.
      setState(previous => previous ? addPanel(previous, created) : previous);
      showPanel(created);
      await updateUi({
        activeSessionId: targetSessionId,
        activePanelId: created.id,
        lastPanels: { [targetSessionId]: created.id },
      });
    } catch (e) { reportError(userErrorText(e)); } finally { setCreatingConversationFor(''); }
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
  async function closeProject(force: boolean, group = false) {
    const removeWorktree = Boolean(closingTarget?.worktree?.isLinked && deleteWorktreeOnClose);
    setBusy(true);
    try {
      if (removeWorktree) await api(`/api/projects/${closingProject}/worktree`, { method: 'DELETE', body: JSON.stringify({ force: true }) });
      else await api(`/api/projects/${closingProject}`, { method: 'DELETE', body: JSON.stringify({ force, group }) });
      if (mobile && mobileOpenProject === closingProject) setMobileOpenProject(undefined);
      setClosingProject('');
      setDeleteWorktreeOnClose(false);
    } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  /** Close the checkout group and delete its directories; the path list is gone from the picker too. */
  async function purgeProject() {
    if (!purgingProject || busy) return;
    const target = purgingProject;
    const paths = [target.path, ...(target.worktree && !target.worktree.isLinked
      ? (state?.projects ?? []).filter(item => item.worktree?.isLinked && item.worktree.repoKey === target.worktree!.repoKey).map(item => item.path)
      : [])].filter(Boolean);
    setBusy(true);
    try {
      await api(`/api/projects/${target.id}`, { method: 'DELETE', body: JSON.stringify({ force: true, purge: true }) });
      for (const path of paths) forgetRecentProject(path);
      if (mobile && mobileOpenProject === target.id) setMobileOpenProject(undefined);
      setPurgingProject(undefined);
      setPurgeAcknowledged(false);
    } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  /** Archiving closes the group's workspaces; the record lets restore recreate them. */
  async function archiveProject() {
    if (!archivingProject || busy) return;
    setBusy(true);
    try {
      await api(`/api/projects/${archivingProject.id}/archive`, { method: 'POST', body: JSON.stringify({ force: true }) });
      setArchivingProject(undefined);
    } catch (e) { reportError(userErrorText(e)); } finally { setBusy(false); }
  }
  /**
   * A failed restore stays on its own row: the record is still there, and the
   * same button is the retry. A successful restore enters the project; a
   * zero-create restore says nothing extra, while recreated sessions or failed
   * checkouts keep their caveat beside the project list and in the phone view.
   */
  async function restoreArchive(record: ArchivedProject) {
    if (restoringArchiveId) return;
    setRestoringArchiveId(record.id);
    setRestoreNotice(undefined);
    setArchiveErrors(previous => { const next = { ...previous }; delete next[record.id]; return next; });
    try {
      const restored = await api<RestoredArchive>(`/api/archive/${encodeURIComponent(record.id)}/restore`, { method: 'POST', body: '{}' });
      rememberRecentProject(restored.project.name, restored.project.path);
      setSidebarView('projects');
      if (restored.panel) await selectPanel(restored.panel);
      // Recreated empty sessions are not the old Agent conversations; say so
      // in place, and keep checkout failures visible next to the new project.
      const notice = restoreOutcomeNotice({
        createdSessions: restored.sessions?.length ?? 0,
        failedCheckouts: restored.failedCheckouts ?? [],
      });
      setRestoreNotice(notice ? { ...notice, projectId: restored.project.id } : undefined);
      if (restored.failedWorktrees?.length) {
        reportError(`Worktree 未能全部恢复：${restored.failedWorktrees.map(item => item.name).join('、')}`);
      }
    } catch (e) {
      setArchiveErrors(previous => ({ ...previous, [record.id]: userErrorText(e) }));
    } finally { setRestoringArchiveId(''); }
  }
  /** Leaving a view never leaves a menu floating over the other one. */
  function changeSidebarView(next: SidebarView) {
    if (next === sidebarView) return;
    setSidebarView(next);
    setMenuProject('');
    if (mobile) setSwipedPanel('');
  }
  async function closePanel(force: boolean) {
    if (!closingPanel) return;
    const closed = closingPanel;
    // Closing the conversation being read keeps the view in the same session:
    // choose the sibling before the request so the snapshot that removes the
    // panel already sees a selection in the same neighbourhood.
    const sibling = state && panel?.id === closed.id ? siblingPanelId(visiblePanels, closed.id) : '';
    const siblingPanel = visiblePanels.find(item => item.id === sibling);
    if (siblingPanel) { setLocalPanelId(siblingPanel.id); setLocalSessionId(siblingPanel.sessionId); }
    setBusy(true);
    try {
      await api(`/api/panels/${closed.id}`, { method: 'DELETE', body: JSON.stringify({ force }) });
      setClosingPanel(undefined);
    } catch (e) {
      // The panel still exists when the delete failed; put the view back on it.
      if (siblingPanel) { setLocalPanelId(closed.id); setLocalSessionId(closed.sessionId); }
      reportError(userErrorText(e));
    } finally { setBusy(false); }
  }
  /** Closing a session = closing its Herdr workspace, all its conversations included. */
  async function closeSession(force: boolean) {
    if (!closingSession) return;
    const closed = closingSession;
    const sibling = state ? siblingSessionId(visibleSessions, closed.id) : '';
    const siblingSession = visibleSessions.find(item => item.id === sibling);
    const siblingPanel = siblingSession ? panelForSession(siblingSession) : undefined;
    const moving = panel?.sessionId === closed.id || sessionId === closed.id;
    if (moving && siblingSession) {
      setLocalSessionId(siblingSession.id);
      setLocalPanelId(siblingPanel?.id ?? '');
    }
    setBusy(true);
    try {
      await api(`/api/sessions/${closed.id}`, { method: 'DELETE', body: JSON.stringify({ force }) });
      setClosingSession(undefined);
      if (mobile && (mobileOpenSession === closed.id || mobileOpenSession === undefined)) {
        setMobileOpenSession(siblingSession && siblingPanel ? siblingSession.id : undefined);
        if (!siblingPanel) setMobilePane('list');
      }
    } catch (e) {
      if (moving && siblingSession) {
        setLocalSessionId(closed.id);
        if (panel) setLocalPanelId(panel.id);
      }
      reportError(userErrorText(e));
    } finally { setBusy(false); }
  }
  /** The conversation-level menu on a phone rail card (long press / context menu). */
  function requestClosePanel(target: Panel) {
    setClosingPanel(target);
  }
  function openSessionMenu(id: string, trigger: HTMLElement) {
    if (sessionMenu?.id === id) { setSessionMenu(undefined); return; }
    setSessionMenu({ id, anchor: trigger });
  }
  function openSplitMenu(panelId: string, trigger?: HTMLElement, dialog = false) {
    setAgentError('');
    setSplitTarget({ panelId, dialog: dialog || undefined, ...(trigger ? { anchor: trigger } : {}) });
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
  async function closePane() {
    if (!closingPane) return;
    setBusy(true);
    const pane = closingPane.kind === 'terminal' ? closingPane.terminal : closingPane.browser;
    // Herdr hands focus to a neighbour; pick the same one locally so a
    // terminal-only tab does not fall back to the launcher after its active
    // pane closes.
    const neighbour = neighbourPaneId(panes, pane.id);
    // Mark the tab immediately: the dialog closes when the request returns, but
    // the pane itself lingers until the next snapshot.
    setClosingPaneId(pane.id);
    try {
      await api(`/api/panes/${encodeURIComponent(pane.id)}`, { method: 'DELETE', body: '{}' });
      // Drop the choice now; the next snapshot names whatever pane takes its
      // place. A terminal-only tab has no Agent to fall back to, so an empty
      // choice there must pick the remaining pane instead of the launcher.
      const chooseNeighbour = panelUi.activePaneId === pane.id
        || (!panelUi.activePaneId && !agent);
      if (panel?.id === pane.panelId && chooseNeighbour) {
        patchPanelUi({ activePaneId: neighbour ?? '' });
      }
      setClosingPane(undefined);
    } catch (e) {
      setClosingPaneId('');
      reportError(userErrorText(e));
    } finally { setBusy(false); }
  }
  async function refreshCapabilities() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await api('/api/runtime/refresh', { method: 'POST', body: '{}' });
      const snapshot = await api<Snapshot>('/api/state');
      setState(current => !current ? snapshot : snapshot.seq < current.seq ? current : rebaseSnapshot(current, snapshot));
      // The connection list below already shows the fresh result.
    } catch (e) { reportError(userErrorText(e)); }
    finally { setRefreshing(false); }
  }
  /** A member conversation previews files in its own project, never the lead's. */
  function openFileIn(targetProject: Project, input: string, change?: FileChange) {
    const reference = previewReference(input, targetProject.path);
    const changeLine = change?.located !== false ? change?.hunks.find(hunk => hunk.newStart > 0)?.newStart : undefined;
    // The server decides whether the preview scope admits this path; never drop it here.
    setPreview({ project: targetProject, path: reference.path.replace(/^\.\//, ''), line: reference.line ?? changeLine, ...(change ? { change } : {}) });
  }
  const openFile = useCallback((input: string, change?: FileChange) => {
    if (project) openFileIn(project, input, change);
  }, [project]);
  /**
   * One binding for both mounts of a conversation. The center panel and the
   * right rail must send, answer, stop and configure through the same handlers;
   * a member surface only adds the session it approved.
   */
  function conversationPropsFor(
    targetAgent: Agent,
    targetPanel: Panel,
    targetProject: Project,
    targetMessages: Message[],
    targetRuns: Run[],
    targetPending: PendingMessage[],
    targetMentions: ReturnType<typeof buildMentionTargets>,
    claim: MemberClaim | undefined,
    keyboard: boolean,
    member: boolean,
  ): ConversationProps {
    const guarded = claim ? { expectedSession: claim.expectedSession, runId: claim.runId, memberKey: claim.memberKey } : {};
    const post = (path: string, body: Record<string, unknown> = {}) => api(path, { method: 'POST', body: JSON.stringify({ ...body, ...guarded }), timeoutMs: 30000 });
    const targetCapability = targetAgent.inputReady === false
      ? { ...(state?.capabilities.find(c => c.kind === targetAgent.kind) ?? { kind: targetAgent.kind, name: targetAgent.name, models: [], reasoning: [], commands: [], supportsSubagents: false }), available: false, reason: targetAgent.readOnlyReason }
      : state?.capabilities.find(c => c.kind === targetAgent.kind);
    return {
      agent: targetAgent,
      messages: targetMessages,
      runs: targetRuns,
      project: targetProject,
      capability: targetCapability,
      draft: drafts[targetAgent.id] ?? emptyDraft,
      connected: herdrConnected,
      offlineQueued: offlineQueued.includes(targetAgent.id),
      draftSyncError,
      keepKeyboardOpen: keyboard,
      onDraft: next => changeDraftFor(targetAgent.id, next),
      onSend: confirm => sendTo(targetAgent.id, confirm, undefined, claim),
      onUploadFile: file => uploadFile(targetAgent.id, file, claim),
      onStop: async runId => { await post(`/api/runs/${runId}/stop`, { expectedAgentId: targetAgent.id }); },
      onRetry: async runId => { await api(`/api/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({ requestId: createRequestId() }) }); },
      onAnswer: input => api<AnswerResponse>(`/api/agents/${targetAgent.id}/input`, { method: 'POST', body: JSON.stringify({ ...input, ...guarded }), timeoutMs: 30000 }),
      pending: targetPending,
      onPendingSend: async pendingId => { await post(`/api/agents/${targetAgent.id}/pending/${pendingId}/send`); },
      onPendingSubmit: async pendingId => { await post(`/api/agents/${targetAgent.id}/pending/${pendingId}/submit`); },
      onPendingClear: async pendingId => { await post(`/api/agents/${targetAgent.id}/pending/${pendingId}/clear`); },
      onPendingReconcile: async pendingId => { await post(`/api/agents/${targetAgent.id}/pending/${pendingId}/reconcile`); },
      onPendingDiscard: async pendingId => { await post(`/api/agents/${targetAgent.id}/pending/${pendingId}/discard`); },
      onPendingClearResend: async pendingId => { await api(`/api/agents/${targetAgent.id}/pending/${pendingId}/clear-resend`, { method: 'POST', body: JSON.stringify(guarded), timeoutMs: 60000 }); },
      onPendingSubmitResend: async pendingId => { await api(`/api/agents/${targetAgent.id}/pending/${pendingId}/submit-resend`, { method: 'POST', body: JSON.stringify(guarded), timeoutMs: 60000 }); },
      onConfigure: patch => api(`/api/agents/${targetAgent.id}`, { method: 'PATCH', body: JSON.stringify({ ...patch, ...guarded }) }).then(() => undefined),
      onCancelConfig: async () => { await api(`/api/agents/${targetAgent.id}/config`, { method: 'DELETE', body: JSON.stringify(guarded) }); },
      onOpenFile: (path, change) => openFileIn(targetProject, path, change),
      onOpenBackgroundTask: taskId => {
        setBackgroundFocus({ agentId: targetAgent.id, taskId, at: Date.now() });
        if (member) setMemberTarget(null);
        patchPanelUi({ toolOpen: true, toolTab: 'background' });
      },
      backgroundTasks: state?.backgroundTasks ?? [],
      searchFiles: query => api<FileEntry[]>(`/api/projects/${targetProject.id}/search?q=${encodeURIComponent(query)}`),
      listProjectFiles: path => api<FileEntry[]>(`/api/projects/${targetProject.id}/files?path=${encodeURIComponent(path)}`),
      suggestionsDismissed: state?.ui.suggestionsDismissed.includes(targetPanel.id) ?? true,
      onDismissSuggestions: () => void updateUi({ suggestionsDismissed: [...(state?.ui.suggestionsDismissed ?? []), targetPanel.id] }),
      onLoadEarlier: () => loadEarlier(targetAgent.id),
      listCommands: listAgentCommands,
      mentionTargets: targetMentions,
      ...(member ? { scrollKey: `member:${targetAgent.id}` } : {}),
    };
  }
  // Absolute files live outside the project tree, so the rail has nowhere to reveal them.
  function revealFileInTools(path: string) {
    if (!panel || isExternalFilePath(path)) return;
    setPreview(undefined);
    setRevealAt(value => value + 1);
    patchPanelUi({ toolOpen: true, toolTab: 'files', selectedFile: path });
  }
  /** A missing file still has a name: open the file panel's search on it instead of a dead end. */
  function searchFileInTools(name: string) {
    if (!panel || !project || !name) return;
    setPreview(undefined);
    setFileSearch({ projectId: project.id, query: name, at: Date.now() });
    // Clear the dead selection so the compact preview does not repeat the same error.
    patchPanelUi({ toolOpen: true, toolTab: 'files', selectedFile: '' });
  }
  async function loadEarlier(agentId: string) {
    const agent = stateRef.current?.agents.find(item => item.id === agentId);
    const before = agent?.history?.cursor;
    if (!before) return;
    // The identity pins this request to the transcript the client already read; a session
    // change rejects the stale cursor instead of returning messages from another session.
    const identity = agent?.history?.identity;
    const query = identity === undefined ? '' : `&identity=${encodeURIComponent(identity)}`;
    // On failure the conversation shows an inline "加载失败，点击重试" above the first message.
    const page = await api<{ messages: Message[]; cursor: number; hasMore: boolean; identity?: string }>(`/api/agents/${encodeURIComponent(agentId)}/history?before=${before}${query}`);
    setState(current => {
      if (!current) return current;
      // A page can hold only part of a message that the live copy already shows (the
      // message spans JSONL records); merge blocks so paging adds detail instead of
      // discarding the newer copy or the older one.
      const byId = new Map(current.messages.map(message => [message.id, message]));
      for (const message of page.messages) {
        const existing = byId.get(message.id);
        byId.set(message.id, existing ? mergeMessage(message, existing) : message);
      }
      const messages = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId));
      return { ...current, messages, agents: current.agents.map(item => {
        if (item.id !== agentId) return item;
        const historyIdentity = page.identity ?? item.history?.identity;
        const anchors = item.history?.anchors;
        return { ...item, history: { cursor: page.cursor, hasMore: page.hasMore, ...(historyIdentity ? { identity: historyIdentity } : {}), ...(anchors?.length ? { anchors } : {}) } };
      }) };
    });
  }
  /** Store the rail as a position inside the room it shares with the conversation. */
  function commitPanelWidth(width: number, containerWidth: number) {
    const { min, max } = panelWidthRange(containerWidth);
    const span = max - min;
    const next = clampPanelWidth(width, containerWidth);
    patchPanelUi({ toolWidth: next, toolWidthRatio: span > 0 ? (next - min) / span : 0 });
  }
  function resizeRight(event: React.PointerEvent<HTMLDivElement>) {
    if (mobile || narrowTools) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    const start = event.clientX;
    const width = rightRef.current?.getBoundingClientRect().width ?? panelWidthFromRatio(panelRatio, workspaceWidthRef.current);
    const target = event.currentTarget;
    const containerWidth = () => mainRef.current?.getBoundingClientRect().width ?? workspaceWidthRef.current;
    let next = width;
    const move = (e: PointerEvent) => {
      const available = containerWidth();
      const range = panelWidthRange(available);
      const span = range.max - range.min;
      next = clampPanelWidth(width + start - e.clientX, available);
      rightRef.current?.style.setProperty('--panel-ratio', String(span > 0 ? (next - range.min) / span : 0));
    };
    const end = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', end); target.removeEventListener('pointercancel', end); commitPanelWidth(next, containerWidth()); };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', end); target.addEventListener('pointercancel', end);
  }
  /** Desktop sidebar drag: the width belongs to this device and never reaches the server. */
  function resizeSidebar(event: React.PointerEvent<HTMLDivElement>) {
    if (mobile) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = listPageRef.current?.getBoundingClientRect().width ?? sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH;
    const target = event.currentTarget;
    let next = startWidth, moved = false;
    setResizingSidebar(true);
    const move = (e: PointerEvent) => {
      moved = true;
      next = clampSidebarWidth(startWidth + e.clientX - startX);
      setSidebarWidth(next);
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      setResizingSidebar(false);
      if (moved) saveSidebarWidth(next);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }
  function resetSidebarWidth() {
    clearSidebarWidth();
    setSidebarWidth(null);
  }
  function nudgeSidebarWidth(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const current = listPageRef.current?.getBoundingClientRect().width ?? sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH;
    const next = saveSidebarWidth(current + (event.key === 'ArrowRight' ? 16 : -16));
    setSidebarWidth(next);
  }
  // Any mounted dialog/menu/sheet. Every one of them is an Overlay now, so the
  // tools rail must hand focus and Tab back to the stack while one is open.
  // The overlay stack also sees portals outside this component's tree, which a
  // local boolean cannot.
  const overlayOpen = useOverlayOpen() || Boolean(createOpen || closingProject || purgingProject || closingPanel || closingAgent || closingPane || worktreeCreateFor || archivingProject || settingsOpen || preview || menuProject || sessionMenu || splitTarget || closingSession || renamingSession || panelMenu || renamingPanel);
  const overlayOpenRef = useRef(overlayOpen);
  overlayOpenRef.current = overlayOpen;
  // Scrolling the phone's list means the person chose to browse, not to close:
  // put any open swipe action back so a revealed button cannot linger. iOS can
  // defer scroll events during momentum, so a clearly vertical drag on the list
  // resets the row as soon as it starts; the scroll itself is the fallback.
  //
  // The sidebar only exists once the first snapshot has arrived, so bind after
  // that rather than during the startup screen's first render.
  const listMounted = !loading && authenticated && Boolean(state);
  useEffect(() => {
    if (!mobile || !listMounted) return;
    const host = listPageRef.current;
    if (!host) return;
    const resetSwipe = () => setSwipedPanel(previous => previous ? '' : previous);
    let start: { x: number; y: number } | null = null;
    const trackStart = (event: TouchEvent) => {
      start = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
    };
    const resetOnVertical = (event: TouchEvent) => {
      if (!start || event.touches.length !== 1) return;
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (Math.abs(dy) < 8 || Math.abs(dy) <= Math.abs(dx) * 1.2) return;
      start = null;
      resetSwipe();
    };
    // Scroll does not bubble; capture it from the list's scrolling descendants.
    host.addEventListener('touchstart', trackStart, { capture: true, passive: true });
    host.addEventListener('touchmove', resetOnVertical, { capture: true, passive: true });
    host.addEventListener('scroll', resetSwipe, true);
    return () => {
      host.removeEventListener('touchstart', trackStart, { capture: true });
      host.removeEventListener('touchmove', resetOnVertical, { capture: true });
      host.removeEventListener('scroll', resetSwipe, true);
    };
  }, [mobile, listMounted]);
  // Dialogs own focus and the tab loop themselves. This covers the tools rail on
  // phones and the desktop overlay rail alike.
  useEffect(() => {
    if (!(mobile || narrowTools) || !panelUi.toolOpen || overlayOpenRef.current) return;
    const overlay = rightRef.current;
    if (!overlay) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => overlay.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { cancelAnimationFrame(frame); if (previous?.isConnected) previous.focus(); };
  }, [mobile, narrowTools, panelUi.toolOpen]);
  useEffect(() => {
    const trap = (event: KeyboardEvent) => {
      // Whether an overlay is open changes without this listener re-binding;
      // read it live so a dialog always keeps the keyboard.
      if (overlayOpenRef.current) return;
      const overlay = (mobile || narrowTools) && panelUi.toolOpen ? rightRef.current : null;
      if (!overlay || event.key !== 'Tab') return;
      const items = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]')]; const first = items[0], last = items.at(-1);
      if (!overlay.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first?.focus(); } else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    };
    document.addEventListener('keydown', trap); return () => document.removeEventListener('keydown', trap);
  }, [mobile, narrowTools, panelUi.toolOpen]);
  const toolsVisible = panelUi.toolOpen;
  const conversationOpen = mobile && mobilePane === 'conversation';
  paneOpenRef.current = conversationOpen;
  // Flip through conversations with a horizontal flick over the transcript.
  // The edge strip stays with the back gesture; the tab strip, composer and
  // horizontally scrolling message content keep their own gestures.
  useTabSwipe({
    enabled: conversationOpen && !panelUi.toolOpen && !overlayOpen && railCards.length > 1,
    onSwipe: direction => {
      if (!panel) return;
      const index = railCards.findIndex(card => card.panel.id === panel.id);
      const target = index >= 0 ? railCards[index + (direction === 'next' ? 1 : -1)] : undefined;
      if (target) void selectPanel(target.panel);
    },
  });
  function blurActiveElement() {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  // A drag writes inline transforms; any exit that is not a drag settle must
  // clear them first, or a quick back press would show the frozen offset.
  function cancelPaneSettle() {
    window.clearTimeout(paneSettleTimer.current);
    paneSettleTimer.current = undefined;
  }
  /**
   * Drop every drag-written inline style and commit the state the classes
   * describe. Transitions are disabled for one layout pass: if iOS suspended
   * the app mid-slide, the frozen transition would otherwise keep painting the
   * old offset even after the inline transform is gone. Restoring the
   * transition afterwards starts nothing, because the value has already landed.
   */
  function clearPaneDrag() {
    cancelPaneSettle();
    paneClosingRef.current = false;
    paneDraggingRef.current = false;
    const elements = [mainRef.current, listPageRef.current, listDimRef.current];
    for (const element of elements) if (element) element.style.transition = 'none';
    void mainRef.current?.offsetWidth;
    for (const element of elements) if (element) { element.style.transform = ''; element.style.opacity = ''; }
    void mainRef.current?.offsetWidth;
    for (const element of elements) if (element) element.style.transition = '';
  }
  // No drag may outlive the page it belongs to. A close that loses its settle
  // (iOS can interrupt a swipe with the system taking the gesture) leaves the
  // conversation page between the two screens and the list inert underneath;
  // this backstop drops those inline styles once the transition window passed.
  useEffect(() => {
    if (!mobile || mobilePane !== 'list') return;
    const timer = window.setTimeout(() => clearPaneDrag(), PANE_SETTLE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [mobile, mobilePane]);
  // A backgrounded PWA may come back with a swipe frozen in place. A drag that
  // never got its release keeps the pages between screens, so decide from its
  // last position; otherwise the classes already say where the pages belong.
  useEffect(() => {
    const repair = () => {
      if (paneDraggingRef.current) settleLostDrag();
      else clearPaneDrag();
    };
    const visible = () => { if (document.visibilityState === 'visible') repair(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', repair);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', repair);
    };
  }, []);
  // The gesture engine can lose the end of a swipe (iOS takes the touch, or a
  // re-render rebinds the target). Watch releases at the window so a stranded
  // swipe still settles instead of leaving the list visible but inert.
  useEffect(() => {
    const release = () => {
      if (!paneDraggingRef.current) return;
      window.setTimeout(settleLostDrag, 80);
    };
    const types = ['pointerup', 'pointercancel', 'touchend', 'touchcancel'] as const;
    for (const type of types) window.addEventListener(type, release, true);
    return () => { for (const type of types) window.removeEventListener(type, release, true); };
  }, []);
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
    cancelPaneSettle();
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
  // System back closes the topmost overlay instead of leaving the app. The
  // project menu now owns its entry through the overlay engine; the
  // conversation page owns one below any overlay, so system back closes sheets
  // first and then returns to the project list.
  useHistoryDismiss(conversationOpen, closeConversationFromHistory, PANE_SETTLE_MS + 20);
  // The portalled menu is anchored to a viewport rect; a resize would leave it detached.
  useEffect(() => {
    if (!menuProject) return;
    const dismiss = () => setMenuProject('');
    window.addEventListener('resize', dismiss);
    return () => window.removeEventListener('resize', dismiss);
  }, [menuProject]);
  useHistoryDismiss(Boolean(panelUi.toolOpen), closeTools);
  // The project list keeps its scrollbar hidden until the user actually scrolls.
  useAutoHideScrollbar(projectListRef);
  // The phone conversation page and the list below it stay mounted. The edge
  // drag writes inline transforms on the main thread; release hands the same
  // curve back to CSS, exactly like the old drawer's close gesture.
  function paneStart() {
    cancelPaneSettle();
    paneClosingRef.current = false;
    paneDraggingRef.current = true;
    paneOffsetRef.current = 0;
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    main.style.transition = 'none';
    list.style.transition = 'none';
    if (dim) dim.style.transition = 'none';
  }
  function paneMove(offset: number) {
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    paneOffsetRef.current = offset;
    const width = main.offsetWidth || window.innerWidth || 1;
    const progress = Math.min(1, Math.max(0, offset / width));
    main.style.transform = `translate3d(${offset}px, 0, 0)`;
    list.style.transform = `translate3d(${-28 + 28 * progress}%, 0, 0)`;
    if (dim) dim.style.opacity = String(1 - progress);
  }
  function paneSettle(open: boolean) {
    paneDraggingRef.current = false;
    // A late cancel/end can arrive after the pane already closed. Never let it
    // write the open transform over the list, and never reverse a close midway.
    if (open && (paneClosingRef.current || !paneOpenRef.current)) {
      if (paneClosingRef.current) {
        // The drag's styles still have to be dropped after the close lands,
        // even if starting another gesture cancelled the settle timer.
        if (paneSettleTimer.current === undefined) {
          paneSettleTimer.current = window.setTimeout(() => {
            paneSettleTimer.current = undefined;
            clearPaneDrag();
          }, PANE_SETTLE_MS);
        }
      } else clearPaneDrag();
      return;
    }
    if (!open) { paneOpenRef.current = false; paneClosingRef.current = true; }
    const main = mainRef.current, list = listPageRef.current, dim = listDimRef.current;
    if (!main || !list) return;
    const width = main.offsetWidth || window.innerWidth || 1;
    main.style.transition = `transform ${MOTION_DURATION.pane}s ${PANE_EASE}`;
    list.style.transition = `transform ${MOTION_DURATION.pane}s ${PANE_EASE}`;
    main.style.transform = open ? 'translate3d(0, 0, 0)' : `translate3d(${width}px, 0, 0)`;
    list.style.transform = open ? 'translate3d(-28%, 0, 0)' : 'translate3d(0, 0, 0)';
    if (dim) {
      dim.style.transition = `opacity ${MOTION_DURATION.pane}s ${PANE_EASE}`;
      dim.style.opacity = open ? '1' : '0';
    }
    cancelPaneSettle();
    paneSettleTimer.current = window.setTimeout(() => {
      paneSettleTimer.current = undefined;
      clearPaneDrag();
    }, PANE_SETTLE_MS);
    if (!open) {
      blurActiveElement();
      setMobilePane('list');
    }
  }
  /**
   * A release the gesture engine never saw (an iOS touch handoff, or a rebind
   * during a streamed re-render) keeps the inline offset in place while the
   * panes' state stays "conversation": the list is visible but still inert, so
   * every tap and scroll dies. The last finger position is enough to take the
   * same decision the release would have taken.
   */
  function settleLostDrag() {
    if (!paneDraggingRef.current) return;
    paneDraggingRef.current = false;
    const width = mainRef.current?.offsetWidth ?? window.innerWidth;
    paneSettle(!shouldPopPane(paneOffsetRef.current, width, 0));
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
    setMenuAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height });
    setCopiedProject('');
    setMenuProject(projectId);
  }
  function renderProjectMenu(target: Project) {
    if (!state) return null;
    const linked = Boolean(target.worktree?.isLinked);
    const menuTitle = linked ? (projectBranch(target, state.panels) || target.name) : target.name;
    const close = () => setMenuProject('');
    // Close and purge both take the whole checkout group, so "at least one
    // project" is measured after that group, not against the row count.
    const groupSize = 1 + (target.worktree && !target.worktree.isLinked
      ? state.projects.filter(item => item.id !== target.id && item.worktree?.isLinked && item.worktree.repoKey === target.worktree!.repoKey).length
      : 0);
    const lastProject = state.projects.length - groupSize < 1;
    // The group/title/divider classes stay as the compatibility hooks; the
    // sheet header carries the title and the leading Cancel on phones.
    const items = <div className="action-sheet-group">
      <span className="action-sheet-title">{menuTitle}</span>
      <button role="menuitem" disabled={Boolean(creatingSessionFor)} onClick={() => void newSession(target)}>{creatingSessionFor === target.id ? '正在新建工作区…' : '新建工作区'}</button>
      {!linked && <button role="menuitem" onClick={() => { setMenuProject(''); setRenamingProject(target); }}>重命名项目</button>}
      {!mobile && !linked && (target.supportsWorktree || target.worktree) && <button role="menuitem" onClick={() => { setMenuProject(''); setWorktreeCreateFor(target); }}>新建 Worktree</button>}
      <button role="menuitem" onClick={() => void copyProjectPath(target)}>{copiedProject === target.id ? '已复制' : '复制路径'}</button>
      {!linked && <button role="menuitem" onClick={() => { setMenuProject(''); setArchivingProject(target); }}>归档项目</button>}
      <div className="action-sheet-divider" role="separator" />
      <button role="menuitem" disabled={lastProject} className="danger-text" onClick={() => { setMenuProject(''); setDeleteWorktreeOnClose(false); setClosingProject(target.id); }}>{linked ? '关闭 Worktree 工作区' : '关闭项目'}{lastProject ? '（至少保留一个）' : ''}</button>
      {!linked && <button role="menuitem" disabled={lastProject} className="danger-text" onClick={() => { setMenuProject(''); setPurgeAcknowledged(false); setPurgingProject(target); }}>彻底删除项目…{lastProject ? '（至少保留一个）' : ''}</button>}
    </div>;
    // The engine owns the scrim, placement, Esc and the system-back entry.
    // On phones the Sheet itself is the material; `.project-menu` moves to the
    // inner list so the old row hooks survive without fighting the sheet shell.
    return mobile
      ? <Sheet open onClose={close} title={menuTitle} role="menu" mobile navAction="cancel"><div className="project-menu is-overlay">{items}</div></Sheet>
      : <Popover open onClose={close} title={`${menuTitle} 项目操作`} role="menu" header={false} anchor={menuAnchor ?? null} align="end" width={216} gap={4} minSpace={180} className="project-menu is-overlay">{items}</Popover>;
  }
  function renderSessionMenu(target: Session) {
    const close = () => setSessionMenu(undefined);
    const items = <div className="action-sheet-group">
      <span className="action-sheet-title">{target.title}</span>
      <button role="menuitem" onClick={() => { close(); void newConversation(target.id); }}>新建对话</button>
      <button role="menuitem" onClick={() => { close(); setRenamingSession(target); }}>重命名工作区</button>
      <div className="action-sheet-divider" role="separator" />
      <button role="menuitem" className="danger-text" onClick={() => { close(); setClosingSession(target); }}>关闭工作区</button>
    </div>;
    if (mobile && !tablet) return <Sheet open onClose={close} title={target.title} role="menu" mobile navAction="cancel"><div className="project-menu is-overlay">{items}</div></Sheet>;
    return <Popover open onClose={close} title={`${target.title} 工作区操作`} role="menu" header={false} anchor={sessionMenu?.anchor ?? null} align="end" width={216} gap={4} minSpace={180} {...(mobile ? { mobile: false } : {})} className="project-menu is-overlay">{items}</Popover>;
  }
  /** The mobile topbar ⋯: the visible home of rename and close for one conversation. */
  function openPanelMenu(target: Panel, trigger: HTMLElement) {
    setPanelMenu(previous => previous?.panelId === target.id ? undefined : { panelId: target.id, anchor: trigger });
  }
  function renderPanelMenu(target: Panel) {
    const close = () => setPanelMenu(undefined);
    const canClose = sessionPanels.length > 1;
    const items = <div className="action-sheet-group">
      <span className="action-sheet-title">{target.title}</span>
      {agent && agent.panelId === target.id && !browserPane && !terminalPane && <button role="menuitem" onClick={() => { close(); patchPanelUiFor(target.id, { cliOpen: !panelUi.cliOpen }); }}>{panelUi.cliOpen ? '返回对话' : '切换到命令行'}</button>}
      <button role="menuitem" onClick={() => setRenamingPanel(target)}>重命名对话</button>
      <div className="action-sheet-divider" role="separator" />
      <button role="menuitem" disabled={!canClose} className="danger-text" onClick={() => requestClosePanel(target)}>关闭对话{!canClose ? '（至少保留一个）' : ''}</button>
    </div>;
    if (mobile && !tablet) return <Sheet open onClose={close} title={target.title} role="menu" mobile navAction="cancel"><div className="project-menu is-overlay">{items}</div></Sheet>;
    return <Popover open onClose={close} title={`${target.title} 对话操作`} role="menu" header={false} anchor={panelMenu?.anchor ?? null} align="end" width={216} gap={4} minSpace={180} {...(mobile ? { mobile: false } : {})} className="project-menu is-overlay">{items}</Popover>;
  }
  function openArchiveMenu(id: string, trigger: HTMLElement) {
    if (menuProject === id) { setMenuProject(''); return; }
    const rect = trigger.getBoundingClientRect();
    setMenuAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height });
    setMenuProject(id);
  }
  /** The archive row keeps its one reversible action behind a menu. */
  function renderArchiveMenu(item: ArchivedProject) {
    const close = () => setMenuProject('');
    const restoring = restoringArchiveId === item.id;
    const items = <div className="action-sheet-group">
      <span className="action-sheet-title">{item.name}</span>
      <button role="menuitem" disabled={restoring} onClick={() => { close(); void restoreArchive(item); }}>{restoring ? '恢复中…' : '恢复'}</button>
    </div>;
    // The archive id is a UUID, so the project menu's open id can never collide with it.
    return mobile
      ? <Sheet open onClose={close} title={item.name} role="menu" mobile navAction="cancel"><div className="project-menu is-overlay">{items}</div></Sheet>
      : <Popover open onClose={close} title={`${item.name} 归档操作`} role="menu" header={false} anchor={menuAnchor ?? null} align="end" width={216} gap={4} minSpace={180} className="project-menu is-overlay">{items}</Popover>;
  }
  function renderArchiveRow(item: ArchivedProject) {
    const restoring = restoringArchiveId === item.id;
    const error = archiveErrors[item.id];
    return <div className={`archive-row${error ? ' is-error' : ''}`} key={item.id}>
      <span className="archive-tile" aria-hidden="true"><Glyph name="archive" size={mobile ? 18 : 15} /></span>
      <span className="archive-text">
        <span className="archive-name" title={item.name}>{item.name}</span>
        <span className="archive-meta">{restoring ? '正在恢复…' : archiveMeta(item)}</span>
        <span className="archive-path" title={item.path}>{displayProjectPath(item.path)}</span>
      </span>
      <button type="button" className="project-action archive-more" title="归档操作" aria-label={`${item.name} 归档操作`} aria-expanded={menuProject === item.id} aria-busy={restoring || undefined} disabled={restoring} onClick={event => openArchiveMenu(item.id, event.currentTarget)}><Glyph name="more" size={16} /></button>
      {menuProject === item.id && renderArchiveMenu(item)}
      {error && <p className="archive-error" role="alert">{error}</p>}
    </div>;
  }
  function renderConversationRow(item: Panel) {
    if (!state) return null;
    const sessionPanelCount = panelsOfSession(visiblePanels, item.sessionId).length;
    return <ConversationRow key={item.id} panel={item} selected={sessionRowIsCurrent(mobile, panel?.id === item.id)} activity={sessionActivity(state.runs, state.agents, item.id)} unread={countUnread(state.agents, item.id, completionSeen)} attention={state.agents.some(agentItem => agentItem.panelId === item.id && !agentItem.parentAgentId && needsAttention(agentItem, attentionSeen))} canClose={sessionPanelCount > 1} mobile={mobile} open={swipedPanel === item.id} onOpenChange={open => setSwipedPanel(open ? item.id : '')} onSelect={() => void selectPanel(item)} onClose={() => setClosingPanel(item)} />;
  }
  function renderSessionGroup(item: Session) {
    if (!state) return null;
    const ownPanels = panelsOfSession(visiblePanels, item.id);
    const stats = sessionStats(ownPanels, state.agents, state.browserPanes, state.terminalPanes, state.runs, completionSeen, attentionSeen);
    // A workspace is the group name for its conversations: desktop keeps every
    // group open; phones open one session card at a time.
    const expanded = mobile
      ? sessionCardExpanded(mobileOpenSession, item.id, sessionId)
      : true;
    const current = item.id === sessionId;
    const creating = creatingConversationFor === item.id;
    const toggle = () => {
      if (mobile) setMobileOpenSession(expanded ? null : item.id);
    };
    const heading = <>
      <span className="session-tile" aria-hidden="true"><Glyph name="branch" size={mobile ? 12 : 11} /></span>
      <span className="session-text">
        <span className="session-title-line">
          <span className="session-name" title={item.title}>{item.title}</span>
          {stats.unread === 1 && <i className="unread-dot" role="img" aria-label="有已完成未读" />}
          {stats.unread > 1 && <span className="unread-count" role="img" aria-label={`${stats.unread} 个已完成未读`}>{stats.unread}</span>}
        </span>
        <span className="session-meta">
          {item.branch && <span className="session-branch" title={`Git 分支：${item.branch}`}><Glyph name="branch" size={10} /><span className="session-branch-name">{item.branch}</span></span>}
          <span>{stats.conversations} 个对话</span>
          {stats.waiting > 0
            ? <span className="session-state is-waiting" role="img" aria-label={`${stats.waiting} 个等待回答`}><i aria-hidden="true" /><span className="session-state-text">等待 {stats.waiting}</span></span>
            : stats.running > 0 ? <span className="session-state" role="img" aria-label={`${stats.running} 进行中`}><i aria-hidden="true" /><span className="session-state-text">{stats.running} 进行中</span></span> : null}
          <span className="session-time">{timeAgo(Date.parse(item.updatedAt))}</span>
        </span>
      </span>
    </>;
    return <section className={`session-group${current ? ' is-current' : ''}`} key={item.id}>
      <div className={`session-heading${current ? ' is-current' : ''}`}>
        {mobile
          ? <button type="button" className="session-toggle" aria-expanded={expanded} onClick={toggle}>{heading}</button>
          : <div className="session-toggle">{heading}</div>}
        <span className="session-actions">
          <button type="button" className="session-add" aria-label={`给 ${item.title} 新建对话`} title="新建对话" disabled={creating} onClick={() => void newConversation(item.id)}>{creating ? <span className="panel-loading-spinner" aria-hidden="true" /> : <Glyph name="plus" size={14} />}</button>
          <button type="button" className="session-more" aria-label={`${item.title} 工作区操作`} title="工作区操作" aria-expanded={sessionMenu?.id === item.id} onClick={event => openSessionMenu(item.id, event.currentTarget)}><Glyph name="more" size={15} /></button>
        </span>
      </div>
      <AnimatePresence initial={false}>{expanded && <motion.div className="session-conversations" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
        {ownPanels.map(renderConversationRow)}
        {!ownPanels.length && !mobile && <p className="session-empty">还没有对话</p>}
        {mobile && <button type="button" className="session-add-new" disabled={creating} onClick={() => void newConversation(item.id)}>{creating ? <><span className="panel-loading-spinner" aria-hidden="true" />正在新建对话…</> : <><Glyph name="plus" size={14} />新建对话</>}</button>}
      </motion.div>}</AnimatePresence>
      {sessionMenu?.id === item.id && renderSessionMenu(item)}
    </section>;
  }
  function renderSessionList(target: Project) {
    if (!state) return null;
    const projectSessions = visibleSessions.filter(item => item.projectId === target.id);
    const creatingSession = creatingSessionFor === target.id;
    return <div className="session-list">
      {projectSessions.map(renderSessionGroup)}
      {!projectSessions.length && <p className="session-empty">还没有工作区</p>}
      <button type="button" className="session-new" aria-label={`给 ${target.name} 新建工作区`} disabled={creatingSession} onClick={() => void newSession(target)}>
        {creatingSession
          ? <span className="panel-loading-spinner" aria-hidden="true" />
          : <span className="session-new-icon" aria-hidden="true"><Glyph name="plus" size={12} /></span>}
        <span>{creatingSession ? '正在新建工作区…' : '新建工作区'}</span>
      </button>
    </div>;
  }
  const connectionStatus = (
    <button className={`connection-status ${herdrConnected ? '' : 'offline'}`} onClick={() => setSettingsOpen(true)} title="设置" aria-label={`设置，Herdr ${herdrConnected ? '已连接' : '未连接'}`}><i /><span>{herdrConnected ? 'Herdr 已连接' : 'Herdr 未连接'}</span><Glyph name="gear" size={13} /></button>
  );
  const viewSwitch = <SegmentedControl
    size="md"
    label="项目、Agents 与归档视图"
    value={sidebarView}
    onChange={changeSidebarView}
    options={[
      { value: 'projects' as const, label: `项目 ${projectGroups.length}` },
      { value: 'agents' as const, label: `Agents ${inboxCount}` },
      { value: 'archive' as const, label: `归档 ${archivedProjects.length}` },
    ]}
  />;
  // The phone's bottom bar already switches between projects and Agents, so its
  // header keeps the two project-page views only; archives stay one tap away.
  const mobileViewSwitch = <SegmentedControl
    size="md"
    label="项目与归档视图"
    value={sidebarView === 'archive' ? 'archive' : 'projects'}
    onChange={changeSidebarView}
    options={[
      { value: 'projects' as const, label: `项目 ${projectGroups.length}` },
      { value: 'archive' as const, label: `归档 ${archivedProjects.length}` },
    ]}
  />;
  if (loading) return <Startup />;
  if (!authenticated && bootError) return <div className="startup"><div className="login-card boot-reconnect"><Wordmark /><h1>正在重新连接</h1><p>{bootError}</p><button className="primary-button" disabled={busy} onClick={() => { setBusy(true); setBootError(''); void load().catch(handleBootFailure).finally(() => setBusy(false)); }}>{busy ? '重试中…' : '立即重试'}</button><button className="secondary-button" onClick={() => { setAccessToken(''); setBootError(''); setError(''); }}>使用其他令牌</button></div></div>;
  if (!authenticated) return <div className="startup"><div className="login-card"><Wordmark /><h1>连接你的工作台</h1><p>输入本地服务提供的访问令牌。</p><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await api('/api/auth', { method: 'POST', body: JSON.stringify({ token }) }); setAccessToken(token); await load(); } catch (e) { setError(userErrorText(e)); } finally { setBusy(false); } }}><label htmlFor="access-token">访问令牌</label><input id="access-token" type="password" value={token} autoComplete="off" onChange={e => setToken(e.target.value)} required />{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy || !token.trim()}>{busy ? '连接中…' : '连接工作台'}</button></form></div></div>;
  // Authenticated but the first snapshot has not arrived yet.
  if (!state) return <Startup />;
  return <MotionConfig reducedMotion="user" transition={{ duration: .2, ease: [.22, 1, .36, 1] }}><div className={`workbench${conversationOpen ? ' is-conversation' : ''}${resizingSidebar ? ' is-resizing-sidebar' : ''}`}>
    <aside ref={listPageRef} className={`sidebar${mobile ? ' mobile-list-page' : ''}`} aria-label="项目与工作区" inert={(mobile && mobilePane === 'conversation') || (!mobile && narrowTools && panelUi.toolOpen)} aria-hidden={mobile && mobilePane === 'conversation' ? true : undefined} style={!mobile && sidebarWidth !== null ? { width: sidebarWidth, flexBasis: sidebarWidth } : undefined}>
      {!mobile && <div
        className="sidebar-resize-handle"
        role="separator"
        aria-label="调整项目栏宽度"
        aria-orientation="vertical"
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={Math.round(sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH)}
        tabIndex={0}
        title="拖动调整宽度，双击复位"
        onPointerDown={resizeSidebar}
        onDoubleClick={resetSidebarWidth}
        onKeyDown={nudgeSidebarWidth}
      />}
      {mobile
        ? <div className="list-heading">
            <div className="list-title-row">
              <h1>{sidebarView === 'archive' ? '归档' : sidebarView === 'agents' ? 'Agents' : '项目'}</h1>
              <div className="list-heading-actions">
                <button type="button" className="list-settings-button" aria-label="设置" title="设置" onClick={() => setSettingsOpen(true)}><Glyph name="gear" size={19} /></button>
                {sidebarView === 'projects' && <button type="button" className="list-new-project" aria-label="新建项目" title="新建项目" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={20} /></button>}
              </div>
            </div>
            <p>{sidebarView === 'archive'
              ? `${archivedProjects.length} 个已归档项目`
              : sidebarView === 'agents'
                ? <>{inboxCount} 个 Agent{inboxRunning > 0 && <>{' '}<span className="list-running"><i aria-hidden="true" />{inboxRunning} 个进行中</span></>}{inboxWaiting > 0 && <>{' '}<span className="list-waiting"><i aria-hidden="true" />{inboxWaiting} 个等待处理</span></>}</>
                : <>{projectGroups.length} 个项目 · {visibleSessions.length} 个工作区{running.length > 0 && <>{' '}<span className="list-running"><i aria-hidden="true" />{running.length} 个进行中</span></>}{waitingRuns.length > 0 && <>{' '}<span className="list-waiting"><i aria-hidden="true" />{waitingRuns.length} 个等待回答</span></>}</>}</p>
            {!herdrConnected && <div className="list-connection-strip" role="status"><i aria-hidden="true" />{connected ? 'Herdr 未连接，正在重连…' : '离线，正在重连…'}</div>}
            {sidebarView !== 'agents' && <div className="list-view-switch">{mobileViewSwitch}</div>}
          </div>
        : <div className="brand-line"><Wordmark /></div>}
      {!mobile && <button className="new-project" onClick={() => { setError(''); setCreateOpen(true); }}><span className="new-project-icon"><Glyph name="plus" /></span><span>新建项目</span><kbd>本地项目</kbd></button>}
      {!mobile && <div className="sidebar-view-switch">{viewSwitch}</div>}
      {!mobile && (sidebarView === 'archive'
        ? <div className="threads-heading"><span>已归档项目</span><span className="archive-heading-note">最近归档在前</span></div>
        : sidebarView === 'agents'
          ? <div className="threads-heading"><span>Agents</span>{inboxRunning > 0 && <span className="running-summary"><i />{inboxRunning} 进行中</span>}{inboxWaiting > 0 && <span className="waiting-summary"><i />{inboxWaiting} 等待</span>}</div>
          : <div className="threads-heading"><span>项目</span>{running.length > 0 && <span className="running-summary"><i />{running.length} 进行中</span>}{waitingRuns.length > 0 && <span className="waiting-summary"><i />{waitingRuns.length} 等待</span>}</div>)}
      <nav ref={projectListRef} className={`project-list${sidebarView === 'agents' ? ' is-inbox' : ''}`} aria-label={sidebarView === 'archive' ? '归档项目列表' : sidebarView === 'agents' ? 'Agent 列表' : '项目列表'}>
        {sidebarView === 'agents' && <AgentInbox
          sections={inbox}
          mobile={mobile}
          activePanelId={mobile ? undefined : panel?.id}
          activeAgentId={mobile ? undefined : agent?.id}
          onOpen={row => { jumpToAgent(row.agent); }}
        />}
        {sidebarView === 'projects' && restoreNotice && (
          <RestoreNotice notice={restoreNotice} onDismiss={() => setRestoreNotice(undefined)} />
        )}
        {sidebarView === 'archive' && (archivedProjects.length > 0
          ? <div className="archive-list">{archivedProjects.map(renderArchiveRow)}</div>
          : mobile
            ? <div className="list-empty"><span className="list-empty-icon"><Glyph name="archive" size={26} /></span><strong>还没有归档项目</strong><p>暂时不做时，从 ⋯ 菜单归档，随时恢复。</p></div>
            : <StateView className="sidebar-empty" icon="archive" title="还没有归档项目" detail="暂时不做时，从 ⋯ 菜单归档，随时恢复。" />)}
        {sidebarView === 'projects' && projectGroups.map((group, groupIndex) => {
          const p = group.main;
          const projectsInGroup = [p, ...group.worktrees];
          const groupPanels = visiblePanels.filter(t => projectsInGroup.some(item => item.id === t.projectId));
          const groupSessions = visibleSessions.filter(item => projectsInGroup.some(groupItem => groupItem.id === item.projectId));
          const collapsed = state.ui.collapsed.includes(p.id);
          // Phones show one project at a time: the active one opens by default,
          // and tapping another project closes the previous card. A worktree of
          // the active repo must keep its parent card open too.
          const expanded = mobile
            ? projectCardExpanded(mobileOpenProject, projectsInGroup.map(item => item.id), project?.id)
            : !collapsed;
          const projectRunningCount = running.filter(r => groupPanels.some(t => t.id === r.panelId)).length;
          const projectWaitingCount = waitingRuns.filter(r => groupPanels.some(t => t.id === r.panelId)).length;
          const projectUnread = projectsInGroup.reduce((total, item) => total + countProjectUnread(state.agents, visiblePanels, item.id, completionSeen), 0);
          const projectUpdatedAt = groupSessions.reduce((latest, item) => Math.max(latest, Date.parse(item.updatedAt) || 0), groupPanels.reduce((latest, item) => Math.max(latest, Date.parse(item.updatedAt) || 0), 0));
          return <section className="project-group" key={group.key}>
            <div className={`project-heading${projectWaitingCount === 0 && projectRunningCount === 0 ? ' is-idle' : ''}`}>
              <button className="project-toggle" aria-expanded={expanded} onClick={() => {
                if (mobile) {
                  setMenuProject('');
                  setSwipedPanel('');
                  setMobileOpenProject(expanded ? null : p.id);
                  return;
                }
                void updateUi({ collapsed: collapsed ? state.ui.collapsed.filter(x => x !== p.id) : [...state.ui.collapsed, p.id] });
              }}>
                <span className={`project-tile ${projectTone(groupIndex)}`} aria-hidden="true"><Glyph name={expanded ? 'folderOpen' : 'folder'} size={mobile ? 18 : 15} /></span>
                <span className="project-text">
                  <span className="project-title-line">
                    <span className="project-name" title={p.name}>{p.name}</span>
                    {p.worktree?.isLinked && <span className="worktree-tag">worktree</span>}
                    {projectUnread > 0 && <span className="unread-count" role="img" aria-label={`${projectUnread} 个已完成未读`}>{projectUnread}</span>}
                  </span>
                  <span className="project-status">
                    {projectWaitingCount > 0 && <><span className="project-status-item"><i className="project-waiting" aria-hidden="true" />{projectWaitingCount} 等待回答</span><span className="project-sep">·</span></>}
                    {projectRunningCount > 0 && <><span className="project-status-item"><i className="project-running" aria-hidden="true" />{projectRunningCount} 进行中</span><span className="project-sep">·</span></>}
                    <span className="project-count">{groupSessions.length} 个工作区</span>
                    {projectWaitingCount === 0 && projectRunningCount === 0 && projectUpdatedAt > 0 && <><span className="project-sep">·</span><span className="project-time">{timeAgo(projectUpdatedAt)}</span></>}
                  </span>
                  {mobile && <span className="project-path">{displayProjectPath(p.path)}</span>}
                </span>
              </button>
              {!mobile && <span className="project-row-actions">
                {creatingSessionFor === p.id
                  ? <span className="project-creating" role="status" aria-label="正在新建工作区"><span className="panel-loading-spinner" aria-hidden="true" /></span>
                  : <button className="project-action project-more" title="项目操作" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={event => openProjectMenu(p.id, event.currentTarget)}><Glyph name="more" size={16} /></button>}
              </span>}
              {mobile && (creatingSessionFor === p.id
                ? <span className="project-creating project-creating-mobile" role="status" aria-label="正在新建工作区"><span className="panel-loading-spinner" aria-hidden="true" /></span>
                : <button className="project-more-mobile" title="项目操作" aria-label={`${p.name} 项目操作`} aria-expanded={menuProject === p.id} onClick={event => openProjectMenu(p.id, event.currentTarget)}><Glyph name="more" size={17} /></button>)}
            </div>
            {menuProject === p.id && renderProjectMenu(p)}
            <AnimatePresence initial={false}>{expanded && <motion.div className="panel-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
              {renderSessionList(p)}
              {mobile && <div className="project-actions"><button type="button" className="project-add" disabled={creatingSessionFor === p.id} onClick={() => void newSession(p)}>{creatingSessionFor === p.id ? <><span className="panel-loading-spinner" aria-hidden="true" />正在新建…</> : <><Glyph name="plus" size={15} />新建工作区</>}</button></div>}
              {(p.supportsWorktree || p.worktree) && !p.worktree?.isLinked && (mobile || group.worktrees.length > 0) && <div className="worktree-section">
                <div className="worktree-section-head">
                  <span>WORKTREES</span>
                  {group.worktrees.length > 0 && <b>{group.worktrees.length}</b>}
                </div>
                <div className="worktree-list">
                  {group.worktrees.map(wt => {
                    const worktreePanels = visiblePanels.filter(t => t.projectId === wt.id);
                    const worktreeSessions = visibleSessions.filter(t => t.projectId === wt.id);
                    const worktreeBranch = projectBranch(wt, visiblePanels) || wt.name;
                    const worktreeRunningCount = running.filter(r => worktreePanels.some(t => t.id === r.panelId)).length;
                    const worktreeWaitingCount = waitingRuns.filter(r => worktreePanels.some(t => t.id === r.panelId)).length;
                    const active = panel?.projectId === wt.id;
                    const open = worktreeExpanded[wt.id] ?? active;
                    return <div className={`worktree-group${active ? ' is-active' : ''}`} key={wt.id}>
                      <div className="worktree-heading">
                        <button type="button" className="worktree-toggle" aria-expanded={open} onClick={() => setWorktreeExpanded(previous => ({ ...previous, [wt.id]: !open }))}>
                          <span className={`chevron ${open ? 'expanded' : ''}`}><Glyph name="chevron" size={11} /></span>
                          <span className="worktree-icon" aria-hidden="true"><Glyph name="branch" size={14} /></span>
                          <span className="worktree-text"><span className="worktree-branch">{worktreeBranch}</span><span className="worktree-sub">{worktreeWaitingCount > 0 ? `${worktreeWaitingCount} 等待回答 · ` : ''}{worktreeRunningCount > 0 ? `${worktreeRunningCount} 进行中 · ` : ''}{worktreeSessions.length} 个工作区</span></span>
                        </button>
                        <button className="project-action worktree-more" title="Worktree 操作" aria-label={creatingSessionFor === wt.id ? '正在新建工作区' : `${worktreeBranch} 操作`} aria-expanded={menuProject === wt.id} disabled={creatingSessionFor === wt.id} onClick={event => openProjectMenu(wt.id, event.currentTarget)}>{creatingSessionFor === wt.id ? <span className="panel-loading-spinner" aria-hidden="true" /> : <Glyph name="more" size={16} />}</button>
                      </div>
                      {menuProject === wt.id && renderProjectMenu(wt)}
                      <AnimatePresence initial={false}>{open && <motion.div className="panel-list worktree-panel-list" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                        {renderSessionList(wt)}
                        {mobile && <div className="project-actions"><button type="button" className="project-add" disabled={creatingSessionFor === wt.id} onClick={() => void newSession(wt)}>{creatingSessionFor === wt.id ? <><span className="panel-loading-spinner" aria-hidden="true" />正在新建…</> : <><Glyph name="plus" size={15} />新建工作区</>}</button></div>}
                      </motion.div>}</AnimatePresence>
                    </div>;
                  })}
                  {mobile && <button type="button" className="worktree-new" onClick={() => setWorktreeCreateFor(p)}>
                    <span className="worktree-new-icon" aria-hidden="true"><Glyph name="plus" size={15} /></span>
                    <span className="worktree-new-text"><span>新建 Worktree</span><small>在独立目录里开一个新分支</small></span>
                  </button>}
                </div>
              </div>}
            </motion.div>}</AnimatePresence>
          </section>;
        })}
        {sidebarView === 'projects' && !state?.projects.length && (mobile
          ? <div className="list-empty"><span className="list-empty-icon"><Glyph name="folder" size={26} /></span><strong>还没有项目</strong><p>接入一个本地目录，开始协作。</p><button type="button" className="list-empty-action" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={15} />接入第一个项目</button></div>
          : <EmptyState className="sidebar-empty" icon="folder" title="还没有项目" detail="你的项目会显示在这里。接入一个本地目录，开始协作。" />)}
      </nav>
      {!mobile && connectionStatus}
      {mobile && <div className="mobile-tabbar-scrim" aria-hidden="true" />}
      {mobile && <nav className="mobile-tabbar" aria-label="主要页面">
        <button type="button" className={sidebarView === 'agents' ? '' : 'is-active'} aria-current={sidebarView === 'agents' ? undefined : 'page'} onClick={() => changeSidebarView('projects')}>
          <span className="mobile-tabbar-icon"><Icon name="folder" size={21} strokeWidth={sidebarView === 'agents' ? 1.55 : 1.8} /></span>
          <span>项目</span>
        </button>
        <button type="button" className={sidebarView === 'agents' ? 'is-active' : ''} aria-current={sidebarView === 'agents' ? 'page' : undefined} aria-label={inboxRunning + inboxWaiting > 0 ? `Agents，${inboxRunning} 个进行中，${inboxWaiting} 个等待你处理` : 'Agents'} onClick={() => changeSidebarView('agents')}>
          <span className="mobile-tabbar-icon">
            <Icon name="agents" size={21} strokeWidth={sidebarView === 'agents' ? 1.8 : 1.55} />
            {(inboxRunning > 0 || inboxWaiting > 0) && <i className={`mobile-tabbar-dot${inboxWaiting > 0 ? ' is-waiting' : ''}`} aria-hidden="true" />}
          </span>
          <span>Agents</span>
        </button>
      </nav>}
      {mobile && <div ref={listDimRef} className="mobile-list-dim" aria-hidden="true" />}
    </aside>
    <main className={`main-workspace${mobile ? ' mobile-conversation-page' : ''}`} ref={mainRef} tabIndex={mobile ? -1 : undefined} inert={mobile && mobilePane === 'list'} aria-hidden={mobile && mobilePane === 'list' ? true : undefined}>
      <header className="topbar" inert={(mobile || narrowTools) && panelUi.toolOpen}><button className="icon-button mobile-only" aria-label="返回项目列表" onClick={leaveConversation}><Glyph name="back" /></button><div className="title-group"><h1>{session?.title ?? panel?.title ?? '你的 Agent 工作台'}</h1>{session ? <span className="title-meta">
        {!mobile && panel && <><span className="title-conversation" title={`当前对话：${panel.title}`}><span className="title-conversation-label">对话</span><span className="title-conversation-name">{panel.title}</span></span><span className="title-meta-sep" aria-hidden="true">·</span></>}
        <span className={`branch-label ${session.branch ? (isWorkBranch(session.branch) ? 'is-work' : '') : 'is-empty'}`} title={session.branch ? `Git 分支：${session.branch}` : '这个目录没有关联 Git 仓库'}>
          <Glyph name="branch" size={11} /><span className="branch-name">{session.branch || '未关联 Git 分支'}</span>
        </span>
        <span className="title-meta-sep" aria-hidden="true">·</span>
        <span className="title-counts">{currentStats.conversations} 个对话 · {currentStats.panes} 个分屏{currentStats.waiting > 0 && <> · <span className="title-waiting">{currentStats.waiting} 个等待</span></>}</span>
      </span> : panel && <TitleMeta panel={panel} project={project} projectRepo={projectRepo} mobile={mobile} />}</div>{panel && project && subagents.length > 0 && <SubagentSwitcher key={`${panel.id}:${agent?.id ?? ''}:${mobile}`} subagents={subagents} messages={state?.messages ?? []} runs={state?.runs ?? []} project={project} onOpenFile={openFile} panelOpen={panelUi.toolOpen && panelUi.toolTab === 'subagents'} onOpenPanel={mobile ? undefined : () => { setSubagentListRequest(request => request + 1); patchPanelUi({ toolOpen: true, toolTab: 'subagents' }); }} />}{session && !mobile && <button className="icon-button" title={topbarAddsSplit ? '新建分屏' : '新建对话'} aria-label={topbarAddsSplit ? '新建分屏' : '新建对话'} disabled={!topbarAddsSplit && creatingConversationFor === session.id} onClick={event => { if (topbarAddsSplit && panel) openSplitMenu(panel.id, event.currentTarget, true); else void newConversation(session.id); }}>{!topbarAddsSplit && creatingConversationFor === session.id ? <span className="panel-loading-spinner" aria-hidden="true" /> : <Glyph name="plus" />}</button>}{!mobile && agent && panel && selectedPane?.kind === 'agent' && <button className={`icon-button ${panelUi.cliOpen ? 'active' : ''}`} title={panelUi.cliOpen ? '返回对话' : '切换到命令行'} aria-label={panelUi.cliOpen ? '返回对话' : '切换到命令行'} aria-pressed={panelUi.cliOpen} onClick={() => patchPanelUi({ cliOpen: !panelUi.cliOpen })}><Icon name="terminal" /></button>}{mobile && panel && <button className="icon-button" title="对话操作" aria-label="对话操作" aria-haspopup="menu" aria-expanded={panelMenu?.panelId === panel.id} onClick={event => openPanelMenu(panel, event.currentTarget)}><Glyph name="more" /></button>}{panel && <button className={`icon-button ${panelUi.toolOpen ? 'active' : ''}`} title={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-label={panelUi.toolOpen ? '关闭工具面板' : '打开工具面板'} aria-expanded={panelUi.toolOpen} onClick={() => { if (panelUi.toolOpen) closeTools(); else patchPanelUi({ toolOpen: true }); }}><Glyph name="panel" /></button>}</header>
      <AttentionBanner agents={waiting} projects={visibleProjects} panels={visiblePanels} onJump={jumpToAgent} />
      {offlineVisible && <div className="offline-notice" role="status"><i aria-hidden="true" /><span>离线，正在重连…</span><span className="offline-notice-hint">草稿会保留</span></div>}
      <div className="workspace-body">
        <section className="conversation-column" aria-label="Agent 对话" inert={(mobile || narrowTools) && panelUi.toolOpen}>
          {connected && state?.runtime.status !== 'ready' && <div className="herdr-notice is-offline" role="status">Herdr 连接已断开，正在重连…</div>}
          {/* Phones leave the project list after a restore; keep the caveat in the conversation too. */}
          {mobile && restoreNotice && project?.id === restoreNotice.projectId && <RestoreNotice notice={restoreNotice} onDismiss={() => setRestoreNotice(undefined)} />}
          {session && (mobile ? <SessionRail
            cards={railCards}
            activePanelId={panel?.id ?? ''}
            closingId={closingPanel?.id}
            creating={creatingConversationFor === session.id}
            tablet={tablet}
            onSelectPanel={id => { const target = sessionPanels.find(item => item.id === id); if (target) void selectPanel(target); }}
            onCreateConversation={() => void newConversation(session.id)}
          /> : panel && paneTabsVisible(panes) && <PaneTabs panes={panes} activeId={selectedPaneId} completionSeen={completionSeen} attentionSeen={attentionSeen} closingId={closingPaneId} onSelect={id => choosePane(id)} onCloseAgent={item => setClosingAgent(item)} onClosePane={item => setClosingPane(item)} />)}
          {/* A team decorates its lead conversation only; the capsule lives
              directly above that conversation's composer. */}
          <div key={panel?.id ?? 'none'} className={`conversation-switch${tabSwitchId === panel?.id ? ' is-switching' : ''}`}>
          {browserPane && panel ? <Suspense fallback={<PanelLoading label="正在打开浏览器分屏…" />}><BrowserPaneView key={browserPane.id} pane={browserPane} panelId={panel.id} mobile={mobile} /></Suspense> : terminalPane && panel ? <Suspense fallback={<PanelLoading label="正在打开终端…" />}><TerminalPaneView key={terminalPane.id} pane={terminalPane} mobile={mobile} /></Suspense> : cliOpen && agent && panel ? <Suspense fallback={<PanelLoading label="正在打开终端…" />}><TerminalPaneView key={`cli:${agent.id}`} pane={{ id: agent.id }} mobile={mobile} label={`${agent.name} 命令行`} back={{ label: '返回对话', onBack: () => patchPanelUi({ cliOpen: false }) }} /></Suspense> : agent && panel ? <Conversation key={agent.id} agent={agent} messages={activeMessages} runs={activeRuns} project={project!} capability={capability} draft={drafts[agent.id] ?? emptyDraft} connected={herdrConnected} offlineQueued={offlineQueued.includes(agent.id)} draftSyncError={draftSyncError} keepKeyboardOpen={keepKeyboardOpen} onDraft={changeDraft} onSend={send} onUploadFile={file => uploadFile(agent.id, file)} onStop={async runId => { await api(`/api/runs/${runId}/stop`, { method: 'POST', body: '{}' }); }} onRetry={async runId => { await api(`/api/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({ requestId: createRequestId() }) }); }} onAnswer={input => api<AnswerResponse>(`/api/agents/${agent.id}/input`, { method: 'POST', body: JSON.stringify(input), timeoutMs: 30000 })} pending={activePending} onPendingSend={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/send`, { method: 'POST', body: '{}', timeoutMs: 30000 }); }} onPendingSubmit={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/submit`, { method: 'POST', body: '{}', timeoutMs: 30000 }); }} onPendingClear={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/clear`, { method: 'POST', body: '{}', timeoutMs: 30000 }); }} onPendingReconcile={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/reconcile`, { method: 'POST', body: '{}', timeoutMs: 30000 }); }} onPendingDiscard={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/discard`, { method: 'POST', body: '{}', timeoutMs: 30000 }); }} onPendingClearResend={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/clear-resend`, { method: 'POST', body: '{}', timeoutMs: 60000 }); }} onPendingSubmitResend={async pendingId => { await api(`/api/agents/${agent.id}/pending/${pendingId}/submit-resend`, { method: 'POST', body: '{}', timeoutMs: 60000 }); }} onConfigure={patch => api(`/api/agents/${agent.id}`, { method: 'PATCH', body: JSON.stringify(patch) }).then(() => undefined)} onCancelConfig={async () => { await api(`/api/agents/${agent.id}/config`, { method: 'DELETE' }); }} onOpenFile={openFile} onOpenBackgroundTask={taskId => { setBackgroundFocus({ agentId: agent.id, taskId, at: Date.now() }); patchPanelUi({ toolOpen: true, toolTab: 'background' }); }} backgroundTasks={state!.backgroundTasks ?? []} searchFiles={query => api<FileEntry[]>(`/api/projects/${project!.id}/search?q=${encodeURIComponent(query)}`)} listProjectFiles={path => api<FileEntry[]>(`/api/projects/${project!.id}/files?path=${encodeURIComponent(path)}`)} suggestionsDismissed={state!.ui.suggestionsDismissed.includes(panel.id)} onDismissSuggestions={() => void updateUi({ suggestionsDismissed: [...state!.ui.suggestionsDismissed, panel.id] })} onLoadEarlier={() => loadEarlier(agent.id)} listCommands={listAgentCommands} mentionTargets={mentionTargets} aboveComposer={team && team.leadPaneId === agent.id ? <TeamCapsule key={team.runId} team={team} onOpenMember={openMember} onUnavailable={message => reportError(message, 'weeco-member-unavailable')} /> : undefined} /> : panel ? <div className="agent-welcome view-enter"><span className="eyebrow">{project ? (project.worktree?.isLinked ? projectBranch(project, state.panels) || project.name : project.name) : ''}</span><h2>{launchTerminal ? '启动 Agent，或使用终端。' : '启动一个 Agent。'}</h2><p>{launchTerminal ? '当前对话还没有 Agent。启动一个，或直接使用这个对话的终端。' : '当前对话还没有 Agent。启动后，它的对话会显示在这里。'}</p><AgentChoices capabilities={state!.capabilities} busy={busy} launching={agentLaunching} error={agentError} permissionMode={launchPermissionMode} onPermissionMode={setLaunchPermissionMode} onChoose={(kind, mode) => void addAgent(kind, mode ? { permissionMode: mode } : {})} terminal={launchTerminal ? { onChoose: () => choosePane(launchTerminal.id) } : undefined} /></div> : <div className="welcome"><div className="welcome-symbol"><Glyph name="folder" size={30} /></div><p className="eyebrow">给好想法留一点空间</p><h2>把项目放在手边，<br />让工作向前。</h2><p>多项目并行，多个 Agent 协作。<br />对话、文件和项目预览，在同一个工作台。</p><button className="primary-button" onClick={() => { setError(''); setCreateOpen(true); }}><Glyph name="plus" size={16} />接入第一个项目</button><span className="local-note">本地优先 · 文件保留在你的机器上</span></div>}
          {/* The split switcher floats over the conversation, not in the header. */}
          {mobile && activeRailCard && <SplitStack
            card={activeRailCard}
            tablet={tablet}
            completionSeen={completionSeen}
            attentionSeen={attentionSeen}
            onSelectPane={paneId => {
              if (!panel) return;
              // An Agent pick has to move both the panel and the remembered Agent.
              const paneAgent = state?.agents.some(item => item.id === paneId && !item.parentAgentId);
              if (paneAgent) chooseAgentIn(panel.id, paneId);
              else patchPanelUiFor(panel.id, { activePaneId: paneId });
            }}
            onCreateSplit={anchor => { if (panel) openSplitMenu(panel.id, anchor); }}
            onCloseAgent={item => setClosingAgent(item)}
            onClosePane={item => setClosingPane(item)}
          />}
        </div>
        </section>
        <AnimatePresence initial={false}>{toolsVisible && project && panel && <motion.aside initial={mobile ? false : toolsMotion.initial} animate={mobile ? undefined : toolsMotion.animate} exit={mobile ? undefined : toolsMotion.exit} transition={mobile ? undefined : toolsMotion.transition} ref={rightRef} className={`right-tools${!mobile && narrowTools ? ' tools-overlay' : ''}`} role={mobile || narrowTools ? 'dialog' : undefined} aria-modal={mobile || narrowTools || undefined} aria-label="工具面板" style={{ '--tool-width': `${panelUi.toolWidth}px`, ...(!mobile ? { '--panel-ratio': String(panelRatio) } : {}), ...(mobile ? { x: toolsX } : {}) } as React.CSSProperties}>{(!narrowTools || mobile) && <div className="resize-handle" role="separator" tabIndex={0} aria-label="调整工具面板宽度" aria-orientation="vertical" aria-valuemin={mobile ? 280 : 0} aria-valuemax={mobile ? 720 : 100} aria-valuenow={mobile ? panelUi.toolWidth : Math.round(panelRatio * 100)} onPointerDown={resizeRight} onDoubleClick={() => { if (mobile) { patchPanelUi({ toolWidth: 420 }); return; } const available = mainRef.current?.getBoundingClientRect().width ?? workspaceWidthRef.current; commitPanelWidth(panelWidthFromRatio(defaultPanelRatio(available), available), available); }} onKeyDown={e => { if (mobile) { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); patchPanelUi({ toolWidth: Math.min(720, Math.max(280, panelUi.toolWidth + (e.key === 'ArrowLeft' ? 20 : -20))) }); } return; } if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return; e.preventDefault(); const available = mainRef.current?.getBoundingClientRect().width ?? workspaceWidthRef.current; if (e.key === 'Home') { commitPanelWidth(panelWidthRange(available).min, available); return; } if (e.key === 'End') { commitPanelWidth(panelWidthRange(available).max, available); return; } const current = panelWidthFromRatio(panelRatio, available); commitPanelWidth(current + (e.key === 'ArrowLeft' ? PANEL_KEYBOARD_STEP : -PANEL_KEYBOARD_STEP), available); }} />}{panelUi.toolOpen ? (memberTarget && teamMember && memberAgent && memberPanel && memberProject ? <MemberPanel key={`${memberTarget.runId}:${memberTarget.memberKey}`} team={team!} member={memberUsable ? teamMember : { ...teamMember, canRead: false, reason: memberBlockReason }} agent={memberUsable ? memberAgent : undefined} conversation={conversationPropsFor(memberAgent, memberPanel, memberProject, memberMessages, memberRuns, memberPending, memberMentionTargets, memberTarget, false, true)} mobile={mobile} onExit={() => { setMemberTarget(null); closeTools(); }} /> : <Suspense fallback={<PanelLoading label="正在打开工具面板…" />}><Tools subagentListRequest={subagentListRequest} project={project} panel={panel} agent={agent} agents={state!.agents} messages={state!.messages} runs={state!.runs} backgroundTasks={state!.backgroundTasks ?? []} focusTask={backgroundFocus?.agentId === agent?.id ? backgroundFocus : null} onFocusHandled={() => setBackgroundFocus(null)} revealAt={revealAt} fileSearch={fileSearch} onFileSearchHandled={() => setFileSearch(undefined)} fileTreeWidth={panelUi.fileTreeWidth} onFileTreeWidth={width => patchPanelUi({ fileTreeWidth: width })} ui={panelUi} onUi={patchPanelUi} onClose={closeTools} onOpenFile={openFile} mobile={mobile} /></Suspense>) : <div className="tools-drag-shell" aria-hidden="true" />}</motion.aside>}</AnimatePresence>
      </div>
    </main>
    <NoticeStack notices={notices} mobile={mobile} inset={!mobile && !narrowTools && toolsVisible && panel ? panelWidthFromRatio(panelRatio, workspaceWidthRef.current || panelWorkspaceWidth) : 0} onDismiss={dismiss} />
    {/* Keep the panel menu outside the dialog exit group: its Sheet owns its
        own exit, and the outer presence would keep it mounted under rename. */}
    {panelMenuTarget && renderPanelMenu(panelMenuTarget)}
    <AnimatePresence>
    {createOpen && <Modal key="create" title="新建项目" picker onClose={() => { setCreateOpen(false); setError(''); }}><Suspense fallback={<PanelLoading label="正在打开项目选择…" />}><ProjectPicker busy={busy} error={error} projects={state?.projects ?? []} activeProjectId={project?.id} onSubmit={createProject} onClearError={() => setError('')} onCancel={() => { setCreateOpen(false); setError(''); }} /></Suspense></Modal>}
    {renamingProject && <RenameProjectDialog key={`rename-project-${renamingProject.id}`} project={renamingProject} onClose={() => setRenamingProject(undefined)} onRenamed={renamed => setState(previous => previous ? { ...previous, projects: previous.projects.map(item => item.id === renamed.id ? renamed : item) } : previous)} />}
    {renamingSession && <RenameSessionDialog key={`rename-session-${renamingSession.id}`} session={renamingSession} onClose={() => setRenamingSession(undefined)} onRenamed={renamed => setState(previous => previous ? { ...previous, sessions: previous.sessions.map(item => item.id === renamed.id ? renamed : item) } : previous)} />}
    {preview && <Modal key="file-preview" wide maximizable title={folderName(preview.path) || '文件预览'} onClose={() => setPreview(undefined)}><Suspense fallback={<PanelLoading label="正在打开文件…" />}><FileViewer project={preview.project} path={preview.path} line={preview.line} change={preview.change} onOpenFile={openFile} onRevealInTools={panel && project?.id === preview.project.id && !isExternalFilePath(preview.path) ? revealFileInTools : undefined} onSearchFile={panel && project?.id === preview.project.id && !isExternalFilePath(preview.path) ? searchFileInTools : undefined} /></Suspense></Modal>}
    {worktreeCreateFor && <WorktreeCreateDialog key={`worktree-create-${worktreeCreateFor.id}`} project={worktreeCreateFor} panels={state?.panels ?? []} onClose={() => setWorktreeCreateFor(undefined)} onEnter={result => { void enterWorktree(result); }} />}
    {splitTarget && splitPanel && <SplitMenu
      dialog={splitTarget.dialog}
      popover={!mobile || tablet}
      anchor={splitTarget.anchor}
      title={splitPanel.title}
      paneCount={splitPaneCount}
      capabilities={state!.capabilities}
      busyKind={agentLaunching}
      error={agentError}
      onChoose={kind => void addAgent(kind, {}, splitPanel.id, true)}
      onClose={() => { setSplitTarget(undefined); setAgentError(''); }}
    />}
    {renamingPanel && <RenamePanelDialog key={`rename-panel-${renamingPanel.id}`} panel={renamingPanel} onClose={() => setRenamingPanel(undefined)} onRenamed={renamed => setState(previous => previous ? { ...previous, panels: previous.panels.map(item => item.id === renamed.id ? renamed : item) } : previous)} />}
    <AlertDialog
      open={Boolean(closingProject)}
      title={closingTarget?.worktree?.isLinked ? '关闭 Worktree 工作区' : '关闭项目'}
      onClose={() => { setClosingProject(''); setDeleteWorktreeOnClose(false); }}
      message={<div className="alert-confirm-copy">
        <p>{closingTarget?.worktree?.isLinked ? <>将关闭 Worktree「{projectBranch(closingTarget, state?.panels ?? []) || closingTarget.name}」，以及它下面的所有工作区。</> : closingWorktrees.length > 0 ? <>将关闭项目「{closingTarget?.name}」，以及它下面的 {closingWorktrees.length} 个 Worktree 和所有工作区。磁盘上的文件和分支会保留。</> : <>将关闭项目「{state?.projects.find(p => p.id === shownClosingProject)?.name}」及其所有工作区。磁盘上的文件会保留。</>}</p>
        {closingTarget?.worktree?.isLinked && <label className={`ios-option-row${deleteWorktreeOnClose ? ' is-destructive' : ''}`}>
          <span className="ios-option-text"><span>同时删除磁盘目录</span><small>未提交的改动会一起丢失，Git 分支会保留。</small></span>
          <input type="checkbox" role="switch" checked={deleteWorktreeOnClose} onChange={event => setDeleteWorktreeOnClose(event.target.checked)} />
        </label>}
        {liveRuns.some(r => state?.panels.some(p => p.id === r.panelId && closingProjectIds.has(p.projectId))) && <p className="inline-warning">关闭项目会立即终止仍在运行的 Agent。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => { setClosingProject(''); setDeleteWorktreeOnClose(false); } },
        { label: busy ? '处理中…' : closingTarget?.worktree?.isLinked ? (deleteWorktreeOnClose ? '删除并关闭' : '关闭工作区') : '关闭项目', tone: 'destructive' as const, busy, onSelect: () => void closeProject(true, closingWorktrees.length > 0) },
      ]}
    />
    <AlertDialog
      open={Boolean(purgingProject)}
      title="彻底删除项目"
      onClose={() => { setPurgingProject(undefined); setPurgeAcknowledged(false); }}
      message={<div className="alert-confirm-copy">
        <p>{purgingWorktrees.length > 0
          ? <>将关闭「{shownPurging?.name}」和它的 {purgingWorktrees.length} 个 Worktree 的全部工作区，并永久删除这些目录：</>
          : <>将关闭「{shownPurging?.name}」的全部工作区，并永久删除这个目录：</>}</p>
        <ul className="purge-paths">{purgePaths.map(item => <li key={item}><code>{item}</code></li>)}</ul>
        <p>目录里的所有文件都会删除，包括未提交的改动、未跟踪的文件和本地 Git 数据。此操作无法撤销。</p>
        {liveRuns.some(r => state?.panels.some(p => p.id === r.panelId && purgingProjectIds.has(p.projectId))) && <p className="inline-warning">删除会立即终止仍在运行的 Agent。</p>}
        <label className={`ios-option-row${purgeAcknowledged ? ' is-destructive' : ''}`}>
          <span className="ios-option-text"><span>我确认永久删除这些文件</span><small>删除后无法恢复。</small></span>
          <input type="checkbox" role="switch" checked={purgeAcknowledged} onChange={event => setPurgeAcknowledged(event.target.checked)} />
        </label>
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => { setPurgingProject(undefined); setPurgeAcknowledged(false); } },
        { label: busy ? '正在删除…' : '永久删除', tone: 'destructive' as const, busy, disabled: !purgeAcknowledged, onSelect: () => void purgeProject() },
      ]}
    />
    <AlertDialog
      open={Boolean(archivingProject)}
      title="归档项目"
      onClose={() => setArchivingProject(undefined)}
      message={<div className="alert-confirm-copy">
        <p>{archivingWorktrees.length > 0
          ? <>将关闭「{shownArchiving?.name}」和它的 {archivingWorktrees.length} 个 Worktree 的全部工作区、终端和 Agent，然后移到归档。</>
          : <>将关闭「{shownArchiving?.name}」的全部工作区、终端和 Agent，然后移到归档。</>}</p>
        <p>磁盘上的文件和分支会保留。恢复时会按会话标题重新创建工作区，但不会重新启动 Agent 或接回原来的对话。</p>
        {liveRuns.some(r => state?.panels.some(p => p.id === r.panelId && archivingProjectIds.has(p.projectId))) && <p className="inline-warning">归档会立即终止仍在运行的 Agent。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => setArchivingProject(undefined) },
        { label: busy ? '处理中…' : '归档项目', tone: 'destructive' as const, busy, onSelect: () => void archiveProject() },
      ]}
    />
    <AlertDialog
      open={Boolean(closingPanel)}
      title="关闭对话"
      onClose={() => setClosingPanel(undefined)}
      message={<div className="alert-confirm-copy">
        <p>将关闭对话「{shownClosingPanel?.title}」，其中的终端和 Agent 也会一并关闭。</p>
        {shownClosingPanel && state?.agents.some(a => a.panelId === shownClosingPanel.id && ['running', 'queued'].includes(a.status)) && <p className="inline-warning">关闭对话会立即终止仍在运行的 Agent。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => setClosingPanel(undefined) },
        { label: busy ? '关闭中…' : '关闭对话', tone: 'destructive' as const, busy, onSelect: () => void closePanel(true) },
      ]}
    />
    <AlertDialog
      open={Boolean(closingSession)}
      title="关闭工作区"
      onClose={() => setClosingSession(undefined)}
      message={<div className="alert-confirm-copy">
        <p>将关闭工作区「{shownClosingSession?.title}」及其全部对话，其中的终端进程会一并关闭。</p>
        {shownClosingSession && panelsOfSession(state?.panels ?? [], shownClosingSession.id).some(panelItem => state?.agents.some(agentItem => agentItem.panelId === panelItem.id && ['running', 'queued'].includes(agentItem.status))) && <p className="inline-warning">这个工作区里有正在运行的 Agent，关闭会立即终止它们。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => setClosingSession(undefined) },
        { label: busy ? '关闭中…' : '关闭工作区', tone: 'destructive' as const, busy, onSelect: () => void closeSession(true) },
      ]}
    />
    <AlertDialog
      open={Boolean(closingAgent)}
      title={mobile ? '关闭 Agent' : '关闭 Agent 标签页'}
      onClose={() => setClosingAgent(undefined)}
      message={<div className="alert-confirm-copy">
        <p>将关闭「{shownClosingAgent?.name}」，它的终端进程也会结束。</p>
        {shownClosingAgent && ['running', 'queued'].includes(state?.agents.find(a => a.id === shownClosingAgent.id)?.status ?? shownClosingAgent.status) && <p className="inline-warning">这个 Agent 正在运行，关闭会立即终止它。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => setClosingAgent(undefined) },
        { label: busy ? '关闭中…' : mobile ? '关闭 Agent' : '关闭标签页', tone: 'destructive' as const, busy, onSelect: () => void closeAgent() },
      ]}
    />
    <AlertDialog
      open={Boolean(closingPane)}
      title={closingPane?.kind === 'browser' ? '关闭浏览器分屏' : '关闭终端'}
      onClose={() => setClosingPane(undefined)}
      message={<div className="alert-confirm-copy">
        <p>{closingPane?.kind === 'browser'
          ? `将关闭浏览器分屏「${closingPaneTitle}」，这个页面也会关闭。`
          : `将关闭终端「${closingPaneTitle}」，其中的进程会立即终止。`}</p>
        {closingPaneIsLast && <p className="inline-warning">这是该对话的最后一个分屏，关闭后对话也会关闭。</p>}
      </div>}
      actions={[
        { label: '取消', tone: 'cancel' as const, onSelect: () => setClosingPane(undefined) },
        { label: busy ? '关闭中…' : closingPane?.kind === 'browser' ? '关闭浏览器分屏' : '关闭终端', tone: 'destructive' as const, busy, onSelect: () => void closePane() },
      ]}
    />
    {settingsOpen && <Modal key="settings" title="设置" wide={mobile} settings focusInput={false} onClose={() => setSettingsOpen(false)}><Suspense fallback={<PanelLoading label="正在打开设置…" />}><SettingsPage connected={connected} capabilities={state?.capabilities ?? []} runningCount={liveRuns.length} refreshing={refreshing} onRefresh={() => void refreshCapabilities()} keepKeyboardOpen={keepKeyboardOpen} onKeepKeyboardChange={changeKeepKeyboard} /></Suspense></Modal>}
    </AnimatePresence>
  </div></MotionConfig>;
}

function ConversationRow({ panel, selected, activity, unread, attention, canClose, mobile, open, onOpenChange, onSelect, onClose }: {
  panel: Panel; selected: boolean; activity: SessionActivity; unread: number; attention: boolean; canClose: boolean; mobile: boolean; open: boolean;
  onOpenChange: (open: boolean) => void; onSelect: () => void; onClose: () => void;
}) {
  const controls = useAnimationControls();
  const draggedAt = useRef(0);
  const surface = useRef<HTMLDivElement>(null);
  // A horizontal swipe owns the gesture; the vertical jitter of the same finger
  // must not scroll the project list underneath.
  useRowSwipeGuard(surface, mobile && canClose);
  // The revealed action is 76pt wide; the spring keeps the row attached to the finger.
  useEffect(() => {
    void controls.start({ x: mobile && open ? -76 : 0, transition: { type: 'spring', stiffness: 460, damping: 42 } });
  }, [controls, mobile, open]);
  const time = new Date(panel.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return <div className={`panel-item ${selected ? 'selected' : ''}`}>
    {canClose && <div className="panel-swipe-action"><button type="button" aria-label={`关闭 ${panel.title}`} onClick={onClose} onFocus={() => { if (!open) onOpenChange(true); }}>关闭</button></div>}
    <motion.div ref={surface} className="panel-swipe-content" drag={mobile && canClose ? 'x' : false} dragDirectionLock dragConstraints={{ left: -76, right: 0 }} dragElastic={0.08} dragMomentum={false} style={mobile ? { touchAction: 'pan-y' } : undefined} animate={controls} onDragStart={() => { draggedAt.current = Date.now(); }} onDragEnd={(_, info) => {
        draggedAt.current = Date.now();
        const shouldOpen = info.offset.x < -36 || info.velocity.x < -420;
        onOpenChange(shouldOpen);
        // A scroll or a fresh touch may have closed the row mid-gesture; the
        // drag owns x while it runs, so put it back now that the drag is over.
        if (!shouldOpen) void controls.start({ x: 0, transition: { type: 'spring', stiffness: 460, damping: 42 } });
      }}>
      <ListRow
        className={`panel-row ${selected ? 'selected' : ''}`}
        aria-current={selected ? 'page' : undefined}
        // display:contents in styles.css flattens ListRow's copy wrappers, so
        // .panel-text keeps the exact two-line grid the row had before.
        leading={<span className={`panel-state${activity === 'running' ? ' spinning' : activity === 'waiting' ? ' waiting' : ''}`} role="img" aria-label={activity === 'running' ? '进行中' : activity === 'waiting' ? '等待你的回答' : '已完成'}>{activity === 'waiting' ? <Glyph name="alert" size={9} /> : activity === 'idle' ? <Glyph name="check" size={9} /> : null}</span>}
        title={<span className="panel-text">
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
        </span>}
        onClick={() => { if (Date.now() - draggedAt.current < 220) return; if (mobile && open) { onOpenChange(false); return; } onSelect(); }}
      />
      {canClose && <button type="button" className="panel-close" aria-label={`关闭 ${panel.title}`} title="关闭对话" onClick={onClose}><Glyph name="close" size={12} /></button>}
    </motion.div>
  </div>;
}

function AgentChoices({ capabilities, busy, launching, error, onChoose, permissionMode, onPermissionMode, onDismiss, description, terminal }: {
  capabilities: AgentCapability[]; busy: boolean; launching?: Agent['kind'] | null; error?: string;
  permissionMode: ClaudePermissionMode; onPermissionMode: (mode: ClaudePermissionMode) => void;
  onChoose: (kind: Agent['kind'], permissionMode?: ClaudePermissionMode) => void;
  onDismiss?: () => void;
  description?: string;
  /** Empty-session launcher only: use the tab's shell instead of starting an Agent. */
  terminal?: { onChoose: () => void };
}) {
  // Claude Code's permission is launch-only and does not exist for Codex or Pi,
  // so only Claude takes the second step. Everything else launches in one tap.
  const [step, setStep] = useState<'agents' | 'permission'>('agents');
  const [confirmDanger, setConfirmDanger] = useState(false);
  const permissionListRef = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const claude = capabilities.find(cap => cap.kind === 'claude');

  useEffect(() => {
    if (step !== 'permission') return;
    permissionListRef.current?.querySelector<HTMLElement>('.agent-permission-option.is-selected')?.focus();
  }, [step]);

  function chooseMode(mode: ClaudePermissionMode) {
    if (mode === permissionMode) return;
    const option = CLAUDE_PERMISSION_MODES.find(item => item.id === mode);
    // Bypassing every check needs one deliberate confirmation, not a stray tap.
    if (option?.danger) { setConfirmDanger(true); return; }
    onPermissionMode(mode);
  }

  const bypassConfirm = <AlertDialog open={confirmDanger} title="启用 bypassPermissions？" message="这会跳过所有权限检查，Claude Code 将不再询问。仅在你信任当前任务时使用。" actions={[
    { label: '取消', tone: 'cancel' as const, onSelect: () => setConfirmDanger(false) },
    { label: '启用', tone: 'destructive' as const, onSelect: () => { onPermissionMode('bypassPermissions'); setConfirmDanger(false); } },
  ]} onClose={() => setConfirmDanger(false)} />;

  function choice(cap: AgentCapability, nextStep = false) {
    const starting = launching === cap.kind;
    return <ListRow
      disabled={!cap.available || busy}
      data-agent-choice={cap.kind}
      data-launching={starting || undefined}
      leading={<span className={`agent-choice-mark ${cap.kind}`}><AgentMark kind={cap.kind} size={20} /></span>}
      title={<strong>{cap.name}</strong>}
      detail={<small>{starting ? '正在启动…' : !cap.available ? cap.reason || '当前不可用' : nextStep ? '下一步选择权限' : '启动新对话'}</small>}
      trailing={<span>{starting ? <span className="notice-spinner" role="status" aria-label={`正在启动 ${cap.name}`} /> : '→'}</span>}
      onClick={() => nextStep ? setStep('permission') : onChoose(cap.kind)}
    />;
  }

  if (step === 'permission') {
    return <div className="agent-permission-step">
      <button type="button" className="agent-step-back" onClick={() => { setConfirmDanger(false); setStep('agents'); }}>← 返回 Agent</button>
      <h3 className="agent-step-title">选择 Claude Code 权限</h3>
      <p className="agent-step-note">权限只在启动时生效；选好后点底部启动。</p>
      <div ref={permissionListRef} className="agent-permission-list" role="radiogroup" aria-label="Claude Code 权限模式">
        {CLAUDE_PERMISSION_MODES.map(mode => <ListRow
          key={mode.id}
          role="radio"
          aria-checked={permissionMode === mode.id}
          selected={permissionMode === mode.id}
          danger={mode.danger}
          minHeight={50}
          className="agent-permission-option"
          leading={<span className="agent-permission-radio" aria-hidden="true">{permissionMode === mode.id && <Icon name="check" size={12} strokeWidth={2.4} />}</span>}
          title={<span className="agent-permission-name">{mode.label}</span>}
          detail={<span className="agent-permission-desc">{mode.description}</span>}
          onClick={() => chooseMode(mode.id)}
        />)}
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="agent-permission-actions">
        {onDismiss && !mobile && <Button variant="secondary" onClick={onDismiss}>取消</Button>}
        <Button
          variant="primary"
          loading={launching === 'claude'}
          disabled={busy || !claude?.available}
          onClick={() => onChoose('claude', permissionMode)}
        >{launching === 'claude' ? '正在启动…' : '启动 Claude Code'}</Button>
      </div>
      {bypassConfirm}
    </div>;
  }

  return <div className="agent-choices">
    {description && <p className="form-description">{description}</p>}
    {capabilities.map(cap => <div className="agent-choice-row" key={cap.kind}>
      {choice(cap, cap.kind === 'claude' && cap.available)}
    </div>)}
    {terminal && <>
      <div className="agent-choice-split" role="presentation"><span>或</span></div>
      <div className="agent-choice-row">
        <ListRow
          data-agent-choice="terminal"
          leading={<span className="agent-choice-mark"><Icon name="terminal" size={20} /></span>}
          title={<strong>终端</strong>}
          detail={<small>直接使用当前对话的 shell，不启动 Agent</small>}
          trailing={<span>→</span>}
          onClick={terminal.onChoose}
        />
      </div>
    </>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!capabilities.length && <p className="field-hint">没有可用的 Agent。可在「设置 → 连接状态」重新检测。</p>}
    {bypassConfirm}
  </div>;
}
