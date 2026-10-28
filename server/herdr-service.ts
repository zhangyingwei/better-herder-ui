import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Agent, AgentCapability, Message, Panel, Project, Run, Snapshot, WorkspaceInfo } from '../shared/types.js';
import type { Preferences } from './preferences.js';
import { readAgentTranscript } from './transcripts.js';
const exec = promisify(execFile);
export interface HerdrTransport extends EventEmitter { call<T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>; close(): void; readonly connected: boolean }
export interface HerdrPane { pane_id: string; workspace_id: string; tab_id: string; cwd?: string; foreground_cwd?: string; agent?: string; display_agent?: string; agent_status: string; agent_session?: { agent: string; kind: 'id' | 'path'; source: string; value: string }; title?: string; name?: string; terminal_title?: string; terminal_title_stripped?: string; interactive_ready?: boolean; revision?: number; state_change_seq?: number }
export interface NativeSnapshot { version: string; protocol: number; focused_tab_id?: string; workspaces: { workspace_id: string; label: string; active_tab_id?: string }[]; tabs: { tab_id: string; workspace_id: string; label: string; number: number }[]; panes: HerdrPane[]; agents: HerdrPane[] }
const status = (state: string): Agent['status'] => state === 'working' ? 'running' : state === 'blocked' ? 'queued' : state === 'done' ? 'done' : 'idle';
const kindName = (kind: string) => kind === 'claude' ? 'Claude Code' : kind === 'codex' ? 'Codex' : kind === 'pi' ? 'Pi' : kind;
const genericTitle = /^(?:claude(?: code)?|codex|pi|terminal|bash|zsh|fish|sh)$/i;
const numericLabel = /^\d+$/;
// A plain shell reports its working directory as the terminal title; that is not a session name.
const pathTitle = (value: string) => !/\s/.test(value) && (value.startsWith('~') || /^[A-Za-z]:[\\/]/.test(value) || value.includes('/'));
/** Herdr's default tab label is a number (per workspace, not the global tab number);
 * the pane terminal title carries the session topic. Explicit tab or pane renames always win. */
