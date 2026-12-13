export type AgentKind = 'claude' | 'codex' | 'pi' | 'omp';
export type Status = 'idle' | 'running' | 'queued' | 'done' | 'error' | 'cancelled';
export type ToolTab = 'files' | 'subagents' | 'background';
export interface ProjectWorktree { repoKey: string; repoName: string; repoRoot: string; checkoutPath: string; isLinked: boolean }
/** One checkout and the session titles that were open on it when the project was archived. */
export interface ArchivedCheckout { path: string; sessions: string[] }
/** One Worktree that was open when its project group was archived; restore reopens it by path. */
export interface ArchivedWorktree { path: string; name: string; /** Session titles that were open on this checkout; absent on old records. */ sessions?: string[] }
/** A project group archived by closing its workspaces; disk contents are never touched, and restore recreates the recorded sessions. */
export interface ArchivedProject { id: string; name: string; path: string; archivedAt: string; /** Legacy tab count; new records also carry sessionCount. */ sessions: number; /** Number of sessions (workspaces) at archive time; absent on old records. */ sessionCount?: number; /** Per-checkout session titles; absent on old records. */ checkouts?: ArchivedCheckout[]; worktrees: ArchivedWorktree[] }
/** Restore always returns the main workspace; Worktrees that could not reopen are reported, not fatal. */
export interface RestoredArchive { project: Project; panel?: Panel; failedWorktrees: { name: string; path: string; error: string }[]; /** Sessions recreated from a stale archive; absent on a normal zero-create restore. */ sessions?: Session[]; /** Checkouts that could not be recreated, when the archive carried per-checkout data. */ failedCheckouts?: { path: string; error: string }[] }
export interface Project { id: string; name: string; path: string; createdAt: string; worktree?: ProjectWorktree; /** Git's own worktree command works on this checkout, whether or not Herdr has attached metadata yet. */ supportsWorktree?: boolean }
/** One Herdr workspace shown as a workbench session; its tabs are conversations. */
export interface Session { id: string; projectId: string; title: string; branch: string; createdAt: string; updatedAt: string }
export interface WorktreeSummary { path: string; branch: string; label: string; isLinked: boolean; isDetached: boolean; isPrunable: boolean; openWorkspaceId?: string }
export interface WorktreeListing { worktrees: WorktreeSummary[]; branches: string[]; currentBranch: string; repoName: string; repoRoot: string }
export interface Panel { id: string; projectId: string; sessionId: string; title: string; branch: string; createdAt: string; updatedAt: string }
/**
 * A terminal-browser pane inside a Herdr tab. It is a sibling of the tab's
 * Agent panes and is mirrored read-only; the workbench never sends input to it.
 */
export interface BrowserPane {
  /** Herdr pane id, for example `w1Z:p16`. */
  id: string;
  /** Herdr tab id, for example `w1Z:t6`. */
  panelId: string;
  /** Page title reported by terminal-browser; may be empty before the first paint. */
  title: string;
  url: string;
  /** Local CDP port from `terminal-browser ls --all --json`. */
  cdpPort: number;
  /** Index in Herdr's pane order, used to interleave with Agent tabs. */
  order: number;
}
/**
 * A plain terminal pane inside a Herdr tab: no Agent owns it and it is not a
 * terminal-browser pane. It is shown as a real (interactive) terminal.
 */
