import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Agent, AgentCapability, BackgroundTaskInfo, Message, Panel, PendingAgentConfig, PendingInput, Project, Run, Session, Snapshot, TerminalPane, WorkspaceInfo } from '../shared/types.js';
import type { Preferences } from './preferences.js';
import { matchDiscoveredModel, parseTerminalConfig } from './agent-config.js';
import { codexSessions as defaultCodexSessions, createTranscriptReader, readAgentTranscript, type AgentTranscript, type TranscriptInput } from './transcripts.js';
import type { CodexSessionIndex } from './codex-sessions.js';
import { normalizeOmpTitle, ompSessions as defaultOmpSessions, type OmpSessionIndex } from './omp-sessions.js';
import { samePath } from './native-path.js';
import { codexHomeForProcess } from './codex-home.js';
import { codexThreadsForCwd, defaultCodexHome, type CodexThreadRef } from './codex-threads.js';
import { codexScreenCandidate, matchCodexScreen, normalizeDisplay, promptMatchesScreenAnchor, screenPromptAnchors, type CodexScreenCandidate } from './agents/codex/session-match.js';
import { createBrowserPaneDiscovery, type BrowserPaneDiscovery } from './browser-panes.js';
import { projectSnapshot, TRANSPORT_CHILD_WINDOW, TRANSPORT_WINDOW, type WindowOffsets } from './transport-window.js';
import { matchQuestionIndex, promptShape, shapeKey, type PromptShape } from './question-menu.js';
import { agentAdapter, agentTerminal } from './agents/index.js';
import type { AgentPrompt } from './agents/types.js';
import { pendingPrompt, promptRecords } from './agents/prompt-lifecycle.js';
import { promptToPendingInput, terminalFallbackPrompt } from './agents/shared/pending.js';
const exec = promisify(execFile);
/** Bound rollout parsing per pane; an older thread beyond it stays on the terminal. */
const MAX_SCREEN_CANDIDATES = 8;
export interface HerdrTransport extends EventEmitter { call<T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>; close(): void; readonly connected: boolean }
export interface HerdrPane { pane_id: string; workspace_id: string; tab_id: string; cwd?: string; foreground_cwd?: string; focused?: boolean; agent?: string; display_agent?: string; agent_status: string; agent_session?: { agent: string; kind: 'id' | 'path'; source: string; value: string }; title?: string; name?: string; terminal_title?: string; terminal_title_stripped?: string; interactive_ready?: boolean; revision?: number; state_change_seq?: number }
export interface NativeSnapshot { version: string; protocol: number; focused_tab_id?: string; workspaces: { workspace_id: string; label: string; active_tab_id?: string; worktree?: { checkout_path?: string; is_linked_worktree?: boolean; repo_key?: string; repo_name?: string; repo_root?: string } | null }[]; tabs: { tab_id: string; workspace_id: string; label: string; number: number }[]; panes: HerdrPane[]; agents: HerdrPane[] }
const status = (state: string): Agent['status'] => state === 'working' ? 'running' : state === 'blocked' ? 'queued' : state === 'done' ? 'done' : 'idle';
const kindName = (kind: string) => kind === 'claude' ? 'Claude Code' : kind === 'codex' ? 'Codex' : kind === 'pi' ? 'Pi' : kind === 'omp' ? 'OMP' : kind;
const genericTitle = /^(?:claude(?: code)?|codex|pi|terminal|bash|zsh|fish|sh)$/i;
const numericLabel = /^\d+$/;
const generatedName = /^web-(?:claude|codex|pi|omp)-/;
// A plain shell reports its working directory as the terminal title; that is not a session name.
const pathTitle = (value: string) => !/\s/.test(value) && (value.startsWith('~') || /^[A-Za-z]:[\\/]/.test(value) || value.includes('/'));
/** execFile kills a timed-out child with SIGTERM; that is transient, not "not a Git checkout". */
function timedOut(error: unknown) {
  const value = error as { killed?: boolean; signal?: string } | null;
  return Boolean(value?.killed || value?.signal === 'SIGTERM');
}
/** The terminal title carries the session topic once the Agent starts working; spinner prefixes are decoration. */
function paneTopic(pane: HerdrPane) {
  const raw = pane.terminal_title_stripped || pane.terminal_title || '';
  // OMP's prompt marker is the only decoration in its terminal title, and π is a letter,
  // so the generic strip below cannot remove it. Everything after the marker (emoji included)
  // belongs to the session topic, so OMP skips the generic strip entirely.
  const title = pane.agent === 'omp' || pane.display_agent === 'omp'
    ? normalizeOmpTitle(raw)
    : raw.replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim();
  return title && !genericTitle.test(title) && !numericLabel.test(title) && !pathTitle(title) ? title : '';
}
/** Herdr's default tab label is a number (per workspace, not the global tab number);
 * the pane terminal title carries the session topic. Explicit tab or pane renames always win. */
function panelTitle(tab: NativeSnapshot['tabs'][number], panes: HerdrPane[], labels: Map<string, string>) {
  const label = tab.label?.trim();
  if (label && !numericLabel.test(label)) return label;
  const paneLabel = panes.map(pane => labels.get(pane.pane_id)?.trim()).find(Boolean);
  if (paneLabel) return paneLabel;
  const title = panes.map(paneTopic).find(Boolean);
  return title || (label ? `面板 ${label}` : `Tab ${tab.number}`);
}
/** An Agent tab needs to say what that Agent is working on, not just repeat its kind.
 * Explicit names and pane renames win; otherwise the session topic replaces `Claude Code 2`. */
