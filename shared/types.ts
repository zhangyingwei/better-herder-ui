export type AgentKind = 'claude' | 'codex' | 'pi';
export type Status = 'idle' | 'running' | 'queued' | 'done' | 'error' | 'cancelled';
export type ToolTab = 'browser' | 'files' | 'subagents';
export interface Project { id: string; name: string; path: string; createdAt: string; browserUrl: string }
export interface Panel { id: string; projectId: string; title: string; branch: string; createdAt: string; updatedAt: string }
export interface Agent { id: string; panelId: string; parentAgentId: string | null; kind: AgentKind; name: string; status: Status; model: string; reasoning: string; sessionId?: string; registration?: 'selected'; source?: 'herdr'; historySource?: 'native' | 'terminal'; inputReady?: boolean; readOnlyReason?: string; pendingInput?: { text?: string; questions?: InteractionQuestion[]; callId?: string } }
export interface InteractionOption { label: string; description?: string }
export interface InteractionQuestion { header?: string; question: string; multiSelect?: boolean; options: InteractionOption[] }
export type MessageBlock = { type: 'text'; text: string } | { type: 'tool'; id?: string; name: string; target: string; status?: string } | { type: 'thinking'; text: string; seconds?: number } | { type: 'file'; path: string; added?: number; removed?: number; applied?: boolean } | { type: 'interaction'; id: string; questions: InteractionQuestion[]; answered?: boolean };
export interface Message { id: string; panelId: string; agentId: string; role: 'user' | 'assistant' | 'system'; blocks: MessageBlock[]; createdAt: string; runId?: string; contexts?: string[]; presentation?: 'terminal' }
export interface Run { id: string; panelId: string; agentId: string; status: Status; steps: { id: string; label: string; status: Status }[]; startedAt: string; endedAt?: string; error?: string; requestId: string; prompt: string; contexts: string[]; userMessageId: string }
export interface AgentCapability { kind: AgentKind; name: string; available: boolean; reason?: string; models: { id: string; name: string }[]; reasoning: string[]; commands: { name: string; description: string }[]; supportsSubagents: boolean }
export interface PanelUi { activeAgentId?: string; toolOpen: boolean; toolTab: ToolTab; toolWidth: number; selectedFile: string; browserUrl: string; viewport: string; zoom: number; scroll?: Record<string, number> }
export interface UiState { activePanelId?: string; collapsed: string[]; lastPanels: Record<string, string>; panels: Record<string, PanelUi>; drafts: Record<string, { text: string; contexts: string[] }>; suggestionsDismissed: string[] }
export interface RuntimeInfo { name: string; version: string; status: string; detail: string }
export interface PendingMessage { id: string; agentId: string; panelId: string; text: string; contexts: string[]; state: 'queued' | 'sending' | 'sent' | 'error'; error?: string; createdAt: string }
export interface Snapshot { projects: Project[]; panels: Panel[]; agents: Agent[]; messages: Message[]; runs: Run[]; pending: PendingMessage[]; ui: UiState; capabilities: AgentCapability[]; runtime: RuntimeInfo; seq: number }
export type Entity = 'projects' | 'panels' | 'agents' | 'messages' | 'runs';
export interface StateEvent { seq: number; type: 'upsert' | 'remove' | 'ui' | 'reset' | 'pending'; entity?: Entity; record?: Project | Panel | Agent | Message | Run; id?: string; ui?: UiState; pending?: PendingMessage[]; snapshot?: Snapshot }
export interface FileEntry { name: string; path: string; type: 'directory' | 'file'; size: number }
/** How far file previews may reach outside the current project. */
export type PreviewScope = 'project' | 'roots' | 'any';
export interface FileContent { path: string; content: string; size: number; language: string; encoding: string }
export interface FilePreview { path: string; kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf' | 'audio' | 'video' | 'unsupported'; mime: string; size: number; language?: string; encoding?: string; content?: string; reason?: string }
export interface WorkspaceInfo { id: string; name: string; path: string; agents: { id: string; name: string; kind: string; status: Status; tabId?: string }[] }
export interface DirectoryListing { path: string; parent: string | null; entries: { name: string; path: string }[]; roots: { name: string; path: string }[] }
export interface BrowserPreview { image: string; url: string; title: string; viewport: { width: number; height: number }; scrollY: number; scrollHeight: number }
export const DEFAULT_PANEL_UI: PanelUi = { toolOpen: false, toolTab: 'browser', toolWidth: 420, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 };