export interface TerminalPane {
  /** Herdr pane id, for example `w1K:p1`. */
  id: string;
  /** Herdr tab id, for example `w1K:t1`. */
  panelId: string;
  /** Herdr's pane title, usually the cwd or the foreground application. */
  title: string;
  cwd: string;
  /** Index in Herdr's pane order, used to interleave with Agent tabs. */
  order: number;
}
export interface PendingAgentConfig { model?: string; reasoning?: string; state: 'queued' | 'sending' | 'error'; error?: string }
export type CommandInteraction = 'none' | 'terminal' | 'dialog' | 'unknown';
export type CommandMatch = 'bare' | 'other' | { sub: string };
export interface CommandForm { match: CommandMatch; interaction: CommandInteraction; dialog?: string }
/** A slash command the composer may offer, or guard when it is typed by hand. */
export interface SlashCommand { name: string; description: string; source: 'builtin' | 'command' | 'skill' | 'prompt'; origin?: 'user' | 'project' | 'plugin' | 'bundled'; trigger?: '/' | '$' | '@'; forms?: CommandForm[]; visibility?: 'offered' | 'terminal' | 'agent-hidden'; argumentHint?: string; danger?: boolean }
/** One user message in the conversation rail; independent of the trimmed transport window. */
export interface HistoryAnchor { id: string; text: string; createdAt: string }
export interface Agent { id: string; panelId: string; parentAgentId: string | null; kind: AgentKind; name: string; status: Status; model: string; reasoning: string; sessionId?: string; registration?: 'selected'; source?: 'herdr'; historySource?: 'native' | 'terminal'; history?: { cursor: number; hasMore: boolean; /** Stable transcript identity; local history stays valid only while it matches. */ identity?: string; /** User-message anchors from the full native tail window, even when their messages are trimmed from transport. */ anchors?: HistoryAnchor[] }; inputReady?: boolean; readOnlyReason?: string; pendingInput?: PendingInput; pendingConfig?: PendingAgentConfig; completedSeq?: number; attentionSeq?: number }
export interface InteractionOption { label: string; description?: string; /** A direct key the Agent accepts for this option, e.g. "y", "p", "esc". */ key?: string }
export interface InteractionQuestion { header?: string; question: string; multiSelect?: boolean; /** False when the terminal question has no free-text row; absent means it supports one. */ custom?: boolean; options: InteractionOption[] }
export type PromptKind = 'question' | 'approval' | 'trust' | 'queue' | 'plan' | 'unknown';
export type PromptSource = 'native' | 'terminal' | 'synthetic';
export type PromptConfidence = 'exact' | 'parsed' | 'fallback';
export interface AgentPromptOption { label: string; description?: string; /** Direct key the Agent accepts, e.g. "y", "p", "esc". */ key?: string }
export interface AgentPromptQuestion { header?: string; question: string; options: AgentPromptOption[]; multiSelect?: boolean; /** False when this question allows only its options; absent means free text is available. */ custom?: boolean }
/** Adapter-owned, client-visible prompt shape. The terminal/transcript readers produce it. */
export interface AgentPrompt {
  /** Native call id, or a stable screen fingerprint. */
  id: string;
  kind: PromptKind;
  title: string;
  context?: { reason?: string; command?: string; text?: string };
  questions: AgentPromptQuestion[];
  allowCancel: boolean;
  source: PromptSource;
  confidence: PromptConfidence;
  promptId?: string;
  contentKey?: string;
  questionIndex?: number;
}
/** `answered` lists question indexes the panel already delivered before the transcript caught up. */
export type PendingInput = {
  text?: string; questions?: InteractionQuestion[]; callId?: string; answered?: number[];
  /** The adapter's normalized prompt; client rendering must branch on this, not the Agent kind. */
  prompt?: AgentPrompt;
  /** Identity of the visible terminal prompt; the client must echo it when answering. */
  promptId?: string;
  /** Stable across an answer attempt's epoch change; the client uses it to tell "same question, new attempt" from "a different question". */
  contentKey?: string;
  /** The terminal question currently on screen in a multi-question prompt, when it can be identified. */
  questionIndex?: number;
  /** `promptId` came from a successful visible-screen read; absent/false means degraded checking. */
  verified?: boolean;
  /** The server believes the question may have expired but keeps it visible for a retry. */
  uncertain?: boolean;
  /** How the card should present this prompt; absent keeps today's question layout. */
  kind?: 'question' | 'approval' | 'trust' | 'terminal';
  /** Approval context the card shows outside the terminal frame. */
  context?: { reason?: string; command?: string };
};
/** One attempt to answer the terminal prompt. `requestId` makes retries idempotent. */
export interface AnswerRequest {
  keys?: string[]; text?: string; option?: number;
  cancel?: boolean; toggle?: boolean; submit?: boolean; answered?: number;
  requestId?: string;
  promptId?: string;
  /** V2 asking identity; the server refuses an answer whose screen moved. */
  contentKey?: string;
  /** V2 question index, for multi-question prompts. */
  questionIndex?: number;
  /** The failed message whose terminal frame these keys act on, when no question is pending. */
  pendingId?: string;
}
export type AnswerOutcome = 'delivered' | 'applied' | 'stale' | 'not-waiting' | 'unknown' | 'failed';
export interface AnswerResponse {
  ok: true;
  outcome: AnswerOutcome;
  requestId: string;
  promptId?: string;
  questionIndex?: number;
  /** True when a settled requestId was replayed instead of sending again. */
  replayed?: boolean;
}
/** One unified-diff hunk; `lines` keep their `+`, `-` or space prefix. */
export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }
/**
 * The change an edit tool call made, attached to its file card. `located` is false when the
 * hunk came from old/new text alone, so the line numbers do not point into the real file.
 */