function agentName(pane: HerdrPane, labels: Map<string, string>, kind: string) {
  const reported = pane.name?.trim();
  if (reported && !generatedName.test(reported) && !genericTitle.test(reported)) return reported;
  return labels.get(pane.pane_id)?.trim() || paneTopic(pane) || kindName(kind);
}
/** Sessions that share a topic still need distinct entries in the sidebar and switcher. */
function dedupeTitles(panels: Panel[]) {
  const counts = new Map<string, number>();
  for (const panel of panels) { const key = `${panel.sessionId}\0${panel.title}`; counts.set(key, (counts.get(key) ?? 0) + 1); }
  const seen = new Map<string, number>();
  for (const panel of panels) {
    const key = `${panel.sessionId}\0${panel.title}`;
    if ((counts.get(key) ?? 0) < 2) continue;
    const index = (seen.get(key) ?? 0) + 1; seen.set(key, index);
    panel.title = `${panel.title} · ${index}`;
  }
  return panels;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** A project is one canonical checkout; the hash keeps the id stable across workspace ids. */
export function projectIdForPath(path: string) {
  return `p:${createHash('sha256').update(path).digest('hex').slice(0, 16)}`;
}
/** A checkout path that cannot be resolved still needs a visible, read-only project. */
export function unknownProjectId(workspaceId: string) {
  return `u:${workspaceId}`;
}
const absolutePath = (value: string | undefined) => value && isAbsolute(value) ? resolve(value) : '';
async function canonicalPath(value: string) {
  if (!value) return '';
  try { return await realpath(value); } catch { return resolve(value); }
}
/** The pane's start directory; stable while its foreground process works elsewhere. */
const paneRootPath = (pane: HerdrPane) => absolutePath(pane.cwd) || absolutePath(pane.foreground_cwd);
/** Where the pane's foreground process works; an Agent may have moved into another checkout. */
const paneWorkingPath = (pane: HerdrPane) => absolutePath(pane.foreground_cwd) || absolutePath(pane.cwd);
/** Injectable Codex screen-binding facts; production uses Herdr, ps/proc and Codex's state store. */
export interface CodexScreenDeps {
  processes(paneId: string): Promise<{ pid: number; argv?: string[] }[]>;
  home(pid: number, argv: readonly string[]): Promise<string | null>;
  threads(home: string, cwd: string): CodexThreadRef[];
  /** Optional candidate read; production uses a reader rooted at the pane's own CODEX_HOME. */
  transcript?(home: string, thread: CodexThreadRef, pane: HerdrPane): Promise<AgentTranscript>;
}

export class HerdrService extends EventEmitter {
  private native?: NativeSnapshot;
  private timer?: ReturnType<typeof setInterval>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshing?: Promise<void>;
  private closed = false;
  private firstSeen = new Map<string, string>();
  private branches = new Map<string, { value: string; expires: number }>();
  /** Whether `git worktree` runs on a checkout; only probed when Herdr has no metadata. */
  private worktreeCapability = new Map<string, { capable: boolean; expires: number }>();
  private fallback = new Map<string, { identity: string; revision: number; text: string; at: number }>();
  /** Agents that have returned native messages at least once; a missing session must not blank them later. */
  private nativeSeen = new Set<string>();
  /** A prompt delivered from the workbench proves the startup screen is over. */
  private prompted = new Set<string>();
  /** Status history distinguishes a startup banner from a real turn's terminal output. */
  private worked = new Set<string>();
  private finished = new Set<string>();
  private blockedReads = new Map<string, { identity: string; text: string; at: number }>();
  /** Codex often has no agent_session; its footer is the only current-model source. */
  private footers = new Map<string, { identity: string; at: number; model?: string; reasoning?: string }>();
  /**
   * Codex panes whose session Herdr never reported. A fallback is only adopted when the
   * cwd has exactly one recently active top-level thread; the mapping is kept while the
   * pane lives so an idle Agent keeps its history.
   */
  private codexFallback = new Map<string, { session: string; cwd: string }>();
  /** Screen-matched Codex threads for panes Herdr cannot identify; weak evidence, never written back to Herdr. */
  private codexScreenBindings = new Map<string, { session: string; path: string; processes: string; cwd: string; at: number }>();
  /**
   * OMP panes Herdr never identified. Without `herdr integration install omp` the pane has no
   * `agent_session`, so the mapping to `~/.omp/agent/sessions` is kept here while the pane's
   * cwd and title stay the same, and is never written back to Herdr.
   */
  private ompBindings = new Map<string, { path: string; cwd: string; title: string }>();
  /** One screen match per pane per refresh window; the result is null when nothing is proven. */
  private codexScreenChecks = new Map<string, { identity: string; at: number; result: { session: string; path: string } | null }>();
  private codexScreens = new Map<string, { at: number; text: string }>();
  private paneProcessCache = new Map<string, { at: number; list: { pid: number; argv?: string[] }[] }>();
  /** One transcript reader per Codex store, so a custom CODEX_HOME still resolves its own rollouts. */
  private codexReaders = new Map<string, ReturnType<typeof createTranscriptReader>>();
  /** Keep the last confirmed value while a turn hides the footer or the native log. */
  private lastKnown = new Map<string, { model?: string; reasoning?: string }>();
  /** Model/effort changes requested in the composer; applied after the current turn ends. */
  private configs = new Map<string, PendingAgentConfig>();
  /** Requested values stay visible until the native log records the same model/effort. */
  private modelState = new Map<string, { model?: string; reasoning?: string; baselineModel: string; baselineReasoning: string; at: number }>();
  /** Questions the workbench already answered, keyed by agent and call ID, until the transcript catches up. */
  private answeredInputs = new Map<string, { at: number; firstAt: number; answered: Set<number>; all: boolean; contentKey?: string }>();
  /** Which asking of its visible prompt each Agent shows; gives the same content a new id after a send. */
  private askings = new Map<string, { key: string; epoch: number }>();
  /** Visible-screen reads for pending questions that are not backed by a blocked read. */
  private promptReads = new Map<string, { identity: string; at: number; text: string }>();
  /** A process run cannot accept a prompt id minted before its restart. */
  private readonly runSalt = randomBytes(6).toString('hex');
  /**
   * Where each top-level Claude Agent's native transcript currently lives. Read-only:
   * paging reads from here without storing loaded pages or a shared cursor, so every
   * client can walk its own history independently.
   */
  private historyInputs = new Map<string, { identity: string; input: TranscriptInput }>();
  /**
   * Native message byte offsets per Agent, used only to bound the copy sent to clients.
   * The internal view keeps every message; this map lets the transport projection cut a
   * window and advertise the cursor that pages the rest back.
   */
  private windowOffsets = new Map<string, WindowOffsets>();
  /**
   * A background task outlives the transcript window that started it. Keep the start record
   * per Agent and apply later completion notices even when the tool call has left the page.
   */
  private background = new Map<string, { identity: string; tasks: Map<string, BackgroundTaskInfo> }>();
  private view: Snapshot;
  /** First path observed for a workspace; only replaced by stronger worktree metadata. */
  private workspacePaths = new Map<string, string>();
  /** Native worktree facts per workspace, used to pick a delete anchor without caching create responses. */
  private workspaceMeta = new Map<string, { path: string; projectId: string; isLinked: boolean; checkoutPath: string; repoKey: string; repoRoot: string; repoName: string }>();
  /** The pane a tab started with; Agent starts for new conversations may use only this pane. */
  private rootPanes = new Map<string, string>();
  private fingerprint = '';
  private seq = Date.now();
  /** Last status and allocated events per pane, so polls do not mint duplicate sequences. */
  private transitions = new Map<string, { status: Agent['status']; completedSeq?: number; attentionSeq?: number }>();
  /** The first successful read treats already-finished Agents as seen. */
  private completionBaseline = false;
  constructor(readonly api: HerdrTransport, readonly preferences: Preferences, private capabilities: AgentCapability[], private readTranscript = readAgentTranscript, private discoverBrowserPanes: BrowserPaneDiscovery = createBrowserPaneDiscovery(), private codexSessions: CodexSessionIndex = defaultCodexSessions, private codexDeps?: CodexScreenDeps, private ompSessions: OmpSessionIndex = defaultOmpSessions) {
    super();
    this.view = { projects: [], sessions: [], panels: [], agents: [], messages: [], runs: [], backgroundTasks: [], pending: [], browserPanes: [], terminalPanes: [], paneOrder: [], ui: preferences.ui, capabilities, runtime: { name: 'Herdr', version: '', status: 'offline', detail: '正在连接 Herdr…' }, seq: this.seq };
    api.on('change', this.schedule); api.on('disconnected', this.schedule);
  }
  snapshot(): Snapshot {
    // A project alias is display-only. Applying it here (instead of while
    // building `projects`) keeps renames working even when Herdr is offline and
    // still lets the publish diff ship a project upsert.
    const aliases = this.preferences.ui.projectAliases ?? {};
    const projects = this.view.projects.map(project => aliases[project.id] ? { ...project, name: aliases[project.id] } : project);
    return { ...this.view, projects, ui: this.preferences.ui, seq: this.seq };
  }
  /**
   * A bounded copy for `/api/state` and reset frames. The internal view stays complete:
   * business logic keeps reading `snapshot()`, while clients page the rest back through
   * the same history contract using the projected `history.cursor`.
   */
  projectForTransport(value: Snapshot, limits = TRANSPORT_WINDOW, childLimits = TRANSPORT_CHILD_WINDOW): Snapshot {
    return projectSnapshot(value, this.windowOffsets, limits, childLimits);
  }
  get raw() { return this.native; }
  /**
   * The panel delivered an answer, but the native transcript only marks the question answered
   * when its tool result lands. Until then a refresh or Agent switch used to re-show the same
   * question even though its terminal menu was gone. `answer` is the question index; 'all'
   * hides the whole prompt (cancel, or a single-step confirmation).
   */
  markInputAnswered(agentId: string, callId: string, answer: number | 'all') {
    // Legacy path: keep the exact pre-existing behaviour (hide immediately, never reconcile).
    this.recordAnswered(agentId, callId, answer, undefined);
  }
  /** Same marker, with the exact asking it belongs to (so a failed answer cannot stay hidden). */
  markInputAnsweredFor(agentId: string, callId: string, answer: number | 'all', contentKey: string) {
    this.recordAnswered(agentId, callId, answer, contentKey);
  }
  private recordAnswered(agentId: string, callId: string, answer: number | 'all', contentKey: string | undefined) {
    if (!callId) return;
    const key = `${agentId}\u0000${callId}`;
    const entry = this.answeredInputs.get(key) ?? { at: Date.now(), firstAt: Date.now(), answered: new Set<number>(), all: false };
    entry.at = Date.now();
    if (contentKey) entry.contentKey = contentKey;
    if (answer === 'all') entry.all = true;
    else if (Number.isInteger(answer) && answer >= 0) entry.answered.add(answer);
    this.answeredInputs.set(key, entry);
  }
  /**
   * A completion answer was sent: the next screen read is a new asking. Navigation keys and
   * multi-select toggles do not call this. Prompt ids minted before the send are then stale,
   * which makes a retry read the fresh snapshot first instead of sending blind.
   */
  endAsking(agentId: string) {
    const asking = this.askings.get(agentId);
    if (asking) this.askings.set(agentId, { key: '', epoch: asking.epoch });
  }
  /** Identity of a screen the caller already read, without touching the terminal. */
  digestFor(agentId: string, screen: string, pending: PendingInput) {
    return this.identityFor(agentId, screen, pending);
  }
  /**
   * The current identity for a pending question, read from the terminal. The optional screen
   * lets tests and callers that just read the same frame avoid a second `agent.read`.
   */
  async promptIdentity(agentId: string, screen?: string) {
    const agent = this.snapshot().agents.find(item => item.id === agentId);
    if (!agent?.pendingInput) return null;
    const pane = this.native?.panes.find(item => item.pane_id === agentId);
    const value = screen ?? (pane ? await this.visiblePromptText(pane, true) : '');
    if (!value) return null;
    const identity = this.identityFor(agentId, value, agent.pendingInput);
    if (!identity.promptId) return null;
    return {
      promptId: identity.promptId,
      contentKey: identity.contentKey,
      verified: true,
      ...(identity.questionIndex === undefined ? {} : { questionIndex: identity.questionIndex }),
    };
  }
  private identityFor(agentId: string, screen: string, pending: PendingInput) {
    const shape = promptShape(screen, pending);
    if (!shape) return { promptId: '', contentKey: '', shape: null as PromptShape | null, questionIndex: undefined as number | undefined };
    const key = shapeKey(shape);
    let asking = this.askings.get(agentId);
    if (!asking || asking.key !== key) {
      asking = { key, epoch: (asking?.epoch ?? 0) + 1 };
      this.askings.set(agentId, asking);
    }
    const questionIndex = matchQuestionIndex(shape, pending.questions);
    // `contentKey` identifies "the same question on screen" and is stable across a send, so it
    // is what verification and answer-marker reconciliation compare.
    const contentKey = createHash('sha256')
      .update(JSON.stringify(['content', pending.callId ?? '', questionIndex ?? -1, key]))
      .digest('hex').slice(0, 16);
    const promptId = createHash('sha256')
      .update(JSON.stringify(['prompt', this.runSalt, agentId, pending.callId ?? '', key, asking.epoch]))
      .digest('hex').slice(0, 16);
    return { promptId, contentKey, shape, questionIndex };
  }
  /** Herdr's foreground processes for a pane; the official source for pid, argv and cwd. */
  private async paneProcesses(paneId: string): Promise<{ pid: number; argv?: string[] }[]> {
    if (this.codexDeps) return this.codexDeps.processes(paneId);
    const cached = this.paneProcessCache.get(paneId);
    if (cached && Date.now() - cached.at < 5000) return cached.list;
    let list: { pid: number; argv?: string[] }[] = [];
    try {
      const info = await this.api.call<any>('pane.process_info', { pane_id: paneId });
      const processes = info?.process_info?.foreground_processes;
      if (Array.isArray(processes)) {
        list = processes.flatMap((item: any) => typeof item?.pid === 'number'
          ? [{ pid: item.pid, ...(Array.isArray(item.argv) ? { argv: item.argv.map(String) } : {}) }]
          : []);
      }
    } catch { list = []; }
    this.paneProcessCache.set(paneId, { at: Date.now(), list });
    return list;
  }

  /** The pane's recent screen, preferring unwrapped lines; visible is the fallback while busy. */
  private async codexScreen(paneId: string): Promise<string> {
    const cached = this.codexScreens.get(paneId);
    if (cached && Date.now() - cached.at < 2500) return cached.text;
    let text = '';
    try {
      text = await this.readScreen(paneId, 'recent_unwrapped');
    } catch {
      // Unwrapped scrollback is rejected while a turn is changing the screen; visible still
      // carries the current transcript and the composer.
      try { text = await this.readScreen(paneId, 'visible'); } catch { text = ''; }
    }
    this.codexScreens.set(paneId, { at: Date.now(), text });
    return text;
  }

  private async readScreen(paneId: string, source: 'recent_unwrapped' | 'visible' | 'detection'): Promise<string> {
    const read = await this.api.call<any>('agent.read', { target: paneId, source, lines: 400, format: 'text', strip_ansi: true });
    return String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
  }

  /**
   * Recognition fallback when a live read fails: Herdr's own detection snapshot is the
   * bottom buffer its screen detector uses, so it has the same provenance as the status
   * the adapter is reacting to. It can identify a prompt, never prove an answer applied.
   * An older Herdr without detection simply yields no prompt instead of inventing one.
   */
  private async fallbackPromptScreen(paneId: string): Promise<string> {
    try { return await this.readScreen(paneId, 'detection'); } catch { return ''; }
  }

  /** Read one screen-matched rollout from the store its pane's Codex process actually uses. */
  private async codexReader(home: string, thread: CodexThreadRef, cwd: string, pane: HerdrPane): Promise<AgentTranscript> {
    const root = join(home, 'sessions');
    let reader = this.codexReaders.get(root);
    if (!reader) {
      reader = createTranscriptReader({ codex: root });
      this.codexReaders.set(root, reader);
      if (this.codexReaders.size > 8) this.codexReaders.delete(this.codexReaders.keys().next().value!);
    }
    return reader({ kind: 'codex', session: { kind: 'path', value: thread.path }, cwd, agentId: pane.pane_id, panelId: pane.tab_id });
  }

  /**
   * A Codex session matched by the pane's own screen.
   *
   * Herdr's shared-daemon Codex can lose `agent_session`; the screen is rendered in this
   * pane, so it is pane-specific evidence. Candidates come from Codex's own thread store;
   * the match is unique and never uses cwd recency. The result stays an internal hint and
   * is not reported back to Herdr as a native session.
   */
  private async codexScreenSession(pane: HerdrPane, peers: readonly HerdrPane[], claimed: ReadonlySet<string>): Promise<{ session: string; path: string } | null> {
    const cwd = pane.cwd || pane.foreground_cwd;
    if (!cwd) return null;
    const processes = await this.paneProcesses(pane.pane_id);
    // Without the pane's foreground process we cannot prove the store or the process lifetime.
    if (!processes.length) return null;
    const processKey = processes.map(item => item.pid).sort((left, right) => left - right).join(',');
    const identity = `${processKey}\u0000${resolve(cwd)}`;
    const checked = this.codexScreenChecks.get(pane.pane_id);
    if (checked && checked.identity === identity && Date.now() - checked.at < 2500) return checked.result;
    const home = (await (this.codexDeps ? this.codexDeps.home(processes[0]!.pid, processes[0]!.argv ?? []) : codexHomeForProcess(processes[0]!.pid, processes[0]!.argv ?? []))) ?? defaultCodexHome();
    let threads: CodexThreadRef[] = [];
    try { threads = (this.codexDeps ? this.codexDeps.threads(home, cwd) : codexThreadsForCwd(home, cwd)).filter(thread => !claimed.has(thread.id)); } catch { threads = []; }
    const record = (result: { session: string; path: string } | null) => {
      this.codexScreenChecks.set(pane.pane_id, { identity, at: Date.now(), result });
      return result;
    };
    if (!threads.length) return record(null);
    const peerScreens: string[] = [];
    for (const peer of peers) {
      if (peer.pane_id === pane.pane_id || peer.agent !== 'codex' || !peer.cwd || !samePath(peer.cwd, cwd)) continue;
      const text = await this.codexScreen(peer.pane_id);
      if (text) peerScreens.push(text);
    }
    const screen = await this.codexScreen(pane.pane_id);
    // Codex renders prompts with `›` and assistant turns with `•`; without either the screen
    // cannot prove a thread, so skip parsing rollouts for a fresh or blank pane.
    if (!/[›•]|OpenAI Codex \(v/.test(screen)) return record(null);
    // SQLite already holds each thread's first user message. A unique match to a prompt on
    // this screen identifies the thread without reading any rollout, which keeps a cwd with
    // many old conversations cheap.
    const shownPrompts = screenPromptAnchors(screen);
    const peerPrompts = peerScreens.map(peer => normalizeDisplay(peer));
    const byPrompt = shownPrompts.length ? threads.filter(thread => {
      const prompt = thread.firstUser ?? '';
      return shownPrompts.some(anchor => promptMatchesScreenAnchor(prompt, anchor))
        && !shownPrompts.some(anchor => peerPrompts.some(peer => peer.includes(anchor.text)));
    }) : [];
    let hit: { session: string; path: string } | null = byPrompt.length === 1
      ? { session: byPrompt[0]!.id, path: byPrompt[0]!.path }
      : null;
    if (!hit) {
      const candidates: { thread: CodexThreadRef; candidate: CodexScreenCandidate }[] = [];
      for (const thread of threads.slice(0, MAX_SCREEN_CANDIDATES)) {
        try {
          const transcript = this.codexDeps?.transcript
            ? await this.codexDeps.transcript(home, thread, pane)
            : await this.codexReader(home, thread, cwd, pane);
          if (transcript.source !== 'native') continue;
          const candidate = codexScreenCandidate(thread.path, transcript.messages);
          if (candidate) candidates.push({ thread, candidate });
        } catch { /* An unreadable candidate is not evidence for this pane. */ }
      }
      const path = screen && candidates.length ? matchCodexScreen(screen, candidates.map(item => item.candidate), peerScreens) : null;
      const matched = path ? candidates.find(item => item.candidate.path === path) : undefined;
      if (matched) hit = { session: matched.thread.id, path: matched.thread.path };
    }
    if (!hit) {
      const bound = this.codexScreenBindings.get(pane.pane_id);
      if (bound && bound.processes === processKey && samePath(bound.cwd, cwd)) {
        // A thread created after the binding means the pane may have run /new; do not show the old one.
        const newer = threads.some(thread => thread.path !== bound.path && (thread.createdAtMs ?? 0) > bound.at);
        if (!newer) hit = { session: bound.session, path: bound.path };
      }
    }
    if (hit) {
      this.codexScreenBindings.set(pane.pane_id, { ...hit, processes: processKey, cwd: resolve(cwd), at: Date.now() });
    }
    return record(hit);
  }

  /**
   * OMP panes Herdr has not linked to a session.
   *
   * A user who has not run `herdr integration install omp` gets an OMP pane with no
   * `agent_session`, so the workbench has to find the conversation itself. The terminal title
   * carries the OMP session title; the cwd separates projects. A binding survives refreshes while
   * the pane's cwd and title are unchanged, so an idle Agent keeps its history; a changed pane is
   * re-matched, and a failed match drops the binding instead of showing another session.
   */
  private async ompDiscoveredSessions(panes: readonly HerdrPane[], claimed: Set<string>) {
    const found = new Map<string, { agent: string; kind: 'path'; source: string; value: string }>();
    for (const pane of panes) {
      if (pane.agent !== 'omp' || pane.agent_session) { this.ompBindings.delete(pane.pane_id); continue; }
      const cwd = pane.cwd || pane.foreground_cwd;
      const title = pane.terminal_title_stripped || pane.terminal_title || pane.title || '';
      if (!cwd) { this.ompBindings.delete(pane.pane_id); continue; }
      const cached = this.ompBindings.get(pane.pane_id);
      if (cached && samePath(cached.cwd, resolve(cwd)) && normalizeOmpTitle(cached.title) === normalizeOmpTitle(title)
        && !claimed.has(cached.path.toLowerCase())) {
        claimed.add(cached.path.toLowerCase());
        found.set(pane.pane_id, { agent: 'omp', kind: 'path', source: 'omp:discovery', value: cached.path });
        continue;
      }
      const hit = await this.ompSessions.findForPane({ cwd, title, claimed }).catch(() => undefined);
      if (!hit) { this.ompBindings.delete(pane.pane_id); continue; }
      this.ompBindings.set(pane.pane_id, { path: hit.path, cwd: resolve(cwd), title });
      claimed.add(hit.path.toLowerCase());
      claimed.add(hit.id.toLowerCase());
      found.set(pane.pane_id, { agent: 'omp', kind: 'path', source: 'omp:discovery', value: hit.path });
    }
    return found;
  }

  /** Visible screen for a pending question; reuses the blocked read when it is fresh. */
  private async visiblePromptText(pane: HerdrPane, fresh = false): Promise<string> {
    const identity = JSON.stringify([pane.agent ?? null, pane.agent_session?.value ?? null]);
    if (!fresh) {
      const blocked = this.blockedReads.get(pane.pane_id);
      if (blocked && blocked.identity === identity && Date.now() - blocked.at < 2500) return blocked.text;
      const cached = this.promptReads.get(pane.pane_id);
      if (cached && cached.identity === identity && Date.now() - cached.at < 2500) return cached.text;
    }
    try {
      const read = await this.api.call<any>('agent.read', { target: pane.pane_id, source: 'visible', format: 'text', strip_ansi: true });
      const text = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
      this.promptReads.set(pane.pane_id, { identity, at: Date.now(), text });
      return text;
    } catch {
      this.promptReads.delete(pane.pane_id);
      // Recognition fallback only: a failed live read cannot prove the prompt is still
      // there, and a detection snapshot can lag the screen. It may identify a prompt,
      // never prove that an answer was applied.
      return this.fallbackPromptScreen(pane.pane_id);
    }
  }
  /**
   * Keep the start record after it leaves the transcript tail, then let later completion
   * notices finish it. Re-reading an older page must never revive a finished task, so a
   * terminal status always wins over a running one.
   */
  private recordBackground(agent: Agent, history: AgentTranscript) {
    const identity = agent.sessionId ?? '';
    let ledger = this.background.get(agent.id);
    if (!ledger || ledger.identity !== identity) {
      ledger = { identity, tasks: new Map() };
      this.background.set(agent.id, ledger);
    }
    const upsert = (key: string, next: BackgroundTaskInfo) => {
      const previous = ledger!.tasks.get(key);
      const status = previous && previous.status !== 'running' && next.status === 'running' ? previous.status : next.status;
      const output = next.output || previous?.output, summary = next.summary || previous?.summary;
      ledger!.tasks.set(key, { ...next, status, ...(output ? { output } : {}), ...(summary ? { summary } : {}) });
    };
    for (const message of history.messages) {
      for (const block of message.blocks) {
        if (block.type !== 'tool' || !block.background) continue;
        upsert(block.id || block.background.id, {
          id: block.background.id, agentId: agent.id, panelId: agent.panelId,
          ...(block.id ? { toolId: block.id } : {}), name: block.name, target: block.target, status: block.background.status,
          ...(block.background.output ? { output: block.background.output } : {}),
          ...(block.background.summary ? { summary: block.background.summary } : {}),
        });
      }
    }
    for (const note of history.background ?? []) {
      const key = note.toolId || note.taskId;
      const previous = ledger.tasks.get(key);
      if (!previous) continue;
      upsert(key, { ...previous, id: note.taskId || previous.id, status: note.status, ...(note.output ? { output: note.output } : {}), ...(note.summary ? { summary: note.summary } : {}) });
    }
    // A long-lived Agent should not grow this ledger without bound; running tasks always stay.
    if (ledger.tasks.size > 100) for (const [key, task] of ledger.tasks) {
      if (ledger.tasks.size <= 100) break;
      if (task.status !== 'running') ledger.tasks.delete(key);
    }
  }
  /**
   * Read the page before `before` from the Agent's native transcript. This is a pure read:
   * it never touches `view`, emits no change, and keeps no cursor, so two clients (or the
   * same client twice) can request one cursor without interfering.
   */
  async historyPage(agentId: string, before: number, identity?: string) {
    const entry = this.historyInputs.get(agentId);
    if (!entry) throw Object.assign(new Error('当前会话不支持加载更早的消息'), { statusCode: 404, expose: true });
    // A client that knows the identity opts into change detection; an older client that
    // never sends one keeps reading the current file, as it always did.
    if (identity !== undefined && identity !== entry.identity) throw Object.assign(new Error('会话已变化，请刷新后重试'), { statusCode: 409, expose: true });
    const page = await this.readTranscript(entry.input, { before });
    if (page.source !== 'native') throw Object.assign(new Error(page.reason || '无法读取更早的消息'), { statusCode: 422, expose: true });
    return { messages: page.messages, cursor: page.cursor ?? 0, hasMore: Boolean(page.hasMore), identity: entry.identity };
  }
  private seen(id: string) { if (!this.firstSeen.has(id)) this.firstSeen.set(id, new Date().toISOString()); return this.firstSeen.get(id)!; }
  private async branch(path: string) {
    if (!path) return '';
    const cached = this.branches.get(path);
    if (cached && cached.expires > Date.now()) return cached.value;
    try {
      const value = (await exec('git', ['-C', path, 'branch', '--show-current'], { timeout: 3000 })).stdout.trim();
      this.branches.set(path, { value, expires: Date.now() + 30_000 });
      return value;
    } catch (error) {
      // A timed-out probe says nothing about the checkout, so retry soon instead
      // of remembering "no branch" for half a minute. A genuine non-Git folder
      // keeps the longer negative cache to avoid spawning Git on every refresh.
      this.branches.set(path, { value: '', expires: Date.now() + (timedOut(error) ? 2_000 : 30_000) });
      return '';
    }
  }
  /**
   * `git worktree list` is the direct capability question: read-only, and it
   * succeeds for normal, linked and bare repositories — including from a
   * subdirectory, because Git discovers the enclosing repository. It fails for
   * a plain folder. Only asked when Herdr has not attached metadata yet.
   */
  private async worktreeCapable(path: string) {
    if (!path) return false;
    const cached = this.worktreeCapability.get(path);
    if (cached && cached.expires > Date.now()) return cached.capable;
    try {
      await exec('git', ['-C', path, 'worktree', 'list'], { timeout: 3000 });
      this.worktreeCapability.set(path, { capable: true, expires: Date.now() + 30_000 });
      return true;
    } catch (error) {
      this.worktreeCapability.set(path, { capable: false, expires: Date.now() + (timedOut(error) ? 2_000 : 30_000) });
      return false;
    }
  }
  /**
   * Herdr records a workspace's checkout; pane cwds are not a stable substitute.
   * A fallback path is pinned on first observation so closing the first tab cannot
   * move the workspace into another project; real checkout metadata may still replace it.
   */
  private workspacePath(workspace: NativeSnapshot['workspaces'][number], panes: HerdrPane[], tabs: NativeSnapshot['tabs']) {
    const checkout = absolutePath(workspace.worktree?.checkout_path);
    const cached = this.workspacePaths.get(workspace.workspace_id);
    if (checkout) {
      if (cached !== checkout) this.workspacePaths.set(workspace.workspace_id, checkout);
      return checkout;
    }
    if (cached) return cached;
    // Fall back to the first tab's root pane. Focus and secondary panes must not move the project root.
    const tab = [...tabs].sort((a, b) => a.number - b.number)[0];
    const root = tab && panes.find(pane => pane.tab_id === tab.tab_id);
    const path = (root && paneRootPath(root)) || panes.map(paneRootPath).find(Boolean) || '';
    if (path) this.workspacePaths.set(workspace.workspace_id, path);
    return path;
  }
  /** Path of the workspace behind a session, for file roots and worktree operations. */
  sessionPath(sessionId: string) { return this.workspaceMeta.get(sessionId)?.path || ''; }
  /** Native worktree facts for a session; absent for a checkout Herdr has not described. */
  sessionWorktree(sessionId: string) { return this.workspaceMeta.get(sessionId); }
  /** The pane a tab was created with; never a split sibling. */
  rootPane(tabId: string) { return this.rootPanes.get(tabId); }
  rememberRootPane(tabId: string, paneId: string | undefined) { if (paneId) this.rootPanes.set(tabId, paneId); }
  /** A panel follows the checkout its own Agent works in; a workspace-wide value would leak one panel's worktree switch into every tab. */
  private async branchFor(panes: HerdrPane[], fallback: string, activeAgentId?: string) {
    const active = activeAgentId ? panes.find(pane => pane.pane_id === activeAgentId) : undefined;
    const candidates = [active, panes.find(pane => pane.focused), panes[0]]
      .filter((pane): pane is HerdrPane => Boolean(pane)).map(paneWorkingPath);
    candidates.push(fallback);
    for (const path of new Set(candidates.filter(Boolean))) {
      const value = await this.branch(path);
      if (value) return value;
    }
    return '';
  }
  /** Drop cached terminal text so the next refresh reads the screen after an interactive answer. */
  forgetTerminal(agentId: string) { this.fallback.delete(agentId); this.blockedReads.delete(agentId); this.promptReads.delete(agentId); }
  /** The workbench handed this Agent a prompt, so its terminal now holds a conversation, not a banner. */
  markPrompted(agentId: string) { this.prompted.add(agentId); }
  /** Replace the capability list after a fresh local CLI probe. */
  setCapabilities(capabilities: AgentCapability[]) {
    this.capabilities = capabilities;
    this.view = { ...this.view, capabilities, seq: this.seq };
    this.seq++; this.view.seq = this.seq;
    this.emit('change', this.snapshot());
  }
  /** Queue or update a model/effort request. The next idle refresh applies it. */
  setPendingConfig(agentId: string, config: PendingAgentConfig | null) {
    if (config) this.configs.set(agentId, { ...config }); else this.configs.delete(agentId);
    this.touchAgent(agentId);
  }
  pendingConfig(agentId: string): PendingAgentConfig | undefined {
    const config = this.configs.get(agentId);
    return config ? { ...config } : undefined;
  }
  pendingConfigs(): { agentId: string; config: PendingAgentConfig }[] {
    return [...this.configs].map(([agentId, config]) => ({ agentId, config: { ...config } }));
  }
  /** Keep the requested values visible until the transcript reports a different model/effort. */
  setModelState(agentId: string, patch: { model?: string; reasoning?: string }) {
    const agent = this.view.agents.find(item => item.id === agentId);
    const previous = this.modelState.get(agentId);
    this.modelState.set(agentId, {
      model: patch.model ?? previous?.model,
      reasoning: patch.reasoning ?? previous?.reasoning,
      baselineModel: previous?.baselineModel ?? agent?.model ?? '',
      baselineReasoning: previous?.baselineReasoning ?? agent?.reasoning ?? '',
      at: Date.now(),
    });
    this.touchAgent(agentId);
  }
  /** Drop in-memory state when a pane disappears or is replaced. */
  clearAgentConfig(agentId: string) {
    this.configs.delete(agentId);
    this.modelState.delete(agentId);
  }
  private touchAgent(agentId: string) {
    const config = this.configs.get(agentId);
    const state = this.modelState.get(agentId);
    this.view = {
      ...this.view,
      agents: this.view.agents.map(agent => agent.id === agentId ? {
        ...agent,
        model: state?.model ?? agent.model,
        reasoning: state?.reasoning ?? agent.reasoning,
        pendingConfig: config ? { ...config } : undefined,
      } : agent),
      seq: this.seq,
    };
    this.seq++; this.view.seq = this.seq;
    this.emit('change', this.snapshot());
  }
  private schedule = () => { if (this.closed || this.refreshTimer) return; this.refreshTimer = setTimeout(() => { this.refreshTimer = undefined; void this.refresh(); }, 80); };
  /** Terminal UI (approval or question) is not part of native transcripts; read its visible screen while blocked. */
  private async blockedText(pane: HerdrPane): Promise<string> {
    const identity = JSON.stringify([pane.agent ?? null, pane.agent_session?.value ?? null]);
    const cached = this.blockedReads.get(pane.pane_id);
    if (cached && cached.identity === identity && Date.now() - cached.at < 2500) return cached.text;
    try {
      // recent_unwrapped is rejected while the Agent is not idle; the visible screen is the only source.
      const read = await this.api.call<any>('agent.read', { target: pane.pane_id, source: 'visible', format: 'text', strip_ansi: true });
      const text = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
      const tail = text.trimEnd().split('\n').slice(-80).join('\n').slice(-8000);
      this.blockedReads.set(pane.pane_id, { identity, text: tail, at: Date.now() });
      return tail;
    } catch {
      this.blockedReads.delete(pane.pane_id);
      // Recognition fallback only; see `visiblePromptText`. Answer verification always
      // reads the live screen, never this cached detection snapshot.
      const fallback = await this.fallbackPromptScreen(pane.pane_id);
      if (!fallback) return '';
      const tail = fallback.trimEnd().split('\n').slice(-80).join('\n').slice(-8000);
      this.blockedReads.set(pane.pane_id, { identity, text: tail, at: Date.now() });
      return tail;
    }
  }
  async start() { await this.refresh(); this.timer = setInterval(() => void this.refresh(), 750); this.timer.unref(); }
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.read().finally(() => { this.refreshing = undefined; }); return this.refreshing;
  }
  async refreshFresh(): Promise<void> {
    if (this.refreshing) await this.refreshing;
    await this.refresh();
  }
  /** session.snapshot omits pane labels; pane.list is the only way to see an explicit pane rename. */
  private async paneLabels() {
    try {
      const result = await this.api.call<{ panes?: { pane_id?: unknown; label?: unknown }[] }>('pane.list', {});
      const labels = new Map<string, string>();
      for (const pane of Array.isArray(result.panes) ? result.panes : []) {
        if (typeof pane.pane_id === 'string' && typeof pane.label === 'string' && pane.label.trim()) labels.set(pane.pane_id, pane.label.trim());
      }
      return labels;
    } catch { return new Map<string, string>(); }
  }
  private async read() {
    if (this.closed) return;
    try {
      const response = await this.api.call<{ snapshot: NativeSnapshot }>('session.snapshot', {});
      if (this.closed) return;
      const native = response.snapshot; if (!native || !Array.isArray(native.workspaces)) throw new Error('Herdr 返回了无法识别的会话数据');
      this.native = native;
      for (const key of this.fallback.keys()) if (!native.panes.some(p => p.pane_id === key)) this.fallback.delete(key);
      // Pane IDs are reused after close; a recycled pane is a new Agent that must start empty again.
      for (const key of this.nativeSeen) if (!native.panes.some(p => p.pane_id === key)) this.nativeSeen.delete(key);
      for (const set of [this.prompted, this.worked, this.finished]) for (const key of set) if (!native.panes.some(p => p.pane_id === key)) set.delete(key);
      for (const key of this.configs.keys()) if (!native.panes.some(p => p.pane_id === key)) this.configs.delete(key);
      for (const key of this.background.keys()) if (!native.panes.some(p => p.pane_id === key)) this.background.delete(key);
      for (const key of this.historyInputs.keys()) if (!native.panes.some(p => p.pane_id === key)) this.historyInputs.delete(key);
      // windowOffsets is not swept here: subagent ids are not pane ids, and deleting them
      // mid-refresh could let a concurrent reset ship unbounded subagent messages. The
      // windowAgents sweep at the end of this refresh owns that map.
      for (const key of this.modelState.keys()) if (!native.panes.some(p => p.pane_id === key)) this.modelState.delete(key);
      for (const key of this.footers.keys()) if (!native.panes.some(p => p.pane_id === key)) this.footers.delete(key);
      for (const key of this.lastKnown.keys()) if (!native.panes.some(p => p.pane_id === key)) this.lastKnown.delete(key);
      // An answered marker only guards its own call ID; lose it with its pane or after a while.
      for (const [key, entry] of this.answeredInputs) if (Date.now() - entry.at > 10 * 60_000 || !native.panes.some(p => p.pane_id === key.split('\u0000')[0])) this.answeredInputs.delete(key);
      for (const key of this.askings.keys()) if (!native.panes.some(p => p.pane_id === key)) this.askings.delete(key);
      for (const key of this.promptReads.keys()) if (!native.panes.some(p => p.pane_id === key)) this.promptReads.delete(key);
      // A closed workspace must not keep pinning a path or a project id; a reused id starts over.
      for (const key of this.workspacePaths.keys()) if (!native.workspaces.some(w => w.workspace_id === key)) this.workspacePaths.delete(key);
      for (const key of this.workspaceMeta.keys()) if (!native.workspaces.some(w => w.workspace_id === key)) this.workspaceMeta.delete(key);
      // Root panes belong to their tab; a tab created before this cache existed uses its first pane.
      const tabIds = new Set(native.tabs.map(tab => tab.tab_id));
      for (const key of this.rootPanes.keys()) if (!tabIds.has(key)) this.rootPanes.delete(key);
      for (const tab of native.tabs) {
        const current = this.rootPanes.get(tab.tab_id);
        if (current && native.panes.some(pane => pane.pane_id === current && pane.tab_id === tab.tab_id)) continue;
        const first = native.panes.find(pane => pane.tab_id === tab.tab_id);
        if (first) this.rootPanes.set(tab.tab_id, first.pane_id); else this.rootPanes.delete(tab.tab_id);
      }
      // terminal-browser panes are siblings of Agent panes in the same tabs. Discovery is
      // best-effort; an empty list leaves the rest of the snapshot untouched.
      const browserPanes = await this.discoverBrowserPanes(native.panes).catch(() => []);
      const paneOrder = native.panes.map(pane => pane.pane_id);
      // Everything that is neither an Agent nor a terminal-browser is a plain
      // terminal pane. It gets a real terminal view; Herdr already tells us its
      // tab, title and working directory.
      const agentPaneIds = new Set([...native.agents.map(agent => agent.pane_id), ...native.panes.filter(pane => pane.agent).map(pane => pane.pane_id)]);
      const browserPaneIds = new Set(browserPanes.map(pane => pane.id));
      const terminalPanes: TerminalPane[] = native.panes.flatMap((pane, order) => {
        if (agentPaneIds.has(pane.pane_id) || browserPaneIds.has(pane.pane_id)) return [];
        return [{
          id: pane.pane_id,
          panelId: pane.tab_id,
          title: pane.terminal_title_stripped || pane.terminal_title || '终端',
          cwd: pane.foreground_cwd || pane.cwd || '',
          order,
        }];
      });
      const labels = await this.paneLabels();
      // One Project per canonical checkout. Workspaces in the same checkout (for
      // example two sessions of one repository) share a `p:<hash>` project id.
      const workspaceProjects = new Map<string, string>();
      const workspaceCanonical = new Map<string, string>();
      await Promise.all(native.workspaces.map(async w => {
        const panes = native.panes.filter(p => p.workspace_id === w.workspace_id);
        const path = this.workspacePath(w, panes, native.tabs.filter(t => t.workspace_id === w.workspace_id));
        const canonical = await canonicalPath(path);
        const id = canonical ? projectIdForPath(canonical) : unknownProjectId(w.workspace_id);
        workspaceProjects.set(w.workspace_id, id);
        workspaceCanonical.set(w.workspace_id, canonical);
        this.workspaceMeta.set(w.workspace_id, {
          path: canonical || path,
          projectId: id,
          isLinked: Boolean(w.worktree?.is_linked_worktree),
          checkoutPath: absolutePath(w.worktree?.checkout_path),
          repoKey: w.worktree?.repo_key || '',
          repoRoot: w.worktree?.repo_root || '',
          repoName: w.worktree?.repo_name || '',
        });
      }));
      const projectGroups = new Map<string, NativeSnapshot['workspaces']>();
      for (const w of native.workspaces) {
        const id = workspaceProjects.get(w.workspace_id)!;
        const group = projectGroups.get(id);
        if (group) group.push(w); else projectGroups.set(id, [w]);
      }
      const projects: Project[] = await Promise.all([...projectGroups].map(async ([id, members]) => {
        // A member with worktree metadata describes the checkout best; otherwise the first
        // workspace keeps the name it was created with.
        const described = members.find(w => w.worktree?.repo_key && w.worktree.checkout_path);
        const primary = described ?? members[0];
        const path = this.workspaceMeta.get(primary.workspace_id)?.path || this.workspacePaths.get(primary.workspace_id) || '';
        const worktree = described?.worktree?.repo_key && described.worktree.checkout_path ? {
          repoKey: described.worktree.repo_key,
          repoName: described.worktree.repo_name || '',
          repoRoot: described.worktree.repo_root || '',
          checkoutPath: absolutePath(described.worktree.checkout_path) || described.worktree.checkout_path,
          isLinked: Boolean(described.worktree.is_linked_worktree),
        } : undefined;
        // Herdr attaches worktree metadata lazily, only after the first Worktree
        // action. Probe Git directly so an ordinary checkout still offers it;
        // metadata already proves the capability, so skip the probe in that case.
        const supportsWorktree = worktree ? true : await this.worktreeCapable(path);
        const createdAt = members.map(w => this.seen(w.workspace_id)).sort()[0] ?? new Date().toISOString();
        return { id, name: basename(workspaceCanonical.get(primary.workspace_id) || path) || primary.label?.trim() || id, path, createdAt, supportsWorktree, ...(worktree ? { worktree } : {}) };
      }));
      const sessions: Session[] = await Promise.all(native.workspaces.map(async w => {
        const projectId = workspaceProjects.get(w.workspace_id)!;
        const project = projects.find(item => item.id === projectId);
        const panes = native.panes.filter(p => p.workspace_id === w.workspace_id);
        const path = this.workspaceMeta.get(w.workspace_id)?.path || this.workspacePaths.get(w.workspace_id) || '';
        return {
          id: w.workspace_id, projectId,
          title: w.label?.trim() || project?.name || '新工作区',
          branch: await this.branch(path) || await this.branchFor(panes, path),
          createdAt: this.seen(w.workspace_id), updatedAt: this.seen(w.workspace_id),
        };
      }));
      const panels: Panel[] = dedupeTitles(await Promise.all(native.tabs.map(async tab => {
        const panes = native.panes.filter(pane => pane.tab_id === tab.tab_id);
        const sessionId = tab.workspace_id;
        const projectId = workspaceProjects.get(sessionId)!;
        const path = this.workspaceMeta.get(sessionId)?.path || this.workspacePaths.get(sessionId) || '';
        return { id: tab.tab_id, projectId, sessionId, title: panelTitle(tab, panes, labels), branch: await this.branchFor(panes, path, this.preferences.ui.panels[tab.tab_id]?.activeAgentId), createdAt: this.seen(tab.tab_id), updatedAt: this.seen(tab.tab_id) };
      })));
      const agents: Agent[] = [], messages: Message[] = [], runs: Run[] = [];
      // Top-level Agents that still own a usable native transcript this round. Anything else
      // loses its paging input, including an Agent that exited while its pane stayed open.
      const historyAgents = new Set<string>();
      // Agents (top-level or subagent) whose transport offsets were refreshed this round.
      const windowAgents = new Set<string>();
      const actualPanes = native.panes.map(pane => ({ ...pane, ...native.agents.find(a => a.pane_id === pane.pane_id) }));
      // Herdr's Codex integration can omit agent_session. Adopt a native thread only when the
      // cwd has exactly one recently active top-level rollout and no other pane already owns
      // it; an ambiguous cwd stays on the terminal rather than showing another pane's turn.
      const claimed = new Set(actualPanes.flatMap(pane => pane.agent_session?.value ? [pane.agent_session.value.toLowerCase()] : []));
      const fallbackSessions = new Map<string, { agent: string; kind: 'id' | 'path'; source: string; value: string }>();
      for (const pane of actualPanes) {
        if (pane.agent !== 'codex') continue;
        if (pane.agent_session) {
          this.codexFallback.delete(pane.pane_id);
          this.codexScreenBindings.delete(pane.pane_id);
          this.codexScreenChecks.delete(pane.pane_id);
          continue;
        }
        const cwd = pane.cwd || pane.foreground_cwd;
        if (!cwd) continue;
        const cached = this.codexFallback.get(pane.pane_id);
        const active = await this.codexSessions.active({ cwd, exclude: claimed }).catch(() => []);
        // Without exactly one live thread, cwd alone proves nothing. Ask this pane's screen;
        // if it cannot identify one, keep the terminal rather than showing another pane's turn.
        // An idle pane with no recent thread still benefits: the screen can restore its history.
        if (active.length !== 1) {
          const screen = await this.codexScreenSession(pane, actualPanes, claimed);
          if (screen) {
            claimed.add(screen.session.toLowerCase());
            fallbackSessions.set(pane.pane_id, { agent: 'codex', kind: 'id', source: 'codex:screen', value: screen.session });
            continue;
          }
          if (active.length > 1) {
            this.codexFallback.delete(pane.pane_id);
            continue;
          }
        }
        if (active.length === 1) {
          const hit = active[0];
          if (claimed.has(hit.id.toLowerCase())) continue;
          claimed.add(hit.id.toLowerCase());
          this.codexFallback.set(pane.pane_id, { session: hit.id, cwd: resolve(cwd) });
          fallbackSessions.set(pane.pane_id, { agent: 'codex', kind: 'id', source: 'codex:fallback', value: hit.id });
          continue;
        }
        // No thread is writing right now, so an idle pane keeps the link it already adopted.
        if (cached && !claimed.has(cached.session.toLowerCase()) && samePath(cached.cwd, resolve(cwd))) {
          fallbackSessions.set(pane.pane_id, { agent: 'codex', kind: 'id', source: 'codex:fallback', value: cached.session });
          claimed.add(cached.session.toLowerCase());
        }
      }
      // OMP's sessions are JSONL files under its own agent directory and Herdr has no OMP
      // integration here, so the pane's title and cwd are the only link. Adopting a session is
      // internal: nothing is written back to Herdr.
      for (const [paneId, session] of await this.ompDiscoveredSessions(actualPanes, claimed)) fallbackSessions.set(paneId, session);
      await Promise.all(actualPanes.filter(p => p.agent && p.agent !== 'unknown').map(async pane => {
        const actual = pane;
        const kind = actual.agent!;
        const agentSession = actual.agent_session ?? fallbackSessions.get(pane.pane_id);
        const agent: Agent = { id: pane.pane_id, panelId: pane.tab_id, parentAgentId: null, kind: kind as Agent['kind'], name: agentName(actual, labels, kind), status: status(actual.agent_status), model: '', reasoning: '', sessionId: agentSession?.value, source: 'herdr', inputReady: actual.interactive_ready !== false && !['blocked', 'unknown'].includes(actual.agent_status) };
        if (!agent.inputReady) agent.readOnlyReason = actual.agent_status === 'blocked' ? 'Agent 正在等待审批或回答，请在下方直接处理。' : '这个 Agent 暂时不能接收消息，请稍后重试。';
        if (agent.status === 'running') this.worked.add(agent.id);
        if (agent.status === 'done' && this.worked.has(agent.id)) this.finished.add(agent.id);
        // The structured terminal prompt this blocked screen produced, if any. A visible
        // approval outranks a native question that is still in the rollout (§7.1).
        let terminalPrompt: AgentPrompt | null = null;
        if (actual.agent_status === 'blocked') {
          const text = await this.blockedText(actual);
          const terminal = agentTerminal(kind);
          if (text.trim() && terminal?.isNoise(text)) {
            // A known non-prompt (the Codex queued-input footer) is shown while the turn is
            // still running. Treat it as work, not as a question: the composer stays available
            // for another queued message.
            agent.status = 'running';
            agent.inputReady = true;
            delete agent.readOnlyReason;
            this.worked.add(agent.id);
          } else if (text) {
            // An adapter may structure the screen (approval/trust); otherwise the raw terminal
            // frame remains the generic fallback card.
            const detected = terminal?.detectPrompt(text, { agentStatus: agent.status, inputReady: false }) ?? null;
            terminalPrompt = detected;
            // Claude's new safety check offers arrow rows, not a numbered menu, so the option
            // answer route cannot confirm a click yet. Until AnswerExecution owns that flow,
            // keep it as the raw terminal card with its keys instead of a dead trust card.
            // Pi's trust card keeps its own `pi-trust` path below.
            const structured = detected && detected.questions.length;
            // Pi's trust card is answered by the dedicated `pi-trust` route. A blocked pane
            // reaches this branch before the idle-screen branch below, so keep the wire id
            // here as well; otherwise the card would fall into the numbered-menu option path.
            const base = structured
              ? promptToPendingInput(detected, {}, kind === 'pi' && detected.kind === 'trust' ? { callId: 'pi-trust' } : {})
              : promptToPendingInput(terminalFallbackPrompt(text));
            const identity = this.identityFor(agent.id, text, base);
            agent.pendingInput = {
              ...base,
              ...(identity.promptId ? { promptId: identity.promptId, verified: true } : {}),
              ...(identity.contentKey ? { contentKey: identity.contentKey } : {}),
              ...(identity.questionIndex === undefined ? {} : { questionIndex: identity.questionIndex }),
            };
          }
        }
        const transcriptInput: TranscriptInput | undefined = agentSession && (actual.cwd || actual.foreground_cwd)
          ? { kind, session: agentSession, cwd: actual.cwd || actual.foreground_cwd!, agentId: agent.id, panelId: agent.panelId }
          : undefined;
        const history = transcriptInput ? await this.readTranscript(transcriptInput).catch(() => undefined) : undefined;
        // OMP's own log is the only evidence of a running turn without Herdr's integration: the
        // active branch stops at a user message, an unpaired tool call, a tool result or a tool
        // start until the next assistant answer lands. A queued/blocked Herdr status always wins,
        // so installing the integration later takes over without a code change.
        if (kind === 'omp' && history?.source === 'native' && typeof history.active === 'boolean' && agent.status !== 'queued') {
          if (history.active) {
            agent.status = 'running';
            this.worked.add(agent.id);
          } else if (this.worked.has(agent.id)) {
            agent.status = 'done';
            this.finished.add(agent.id);
          }
        }
        if (kind === 'claude' && history?.source === 'native') this.recordBackground(agent, history);
        let terminalOutput = '', terminalReadTried = false;
        // Pi's session file can exist with no messages while its trust menu is still waiting, so
        // the visible screen is checked before choosing the native or terminal branch.
        let piScreen: string | undefined;
        if (kind === 'pi' && agent.status !== 'queued' && (history?.source !== 'native' || !history.messages.length)) {
          try {
            const read = await this.api.call<any>('agent.read', { target: agent.id, source: 'visible', format: 'text', strip_ansi: true });
            piScreen = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
          } catch { piScreen = undefined; }
        }
        // Pi's trust menu lives only on the visible screen. The Pi adapter decides whether the
        // screen is that gate and whether its default row is answerable here; a trust screen
        // with a moved cursor still blocks input without producing a card.
        const piTerminal = kind === 'pi' ? agentAdapter('pi')?.terminal : undefined;
        const piPrompt = kind === 'pi' && piScreen !== undefined
          ? piTerminal?.detectPrompt(piScreen, { agentStatus: agent.status, inputReady: false }) ?? null
          : null;
        if (kind === 'pi' && piScreen !== undefined && piTerminal?.blocksInput?.(piScreen)) {
          agent.inputReady = false;
          agent.readOnlyReason = 'Pi 正在等待目录信任确认。';
          if (piPrompt?.kind === 'trust' && piPrompt.questions.length) {
            const identity = this.identityFor(agent.id, piScreen, { callId: 'pi-trust' });
            // The answer route and the client still key the Pi trust card by `pi-trust`.
            agent.pendingInput = promptToPendingInput(piPrompt, { promptId: identity.promptId, contentKey: identity.contentKey, questionIndex: 0 }, { callId: 'pi-trust' });
          }
        }
        if (history?.source === 'native') {
          agent.historySource = 'native';
          this.nativeSeen.add(agent.id);
          messages.push(...history.messages);
          // Paging reads the native file directly; the snapshot only ever carries this tail
          // window, and every refresh restarts the cursor at that window instead of a paged one.
          if (transcriptInput && kind === 'claude' && history.cursor !== undefined) {
            const identity = JSON.stringify([kind, agentSession ?? null, actual.cwd || actual.foreground_cwd || null]);
            this.historyInputs.set(agent.id, { identity, input: transcriptInput });
            this.windowOffsets.set(agent.id, { identity, offsets: history.messageOffsets ?? {} });
            agent.history = { cursor: history.cursor, hasMore: Boolean(history.hasMore), identity };
            historyAgents.add(agent.id);
            windowAgents.add(agent.id);
          } else {
            this.historyInputs.delete(agent.id);
            this.windowOffsets.delete(agent.id);
          }
          for (const child of history.children ?? []) {
            agents.push(child.agent); messages.push(...child.messages); runs.push(...child.runs);
            // Subagents have no paging entry; their window is a bounded view only.
            if (child.window) { this.windowOffsets.set(child.agent.id, child.window); windowAgents.add(child.agent.id); }
          }
        } else {
          // An unreadable-but-present transcript is usually transient. Keep the last successful
          // history so the client does not lose its paged depth, but only while the same session
          // is still on screen; a missing log, a changed kind/session/cwd, or an exited Agent
          // still clears it.
          const historyIdentity = JSON.stringify([kind, agentSession ?? null, actual.cwd || actual.foreground_cwd || null]);
          const previous = kind === 'claude' && history?.source === 'unavailable' && history.missing !== true
            ? this.view.agents.find(item => item.id === agent.id)?.history
            : undefined;
          if (previous?.identity === historyIdentity && this.historyInputs.get(agent.id)?.identity === historyIdentity) {
            // Keep the previous offsets too: this round's read had none to replace them.
            agent.history = previous;
            historyAgents.add(agent.id);
            windowAgents.add(agent.id);
          } else {
            this.historyInputs.delete(agent.id);
            this.windowOffsets.delete(agent.id);
          }
          // A freshly started Claude/Codex has no native log until its first turn, and Herdr may
          // publish agent_session only after that turn. Until the Agent has been prompted or has
          // completed a turn, keep the conversation empty rather than showing the startup banner;
          // a blocked Agent still shows its terminal question. Terminal reads are skipped entirely.
          // An OMP pane without a session — or whose session file vanished — has no native
          // conversation to show. Blanking the terminal would leave the pane empty, so OMP always
          // keeps its terminal until a native log actually answers.
          const firstTurn = agent.status !== 'queued' && !this.nativeSeen.has(agent.id)
            && !this.prompted.has(agent.id) && !this.finished.has(agent.id)
            && (!transcriptInput || history?.missing === true);
          const keepsTerminal = kind === 'pi' || kind === 'omp';
          if (firstTurn && !keepsTerminal) {
            this.fallback.delete(agent.id);
          } else {
            terminalReadTried = true;
            const identity = JSON.stringify([kind, agentSession ?? null, actual.name ?? null]);
            if (this.fallback.get(agent.id)?.identity !== identity) this.fallback.delete(agent.id);
            const old = this.fallback.get(agent.id);
            let output = old?.text ?? '';
            if (kind === 'pi' && firstTurn && piScreen !== undefined) {
              // The trust probe already read the visible screen; reuse it instead of a second RPC.
              output = piScreen;
              this.fallback.set(agent.id, { identity, revision: actual.revision ?? 0, text: output, at: Date.now() });
            } else if (!old || old.revision !== actual.revision || Date.now() - old.at > 2500) {
              try {
                let read: any;
                // The visible screen is the only place Pi's trust menu lives; scrollback keeps a
                // confirmed menu forever, which would otherwise keep input disabled.
                const source = kind === 'pi' && firstTurn ? 'visible' : 'recent_unwrapped';
                try { read = await this.api.call<any>('agent.read', { target: agent.id, source, ...(source === 'recent_unwrapped' ? { lines: 1000 } : {}), format: 'text', strip_ansi: true }); }
                catch (error) {
                  // History is unavailable until the Agent is idle; the visible screen is still readable.
                  if ((error as { code?: string })?.code !== 'agent_not_idle') throw error;
                  read = await this.api.call<any>('agent.read', { target: agent.id, source: 'visible', format: 'text', strip_ansi: true });
                }
                output = read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '';
                this.fallback.set(agent.id, { identity, revision: actual.revision ?? 0, text: String(output), at: Date.now() });
              } catch {
                output = ''; this.fallback.delete(agent.id); agent.inputReady = false;
                agent.readOnlyReason = '暂时无法读取终端输出，正在重试；恢复后可继续发送。';
              }
            }
            // Pi's trust prompt keeps the native status idle, so its screen is read only to disable
            // input while the Agent waits; the conversation still stays empty. Later approvals on an
            // Agent that already produced native messages keep showing the terminal.
            terminalOutput = String(output);
            if (kind === 'pi' && firstTurn) {
              this.fallback.delete(agent.id);
            } else {
              agent.historySource = 'terminal';
              if (output) messages.push({ id: `${agent.id}:terminal`, panelId: agent.panelId, agentId: agent.id, role: 'system', presentation: 'terminal', blocks: [{ type: 'text', text: String(output) }], createdAt: this.seen(agent.id) });
            }
          }
        }
        let footerModel = '', footerReasoning = '';
        if (kind === 'codex' && !history?.model && !terminalOutput && !terminalReadTried && ['idle', 'done'].includes(agent.status)) {
          // The transcript may be absent entirely (and a startup banner is deliberately not
          // shown). Read the visible footer without turning it into conversation content.
          // Cache briefly so the 750 ms refresh does not add RPCs.
          const identity = JSON.stringify([agentSession ?? null, actual.revision ?? 0, actual.name ?? null]);
          const cached = this.footers.get(agent.id);
          if (cached && cached.identity === identity && Date.now() - cached.at < 2500) {
            footerModel = cached.model ?? ''; footerReasoning = cached.reasoning ?? '';
          } else {
            try {
              const read = await this.api.call<any>('agent.read', { target: agent.id, source: 'visible', format: 'text', strip_ansi: true });
              const text = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
              const config = parseTerminalConfig('codex', text);
              this.footers.set(agent.id, { identity, at: Date.now(), ...config });
              footerModel = config.model ?? ''; footerReasoning = config.reasoning ?? '';
            } catch { this.footers.delete(agent.id); }
          }
        }
        // Only the newest message can still be waiting for an answer. An abandoned
        // AskUserQuestion keeps its unanswered block forever, so scanning older
        // messages would revive a question the Agent has already moved past.
        const latest = messages.filter(m => m.agentId === agent.id).at(-1);
        const pending = latest?.blocks.findLast((b): b is Extract<import('../shared/types.js').MessageBlock, { type: 'interaction' }> => b.type === 'interaction' && !b.answered);
        for (const block of latest?.blocks ?? []) if (block.type === 'interaction' && block.answered) this.answeredInputs.delete(`${agent.id}\u0000${block.id}`);
        if (pending) {
          const key = `${agent.id}\u0000${pending.id}`;
          // The visible screen is the authority for "is this still the same asking?". A
          // confirmed marker must be reconciled against a *fresh* frame, not the cache that
          // still holds the pre-answer menu; otherwise a successful answer flickers back.
          const markerBefore = this.answeredInputs.get(key);
          const screen = await this.visiblePromptText(actual, Boolean(markerBefore?.contentKey));
          const identity = screen ? this.identityFor(agent.id, screen, { questions: pending.questions, callId: pending.id }) : null;
          let uncertain = false;
          // A confirmed answer whose exact asking is still on screen did not take (or was
          // re-asked under the same call). Drop the marker so the user can retry. The short
          // grace absorbs one stale redraw frame right after the confirming read.
          const confirmed = this.answeredInputs.get(key);
          if (confirmed?.contentKey && identity?.contentKey && confirmed.contentKey === identity.contentKey && Date.now() - confirmed.firstAt > 1000) {
            this.answeredInputs.delete(key);
            uncertain = true;
          }
          const marker = this.answeredInputs.get(key);
          // Keep the question hidden while the terminal clearly moved on but the transcript lags.
          if (marker) marker.at = Date.now();
          const answered = marker ? [...marker.answered].filter(index => index < pending.questions.length).sort((a, b) => a - b) : [];
          // Keep the question visible while other questions in the same prompt are unanswered.
          const prompt: AgentPrompt = {
            id: pending.id,
            kind: 'question',
            title: pending.questions[0]?.question ?? '',
            questions: pending.questions,
            allowCancel: true,
            source: 'native',
            confidence: 'exact',
          };
          const delivered = marker?.all ? prompt.questions.length : answered.length;
          // One lifecycle for every native prompt: the interaction is pending only while it is
          // the latest unresolved asking and not every question was delivered.
          const [record] = promptRecords([prompt], {
            answered: new Map([[prompt.id, delivered]]),
            visible: () => true,
          });
          if (record?.status === 'pending') {
            agent.pendingInput = {
              questions: pending.questions,
              callId: pending.id,
              kind: 'question',
              prompt,
              // Absence of a prompt id already means "unverified"; do not add a field that
              // older snapshots and existing tests compare deeply.
              ...(identity?.promptId ? { promptId: identity.promptId, verified: true } : {}),
              ...(identity?.contentKey ? { contentKey: identity.contentKey } : {}),
              ...(identity?.questionIndex === undefined ? {} : { questionIndex: identity.questionIndex }),
              ...(answered.length ? { answered } : {}),
              ...(uncertain ? { uncertain: true } : {}),
            };
          }
        }
        // Codex's structured question lives in the rollout as `request_user_input_async`, not
        // as an interaction block. The newest native question is a candidate whenever the
        // rollout still carries it; it only becomes the pending card when the current screen
        // still shows that exact question (`showsPrompt`) and is an active menu
        // (`identityFor` gives a promptId). The screen, not `agent_status`, is the authority:
        // async questions may leave Codex `working` while it waits. Otherwise the blocked
        // branch's terminal fallback stays as-is: never resurrect an old question just
        // because the rollout still contains it (§7.1).
        if (kind === 'codex' && history?.source === 'native' && terminalPrompt?.kind !== 'approval') {
          const prompts = history.prompts ?? [];
          const resolved = new Set<string>();
          for (const message of history.messages) for (const block of message.blocks) {
            if (block.type === 'interaction' && block.answered) resolved.add(block.id);
          }
          // A delivered answer marks only the question it answered. The adapter-level
          // PromptRecord lifecycle decides answered/expired/pending from this evidence.
          const delivered = new Map<string, number>();
          for (const prompt of prompts) {
            const marker = this.answeredInputs.get(`${agent.id}\u0000${prompt.id}`);
            const count = marker?.all ? prompt.questions.length
              : [...(marker?.answered ?? [])].filter(index => index >= 0 && index < prompt.questions.length).length;
            delivered.set(prompt.id, count);
          }
          const candidate = [...prompts].reverse().find(prompt => prompt.kind === 'question'
            && !resolved.has(prompt.id)
            && (delivered.get(prompt.id) ?? 0) < prompt.questions.length);
          if (candidate) {
            const screen = await this.visiblePromptText(actual);
            // A prompt-shaped menu is not proof that this native question is the one on
            // screen: a model picker or another dialog can also produce a promptId. Ask the
            // adapter to match the actual question text/options before taking over the card.
            const shows = Boolean(screen && agentTerminal(kind).showsPrompt?.(screen, candidate) !== false);
            const records = promptRecords(prompts, {
              resolved,
              answered: delivered,
              visible: prompt => prompt.id === candidate.id && shows,
            });
            const native = pendingPrompt(records);
            if (native) {
              const base = promptToPendingInput(native);
              const identity = screen ? this.identityFor(agent.id, screen, base) : null;
              if (identity?.promptId) agent.pendingInput = promptToPendingInput(native, identity);
            }
          }
        }
        // Herdr exposes no model field; the native log, the TUI footer, and a confirmed
        // composer request are the only sources.
        const capability = this.capabilities.find(item => item.kind === agent.kind);
        const terminal = parseTerminalConfig(agent.kind, terminalOutput);
        const nativeModel = matchDiscoveredModel(capability?.models ?? [], history?.model || terminal.model || footerModel || '');
        const nativeReasoning = history?.reasoning ?? terminal.reasoning ?? footerReasoning ?? '';
        // A running turn may hide the footer; keep the last confirmed value instead of blanking it.
        const previousKnown = this.lastKnown.get(agent.id);
        if (nativeModel || nativeReasoning) this.lastKnown.set(agent.id, {
          model: nativeModel || previousKnown?.model,
          reasoning: nativeReasoning || previousKnown?.reasoning,
        });
        const known = this.lastKnown.get(agent.id);
        const state = this.modelState.get(agent.id);
        if (state) {
          // A transcript change is authoritative; a terminal footer may be a cached frame from
          // before the switch, so let the requested value win briefly. A routed alias can make
          // Claude report a provider model that is not one of the CLI's own options; keep the
          // discovered alias the user chose in that case.
          const stateIsDiscovered = !!state.model && (capability?.models ?? []).some(model => model.id === state.model);
          const nativeIsDiscovered = !!nativeModel && (capability?.models ?? []).some(model => model.id === nativeModel);
          if (nativeModel && nativeModel !== state.baselineModel && (history?.model !== undefined || Date.now() - state.at > 3000) && !(stateIsDiscovered && !nativeIsDiscovered)) {
            // The native log/footer caught up with this request, or changed on its own; it wins.
            this.modelState.delete(agent.id);
            agent.model = nativeModel;
            agent.reasoning = nativeReasoning;
          } else {
            agent.model = state.model ?? nativeModel;
            agent.reasoning = state.reasoning ?? nativeReasoning;
          }
        } else {
          agent.model = nativeModel || known?.model || '';
          agent.reasoning = nativeReasoning || known?.reasoning || '';
        }
        const config = this.configs.get(agent.id);
        if (config) agent.pendingConfig = { ...config };
        agents.push(agent);
        if (['running', 'queued'].includes(agent.status)) {
          const own = messages.filter(m => m.agentId === agent.id), lastUser = own.findLast(m => m.role === 'user');
          const actorKey = hash([kind, agentSession ?? null, actual.name ?? null]).slice(0, 12);
          runs.push({ id: `${agent.id}:herdr-run:${actorKey}:${actual.state_change_seq ?? (lastUser ? hash(lastUser.id).slice(0, 20) : 'current')}`, panelId: agent.panelId, agentId: agent.id, status: agent.status, startedAt: lastUser?.createdAt || this.seen(agent.id), steps: [{ id: 'herdr', label: agent.status === 'queued' ? 'Herdr 等待处理' : 'Herdr 正在工作', status: agent.status }], prompt: '', contexts: [], requestId: '', userMessageId: lastUser?.id ?? '' });
        }
      }));
      agents.sort((a, b) => a.panelId.localeCompare(b.panelId) || a.id.localeCompare(b.id));
      // An exited Agent can leave its Herdr pane behind as a plain terminal, which the
      // pane-presence sweep cannot see; drop every input no top-level Agent still owns.
      for (const key of this.historyInputs.keys()) if (!historyAgents.has(key)) this.historyInputs.delete(key);
      // Offsets also cover subagents, whose ids are not pane ids, so this set is separate.
      for (const key of this.windowOffsets.keys()) if (!windowAgents.has(key)) this.windowOffsets.delete(key);
      // A fallback belongs to the Codex pane that adopted it; an Agent that exited must not hand its session to a new pane.
      const codexPanes = new Set(actualPanes.filter(pane => pane.agent === 'codex').map(pane => pane.pane_id));
      for (const key of this.codexFallback.keys()) if (!codexPanes.has(key)) this.codexFallback.delete(key);
      for (const key of this.codexScreenBindings.keys()) if (!codexPanes.has(key)) this.codexScreenBindings.delete(key);
      for (const key of this.codexScreenChecks.keys()) if (!codexPanes.has(key)) this.codexScreenChecks.delete(key);
      for (const key of this.codexScreens.keys()) if (!codexPanes.has(key)) this.codexScreens.delete(key);
      for (const key of this.paneProcessCache.keys()) if (!codexPanes.has(key)) this.paneProcessCache.delete(key);
      // An OMP binding belongs to the pane that adopted it; a recycled pane starts unbound.
      const ompPanes = new Set(actualPanes.filter(pane => pane.agent === 'omp').map(pane => pane.pane_id));
      for (const key of this.ompBindings.keys()) if (!ompPanes.has(key)) this.ompBindings.delete(key);
      const usedNames = new Map<string, number>();
      for (const agent of agents) {
        if (agent.parentAgentId) continue;
        const base = generatedName.test(agent.name) ? kindName(agent.kind) : agent.name;
        const key = `${agent.panelId}\u0000${base}`;
        const count = (usedNames.get(key) ?? 0) + 1;
        usedNames.set(key, count);
        agent.name = count === 1 ? base : `${base} ${count}`;
      }
      messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId));
      runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
      // A status entering done/error or queued mints one event sequence; sustained polls keep it,
      // and leaving the status clears it so the next turn becomes a new event.
      const activeIds = new Set(actualPanes.map(pane => pane.pane_id));
      const changeSeqs = new Map(actualPanes.map(pane => [pane.pane_id, pane.state_change_seq]));
      for (const agent of agents) {
        if (agent.parentAgentId) continue;
        const previous = this.transitions.get(agent.id);
        const marker = changeSeqs.get(agent.id);
        const completed = agent.status === 'done' || agent.status === 'error';
        const waiting = agent.status === 'queued';
        agent.completedSeq = completed
          ? (previous?.status === agent.status && previous.completedSeq !== undefined ? previous.completedSeq : marker ?? ++this.seq)
          : undefined;
        agent.attentionSeq = waiting
          ? (previous?.status === agent.status && previous.attentionSeq !== undefined ? previous.attentionSeq : marker ?? ++this.seq)
          : undefined;
        this.transitions.set(agent.id, { status: agent.status, completedSeq: agent.completedSeq, attentionSeq: agent.attentionSeq });
      }
      for (const id of this.transitions.keys()) if (!activeIds.has(id)) this.transitions.delete(id);
      if (!this.completionBaseline) {
        this.completionBaseline = true;
        const completionSeen = { ...this.preferences.ui.completionSeen };
        for (const agent of agents) if (agent.completedSeq !== undefined) completionSeen[agent.id] = agent.completedSeq;
        await this.preferences.update({ completionSeen });
      }
      const ids = new Set(panels.map(p => p.id));
      const sessionIds = new Set(sessions.map(s => s.id));
      const panelSession = new Map(panels.map(panel => [panel.id, panel.sessionId]));
      // Repair the active selection; the session follows its panel instead of being a second truth.
      let ui = this.preferences.ui;
      if (!ui.activePanelId || !ids.has(ui.activePanelId)) {
        const active = native.focused_tab_id && ids.has(native.focused_tab_id) ? native.focused_tab_id : panels[0]?.id;
        if (active) { await this.preferences.update({ activePanelId: active }); ui = this.preferences.ui; }
      }
      if (!ui.activeSessionId || !sessionIds.has(ui.activeSessionId)) {
        const derived = ui.activePanelId ? panelSession.get(ui.activePanelId) : undefined;
        if (derived) { await this.preferences.update({ activeSessionId: derived }); ui = this.preferences.ui; }
      }
      // Old `collapsed` keys were workspace ids; rewrite them to synthetic project ids once.
      const projectOfWorkspace = new Map(native.workspaces.map(w => [w.workspace_id, workspaceProjects.get(w.workspace_id)!]));
      const collapsed: string[] = [];
      let migrated = false;
      for (const key of ui.collapsed) {
        const next = projectOfWorkspace.get(key) ?? key;
        if (next !== key) migrated = true;
        if (!collapsed.includes(next)) collapsed.push(next);
      }
      if (migrated) { await this.preferences.update({ collapsed }); ui = this.preferences.ui; }
      for (const panel of panels) {
        const latest = messages.filter(m => m.panelId === panel.id).at(-1);
        if (latest) panel.updatedAt = latest.createdAt;
      }
      for (const session of sessions) {
        const panelIds = new Set(panels.filter(panel => panel.sessionId === session.id).map(panel => panel.id));
        const latest = messages.filter(message => panelIds.has(message.panelId)).at(-1);
        if (latest) session.updatedAt = latest.createdAt;
      }
      // Fresh objects: the publish diff compares JSON, and the ledger itself is mutated in place.
      const backgroundTasks = [...this.background.values()].flatMap(ledger => [...ledger.tasks.values()]).map(task => ({ ...task }));
      this.view = { projects, sessions, panels, agents, messages, runs, backgroundTasks, pending: this.view.pending, browserPanes, terminalPanes, paneOrder, ui: this.preferences.ui, capabilities: this.capabilities, runtime: { name: 'Herdr', version: native.version, status: 'ready', detail: 'Workspace、Tab、Agent 与运行状态实时取自 Herdr。消息仅读对应的原生会话记录，不在工作台另存；无法读取时显示实时终端。' }, seq: this.seq };
    } catch (error) {
      this.view = { ...this.view, runtime: { name: 'Herdr', version: this.view.runtime.version, status: 'offline', detail: `Herdr 连接中断：${error instanceof Error ? error.message : '请确认 Herdr 正在运行'}。当前显示最后一次读取的内容。` } };
    }
    const next = hash({ ...this.view, seq: 0 });
    if (next !== this.fingerprint) { this.fingerprint = next; this.seq++; this.view.seq = this.seq; this.emit('change', this.snapshot()); }
  }
  async updateUi(patch: Parameters<Preferences['update']>[0]) { await this.preferences.update(patch); this.view.ui = this.preferences.ui; this.seq++; this.emit('change', this.snapshot()); return this.preferences.ui; }
  /** Rename the session's Herdr workspace so every client shows the same label; the checkout path is untouched. */
  async renameSession(id: string, name: string) {
    const clean = name.trim();
    await this.api.call('workspace.rename', { workspace_id: id, label: clean });
    const session = this.view.sessions.find(item => item.id === id);
    // Show the confirmed label immediately, then let the next snapshot reconcile.
    if (session) session.title = clean;
    await this.refreshFresh();
  }
  /** `/api/workspaces` keeps native workspaces; a workspace is one session, not a project. */
  workspaces(): WorkspaceInfo[] { return this.view.sessions.map(session => ({ id: session.id, name: session.title, path: this.sessionPath(session.id), agents: this.view.agents.filter(a => !a.parentAgentId && this.view.panels.some(t => t.id === a.panelId && t.sessionId === session.id)).map(a => ({ id: a.id, name: a.name, kind: a.kind, status: a.status, tabId: a.panelId })) })); }
  close() { this.closed = true; clearInterval(this.timer); clearTimeout(this.refreshTimer); this.api.off('change', this.schedule); this.api.off('disconnected', this.schedule); this.api.close(); }
}
