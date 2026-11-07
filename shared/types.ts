export type AgentKind = 'claude' | 'codex' | 'pi';
export type Status = 'idle' | 'running' | 'queued' | 'done' | 'error' | 'cancelled';
export type ToolTab = 'browser' | 'files' | 'subagents' | 'background';
export interface ProjectWorktree { repoKey: string; repoName: string; repoRoot: string; checkoutPath: string; isLinked: boolean }
/** One Worktree that was open when its project group was archived; restore reopens it by path. */
export interface ArchivedWorktree { path: string; name: string }
/** A closed project group kept for later restore; disk contents are never touched. */
export interface ArchivedProject { id: string; name: string; path: string; archivedAt: string; sessions: number; worktrees: ArchivedWorktree[] }
/** Restore always returns the main workspace; Worktrees that could not reopen are reported, not fatal. */
export interface RestoredArchive { project: Project; panel?: Panel; failedWorktrees: { name: string; path: string; error: string }[] }
export interface Project { id: string; name: string; path: string; createdAt: string; browserUrl: string; worktree?: ProjectWorktree; /** Git's own worktree command works on this checkout, whether or not Herdr has attached metadata yet. */ supportsWorktree?: boolean }
export interface WorktreeSummary { path: string; branch: string; label: string; isLinked: boolean; isDetached: boolean; isPrunable: boolean; openWorkspaceId?: string }
export interface WorktreeListing { worktrees: WorktreeSummary[]; branches: string[]; currentBranch: string; repoName: string; repoRoot: string }
export interface Panel { id: string; projectId: string; title: string; branch: string; createdAt: string; updatedAt: string }
export interface PendingAgentConfig { model?: string; reasoning?: string; state: 'queued' | 'sending' | 'error'; error?: string }
export type CommandInteraction = 'none' | 'terminal' | 'dialog' | 'unknown';
export type CommandMatch = 'bare' | 'other' | { sub: string };
export interface CommandForm { match: CommandMatch; interaction: CommandInteraction; dialog?: string }
/** A slash command the composer may offer, or guard when it is typed by hand. */
export interface SlashCommand { name: string; description: string; source: 'builtin' | 'command' | 'skill' | 'prompt'; origin?: 'user' | 'project' | 'plugin' | 'bundled'; trigger?: '/' | '$' | '@'; forms?: CommandForm[]; visibility?: 'offered' | 'terminal' | 'agent-hidden'; argumentHint?: string; danger?: boolean }
export interface Agent { id: string; panelId: string; parentAgentId: string | null; kind: AgentKind; name: string; status: Status; model: string; reasoning: string; sessionId?: string; registration?: 'selected'; source?: 'herdr'; historySource?: 'native' | 'terminal'; history?: { cursor: number; hasMore: boolean }; inputReady?: boolean; readOnlyReason?: string; pendingInput?: PendingInput; pendingConfig?: PendingAgentConfig; completedSeq?: number; attentionSeq?: number }
export interface InteractionOption { label: string; description?: string }
export interface InteractionQuestion { header?: string; question: string; multiSelect?: boolean; /** False when the terminal question has no free-text row; absent means it supports one. */ custom?: boolean; options: InteractionOption[] }
/** `answered` lists question indexes the panel already delivered before the transcript caught up. */
export type PendingInput = {
  text?: string; questions?: InteractionQuestion[]; callId?: string; answered?: number[];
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
};
/** One attempt to answer the terminal prompt. `requestId` makes retries idempotent. */
export interface AnswerRequest {
  keys?: string[]; text?: string; option?: number;
  cancel?: boolean; toggle?: boolean; submit?: boolean; answered?: number;
  requestId?: string;
  promptId?: string;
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
export type MessageBlock = { type: 'text'; text: string } | { type: 'tool'; id?: string; name: string; target: string; status?: string; background?: BackgroundTask } | { type: 'thinking'; text: string; seconds?: number } | { type: 'file'; path: string; added?: number; removed?: number; applied?: boolean; change?: FileChange } | { type: 'interaction'; id: string; questions: InteractionQuestion[]; answered?: boolean } | { type: 'command'; name: string; args?: string };
/** `delivery` marks a prompt the workbench has shown before its native transcript copy lands. */
export interface Message { id: string; panelId: string; agentId: string; role: 'user' | 'assistant' | 'system'; blocks: MessageBlock[]; createdAt: string; runId?: string; contexts?: string[]; presentation?: 'terminal'; delivery?: 'sending' | 'unconfirmed' | 'error' | 'typed_not_submitted'; deliveryError?: string; deliveryDraft?: string; deliveryBlockedBy?: string; pendingId?: string }
export interface Run { id: string; panelId: string; agentId: string; status: Status; steps: { id: string; label: string; status: Status }[]; startedAt: string; endedAt?: string; error?: string; requestId: string; prompt: string; contexts: string[]; userMessageId: string }
export interface AgentCapability { kind: AgentKind; name: string; available: boolean; reason?: string; models: { id: string; name: string; description?: string }[]; reasoning: string[]; commands: SlashCommand[]; supportsSubagents: boolean }
export interface PanelUi { activeAgentId?: string; toolOpen: boolean; toolTab: ToolTab; toolWidth: number; selectedFile: string; browserUrl: string; viewport: string; zoom: number; scroll?: Record<string, number> }
export interface UiState { activePanelId?: string; collapsed: string[]; lastPanels: Record<string, string>; panels: Record<string, PanelUi>; drafts: Record<string, { text: string; contexts: string[] }>; suggestionsDismissed: string[]; completionSeen: Record<string, number>; attentionSeen: Record<string, number>; archivedProjects: ArchivedProject[] }
export interface RuntimeInfo { name: string; version: string; status: string; detail: string }
export interface PendingMessage { id: string; agentId: string; panelId: string; text: string; contexts: string[]; state: 'queued' | 'sending' | 'sent' | 'unconfirmed' | 'error' | 'typed_not_submitted'; error?: string; draft?: string; blockedBy?: string; createdAt: string }
export interface Snapshot { projects: Project[]; panels: Panel[]; agents: Agent[]; messages: Message[]; runs: Run[]; pending: PendingMessage[]; backgroundTasks: BackgroundTaskInfo[]; ui: UiState; capabilities: AgentCapability[]; runtime: RuntimeInfo; seq: number }
export type Entity = 'projects' | 'panels' | 'agents' | 'messages' | 'runs' | 'backgroundTasks';
export interface StateEvent { seq: number; type: 'upsert' | 'remove' | 'ui' | 'reset' | 'pending'; entity?: Entity; record?: Project | Panel | Agent | Message | Run | BackgroundTaskInfo; id?: string; ui?: UiState; pending?: PendingMessage[]; snapshot?: Snapshot }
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
export const DEFAULT_PANEL_UI: PanelUi = { toolOpen: false, toolTab: 'browser', toolWidth: DEFAULT_PANEL_WIDTH, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 };