export interface FileChange { hunks: DiffHunk[]; added: number; removed: number; located?: boolean; created?: boolean; replacedAll?: boolean; truncated?: boolean }
/** A command or agent the CLI keeps running after its tool call already returned. */
export interface BackgroundTask { id: string; status: 'running' | 'done' | 'error' | 'cancelled'; output?: string; summary?: string }
/** Session-level background task state: it outlives the transcript window that started it. */
export interface BackgroundTaskInfo extends BackgroundTask { agentId: string; panelId: string; toolId?: string; name: string; target: string }
/** A picture an Agent read from disk; the client loads the bytes from the project asset route. */
export type MessageBlock = { type: 'text'; text: string } | { type: 'tool'; id?: string; name: string; target: string; status?: string; background?: BackgroundTask } | { type: 'thinking'; text: string; seconds?: number } | { type: 'file'; path: string; added?: number; removed?: number; applied?: boolean; change?: FileChange } | { type: 'image'; path: string; toolId?: string } | { type: 'interaction'; id: string; questions: InteractionQuestion[]; answered?: boolean } | { type: 'command'; name: string; args?: string };
/** `delivery` marks a prompt the workbench has shown before its native transcript copy lands. */
export interface Message { id: string; panelId: string; agentId: string; role: 'user' | 'assistant' | 'system'; blocks: MessageBlock[]; createdAt: string; runId?: string; contexts?: string[]; presentation?: 'terminal'; delivery?: 'sending' | 'unconfirmed' | 'error' | 'typed_not_submitted'; deliveryError?: string; deliveryDraft?: string; deliveryBlockedBy?: string; pendingId?: string }
export interface Run { id: string; panelId: string; agentId: string; status: Status; steps: { id: string; label: string; status: Status }[]; startedAt: string; endedAt?: string; error?: string; requestId: string; prompt: string; contexts: string[]; userMessageId: string }
export interface AgentCapability { kind: AgentKind; name: string; available: boolean; reason?: string; models: { id: string; name: string; description?: string }[]; reasoning: string[]; commands: SlashCommand[]; supportsSubagents: boolean }
export interface PanelUi { activeAgentId?: string; /** Selected non-Agent pane; when set, the conversation column shows its mirror or terminal. */ activePaneId?: string; toolOpen: boolean; toolTab: ToolTab; toolWidth: number; selectedFile: string; scroll?: Record<string, number> }
export interface UiState { activePanelId?: string; activeSessionId?: string; collapsed: string[]; collapsedSessions: string[]; lastPanels: Record<string, string>; panels: Record<string, PanelUi>; drafts: Record<string, { text: string; contexts: string[] }>; suggestionsDismissed: string[]; completionSeen: Record<string, number>; attentionSeen: Record<string, number>; archivedProjects: ArchivedProject[]; /**
 * Display-only project names keyed by project id (a hash of the checkout path).
 * The checkout directory, Herdr's workspace label and Git never change.
 */ projectAliases?: Record<string, string> }