function panelTitle(tab: NativeSnapshot['tabs'][number], panes: HerdrPane[], labels: Map<string, string>) {
  const label = tab.label?.trim();
  if (label && !numericLabel.test(label)) return label;
  const paneLabel = panes.map(pane => labels.get(pane.pane_id)?.trim()).find(Boolean);
  if (paneLabel) return paneLabel;
  const title = panes
    .map(pane => (pane.terminal_title_stripped || pane.terminal_title || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim())
    .find(value => value && !genericTitle.test(value) && !pathTitle(value));
  return title || (label ? `面板 ${label}` : `Tab ${tab.number}`);
}
/** Sessions that share a topic still need distinct entries in the sidebar and switcher. */
function dedupeTitles(panels: Panel[]) {
  const counts = new Map<string, number>();
  for (const panel of panels) { const key = `${panel.projectId}\0${panel.title}`; counts.set(key, (counts.get(key) ?? 0) + 1); }
  const seen = new Map<string, number>();
  for (const panel of panels) {
    const key = `${panel.projectId}\0${panel.title}`;
    if ((counts.get(key) ?? 0) < 2) continue;
    const index = (seen.get(key) ?? 0) + 1; seen.set(key, index);
    panel.title = `${panel.title} · ${index}`;
  }
  return panels;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class HerdrService extends EventEmitter {
  private native?: NativeSnapshot;
  private timer?: ReturnType<typeof setInterval>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshing?: Promise<void>;
  private closed = false;
  private firstSeen = new Map<string, string>();
  private branches = new Map<string, { value: string; expires: number }>();
  private fallback = new Map<string, { identity: string; revision: number; text: string; at: number }>();
  private blockedReads = new Map<string, { identity: string; text: string; at: number }>();
  private view: Snapshot;
  private fingerprint = '';
  private seq = Date.now();
  constructor(readonly api: HerdrTransport, readonly preferences: Preferences, private capabilities: AgentCapability[], private readTranscript = readAgentTranscript) {
    super();
    this.view = { projects: [], panels: [], agents: [], messages: [], runs: [], pending: [], ui: preferences.ui, capabilities, runtime: { name: 'Herdr', version: '', status: 'offline', detail: '正在连接 Herdr…' }, seq: this.seq };
    api.on('change', this.schedule); api.on('disconnected', this.schedule);
  }
  snapshot(): Snapshot { return { ...this.view, ui: this.preferences.ui, seq: this.seq }; }
  get raw() { return this.native; }
  private seen(id: string) { if (!this.firstSeen.has(id)) this.firstSeen.set(id, new Date().toISOString()); return this.firstSeen.get(id)!; }
  private async branch(path: string) {
    const cached = this.branches.get(path); if (cached && cached.expires > Date.now()) return cached.value;
    let value = ''; try { value = (await exec('git', ['-C', path, 'branch', '--show-current'], { timeout: 1500 })).stdout.trim(); } catch { /* Non-Git workspace. */ }
    this.branches.set(path, { value, expires: Date.now() + 30000 }); return value;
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
      return '';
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
      const projects: Project[] = native.workspaces.map(w => {
        const panes = native.panes.filter(p => p.workspace_id === w.workspace_id);
        const paths = [...new Set(panes.map(p => p.cwd || p.foreground_cwd).filter((v): v is string => !!v))];
        paths.sort((a, b) => Number(basename(b) === w.label) - Number(basename(a) === w.label) || a.length - b.length);
        return { id: w.workspace_id, name: w.label, path: paths[0] ?? '', createdAt: this.seen(w.workspace_id), browserUrl: 'http://127.0.0.1:3000' };
      });
      const labels = await this.paneLabels();
      const panels: Panel[] = dedupeTitles(await Promise.all(native.tabs.map(async tab => {
        const path = projects.find(p => p.id === tab.workspace_id)?.path;
        return { id: tab.tab_id, projectId: tab.workspace_id, title: panelTitle(tab, native.panes.filter(pane => pane.tab_id === tab.tab_id), labels), branch: path ? await this.branch(path) : '', createdAt: this.seen(tab.tab_id), updatedAt: this.seen(tab.tab_id) };
      })));
      const agents: Agent[] = [], messages: Message[] = [], runs: Run[] = [];
      const actualPanes = native.panes.map(pane => ({ ...pane, ...native.agents.find(a => a.pane_id === pane.pane_id) }));
      await Promise.all(actualPanes.filter(p => p.agent && p.agent !== 'unknown').map(async pane => {
        const actual = pane;
        const kind = actual.agent!;
        const agent: Agent = { id: pane.pane_id, panelId: pane.tab_id, parentAgentId: null, kind: kind as Agent['kind'], name: actual.name || kindName(kind), status: status(actual.agent_status), model: '', reasoning: '', sessionId: actual.agent_session?.value, source: 'herdr', inputReady: actual.interactive_ready !== false && !['blocked', 'unknown'].includes(actual.agent_status) };
        if (!agent.inputReady) agent.readOnlyReason = actual.agent_status === 'blocked' ? 'Agent 正在等待审批或回答，请在下方直接处理。' : '这个 Agent 暂时不能接收消息，请稍后重试。';
        if (actual.agent_status === 'blocked') {
          const text = await this.blockedText(actual);
          if (text) agent.pendingInput = { text };
        }
        let history: Awaited<ReturnType<typeof readAgentTranscript>> | undefined;
        if (actual.agent_session && (actual.cwd || actual.foreground_cwd)) history = await this.readTranscript({ kind, session: actual.agent_session, cwd: actual.cwd || actual.foreground_cwd!, agentId: agent.id, panelId: agent.panelId }).catch(() => undefined);
        if (history?.source === 'native') {
          agent.historySource = 'native'; messages.push(...history.messages);
          for (const child of history.children ?? []) { agents.push(child.agent); messages.push(...child.messages); runs.push(...child.runs); }
        } else {
          agent.historySource = 'terminal';
          const identity = JSON.stringify([kind, actual.agent_session ?? null, actual.name ?? null]);
          if (this.fallback.get(agent.id)?.identity !== identity) this.fallback.delete(agent.id);
          const old = this.fallback.get(agent.id);
          let output = old?.text ?? '';
          if (!old || old.revision !== actual.revision || Date.now() - old.at > 2500) {
            try {
              let read: any;
              try { read = await this.api.call<any>('agent.read', { target: agent.id, source: 'recent_unwrapped', lines: 1000, format: 'text', strip_ansi: true }); }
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
          if (kind === 'pi' && /Trust project folder\?/.test(String(output))) {
            agent.inputReady = false;
            agent.readOnlyReason = 'Pi 正在等待目录信任确认，请先在 Herdr 中确认。';
          }
          if (output) messages.push({ id: `${agent.id}:terminal`, panelId: agent.panelId, agentId: agent.id, role: 'system', presentation: 'terminal', blocks: [{ type: 'text', text: String(output) }], createdAt: this.seen(agent.id) });
        }
        const pending = messages.filter(m => m.agentId === agent.id).findLast(m => m.blocks.some(b => b.type === 'interaction' && !b.answered))?.blocks.findLast((b): b is Extract<import('../shared/types.js').MessageBlock, { type: 'interaction' }> => b.type === 'interaction' && !b.answered);
        if (pending) agent.pendingInput = { questions: pending.questions, callId: pending.id };
        agents.push(agent);
        if (['running', 'queued'].includes(agent.status)) {
          const own = messages.filter(m => m.agentId === agent.id), lastUser = own.findLast(m => m.role === 'user');
          const actorKey = hash([kind, actual.agent_session ?? null, actual.name ?? null]).slice(0, 12);
          runs.push({ id: `${agent.id}:herdr-run:${actorKey}:${actual.state_change_seq ?? (lastUser ? hash(lastUser.id).slice(0, 20) : 'current')}`, panelId: agent.panelId, agentId: agent.id, status: agent.status, startedAt: lastUser?.createdAt || this.seen(agent.id), steps: [{ id: 'herdr', label: agent.status === 'queued' ? 'Herdr 等待处理' : 'Herdr 正在工作', status: agent.status }], prompt: '', contexts: [], requestId: '', userMessageId: lastUser?.id ?? '' });
        }
      }));
      agents.sort((a, b) => a.panelId.localeCompare(b.panelId) || a.id.localeCompare(b.id));
      messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId));
      runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
      const ids = new Set(panels.map(p => p.id));
      const ui = this.preferences.ui;
      if (!ui.activePanelId || !ids.has(ui.activePanelId)) {
        const active = native.focused_tab_id && ids.has(native.focused_tab_id) ? native.focused_tab_id : panels[0]?.id;
        if (active) await this.preferences.update({ activePanelId: active });
      }
      for (const panel of panels) {
        const latest = messages.filter(m => m.panelId === panel.id).at(-1);
        if (latest) panel.updatedAt = latest.createdAt;
      }
      this.view = { projects, panels, agents, messages, runs, pending: this.view.pending, ui: this.preferences.ui, capabilities: this.capabilities, runtime: { name: 'Herdr', version: native.version, status: 'ready', detail: 'Workspace、Tab、Agent 与运行状态实时取自 Herdr。消息仅读对应的原生会话记录，不在工作台另存；无法读取时显示实时终端。' }, seq: this.seq };
    } catch (error) {
      this.view = { ...this.view, runtime: { name: 'Herdr', version: this.view.runtime.version, status: 'offline', detail: `Herdr 连接中断：${error instanceof Error ? error.message : '请确认 Herdr 正在运行'}。当前显示最后一次读取的内容。` } };
    }
    const next = hash({ ...this.view, seq: 0 });
    if (next !== this.fingerprint) { this.fingerprint = next; this.seq++; this.view.seq = this.seq; this.emit('change', this.snapshot()); }
  }
  async updateUi(patch: Parameters<Preferences['update']>[0]) { await this.preferences.update(patch); this.view.ui = this.preferences.ui; this.seq++; this.emit('change', this.snapshot()); return this.preferences.ui; }
  workspaces(): WorkspaceInfo[] { return this.view.projects.map(p => ({ id: p.id, name: p.name, path: p.path, agents: this.view.agents.filter(a => this.view.panels.some(t => t.id === a.panelId && t.projectId === p.id) && !a.parentAgentId).map(a => ({ id: a.id, name: a.name, kind: a.kind, status: a.status, tabId: a.panelId })) })); }
  close() { this.closed = true; clearInterval(this.timer); clearTimeout(this.refreshTimer); this.api.off('change', this.schedule); this.api.off('disconnected', this.schedule); this.api.close(); }
}