export interface RuntimeInfo { name: string; version: string; status: string; detail: string }
export interface PendingMessage { id: string; agentId: string; panelId: string; text: string; contexts: string[]; state: 'queued' | 'sending' | 'sent' | 'unconfirmed' | 'error' | 'typed_not_submitted'; error?: string; draft?: string; blockedBy?: string; /** The terminal frame this failed send could not read; the person resolves it with keys. */ terminal?: string; createdAt: string }
/** A weeco member as recorded in run.json, resolved against the live Herdr snapshot. */
export type TeamMemberState = 'running' | 'submitted' | 'failed' | 'closed' | 'unknown';
/** A matching acceptance verdict for the member's current turn and report revision. */
export type TeamMemberAcceptance = 'pass' | 'fail';
export type TeamMemberIdentity = 'session' | 'pane-only' | 'mismatch' | 'none';
export interface TeamMemberView {
  key: string;
  name: string;
  role?: string;
  level?: string;
  kind?: AgentKind;
  model?: string;
  effort?: string;
  /** The workflow state weeco recorded; `running` alone does not mean the Agent is alive. */
  state: TeamMemberState;
  turn?: number;
  attempts?: number;
  /** Present only when the recorded verdict matches the current turn and revision. */
  acceptance?: TeamMemberAcceptance;
  live: boolean;
  /** Only `session` proves this live Agent is the member; pane ids are reused. */
  identity: TeamMemberIdentity;
  /** Present only when `identity === 'session'`; the client uses it to filter the snapshot. */
  agentId?: string;
  panelId?: string;
  projectId?: string;
  status?: Status;
  inputReady?: boolean;
  blocked?: boolean;
  canRead: boolean;
  canSend: boolean;
  reason?: string;
  startedAt?: string;
  lastActivityAt?: string;
  endedAt?: string;
}
export interface TeamView {
  runId: string;
  leadPaneId: string;
  leadPanelId: string;
  title?: string;
  closed: boolean;
  ambiguous?: boolean;
  /** run.json mtime, for display/caching only. */
  updatedAt: string;
  members: TeamMemberView[];
}
export interface Snapshot { projects: Project[]; sessions: Session[]; panels: Panel[]; agents: Agent[]; messages: Message[]; runs: Run[]; pending: PendingMessage[]; backgroundTasks: BackgroundTaskInfo[]; /** Read-only terminal-browser panes discovered in live Herdr tabs. */ browserPanes: BrowserPane[]; /** Plain terminal panes with no Agent and no terminal-browser. */ terminalPanes: TerminalPane[]; /** Every Herdr pane id in visual order, so tabs can interleave Agents and other panes. */ paneOrder: string[]; ui: UiState; capabilities: AgentCapability[]; runtime: RuntimeInfo; seq: number }
export type Entity = 'projects' | 'sessions' | 'panels' | 'agents' | 'messages' | 'runs' | 'backgroundTasks';
/**
 * Lightweight events keep the hot broadcast path off the multi-megabyte `reset`:
 * `panes` carries non-Entity pane metadata, `runtime` carries the Herdr runtime
 * and Agent capabilities. `reset` is reserved for reconnect, initial sync and a
 * genuine full recovery.
 */
export type StateEventType = 'upsert' | 'remove' | 'ui' | 'reset' | 'pending' | 'panes' | 'runtime';
export interface StateEvent {
  seq: number;
  type: StateEventType;
  entity?: Entity;
  record?: Project | Session | Panel | Agent | Message | Run | BackgroundTaskInfo;
  id?: string;
  ui?: UiState;
  pending?: PendingMessage[];
  snapshot?: Snapshot;
  /** `panes`: the complete pane metadata after the change, never a delta. */
  browserPanes?: BrowserPane[];
  terminalPanes?: TerminalPane[];
  paneOrder?: string[];
  /** `runtime`: the complete runtime and capability lists after the change. */
  runtime?: RuntimeInfo;
  capabilities?: AgentCapability[];
}
export interface FileEntry { name: string; path: string; type: 'directory' | 'file'; size: number }
/** How far file previews may reach outside the current project. */
export type PreviewScope = 'project' | 'roots' | 'any';
export interface FileContent { path: string; content: string; size: number; language: string; encoding: string }
export interface FilePreview { path: string; kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf' | 'audio' | 'video' | 'unsupported'; mime: string; size: number; language?: string; encoding?: string; content?: string; reason?: string; /** The content is one chunk of a large text file, not the whole file. */ paged?: boolean; /** Byte offset of the next chunk; absent once the last chunk has been read. */ nextOffset?: number }
export interface WorkspaceInfo { id: string; name: string; path: string; agents: { id: string; name: string; kind: string; status: Status; tabId?: string }[] }
export type DirectoryPlatform = 'win32' | 'darwin' | 'linux' | 'other';
export type LocationGroup = 'places' | 'volumes' | 'trusted';
export type LocationKind = 'home' | 'desktop' | 'documents' | 'downloads' | 'root' | 'drive' | 'volume' | 'trusted';
/** A quick entry in the picker; `trusted` only says whether creation is allowed inside it. */
export interface PickerLocation { name: string; path: string; group: LocationGroup; kind: LocationKind; trusted: boolean }
export interface LocationsResponse { platform: DirectoryPlatform; locations: PickerLocation[] }
export interface DirectoryListing { path: string; parent: string | null; entries: { name: string; path: string }[] }
export const DEFAULT_PANEL_WIDTH = 600;
export const DEFAULT_PANEL_UI: PanelUi = { toolOpen: false, toolTab: 'files', toolWidth: DEFAULT_PANEL_WIDTH, selectedFile: '' };
