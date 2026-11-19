import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DEFAULT_PANEL_UI, type Agent, type AgentCapability, type Message, type Snapshot } from '../shared/types.js';
import { HerdrService, projectIdForPath, unknownProjectId, type HerdrPane, type HerdrTransport, type NativeSnapshot } from './herdr-service.js';
import { Preferences } from './preferences.js';
import type { AgentTranscript, TranscriptInput } from './transcripts.js';
import { parseCodexTranscript } from './agents/codex/parse.js';
import { createOmpSessionIndex } from './omp-sessions.js';

/**
 * A real Codex 0.169 rollout sequence: the question call is answered by an
 * `{"accepted":true}` output immediately (that is delivery, not the person's answer).
 * The row parser must still expose the question, and the service must trust the screen.
 */
function codexAskTranscript(f: { cwd: string }, session: string) {
  const rows = [
    { type: 'session_meta', timestamp: createdAt, payload: { id: session, cwd: f.cwd } },
    { type: 'response_item', timestamp: createdAt, payload: {
      type: 'function_call', name: 'request_user_input_async', call_id: 'call-ask',
      arguments: JSON.stringify({ questions: [{ title: 'Pick a path', options: ['Fast', 'Safe'] }] }),
    } },
    { type: 'response_item', timestamp: createdAt, payload: { type: 'function_call_output', call_id: 'call-ask', output: '{"accepted":true}' } },
  ];
  return parseCodexTranscript(rows.map((data, index) => ({ data, line: index + 1, offset: index })), {
    kind: 'codex', session: { kind: 'id', value: session }, cwd: f.cwd, agentId: 'pane', panelId: 'panel',
  });
}


/** A rendered Codex turn as the TUI shows it; answers may be hard-wrapped. */
function codexScreen(user: string, answer: string): string {
  return ['>_ OpenAI Codex (v0.169.0)', `› ${user}`, '', `• ${answer}`, '', '  Worked for 1s • 22:27', ''].join('\n');
}

function transcriptFor(agentId: string, panelId: string, user: string, assistant: string): Message[] {
  return [
    { id: `${agentId}:user`, panelId, agentId, role: 'user', createdAt, blocks: [{ type: 'text', text: user }] },
    { id: `${agentId}:assistant`, panelId, agentId, role: 'assistant', createdAt, blocks: [{ type: 'text', text: assistant }] },
  ];
}

const emptyCodexSessions = { active: async () => [], match: async () => undefined, children: async () => [] };

/** Same real call, but with an explicit answer payload instead of the delivery receipt. */
function codexAnsweredTranscript(f: { cwd: string }, session: string) {
  const rows = [
    { type: 'session_meta', timestamp: createdAt, payload: { id: session, cwd: f.cwd } },
    { type: 'response_item', timestamp: createdAt, payload: {
      type: 'function_call', name: 'request_user_input_async', call_id: 'call-answered',
      arguments: JSON.stringify({ questions: [{ title: 'Pick a path', options: ['Fast', 'Safe'] }] }),
    } },
    { type: 'response_item', timestamp: createdAt, payload: { type: 'function_call_output', call_id: 'call-answered', output: JSON.stringify({ answers: { 'Pick a path': 'Fast' } }) } },
  ];
  return parseCodexTranscript(rows.map((data, index) => ({ data, line: index + 1, offset: index })), {
    kind: 'codex', session: { kind: 'id', value: session }, cwd: f.cwd, agentId: 'pane', panelId: 'panel',
  });
}

const capabilities: AgentCapability[] = (['claude', 'codex', 'pi'] as const).map(kind => ({
  kind, name: kind, available: true, models: [], reasoning: [], commands: [], supportsSubagents: false,
}));
const createdAt = '2026-10-28T00:00:00.000Z';

// Required wire fields follow Herdr protocol 22's SessionSnapshot/WorkspaceInfo/TabInfo/PaneInfo.
function nativeSnapshot(panes: HerdrPane[] = []): NativeSnapshot & { layouts: [] } {
  const workspaces = [...new Set(panes.map(pane => pane.workspace_id))].map((id, number) => ({
    workspace_id: id, label: `Workspace ${id}`, number, focused: number === 0,
    active_tab_id: panes.find(pane => pane.workspace_id === id)!.tab_id,
    tab_count: new Set(panes.filter(pane => pane.workspace_id === id).map(pane => pane.tab_id)).size,
    pane_count: panes.filter(pane => pane.workspace_id === id).length, agent_status: 'idle',
  }));
  const tabs = [...new Set(panes.map(pane => pane.tab_id))].map((id, number) => ({
    tab_id: id, workspace_id: panes.find(pane => pane.tab_id === id)!.workspace_id,
    label: `Tab ${id}`, number, focused: number === 0,
    pane_count: panes.filter(pane => pane.tab_id === id).length, agent_status: 'idle',
  }));
  return { version: 'herdr-test-22', protocol: 22, focused_tab_id: tabs[0]?.tab_id,
    workspaces, tabs, panes, agents: panes.filter(pane => pane.agent && pane.agent !== 'unknown').map(pane => ({ ...pane })), layouts: [] };
}

function pane(cwd: string, id = 'native-workspace:tab-7:pane-19', kind = 'codex'): HerdrPane & { terminal_id: string; focused: boolean } {
  return { pane_id: id, terminal_id: `${id}:terminal`, workspace_id: 'native-workspace', tab_id: 'native-workspace:tab-7',
    focused: false, cwd, agent: kind, agent_status: 'idle', interactive_ready: true, revision: 1,
    agent_session: { agent: kind, kind: 'id', source: 'native-session-metadata', value: `${id}:session` } };
}

function git(cwd: string, ...args: string[]) { execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' }); }

function transcript(agentId: string, panelId: string, suffix = ''): Message[] {
  return [
    { id: `${agentId}:native-user${suffix}`, panelId, agentId, role: 'user', createdAt, blocks: [{ type: 'text', text: `NATIVE_USER_ONLY${suffix}` }] },
    { id: `${agentId}:native-assistant${suffix}`, panelId, agentId, role: 'assistant', createdAt, blocks: [{ type: 'text', text: `NATIVE_ASSISTANT_ONLY${suffix}` }] },
  ];
}

class FakeHerdr extends EventEmitter implements HerdrTransport {
  connected = true;
  native = nativeSnapshot();
  closeCount = 0;
  calls: { method: string; params: Record<string, unknown> }[] = [];
  labels = new Map<string, string>();
  terminal = new Map<string, string>();
  detection = new Map<string, string>();
  processes = new Map<string, { pid: number; argv?: string[] }[]>();
  terminalFailures = new Set<string>();
  /** Fail only the live visible read, leaving the detection fallback available. */
  visibleFailures = new Set<string>();
  snapshotGate?: () => Promise<void>;
  async call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, params: structuredClone(params) });
    if (!this.connected) throw new Error('fake Herdr disconnected');
    if (method === 'session.snapshot') {
      const snapshot = structuredClone(this.native);
      await this.snapshotGate?.();
      return { snapshot } as T;
    }
    if (method === 'agent.read') {
      if (!['visible', 'recent', 'recent_unwrapped', 'detection'].includes(String(params.source))) throw new Error(`unknown variant \`${String(params.source)}\``);
      const target = String(params.target);
      if (this.terminalFailures.has(target) || (params.source === 'visible' && this.visibleFailures.has(target))) throw new Error('fake agent.read failure');
      const text = params.source === 'detection' ? this.detection.get(target) ?? '' : this.terminal.get(target) ?? '';
      return { read: { text } } as T;
    }
    if (method === 'pane.process_info') return { process_info: { foreground_processes: this.processes.get(String(params.pane_id)) ?? [] } } as T;
    if (method === 'pane.list') return { panes: this.native.panes.map(pane => ({ ...pane, label: this.labels.get(pane.pane_id) })) } as T;
    throw new Error(`Unexpected mutating or unsupported Herdr call: ${method}`);
  }
  close() { this.closeCount++; this.connected = false; }
  get snapshotCalls() { return this.calls.filter(call => call.method === 'session.snapshot').length; }
}

async function fixture(t: TestContext, browserPaneDiscovery: ConstructorParameters<typeof HerdrService>[4] = async () => [], codexSessions: ConstructorParameters<typeof HerdrService>[5] = { active: async () => [], match: async () => undefined, children: async () => [] }, codexDeps?: ConstructorParameters<typeof HerdrService>[6]) {
  const root = await mkdtemp(join(tmpdir(), 'herdr-service-test-'));
  const cwd = join(root, 'workspace');
  await mkdir(cwd);
  const canonicalCwd = await realpath(cwd);
  const uiPath = join(root, 'preferences', 'ui.json');
  const preferences = new Preferences(uiPath);
  await preferences.load();
  const api = new FakeHerdr();
  const history = new Map<string, Message[]>();
  /** Rollout-path/id keyed messages used by screen-matched Codex candidates. */
  const sessionHistory = new Map<string, Message[]>();
  const paging = new Map<string, { cursor: number; hasMore: boolean; older: Message[] }>();
  /** Native message byte offsets returned with a successful Claude read. */
  const offsets = new Map<string, Record<string, number>>();
  const nativeConfig = new Map<string, { model?: string; reasoning?: string }>();
  /** The OMP parser's `active` verdict; absent means "not derivable". */
  const actives = new Map<string, boolean>();
  const children = new Map<string, NonNullable<AgentTranscript['children']>>();
  const backgrounds = new Map<string, AgentTranscript['background']>();
  const prompts = new Map<string, AgentTranscript['prompts']>();
  const transcriptCalls: TranscriptInput[] = [];
  /** Pauses a transcript read, so a test can observe the service mid-refresh. */
  const readGates = new Map<string, () => Promise<void>>();
  const unavailable = new Set<string>();
  /** A read that fails without saying the native log is missing (a transient failure). */
  const transient = new Set<string>();
  const missing = new Set<string>();
  // The OMP index is rooted in the fixture, so no test ever reads the real ~/.omp store.
  const ompRoot = join(root, 'omp-sessions');
  const service = new HerdrService(api, preferences, capabilities, async (input, page) => {
    transcriptCalls.push(structuredClone(input));
    await readGates.get(input.agentId)?.();
    if (missing.has(input.agentId)) return { source: 'unavailable' as const, missing: true, messages: [], children: [] };
    if (unavailable.has(input.agentId)) throw new Error('native transcript unavailable');
    const messages = structuredClone(sessionHistory.get(input.session.value) ?? history.get(input.agentId) ?? transcript(input.agentId, input.panelId));
    // A paged read returns a synthetic older window; the native window is only the default read.
    if (page?.before !== undefined) return { source: 'native' as const, messages: structuredClone(paging.get(input.agentId)?.older ?? []), children: [], cursor: 0, hasMore: false };
    if (transient.has(input.agentId)) return { source: 'unavailable' as const, messages: [], children: [] };
    const window = paging.get(input.agentId);
    const messageOffsets = offsets.get(input.agentId);
    return { source: 'native' as const, messages, children: structuredClone(children.get(input.agentId) ?? []), background: structuredClone(backgrounds.get(input.agentId)), ...(prompts.has(input.agentId) ? { prompts: structuredClone(prompts.get(input.agentId)) } : {}), ...(window ? { cursor: window.cursor, hasMore: window.hasMore } : {}), ...(messageOffsets ? { messageOffsets } : {}), ...nativeConfig.get(input.agentId), ...(actives.has(input.agentId) ? { active: actives.get(input.agentId) } : {}) };
  }, browserPaneDiscovery, codexSessions, codexDeps, createOmpSessionIndex(ompRoot, { scanTtlMs: 0 }));
  t.after(async () => { if (!api.closeCount) service.close(); await rm(root, { recursive: true, force: true }); });
  return { root, cwd, canonicalCwd, uiPath, preferences, api, service, history, sessionHistory, paging, offsets, nativeConfig, actives, children, backgrounds, prompts, transcriptCalls, readGates, unavailable, transient, missing, ompRoot };
}

function domainIds(snapshot: Snapshot) {
  return { projects: snapshot.projects.map(item => item.id).sort(), panels: snapshot.panels.map(item => item.id).sort(),
    agents: snapshot.agents.map(item => item.id).sort(), messages: snapshot.messages.map(item => item.id).sort() };
}

test('empty Herdr stays empty and a single native Agent never becomes three preset assistants', async t => {
  const f = await fixture(t);
  const empty = { projects: [], panels: [], agents: [], messages: [] };
  assert.deepEqual(domainIds(f.service.snapshot()), empty);
  await f.service.refresh();
  assert.deepEqual(domainIds(f.service.snapshot()), empty);
  assert.equal(f.service.snapshot().runtime.status, 'ready');
  assert.equal(f.service.snapshot().capabilities.length, 3);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents.length, 1);
  assert.equal(f.service.snapshot().agents[0].id, native.pane_id);
  assert.equal(f.service.snapshot().agents[0].kind, 'codex');
});

test('snapshot interleaves discovered browser panes using Herdr pane order', async t => {
  const seen: string[][] = [];
  const f = await fixture(t, async panes => {
    seen.push(panes.map(item => item.pane_id));
    return [
      { id: 'native-workspace:tab-7:pane-2', panelId: 'native-workspace:tab-7', title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: panes.findIndex(item => item.pane_id === 'native-workspace:tab-7:pane-2') },
    ];
  });
  f.api.native = nativeSnapshot([
    pane(f.cwd, 'native-workspace:tab-7:pane-1', 'claude'),
    pane(f.cwd, 'native-workspace:tab-7:pane-2'),
  ]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.paneOrder, ['native-workspace:tab-7:pane-1', 'native-workspace:tab-7:pane-2'], 'pane order follows the native Herdr snapshot');
  assert.deepEqual(snapshot.browserPanes, [{ id: 'native-workspace:tab-7:pane-2', panelId: 'native-workspace:tab-7', title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 1 }]);
  assert.deepEqual(seen.at(-1), ['native-workspace:tab-7:pane-1', 'native-workspace:tab-7:pane-2'], 'discovery filters against the live Herdr panes');
  assert.deepEqual(snapshot.agents.map(agent => agent.id).sort(), ['native-workspace:tab-7:pane-1', 'native-workspace:tab-7:pane-2'], 'Agent projection is unchanged');
});

test('a failed browser discovery leaves the rest of the snapshot alone', async t => {
  const f = await fixture(t, async () => { throw new Error('terminal-browser unavailable'); });
  f.api.native = nativeSnapshot([pane(f.cwd)]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.browserPanes, []);
  assert.deepEqual(snapshot.paneOrder, ['native-workspace:tab-7:pane-19']);
  assert.equal(snapshot.agents.length, 1);
  assert.equal(snapshot.runtime.status, 'ready');
});

test('panels use the session topic until the Herdr tab is explicitly renamed', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  native.terminal_title_stripped = '重构登录页';
  f.api.native = nativeSnapshot([native]);
  f.api.native.tabs[0].label = '1';
  await f.service.refresh();
  assert.equal(f.service.snapshot().panels[0].title, '重构登录页', 'a default numeric tab label falls back to the agent terminal title');

  f.api.native.panes[0].terminal_title_stripped = '~/Developer/better-herder-ui';
  await f.service.refresh();
  assert.equal(f.service.snapshot().panels[0].title, '面板 1', 'a shell working-directory title is not a session name');

  f.api.native.panes[0].terminal_title_stripped = '重构登录页';
  f.api.native.tabs[0].label = '登录流程';
  await f.service.refresh();
  assert.equal(f.service.snapshot().panels[0].title, '登录流程', 'an explicit Herdr tab name always wins');
});

test('a pane renamed in Herdr names the panel until the tab itself is renamed', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  native.terminal_title_stripped = '会话主题';
  f.api.native = nativeSnapshot([native]);
  f.api.native.tabs[0].label = '1';
  f.api.labels.set(native.pane_id, '我重命名的 Panel');
  await f.service.refresh();
  assert.equal(f.service.snapshot().panels[0].title, '我重命名的 Panel', 'pane.list labels are not part of session.snapshot');

  f.api.native.tabs[0].label = 'Tab 名字';
  await f.service.refresh();
  assert.equal(f.service.snapshot().panels[0].title, 'Tab 名字', 'a tab rename outranks the pane label');
});

test('OMP prompt markers never become part of the panel or Agent name', async t => {
  const f = await fixture(t);
  const omp = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'omp');
  const codex = { ...pane(f.cwd, 'native-workspace:tab-8:pane-20'), terminal_title_stripped: 'π 是圆周率' };
  omp.terminal_title_stripped = 'π > 🔘 BTNS: Trace vanished task list buttons';
  f.api.native = nativeSnapshot([omp, codex]);
  for (const tab of f.api.native.tabs) tab.label = String(tab.number + 1);
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents.find(agent => agent.id === omp.pane_id)?.name, '🔘 BTNS: Trace vanished task list buttons', 'the idle prompt marker is not an Agent name');
  assert.equal(snapshot.panels.find(panel => panel.id === omp.tab_id)?.title, '🔘 BTNS: Trace vanished task list buttons', 'the panel title is the OMP session topic, without its prompt');
  assert.equal(snapshot.agents.find(agent => agent.id === codex.pane_id)?.name, 'π 是圆周率', 'a non-OMP title that starts with π is left alone');

  omp.terminal_title_stripped = 'π ⠙ 🔘 BTNS: Trace vanished task list buttons';
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents.find(agent => agent.id === omp.pane_id)?.name, '🔘 BTNS: Trace vanished task list buttons', 'the working spinner is not part of the name either');
});

test('panels with the same session topic stay distinguishable', async t => {
  const f = await fixture(t);
  const first = pane(f.cwd);
  const second = { ...pane(f.cwd), pane_id: 'native-workspace:tab-8:pane-20', tab_id: 'native-workspace:tab-8' };
  first.terminal_title_stripped = '同一个主题'; second.terminal_title_stripped = '同一个主题';
  f.api.native = nativeSnapshot([first, second]);
  for (const tab of f.api.native.tabs) tab.label = '1';
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().panels.map(panel => panel.title).sort(), ['同一个主题 · 1', '同一个主题 · 2']);
});

test('Agent tabs name the work, not the generated kind or its serial number', async t => {
  const f = await fixture(t);
  const first = pane(f.cwd);
  const second = { ...pane(f.cwd), pane_id: 'native-workspace:tab-7:pane-20' };
  first.terminal_title_stripped = '✳ 重构登录页';
  second.terminal_title_stripped = '◑ 修复表格排序';
  f.api.native = nativeSnapshot([first, second]);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents.map(agent => agent.name).sort(), ['修复表格排序', '重构登录页'], 'the pane terminal title carries the session topic');

  f.api.native.agents[0].name = 'web-codex-b7390c2e';
  for (const item of [f.api.native.panes[0], f.api.native.agents[0]]) item.terminal_title_stripped = '~/Developer/better-herder-ui';
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents.map(agent => agent.name).sort(), ['Codex', '修复表格排序'], 'a generated web-* name and a shell path are not titles');

  f.api.labels.set(first.pane_id, '我重命名的 Agent');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents.find(agent => agent.id === first.pane_id)?.name, '我重命名的 Agent', 'a pane rename outranks the kind fallback');

  f.api.native.agents[1].name = '我命名的 Agent';
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents.find(agent => agent.id === second.pane_id)?.name, '我命名的 Agent', 'an explicit Agent name outranks the session topic');

  f.api.labels.clear(); f.api.native.agents[1].name = '';
  for (const item of [...f.api.native.panes, ...f.api.native.agents]) item.terminal_title_stripped = 'Codex';
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents.map(agent => agent.name).sort(), ['Codex', 'Codex 2'], 'kind names stay distinguishable when there is no topic');
});

test('native.agents metadata identifies a real Agent when its pane temporarily omits agent', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  delete f.api.native.panes[0].agent;
  assert.equal(f.api.native.agents[0].agent, 'codex');

  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.runtime.status, 'ready');
  assert.equal(snapshot.agents.length, 1);
  assert.equal(snapshot.agents[0].id, native.pane_id);
  assert.equal(snapshot.agents[0].panelId, native.tab_id);
  assert.equal(snapshot.agents[0].kind, 'codex');
  assert.equal(snapshot.agents[0].sessionId, native.agent_session!.value);
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
});

test('native subagent records join the snapshot as child Agents without leaking into the parent conversation', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'claude');
  f.api.native = nativeSnapshot([native]);
  const parent = transcript(native.pane_id, native.tab_id);
  f.history.set(native.pane_id, parent);
  const childId = `${native.pane_id}:subagent:child-1`;
  f.children.set(native.pane_id, [{
    agent: { id: childId, panelId: native.tab_id, parentAgentId: native.pane_id, kind: 'claude', name: '只读核对', status: 'done',
      model: '', reasoning: '', source: 'herdr', inputReady: false, readOnlyReason: '子代理仅供查看，不能直接发送消息。' },
    messages: [{ id: 'child-message', panelId: native.tab_id, agentId: childId, role: 'assistant', createdAt, blocks: [{ type: 'text', text: 'SUBAGENT_ONLY' }] }],
    runs: [],
  }]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  const child = snapshot.agents.find(agent => agent.id === childId);
  assert.equal(child?.parentAgentId, native.pane_id);
  assert.equal(child?.name, '只读核对');
  assert.deepEqual(snapshot.messages.filter(message => message.agentId === native.pane_id), parent, 'child content never joins the parent conversation');
  assert.deepEqual(snapshot.messages.filter(message => message.agentId === childId).map(message => message.id), ['child-message']);
  assert.deepEqual(snapshot.agents.filter(agent => !agent.parentAgentId).map(agent => agent.id), [native.pane_id], 'a child never becomes an Agent tab');
});

test('a synthetic run exists only while the Agent is working', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].status, 'idle');
  assert.deepEqual(f.service.snapshot().runs, [], 'an idle Agent shows no run card');

  f.api.native = nativeSnapshot([{ ...native, agent_status: 'working' }]);
  await f.service.refresh();
  const active = f.service.snapshot().runs.find(run => run.agentId === native.pane_id);
  assert.equal(active?.status, 'running');
  assert.deepEqual(active?.steps.map(step => step.label), ['Herdr 正在工作']);

  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().runs, [], 'the run card disappears once the Agent is idle again');
});

test('an unknown Agent kind still reads a blocked screen through the generic fallback', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...native, agent: 'aider', agent_status: 'blocked' } as HerdrPane]);
  f.api.terminal.set(native.pane_id, 'Pick an option:\n  1. Yes\n  2. No\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.kind, 'aider');
  assert.match(agent.pendingInput?.text ?? '', /Pick an option/);
  assert.equal(agent.pendingInput?.kind, 'terminal', 'the generic adapter never invents a structured prompt');
});

test('blocked Agents expose the terminal question until they are unblocked', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.api.terminal.set(native.pane_id, 'Do you want to proceed?\n  1. Yes\n  2. No\n');
  await f.service.refresh();
  let agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.inputReady, false);
  assert.match(agent.pendingInput?.text ?? '', /Do you want to proceed\?/);
  assert.match(agent.pendingInput?.text ?? '', /2\. No/);
  assert.equal(agent.pendingInput?.kind, 'terminal', 'an unparsed blocked screen is the terminal fallback card');
  assert.ok(f.api.calls.some(call => call.method === 'agent.read'), 'blocked state reads the terminal question');

  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  agent = f.service.snapshot().agents[0];
  assert.equal(agent.pendingInput, undefined);
  assert.equal(agent.inputReady, true);
});

test('a blocked pane falls back to Herdr detection when the visible read fails', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:codex-detection', 'codex');
  const { agent_session: _session, ...starting } = native;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'blocked', interactive_ready: false }]);
  f.api.visibleFailures.add(native.pane_id);
  f.api.detection.set(native.pane_id, 'Do you want to proceed?\n  1. Yes\n  2. No');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.match(agent.pendingInput?.text ?? '', /Do you want to proceed\?/, 'the detection snapshot keeps the blocked card readable');
  assert.ok(f.api.calls.some(call => call.method === 'agent.read' && call.params.target === native.pane_id && call.params.source === 'detection'));
  assert.ok(!f.api.calls.some(call => call.method === 'agent.read' && call.params.target === native.pane_id && call.params.source === 'detection' && call.params.lines !== 400), 'detection reads stay bounded');
});

test('a Codex queued follow-up footer is work, not a question', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.api.terminal.set(native.pane_id, [
    '• Working (20m 30s • esc to interrupt)',
    '',
    '• Queued follow-up inputs',
    '  ? 1 question',
    '    ⇧← to answer',
    '',
    '» Ask Codex to do anything',
  ].join('\n'));
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.pendingInput, undefined, 'the queue footer never becomes an answer card');
  assert.equal(agent.status, 'running', 'the turn is still running');
  assert.equal(agent.inputReady, true, 'another follow-up can still be queued');
  assert.equal(agent.readOnlyReason, undefined);
});

test('a native Codex question whose screen is visible becomes the pending card', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  assert.ok(parsed.prompts.some(prompt => prompt.id === 'call-ask'), 'the real parser keeps the question');
  assert.deepEqual(parsed.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool'), [],
    'the question call is a card, not a tool row; the accepted output is not an answer');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, 'Pick a path\n› 1. Fast\n  2. Safe\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.pendingInput?.callId, 'call-ask', 'the visible native question becomes the pending card');
  assert.deepEqual(agent.pendingInput?.questions?.[0]?.options.map(option => option.label), ['Fast', 'Safe']);
  assert.ok(agent.pendingInput?.promptId, 'the card carries the verified screen identity');
});

test('a visible native Codex question surfaces even while the Agent reports working', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  // Async questions let Codex keep working, so Herdr may report `working` while the
  // question overlay waits. The screen must decide, not the status.
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'working' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, 'Pick a path\n› 1. Fast\n  2. Safe\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'running');
  assert.equal(agent.pendingInput?.callId, 'call-ask', 'the visible question becomes the pending card');
  assert.ok(agent.pendingInput?.promptId, 'the card still carries the verified screen identity');
});

test('a same-label unrelated menu does not inherit a historical native question', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'working' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  // The rollout question is "Pick a path" with Fast/Safe; this menu is a different asking
  // that happens to use the same labels. Labels alone must never attach the question.
  f.api.terminal.set(native.pane_id, 'Select an action\n› 1. Fast\n  2. Safe\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'running');
  assert.equal(agent.pendingInput?.callId, undefined, 'the question is not attached to an unrelated menu');
});

test('an answered single native question does not revive after its screen cache expires', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, 'Select an action\n› 1. Fast\n  2. Safe\n');
  // The answer was delivered for the single question (answered={0}, not `all`).
  f.service.markInputAnswered(native.pane_id, 'call-ask', 0);
  f.service.forgetTerminal(native.pane_id);
  await f.service.refresh();
  const pending = f.service.snapshot().agents[0].pendingInput;
  assert.equal(pending?.callId, undefined, 'a fully answered native prompt is never re-projected');
  assert.equal(pending?.questions, undefined, 'no stale question options are resurrected');
});

test('quoted question text above an unrelated menu does not attach the old prompt', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'working' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, [
    'You asked: Pick a path',
    'Here is the summary of the previous answer.',
    'Select an action',
    '› 1. Proceed',
    '  2. Cancel',
  ].join('\n'));
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'running');
  assert.equal(agent.pendingInput?.callId, undefined, 'output text above a menu is not the live question');
});

test('an explicitly answered native Codex prompt is history, never pending', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAnsweredTranscript(f, '33333333-3333-4333-8333-333333333333');
  assert.ok(parsed.messages.flatMap(message => message.blocks).some(block => block.type === 'interaction' && block.answered),
    'the answered prompt is a read-only history block');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'working' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, 'Pick a path\n› 1. Fast\n  2. Safe\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.pendingInput, undefined, 'an answered prompt never resurfaces as a card');
});

test('a native Codex question without a visible screen is not resurrected', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  // The rollout still contains the question, but the screen shows ordinary output.
  f.api.terminal.set(native.pane_id, 'Here is the summary of the changes.');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.pendingInput?.kind, 'terminal', 'the raw terminal frame stays the only card');
  assert.match(agent.pendingInput?.text ?? '', /summary of the changes/);
  assert.equal(agent.pendingInput?.callId, undefined, 'no native question card is invented');
  assert.equal(agent.pendingInput?.questions, undefined);
});

test('with no readable screen a native Codex question stays hidden', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined, 'no screen evidence, no card');
});

test('a native Codex question never inherits an unrelated visible menu', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  // A prompt-shaped menu (model picker) is not the question: its labels do not match.
  f.api.terminal.set(native.pane_id, 'Pick a model\n› 1. GPT-6\n  2. Claude\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.pendingInput?.kind, 'terminal', 'the unrelated menu stays a terminal card');
  assert.match(agent.pendingInput?.text ?? '', /Pick a model/);
  assert.equal(agent.pendingInput?.callId, undefined, 'the old native question is not attached');
  assert.equal(agent.pendingInput?.questions, undefined);
});

test('a visible Codex approval screen becomes an approval card with its context', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.api.terminal.set(native.pane_id, [
    '  [ ! ] Action Required',
    '',
    '  Reason: Run the test suite to verify the adapter.',
    '',
    '  Command: npm test',
    '',
    '  › 1. Yes, proceed (y)',
    "    2. Yes, and don't ask again for this command (p)",
    '    3. No, and tell Codex what to do differently (esc)',
    '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n'));
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.pendingInput?.kind, 'approval', 'the card is an approval, not a question');
  assert.match(agent.pendingInput?.context?.reason ?? '', /Run the test suite/);
  assert.equal(agent.pendingInput?.context?.command, 'npm test');
  assert.deepEqual(agent.pendingInput?.questions?.[0]?.options.map(option => [option.label, option.key]), [
    ['Yes, proceed (y)', 'y'],
    ["Yes, and don't ask again for this command (p)", 'p'],
    ['No, and tell Codex what to do differently (esc)', 'esc'],
  ]);
});

test('a delivered native Codex answer marker hides the remaining questions', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const parsed = codexAskTranscript(f, '33333333-3333-4333-8333-333333333333');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.history.set(native.pane_id, parsed.messages);
  f.prompts.set(native.pane_id, parsed.prompts);
  f.api.terminal.set(native.pane_id, 'Pick a path\n› 1. Fast\n  2. Safe\n');
  // The workbench delivered the answer; the rollout has not caught up yet.
  f.service.markInputAnswered(native.pane_id, 'call-ask', 'all');
  await f.service.refresh();
  const pending = f.service.snapshot().agents[0].pendingInput;
  // Nothing native is re-projected; only the raw frame can remain while it is still on screen.
  assert.equal(pending?.callId, undefined, 'a delivered native card is not re-projected');
  assert.equal(pending?.questions, undefined, 'no question options are resurrected');
});

test('the Claude 2.1.325 safety check is an explicit trust card', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:claude-trust', 'claude');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.api.terminal.set(native.pane_id, [
    ' Accessing workspace:',
    '',
    ' /private/tmp/claude-qa-fixture',
    '',
    ' Quick safety check: Is this a project you created or one you trust?',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ].join('\n'));
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  // The adapter understands the arrow rows; AnswerExecution can walk from the default
  // "No, exit" to an explicit "Yes, I trust this folder" without a blind Enter.
  assert.equal(agent.pendingInput?.kind, 'trust');
  assert.equal(agent.pendingInput?.prompt?.kind, 'trust');
  assert.deepEqual(agent.pendingInput?.questions?.[0]?.options.map(option => option.label), ['No, exit', 'Yes, I trust this folder']);
  assert.ok(agent.pendingInput?.promptId, 'the trust card carries a verified screen identity');
});

test('an unanswered native question surfaces as pendingInput until its tool result arrives', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const base: Message[] = [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: false }] },
  ];
  f.history.set(native.pane_id, base);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].status, 'idle');
  assert.deepEqual(f.service.snapshot().agents[0].pendingInput, {
    questions, callId: 'ask', kind: 'question',
    prompt: { id: 'ask', kind: 'question', title: 'Pick a path', questions, allowCancel: true, source: 'native', confidence: 'exact' },
  });

  f.history.set(native.pane_id, [base[0], { ...base[1], blocks: [{ type: 'interaction', id: 'ask', questions, answered: true }] }]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);
});

test('an abandoned question does not resurface after the Agent moves on', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const interaction: Message = { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: false }] };
  const continued: Message = { id: 'b', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'text', text: '继续执行' }] };
  f.history.set(native.pane_id, [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    interaction,
  ]);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents[0].pendingInput, {
    questions, callId: 'ask', kind: 'question',
    prompt: { id: 'ask', kind: 'question', title: 'Pick a path', questions, allowCancel: true, source: 'native', confidence: 'exact' },
  });

  // The question was abandoned without a tool result; later activity must retire it.
  f.history.set(native.pane_id, [interaction, continued]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);
});

test('an answer delivered by the panel hides the question before the transcript catches up', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'claude');
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const base: Message[] = [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: false }] },
  ];
  f.history.set(native.pane_id, base);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents[0].pendingInput, {
    questions, callId: 'ask', kind: 'question',
    prompt: { id: 'ask', kind: 'question', title: 'Pick a path', questions, allowCancel: true, source: 'native', confidence: 'exact' },
  });

  // The panel delivered the answer, but Claude has not written the tool result yet. Until
  // now a refresh or an Agent switch re-showed the question, and its menu was already gone.
  f.service.markInputAnswered(native.pane_id, 'ask', 0);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined, 'a delivered answer must not be re-projected');

  f.history.set(native.pane_id, [base[0], { ...base[1], blocks: [{ type: 'interaction', id: 'ask', questions, answered: true }] }]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);
});

test('a confirmed answer whose exact question is still on screen is re-shown as uncertain', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'claude');
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  f.history.set(native.pane_id, [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: false }] },
  ]);
  const screen = 'Pick a path\n❯ 1. Fast\n  2. Safe\n';
  f.api.terminal.set(native.pane_id, screen);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  const identity = await f.service.promptIdentity(native.pane_id, screen);
  assert.ok(identity?.promptId, 'the visible menu must yield a prompt id');
  assert.equal(identity?.questionIndex, 0);
  assert.equal(f.service.snapshot().agents[0].pendingInput?.contentKey, identity?.contentKey, 'the snapshot exposes the stable question key for retry decisions');

  // A step of the same asking changes the prompt id but not the content key.
  f.service.endAsking(native.pane_id);
  const next = await f.service.promptIdentity(native.pane_id, screen);
  assert.notEqual(next?.promptId, identity?.promptId, 'a new attempt must not reuse a prompt id');
  assert.equal(next?.contentKey, identity?.contentKey, 'the same screen keeps the same content key');

  // Confirmed, but the exact question is still on screen: the answer did not take.
  f.service.markInputAnsweredFor(native.pane_id, 'ask', 0, identity!.contentKey);
  // The grace absorbs one stale redraw frame; after it the retry hint must appear.
  await new Promise(resolve => setTimeout(resolve, 1100));
  await f.service.refresh();
  const pending = f.service.snapshot().agents[0].pendingInput;
  assert.equal(pending?.uncertain, true, 'the question must come back with a retry hint');
  assert.equal(pending?.promptId, next?.promptId);

  // Confirmed and the screen moved on: keep hiding until the transcript catches up.
  f.service.markInputAnsweredFor(native.pane_id, 'ask', 0, identity!.contentKey);
  f.api.terminal.set(native.pane_id, '');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);

  // The transcript tool result retires the marker for good.
  f.history.set(native.pane_id, [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: true }] },
  ]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);
});

test('a prompt id minted before a restart cannot answer the new process', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'claude');
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  f.history.set(native.pane_id, [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask', questions, answered: false }] },
  ]);
  const screen = 'Pick a path\n❯ 1. Fast\n  2. Safe\n';
  f.api.terminal.set(native.pane_id, screen);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  const before = await f.service.promptIdentity(native.pane_id, screen);
  assert.ok(before?.promptId);

  // A fresh process has a new salt, so the id the client saw is no longer valid.
  const restarted = new HerdrService(f.api, f.preferences, capabilities, async input => ({
    source: 'native' as const, messages: structuredClone(f.history.get(input.agentId) ?? []), children: [],
  }), async () => []);
  t.after(() => restarted.close());
  await restarted.refresh();
  const after = await restarted.promptIdentity(native.pane_id, screen);
  assert.ok(after?.promptId);
  assert.notEqual(after.promptId, before.promptId, 'a pre-restart prompt id must be refused');
  assert.equal(after.contentKey, before.contentKey, 'the screen is still the same question');
});

test('a partly answered prompt keeps only its remaining questions', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pane-19', 'claude');
  const questions = [
    { question: 'First', options: [{ label: 'A' }] },
    { question: 'Second', options: [{ label: 'B' }] },
  ];
  f.history.set(native.pane_id, [
    { id: 'u', panelId: native.tab_id, agentId: native.pane_id, role: 'user', createdAt, blocks: [{ type: 'text', text: 'Choose' }] },
    { id: 'a', panelId: native.tab_id, agentId: native.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'interaction', id: 'ask-two', questions, answered: false }] },
  ]);
  f.api.native = nativeSnapshot([native]);
  f.service.markInputAnswered(native.pane_id, 'ask-two', 0);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents[0].pendingInput, {
    questions, callId: 'ask-two', kind: 'question', answered: [0],
    prompt: { id: 'ask-two', kind: 'question', title: 'First', questions, allowCancel: true, source: 'native', confidence: 'exact' },
  });

  f.service.markInputAnswered(native.pane_id, 'ask-two', 1);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined, 'the prompt disappears once every question is delivered');
});

test('snapshot maps every workspace and tab using native pane/session/message IDs and current metadata', async t => {
  const f = await fixture(t);
  const first = pane(f.cwd);
  const second = { ...pane(f.cwd, 'native-workspace:tab-8:pane-20', 'claude'), tab_id: 'native-workspace:tab-8' };
  const third = { ...pane(f.cwd, 'other-workspace:tab-1:pane-2', 'pi'), workspace_id: 'other-workspace', tab_id: 'other-workspace:tab-1' };
  const fourth = { ...pane(f.cwd, 'other-workspace:tab-1:pane-3', 'gemini'), workspace_id: third.workspace_id, tab_id: third.tab_id };
  f.api.native = nativeSnapshot([first, second, third, fourth]);
  const emptyWorkspace = { workspace_id: 'empty-workspace', label: 'Empty external workspace', number: 2,
    focused: false, active_tab_id: 'empty-workspace:tab-4', pane_count: 0, tab_count: 1, agent_status: 'idle' };
  const emptyTab = { tab_id: 'empty-workspace:tab-4', workspace_id: emptyWorkspace.workspace_id,
    label: 'Empty external tab', number: 4, focused: false, pane_count: 0, agent_status: 'idle' };
  f.api.native.workspaces.push(emptyWorkspace);
  f.api.native.tabs.push(emptyTab);
  f.api.native.focused_tab_id = third.tab_id;
  f.api.native.agents[0] = { ...first, agent_status: 'working', name: 'Name reported by Herdr', agent_session: { ...first.agent_session!, value: 'actual-native-session-id' } };
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  const sharedProject = projectIdForPath(f.canonicalCwd);
  assert.deepEqual(snapshot.projects.map(project => project.id).sort(), [sharedProject, unknownProjectId('empty-workspace')].sort(), 'workspaces on one checkout share a project; a pathless workspace stays separate');
  assert.deepEqual(snapshot.sessions.map(item => item.id).sort(), f.api.native.workspaces.map(item => item.workspace_id).sort(), 'every native workspace is one session');
  assert.deepEqual(snapshot.panels.map(panel => [panel.id, panel.sessionId]).sort(), f.api.native.tabs.map(item => [item.tab_id, item.workspace_id]).sort(), 'a panel belongs to its native tab and workspace');
  for (const panel of snapshot.panels) assert.equal(panel.projectId, panel.sessionId === 'empty-workspace' ? unknownProjectId(panel.sessionId) : sharedProject);
  assert.deepEqual(snapshot.agents.map(agent => [agent.id, agent.panelId]).sort(), f.api.native.panes.map(item => [item.pane_id, item.tab_id]).sort());
  assert.equal(snapshot.agents.length, 4);
  assert.equal(snapshot.agents.find(agent => agent.id === fourth.pane_id)?.kind, 'gemini');
  const agent = snapshot.agents.find(agent => agent.id === first.pane_id)!;
  assert.equal(agent.sessionId, 'actual-native-session-id');
  assert.equal(agent.name, 'Name reported by Herdr');
  assert.equal(agent.status, 'running');
  assert.equal(agent.source, 'herdr');
  assert.equal(agent.historySource, 'native');
  assert.equal(snapshot.ui.activePanelId, third.tab_id);
  assert.deepEqual(snapshot.messages.filter(message => message.agentId === first.pane_id), transcript(first.pane_id, first.tab_id));
  assert.equal(snapshot.runs.find(run => run.agentId === first.pane_id)?.userMessageId, `${first.pane_id}:native-user`);
  assert.equal(f.transcriptCalls.find(input => input.agentId === first.pane_id)?.cwd, f.cwd);
  assert.deepEqual(f.transcriptCalls.find(input => input.agentId === first.pane_id)?.session, f.api.native.agents[0].agent_session);
  assert.ok(f.api.calls.every(call => ['session.snapshot', 'pane.list', 'agent.read'].includes(call.method)));
  const ids = domainIds(snapshot);
  await f.service.refresh();
  assert.deepEqual(domainIds(f.service.snapshot()), ids, 'unchanged native messages retain IDs without duplicate appends');
});

test('refresh replaces externally added, moved, updated and deleted workspaces/tabs/Agents/messages', async t => {
  const f = await fixture(t);
  const first = pane(f.cwd);
  f.api.native = nativeSnapshot([first]);
  await f.service.refresh();
  const initialSeq = f.service.snapshot().seq;
  const moved = { ...first, tab_id: 'native-workspace:external-tab-9' };
  const added = { ...pane(f.cwd, 'external-workspace:external-tab:pane-81', 'claude'), workspace_id: 'external-workspace', tab_id: 'external-workspace:external-tab' };
  f.api.native = nativeSnapshot([moved, added]);
  f.history.set(first.pane_id, transcript(first.pane_id, moved.tab_id, ':new-native-turn'));
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  const sharedProject = projectIdForPath(f.canonicalCwd);
  assert.equal(snapshot.projects.length, 1, 'two workspaces in the same checkout make one project');
  assert.equal(snapshot.sessions.length, 2, 'but each workspace remains its own session');
  assert.equal(snapshot.panels.length, 2);
  assert.equal(snapshot.agents.length, 2);
  assert.equal(snapshot.agents.find(agent => agent.id === first.pane_id)?.panelId, moved.tab_id);
  assert.equal(snapshot.panels.some(panel => panel.id === first.tab_id), false);
  assert.deepEqual(snapshot.messages.filter(message => message.agentId === first.pane_id), f.history.get(first.pane_id));
  assert.equal(snapshot.messages.some(message => message.id === `${first.pane_id}:native-assistant`), false);
  assert.ok(snapshot.seq > initialSeq);
  f.api.native = nativeSnapshot([added]);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.deepEqual(domainIds(snapshot), { projects: [sharedProject], panels: [added.tab_id], agents: [added.pane_id], messages: transcript(added.pane_id, added.tab_id).map(message => message.id).sort() });
  assert.ok(snapshot.runs.every(run => run.agentId === added.pane_id));
  f.api.native = nativeSnapshot();
  await f.service.refresh();
  assert.deepEqual(domainIds(f.service.snapshot()), { projects: [], panels: [], agents: [], messages: [] });
  assert.deepEqual(f.service.snapshot().runs, []);
});

test('start polls at 750ms, API change events refresh promptly, and explicit refresh does not wait', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: Date.now() });
  await f.service.start();
  assert.equal(f.api.snapshotCalls, 1);
  f.api.native = nativeSnapshot([pane(f.cwd)]);
  const poll = once(f.service, 'change');
  t.mock.timers.tick(749);
  assert.equal(f.api.snapshotCalls, 1);
  t.mock.timers.tick(1);
  await poll;
  assert.equal(f.api.snapshotCalls, 2);
  assert.equal(f.service.snapshot().agents.length, 1);
  f.api.native = nativeSnapshot();
  const changed = once(f.service, 'change');
  f.api.emit('change'); f.api.emit('change'); f.api.emit('change');
  t.mock.timers.tick(79);
  assert.equal(f.api.snapshotCalls, 2);
  t.mock.timers.tick(1);
  await changed;
  assert.equal(f.api.snapshotCalls, 3);
  assert.deepEqual(f.service.snapshot().messages, []);
  f.api.native = nativeSnapshot([pane(f.cwd)]);
  await f.service.refresh();
  assert.equal(f.api.snapshotCalls, 4);
  assert.equal(f.service.snapshot().agents.length, 1);
});

test('refreshFresh waits for a pre-mutation read and then reads the newly created native Agent', { timeout: 3000 }, async t => {
  const f = await fixture(t);
  let releaseOld!: () => void, releaseFresh!: () => void, markFreshStarted!: () => void;
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  const freshGate = new Promise<void>(resolve => { releaseFresh = resolve; });
  const freshStarted = new Promise<void>(resolve => { markFreshStarted = resolve; });
  t.after(() => { releaseOld(); releaseFresh(); });

  f.api.snapshotGate = () => oldGate;
  const read1 = f.service.refresh();
  assert.equal(f.api.snapshotCalls, 1, 'read1 captured the empty snapshot before mutation');

  const created = pane(f.cwd, 'native-workspace:tab-7:externally-started-agent');
  f.api.native = nativeSnapshot([created]);
  f.api.snapshotGate = () => { markFreshStarted(); return freshGate; };
  let freshResolved = false;
  const fresh = f.service.refreshFresh().then(() => { freshResolved = true; });
  await Promise.resolve();
  assert.equal(freshResolved, false);
  assert.equal(f.api.snapshotCalls, 1, 'refreshFresh first waits for the in-flight read');

  releaseOld();
  await read1;
  const next = await Promise.race([freshStarted.then(() => 'fresh-read'), fresh.then(() => 'returned-old')]);
  assert.equal(next, 'fresh-read', 'refreshFresh must issue another read instead of returning the pre-mutation snapshot');
  assert.equal(f.api.snapshotCalls, 2);
  assert.equal(freshResolved, false, 'refreshFresh must also wait for the new read to finish');
  assert.deepEqual(f.service.snapshot().agents, [], 'the completed old read cannot contain the newly started Agent');

  releaseFresh();
  await fresh;
  assert.equal(freshResolved, true);
  assert.equal(f.api.snapshotCalls, 2);
  assert.equal(f.service.snapshot().runtime.status, 'ready');
  assert.deepEqual(domainIds(f.service.snapshot()), {
    projects: [projectIdForPath(f.canonicalCwd)], panels: [created.tab_id], agents: [created.pane_id],
    messages: transcript(created.pane_id, created.tab_id).map(message => message.id).sort(),
  });
});

test('Herdr disconnection is visibly offline and later native recovery returns ready', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.api.native = nativeSnapshot([pane(f.cwd)]);
  await f.service.refresh();
  const before = domainIds(f.service.snapshot());
  f.api.connected = false;
  const offline = once(f.service, 'change');
  f.api.emit('disconnected');
  t.mock.timers.tick(80);
  await offline;
  assert.equal(f.service.snapshot().runtime.status, 'offline');
  assert.match(f.service.snapshot().runtime.detail, /断|offline|disconnect/i);
  assert.deepEqual(domainIds(f.service.snapshot()), before, 'last native snapshot remains readable while offline');
  f.api.connected = true;
  f.api.native = nativeSnapshot();
  const recovered = once(f.service, 'change');
  f.api.emit('change');
  t.mock.timers.tick(80);
  await recovered;
  assert.equal(f.service.snapshot().runtime.status, 'ready');
  assert.deepEqual(domainIds(f.service.snapshot()), { projects: [], panels: [], agents: [], messages: [] });
});

test('terminal fallback is one system presentation, never invented user/assistant chat, and native recovery replaces it', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  f.unavailable.add(native.pane_id);
  const output = 'user: terminal labels are not native messages\nassistant: terminal labels remain terminal output';
  f.api.terminal.set(native.pane_id, output);
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.messages.length, 1);
  assert.equal(snapshot.messages[0].role, 'system');
  assert.equal(snapshot.messages[0].presentation, 'terminal');
  assert.equal(snapshot.messages[0].agentId, native.pane_id);
  assert.equal(snapshot.messages[0].panelId, native.tab_id);
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: output }]);
  assert.deepEqual(f.api.calls.find(call => call.method === 'agent.read')?.params,
    { target: native.pane_id, source: 'recent_unwrapped', lines: 1000, format: 'text', strip_ansi: true });
  const terminalId = snapshot.messages[0].id;
  f.api.native = nativeSnapshot([{ ...native, revision: 2 }]);
  f.api.terminal.set(native.pane_id, 'latest terminal screen');
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.messages.length, 1);
  assert.equal(snapshot.messages[0].id, terminalId);
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: 'latest terminal screen' }]);
  f.unavailable.delete(native.pane_id);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
  assert.equal(snapshot.messages.some(message => message.presentation === 'terminal'), false);
});

test('a freshly started Claude Agent without a native log stays empty instead of showing its startup terminal', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:fresh-claude', 'claude');
  f.api.native = nativeSnapshot([native]);
  f.missing.add(native.pane_id);
  f.api.terminal.set(native.pane_id, '   Claude Code   \n   Welcome back');
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.equal(f.api.calls.some(call => call.method === 'agent.read'), false, 'the startup banner is never read');

  // The first turn creates the native log; its messages take over the empty conversation.
  f.missing.delete(native.pane_id);
  f.history.set(native.pane_id, transcript(native.pane_id, native.tab_id));
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
});

test('a starting Claude Agent stays empty while Herdr has not published the session yet', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd, 'native-workspace:tab-7:starting-claude', 'claude');
  const { agent_session: _session, ...starting } = initial;
  // Herdr reports a launching Agent as not interactive yet and with no session metadata.
  const native = { ...starting, interactive_ready: false };
  f.api.native = nativeSnapshot([native]);
  f.api.terminal.set(native.pane_id, '   Claude Code   \n   cwd: workspace');
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.equal(snapshot.agents[0].sessionId, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.equal(f.api.calls.some(call => call.method === 'agent.read'), false, 'the startup banner is never read');

  // The session appears but the first turn has not written the log yet.
  f.missing.add(native.pane_id);
  f.api.native = nativeSnapshot([{ ...native, interactive_ready: true, agent_session: initial.agent_session }]);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.equal(f.api.calls.some(call => call.method === 'agent.read'), false);

  f.missing.delete(native.pane_id);
  f.history.set(native.pane_id, transcript(native.pane_id, native.tab_id));
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
});

test('a Codex Agent without agent_session keeps its startup banner hidden until a prompt is sent', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-no-session', 'codex');
  const { agent_session: _session, ...starting } = initial;
  // Herdr's Codex integration can fail to report a session; the pane has no link to a native log.
  const native = { ...starting, agent_status: 'working' };
  f.api.native = nativeSnapshot([native]);
  f.api.terminal.set(native.pane_id, 'OpenAI Codex v0.165\n> ');
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.equal(f.api.calls.some(call => call.method === 'agent.read'), false, 'the startup banner is never read');

  f.api.terminal.set(native.pane_id, 'OpenAI Codex v0.165\n> 请只回复两个字：收到\n收到\n');
  f.api.native = nativeSnapshot([{ ...native, revision: 2, agent_status: 'idle' }]);
  f.service.markPrompted(native.pane_id);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.messages.length, 1);
  assert.match(JSON.stringify(snapshot.messages[0].blocks), /收到/, 'the terminal conversation is visible once the Agent was prompted');
});

test('a Codex Agent without agent_session adopts the one unambiguous native thread', async t => {
  const session = '33333333-3333-4333-8333-333333333333';
  const matches: Array<Record<string, unknown>> = [];
  const f = await fixture(t, async () => [], {
    active: async input => { matches.push({ ...input, exclude: [...(input.exclude ?? [])] }); return [{ id: session, path: '/codex/rollout' }]; },
    match: async () => undefined,
    children: async () => [],
  });
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-fallback', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'working' }]);
  f.history.set(initial.pane_id, transcript(initial.pane_id, initial.tab_id));
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].sessionId, session, 'the pane now names the native thread');
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(initial.pane_id, initial.tab_id));
  assert.equal(f.transcriptCalls[0].session.value, session);
  assert.equal(matches.length, 1);

  // Herdr still reports nothing, but an idle pane keeps the thread it already adopted.
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'idle' }]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].historySource, 'native');
  assert.equal(f.service.snapshot().agents[0].sessionId, session);
});

test('an ambiguous Codex cwd stays on the terminal instead of borrowing another pane thread', async t => {
  const f = await fixture(t, async () => [], {
    active: async () => [
      { id: '55555555-5555-4555-8555-555555555555', path: '/codex/one' },
      { id: '66666666-6666-4666-8666-666666666666', path: '/codex/two' },
    ],
    match: async () => undefined,
    children: async () => [],
  });
  const first = pane(f.cwd, 'native-workspace:tab-7:codex-amb-1', 'codex');
  const second = pane(f.cwd, 'native-workspace:tab-7:codex-amb-2', 'codex');
  const { agent_session: _a, ...one } = first;
  const { agent_session: _b, ...two } = second;
  f.api.native = nativeSnapshot([{ ...one, agent_status: 'working' }, { ...two, agent_status: 'working' }]);
  f.api.terminal.set(first.pane_id, 'OpenAI Codex v0.169\n> 第一段\n完成\n');
  f.api.terminal.set(second.pane_id, 'OpenAI Codex v0.169\n> 第二段\n完成\n');
  f.service.markPrompted(first.pane_id);
  f.service.markPrompted(second.pane_id);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.agents.map(agent => agent.sessionId), [undefined, undefined]);
  assert.deepEqual(snapshot.agents.map(agent => agent.historySource), ['terminal', 'terminal']);
});


test('a Codex pane without agent_session claims the thread its own screen shows', async t => {
  const first = { id: '55555555-5555-4555-8555-555555555555', path: '/codex/one', createdAtMs: 1000 };
  const second = { id: '66666666-6666-4666-8666-666666666666', path: '/codex/two', createdAtMs: 2000 };
  const byPath = new Map<string, Message[]>();
  const f = await fixture(t, async () => [], {
    active: async () => [first, second],
    match: async () => undefined,
    children: async () => [],
  }, {
    processes: async () => [{ pid: 4242, argv: ['codex'] }],
    home: async () => '/codex-home',
    threads: () => [first, second],
    transcript: async (_home, thread) => ({ source: 'native', messages: structuredClone(byPath.get(thread.path) ?? []), children: [] }),
  });
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-screen-one', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'working' }]);
  // The TUI hard-wraps the short answer, so only a whitespace-insensitive match finds it.
  f.api.terminal.set(initial.pane_id, codexScreen('问我一个问题', '你现在最想解决、却一直没抽出时间处理的一件事是什\n  么？'));
  const firstMessages = transcriptFor(initial.pane_id, initial.tab_id, '问我一个问题', '你现在最想解决、却一直没抽出时间处理的一件事是什么？');
  const secondMessages = transcriptFor(initial.pane_id, initial.tab_id, '另一个问题', '另一种回答');
  byPath.set(first.path, firstMessages);
  f.sessionHistory.set(first.id, firstMessages);
  f.sessionHistory.set(second.id, secondMessages);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].sessionId, first.id, 'the screen names the first rollout, not the newest');
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, firstMessages);
  assert.ok(f.transcriptCalls.some(input => input.session.kind === 'id' && input.session.value === first.id), 'the adopted id drives the visible history');
});


test('an idle Codex pane restores a thread its screen names without reading the rollout', async t => {
  const prompt = '帮我对整个系统和文档，做一下完整的审计，重点看功能完整性和设计缺陷';
  const thread = { id: '77777777-7777-4777-8777-777777777777', path: '/codex/idle', firstUser: prompt, createdAtMs: 1000 };
  const f = await fixture(t, async () => [], {
    active: async () => [],
    match: async () => undefined,
    children: async () => [],
  }, {
    processes: async () => [{ pid: 4343, argv: ['codex'] }],
    home: async () => '/codex-home',
    threads: () => [thread],
    transcript: async () => { throw new Error('an exact prompt match must not parse the rollout'); },
  });
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-idle-screen', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'done' }]);
  f.api.terminal.set(initial.pane_id, codexScreen(prompt, '审计完成'));
  const messages = transcriptFor(initial.pane_id, initial.tab_id, prompt, '审计完成');
  f.sessionHistory.set(thread.id, messages);
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.sessionId, thread.id);
  assert.equal(agent.historySource, 'native');
  assert.deepEqual(f.service.snapshot().messages, messages);
  assert.ok(f.api.calls.some(call => call.method === 'agent.read' && call.params.source === 'recent_unwrapped'), 'the protocol source is snake_case');
});

test('a Codex pane whose screen another same-cwd pane already shows stays on the terminal', async t => {
  const first = { id: '55555555-5555-4555-8555-555555555555', path: '/codex/one', createdAtMs: 1000 };
  const second = { id: '66666666-6666-4666-8666-666666666666', path: '/codex/two', createdAtMs: 2000 };
  const byPath = new Map<string, Message[]>();
  const f = await fixture(t, async () => [], {
    active: async () => [first, second],
    match: async () => undefined,
    children: async () => [],
  }, {
    processes: async () => [{ pid: 4242, argv: ['codex'] }],
    home: async () => '/codex-home',
    threads: () => [first, second],
    transcript: async (_home, thread) => ({ source: 'native', messages: structuredClone(byPath.get(thread.path) ?? []), children: [] }),
  });
  const one = pane(f.cwd, 'native-workspace:tab-7:codex-peer-1', 'codex');
  const two = pane(f.cwd, 'native-workspace:tab-7:codex-peer-2', 'codex');
  const { agent_session: _a, ...firstPane } = one;
  const { agent_session: _b, ...secondPane } = two;
  f.api.native = nativeSnapshot([{ ...firstPane, agent_status: 'working' }, { ...secondPane, agent_status: 'working' }]);
  const screen = codexScreen('问我一个问题', '你现在最想解决、却一直没抽出时间处理的一件事是什么？');
  f.api.terminal.set(one.pane_id, screen);
  f.api.terminal.set(two.pane_id, screen);
  const messages = transcriptFor(one.pane_id, one.tab_id, '问我一个问题', '你现在最想解决、却一直没抽出时间处理的一件事是什么？');
  byPath.set(first.path, messages);
  f.sessionHistory.set(first.id, messages);
  const other = transcriptFor(one.pane_id, one.tab_id, '另一个问题', '另一种回答');
  byPath.set(second.path, other);
  f.sessionHistory.set(second.id, other);
  f.service.markPrompted(one.pane_id);
  f.service.markPrompted(two.pane_id);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.agents.map(agent => agent.sessionId), [undefined, undefined], 'a shared screen is not proof for either pane');
  assert.deepEqual(snapshot.agents.map(agent => agent.historySource), ['terminal', 'terminal']);
});


test('a Codex pane that ran /new does not keep the screen binding of its old thread', async t => {
  const oldPrompt = '请帮我把这个模块的问题分析清楚';
  const oldThread = { id: '88888888-8888-4888-8888-888888888888', path: '/codex/old', firstUser: oldPrompt, createdAtMs: 1000 };
  const newThread = { id: '99999999-9999-4999-8999-999999999999', path: '/codex/new', firstUser: '新问题', createdAtMs: Date.now() + 60_000 };
  const threads = [oldThread];
  const f = await fixture(t, async () => [], {
    active: async () => [oldThread, newThread],
    match: async () => undefined,
    children: async () => [],
  }, {
    processes: async () => [{ pid: 4545, argv: ['codex'] }],
    home: async () => '/codex-home',
    threads: () => threads,
    transcript: async (_home, thread) => ({ source: 'native', messages: thread.id === oldThread.id ? transcriptFor('p', 't', oldPrompt, '旧回答') : [], children: [] }),
  });
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-new-thread', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'working' }]);
  f.api.terminal.set(initial.pane_id, codexScreen(oldPrompt, '旧回答'));
  f.sessionHistory.set(oldThread.id, transcriptFor(initial.pane_id, initial.tab_id, oldPrompt, '旧回答'));
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].sessionId, oldThread.id, 'the first screen binds the old thread');

  // The user runs /new: a newer thread exists and the screen no longer shows the old turn.
  threads.unshift(newThread);
  f.api.terminal.set(initial.pane_id, '>_ OpenAI Codex (v0.169.0)\n» Ask Codex to do anything\n');
  await new Promise(resolve => setTimeout(resolve, 2600));
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.sessionId, undefined, 'a newer thread invalidates the old binding');
  assert.equal(agent.historySource, 'terminal');
});

test('a Codex screen that matches no rollout keeps the terminal', async t => {
  const first = { id: '55555555-5555-4555-8555-555555555555', path: '/codex/one', createdAtMs: 1000 };
  const second = { id: '66666666-6666-4666-8666-666666666666', path: '/codex/two', createdAtMs: 2000 };
  const byPath = new Map<string, Message[]>();
  const f = await fixture(t, async () => [], {
    active: async () => [first, second],
    match: async () => undefined,
    children: async () => [],
  }, {
    processes: async () => [{ pid: 4242, argv: ['codex'] }],
    home: async () => '/codex-home',
    threads: () => [first, second],
    transcript: async (_home, thread) => ({ source: 'native', messages: structuredClone(byPath.get(thread.path) ?? []), children: [] }),
  });
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-screen-none', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'working' }]);
  f.api.terminal.set(initial.pane_id, codexScreen('别的问题', '完全不同的回答'));
  byPath.set(first.path, transcriptFor(initial.pane_id, initial.tab_id, '问我一个问题', '第一段回答'));
  byPath.set(second.path, transcriptFor(initial.pane_id, initial.tab_id, '另一个问题', '另一种回答'));
  f.service.markPrompted(initial.pane_id);
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.sessionId, undefined);
  assert.equal(agent.historySource, 'terminal');
});

test('Pi trust is detected even when its session file exists but has no messages', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pi-empty-session', 'pi');
  f.api.native = nativeSnapshot([native]);
  f.history.set(native.pane_id, []);
  f.api.terminal.set(native.pane_id, 'Trust project folder?\n→ Trust\n  Do not trust\n');
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, []);
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.equal(snapshot.agents[0].pendingInput?.callId, 'pi-trust', 'a readable but empty session must not hide the trust menu');
});

test('a blocked Pi trust menu keeps the pi-trust callId the answer route expects', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pi-blocked-trust', 'pi');
  f.api.native = nativeSnapshot([{ ...native, agent_status: 'blocked' }]);
  f.api.terminal.set(native.pane_id, 'Trust project folder?\n→ Trust\n  Do not trust\n');
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(agent.status, 'queued');
  assert.equal(agent.pendingInput?.kind, 'trust');
  assert.equal(agent.pendingInput?.callId, 'pi-trust', 'blocked and idle trust screens share one answer contract');
  assert.deepEqual(agent.pendingInput?.questions?.[0]?.options.map(option => option.label), ['信任此目录']);
});

test('a completed turn shows the terminal again even without a workbench prompt', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd, 'native-workspace:tab-7:codex-external', 'codex');
  const { agent_session: _session, ...starting } = initial;
  f.api.native = nativeSnapshot([{ ...starting, agent_status: 'working' }]);
  f.api.terminal.set(initial.pane_id, 'OpenAI Codex v0.165\n> 外部会话\n回答完成\n');
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().messages, []);

  f.api.native = nativeSnapshot([{ ...starting, revision: 2, agent_status: 'done' }]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.match(JSON.stringify(snapshot.messages[0].blocks), /回答完成/);
});

test('a blocked Claude Agent without a session still shows its terminal question', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd, 'native-workspace:tab-7:blocked-claude', 'claude');
  const { agent_session: _session, ...starting } = initial;
  const native = { ...starting, agent_status: 'blocked', interactive_ready: false };
  f.api.native = nativeSnapshot([native]);
  const question = 'Do you trust the files in this folder?\n  1. Yes\n  2. No';
  f.api.terminal.set(native.pane_id, question);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: question }]);
});

test('an Agent that already showed native messages never becomes blank when its session metadata disappears', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:recovering-claude', 'claude');
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].historySource, 'native');

  const { agent_session: _session, ...withoutSession } = native;
  f.api.native = nativeSnapshot([withoutSession]);
  f.api.terminal.set(native.pane_id, 'CURRENT_TERMINAL_SCREEN');
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.deepEqual(snapshot.messages.map(message => message.presentation), ['terminal']);
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: 'CURRENT_TERMINAL_SCREEN' }]);

  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
});

test('a fresh Pi Agent stays empty while it waits for directory trust', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:fresh-pi', 'pi');
  f.api.native = nativeSnapshot([native]);
  f.missing.add(native.pane_id);
  const menu = 'Trust project folder?\n→ Trust\n  Do not trust\n';
  f.api.terminal.set(native.pane_id, menu);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, [], 'the trust menu is terminal interaction, not a message');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.equal(snapshot.agents[0].pendingInput?.callId, 'pi-trust');
});

test('a freshly started Pi Agent stays empty until its native log exists', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:starting-pi', 'pi');
  f.api.native = nativeSnapshot([native]);
  f.missing.add(native.pane_id);
  f.api.terminal.set(native.pane_id, 'π  Welcome\nType your prompt to continue.');
  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.equal(snapshot.agents[0].inputReady, true);

  const menu = 'Trust project folder?\nAllow this project folder\nCancel';
  f.api.native = nativeSnapshot([{ ...native, revision: 2 }]);
  f.api.terminal.set(native.pane_id, menu);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, [], 'the terminal card never appears before native messages');
  assert.equal(snapshot.agents[0].inputReady, false);

  // Accepting trust creates the native log; its messages take over the terminal view.
  f.missing.delete(native.pane_id);
  f.history.set(native.pane_id, transcript(native.pane_id, native.tab_id));
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id));
});

test('same-pane session A to B never reuses A terminal body when the new read fails', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const native = pane(f.cwd);
  const sessionA = { ...native, agent_status: 'working', agent_session: { ...native.agent_session!, value: 'native-session-A' } };
  f.api.native = nativeSnapshot([sessionA]);
  f.unavailable.add(native.pane_id);
  f.api.terminal.set(native.pane_id, 'SESSION_A_PRIVATE_TERMINAL_BODY');
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().messages[0].blocks, [{ type: 'text', text: 'SESSION_A_PRIVATE_TERMINAL_BODY' }]);
  assert.equal(f.service.snapshot().agents[0].inputReady, true);
  const activeRunA = f.service.snapshot().runs.find(run => run.agentId === native.pane_id && run.status === 'running');
  assert.ok(activeRunA, 'session A exposes its active run');

  // Keep revision and time unchanged: the new identity alone must invalidate the cache.
  f.api.native = nativeSnapshot([{ ...sessionA, agent_session: { ...sessionA.agent_session, value: 'native-session-B' } }]);
  f.api.terminalFailures.add(native.pane_id);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(f.api.calls.filter(call => call.method === 'agent.read').length, 2);
  assert.equal(snapshot.runtime.status, 'ready');
  assert.equal(snapshot.agents[0].id, native.pane_id);
  assert.equal(snapshot.agents[0].sessionId, 'native-session-B');
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.agents[0].status, 'running');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.match(snapshot.agents[0].readOnlyReason ?? '', /暂时无法读取/);
  assert.deepEqual(snapshot.messages, []);
  assert.doesNotMatch(JSON.stringify(snapshot), /SESSION_A_PRIVATE_TERMINAL_BODY/);
  const activeRunB = snapshot.runs.find(run => run.agentId === native.pane_id && run.status === 'running');
  assert.ok(activeRunB, 'session B exposes its active run');
  assert.notEqual(activeRunB.id, activeRunA.id, 'an old Stop request must not address a new Actor in the same pane');
});

test('same-identity terminal read failure clears the previous body after cache expiry', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  f.unavailable.add(native.pane_id);
  f.api.terminal.set(native.pane_id, 'SAME_IDENTITY_OLD_TERMINAL_BODY');
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().messages[0].blocks, [{ type: 'text', text: 'SAME_IDENTITY_OLD_TERMINAL_BODY' }]);

  f.api.terminalFailures.add(native.pane_id);
  t.mock.timers.tick(2501);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(f.api.calls.filter(call => call.method === 'agent.read').length, 2);
  assert.equal(snapshot.runtime.status, 'ready');
  assert.equal(snapshot.agents[0].sessionId, native.agent_session!.value);
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.match(snapshot.agents[0].readOnlyReason ?? '', /暂时无法读取/);
  assert.deepEqual(snapshot.messages, []);
  assert.doesNotMatch(JSON.stringify(snapshot), /SAME_IDENTITY_OLD_TERMINAL_BODY/);
});

test('Pi trust stays a pending choice without changing native idle or answering the menu', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pi-pane', 'pi');
  f.api.native = nativeSnapshot([native]);
  f.missing.add(native.pane_id);
  const menu = 'Trust project folder?\n/workspace\n\n→ Trust\n  Trust parent folder\n  Do not trust\n\n↑↓ navigate  enter select';
  f.api.terminal.set(native.pane_id, menu);

  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].kind, 'pi');
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.deepEqual(snapshot.messages, [], 'the trust menu is never rendered as a terminal card');
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.equal(snapshot.agents[0].pendingInput?.callId, 'pi-trust');
  assert.deepEqual(snapshot.agents[0].pendingInput?.questions?.[0]?.options.map(option => option.label), ['信任此目录']);
  assert.equal(f.service.raw?.agents[0].agent_status, 'idle');
  assert.equal(f.service.raw?.agents[0].interactive_ready, true);
  assert.deepEqual(f.api.calls.find(call => call.method === 'agent.read')?.params,
    { target: native.pane_id, source: 'visible', format: 'text', strip_ansi: true }, 'the visible screen, not scrollback, decides trust');

  // Once the menu is gone the Agent accepts messages again; no terminal text appears.
  f.api.native = nativeSnapshot([{ ...native, revision: 2 }]);
  f.api.terminal.set(native.pane_id, 'Pi ready\nType your prompt to continue.');
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, undefined);
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].inputReady, true);
  assert.equal(snapshot.agents[0].readOnlyReason, undefined);
  assert.equal(snapshot.agents[0].pendingInput, undefined);
  assert.deepEqual(snapshot.messages, []);
  assert.ok(f.api.calls.every(call => ['session.snapshot', 'agent.read', 'pane.list'].includes(call.method)), 'never answer the native menu');
});

test('only layout preferences reach ui.json; drafts and native chat/domain records never reach disk', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  const layout = { toolOpen: true, toolTab: 'files' as const, toolWidth: 501, selectedFile: 'README.md' };
  await f.service.updateUi({ panels: { [native.tab_id]: layout }, drafts: { [native.pane_id]: { text: 'DRAFT_MEMORY_ONLY', contexts: ['PRIVATE_CONTEXT.ts'] } } });
  assert.equal(f.service.snapshot().ui.drafts[native.pane_id].text, 'DRAFT_MEMORY_ONLY');
  const serialized = await readFile(f.uiPath, 'utf8');
  const saved = JSON.parse(serialized);
  assert.equal(saved.panels[native.tab_id].toolWidth, 501);
  for (const key of ['drafts', 'messages', 'runs', 'agents', 'projects', 'workspaces', 'tabs', 'transcripts']) assert.equal(Object.hasOwn(saved, key), false, key);
  assert.doesNotMatch(serialized, /DRAFT_MEMORY_ONLY|PRIVATE_CONTEXT|NATIVE_USER_ONLY|NATIVE_ASSISTANT_ONLY|native-user|native-assistant|native-session-metadata/);
  const entries = await readdir(f.root, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry => relative(f.root, join(entry.parentPath, entry.name))).sort();
  assert.deepEqual(files, [join('preferences', 'ui.json')], 'no sqlite, JSONL transcript or other local domain/history store');
  const restarted = new Preferences(f.uiPath);
  await restarted.load();
  assert.deepEqual(restarted.ui.drafts, {});
  assert.equal(restarted.ui.panels[native.tab_id].toolWidth, 501);
});

test('close removes listeners and timers without stopping or prompting any Herdr Agent', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  f.api.native = nativeSnapshot([{ ...pane(f.cwd), agent_status: 'working' }]);
  await f.service.start();
  assert.equal(f.service.snapshot().agents[0].status, 'running');
  const before = structuredClone(f.api.calls);
  f.api.emit('change');
  f.service.close();
  assert.equal(f.api.closeCount, 1);
  assert.equal(f.api.listenerCount('change'), 0);
  assert.equal(f.api.listenerCount('disconnected'), 0);
  t.mock.timers.tick(10000);
  f.api.emit('change'); f.api.emit('disconnected');
  await f.service.refresh();
  assert.deepEqual(f.api.calls, before);
  assert.ok(f.api.calls.every(call => ['session.snapshot', 'agent.read', 'pane.list'].includes(call.method)));
  assert.equal(f.api.calls.some(call => /stop|prompt|send|create|delete|close/.test(call.method)), false);
});

test('native model and effort reach the Agent, and a requested change stays visible until the log catches up', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  f.nativeConfig.set(native.pane_id, { model: 'deepseek-flash', reasoning: 'high' });
  await f.service.refresh();
  const initial = f.service.snapshot().agents.find(agent => agent.id === native.pane_id)!;
  assert.equal(initial.model, 'deepseek-flash');
  assert.equal(initial.reasoning, 'high');

  f.service.setModelState(native.pane_id, { model: 'sonnet', reasoning: 'low' });
  const requested = f.service.snapshot().agents.find(agent => agent.id === native.pane_id)!;
  assert.equal(requested.model, 'sonnet');
  assert.equal(requested.reasoning, 'low');

  f.service.setPendingConfig(native.pane_id, { model: 'sonnet', reasoning: 'low', state: 'queued' });
  assert.equal(f.service.snapshot().agents.find(agent => agent.id === native.pane_id)!.pendingConfig?.state, 'queued');

  // Once the native log reports the new values, the temporary override is dropped.
  f.nativeConfig.set(native.pane_id, { model: 'sonnet', reasoning: 'low' });
  await f.service.refresh();
  const caughtUp = f.service.snapshot().agents.find(agent => agent.id === native.pane_id)!;
  assert.equal(caughtUp.model, 'sonnet');
  assert.equal(caughtUp.reasoning, 'low');
  f.service.setPendingConfig(native.pane_id, null);
  assert.equal(f.service.snapshot().agents.find(agent => agent.id === native.pane_id)!.pendingConfig, undefined);
});

test('a completed Agent keeps one completion sequence across polls', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working' }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 2 }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].completedSeq;
  assert.equal(typeof first, 'number');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].completedSeq, first);
});

test('a second turn gets a newer completion sequence', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working' }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 2 }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].completedSeq!;
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working', revision: 3 }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 4 }]);
  await f.service.refresh();
  assert.ok(f.service.snapshot().agents[0].completedSeq! > first, 'a second completed turn outranks the first');
});

test('a blocked Agent gets an attention sequence that changes after a new wait', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'blocked', interactive_ready: false }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].attentionSeq!;
  assert.equal(typeof first, 'number');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].attentionSeq, first);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working', revision: 2 }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'blocked', interactive_ready: false, revision: 3 }]);
  await f.service.refresh();
  assert.ok(f.service.snapshot().agents[0].attentionSeq! > first, 'leaving and re-entering a wait is a new event');
});

test('the first successful read baselines completed Agents but not waiting ones', async t => {
  const f = await fixture(t);
  const finished = { ...pane(f.cwd), agent_status: 'done', revision: 1 };
  const waiting = { ...pane(f.cwd, 'native-workspace:tab-8:pane-20'), tab_id: 'native-workspace:tab-8', agent_status: 'blocked', interactive_ready: false };
  f.api.native = nativeSnapshot([finished, waiting]);
  await f.service.refresh();
  const done = f.service.snapshot().agents.find(agent => agent.id === finished.pane_id)!;
  const blocked = f.service.snapshot().agents.find(agent => agent.id === waiting.pane_id)!;
  assert.equal(typeof done.completedSeq, 'number', 'a finished Agent carries a completion sequence');
  assert.equal(typeof blocked.attentionSeq, 'number', 'a waiting Agent carries an attention sequence');
  assert.equal(f.preferences.ui.completionSeen[done.id], done.completedSeq);
  assert.equal(f.preferences.ui.completionSeen[blocked.id], undefined);
  assert.deepEqual(f.preferences.ui.attentionSeen, {}, 'a pending wait keeps its reminder after a service restart');
});

test('a reused pane id does not inherit the previous transition', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done' }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].completedSeq!;
  f.api.native = nativeSnapshot();
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().agents, []);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 2 }]);
  await f.service.refresh();
  assert.ok(f.service.snapshot().agents[0].completedSeq! > first, 'a closed pane and its replacement are different events');
});

test('each panel follows its own checkout branch while the project root stays put', async t => {
  const f = await fixture(t);
  const worktree = join(f.root, 'worktree');
  await mkdir(worktree, { recursive: true });
  git(f.cwd, 'init', '-q', '-b', 'main');
  git(worktree, 'init', '-q', '-b', 'feature');
  const main = { ...pane(f.cwd, 'repo:t1:p1'), tab_id: 'repo:t1' };
  const feature = { ...pane(worktree, 'repo:t2:p1'), tab_id: 'repo:t2' };
  f.api.native = nativeSnapshot([main, feature]);
  f.api.native.workspaces = f.api.native.workspaces.map(workspace => ({ ...workspace, label: 'repo',
    worktree: { checkout_path: f.cwd, is_linked_worktree: false, repo_key: join(f.cwd, '.git'), repo_name: 'repo', repo_root: f.cwd } }));
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.projects[0].path, f.canonicalCwd, 'the workspace checkout pins the project root');
  assert.deepEqual(snapshot.panels.map(panel => [panel.id, panel.branch]), [['repo:t1', 'main'], ['repo:t2', 'feature']],
    'each panel reads the branch of its own pane');
});

test('a Git checkout offers Worktree actions before Herdr has attached worktree metadata', async t => {
  const plain = await fixture(t);
  plain.api.native = nativeSnapshot([pane(plain.cwd)]);
  await plain.service.refresh();
  assert.equal(plain.service.snapshot().projects[0].supportsWorktree, false);
  assert.equal(plain.service.snapshot().projects[0].worktree, undefined);

  const repo = await fixture(t);
  git(repo.cwd, 'init', '-q', '-b', 'main');
  repo.api.native = nativeSnapshot([pane(repo.cwd)]);
  await repo.service.refresh();
  assert.equal(repo.service.snapshot().projects[0].supportsWorktree, true);
  assert.equal(repo.service.snapshot().projects[0].worktree, undefined, 'Herdr metadata is still absent, but the checkout is worktree-capable');
});

test('a panel prefers the selected Agent checkout over its pane start directory', async t => {
  const f = await fixture(t);
  const worktree = join(f.root, 'feature');
  await mkdir(worktree, { recursive: true });
  git(f.cwd, 'init', '-q', '-b', 'main');
  git(worktree, 'init', '-q', '-b', 'feature');
  const start = { ...pane(f.cwd, 'repo:t1:p1'), tab_id: 'repo:t1' };
  const moved = { ...pane(f.cwd, 'repo:t1:p2'), tab_id: 'repo:t1', foreground_cwd: worktree };
  f.api.native = nativeSnapshot([start, moved]);
  f.api.native.workspaces = f.api.native.workspaces.map(workspace => ({ ...workspace, label: 'repo',
    worktree: { checkout_path: f.cwd, is_linked_worktree: false, repo_key: join(f.cwd, '.git'), repo_name: 'repo', repo_root: f.cwd } }));
  await f.preferences.update({ panels: { 'repo:t1': { ...DEFAULT_PANEL_UI, activeAgentId: moved.pane_id } } });
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.equal(snapshot.panels.length, 1, 'both panes stay in one panel');
  assert.equal(snapshot.panels[0].branch, 'feature', 'the selected Agent checkout owns the branch');
  assert.equal(snapshot.projects[0].path, f.canonicalCwd, 'an Agent moving checkouts does not move the project root');
});

test('a secondary pane in a shorter directory does not move the project root', async t => {
  const f = await fixture(t);
  const short = join(f.root, 'a');
  await mkdir(short, { recursive: true });
  const first = { ...pane(f.cwd, 'repo:t1:p1'), tab_id: 'repo:t1' };
  const second = { ...pane(short, 'repo:t2:p1'), tab_id: 'repo:t2' };
  f.api.native = nativeSnapshot([first, second]);
  f.api.native.workspaces = f.api.native.workspaces.map(workspace => ({ ...workspace, label: 'repo' }));
  await f.service.refresh();
  assert.equal(f.service.snapshot().projects[0].path, f.canonicalCwd, 'the first tab keeps the workspace root');
});

test('a background task survives the transcript window that started it', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'bg-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const message: Message = {
    id: 'bg-message', panelId: agent.tab_id, agentId: agent.pane_id, role: 'assistant', createdAt,
    blocks: [{ type: 'tool', id: 'call-bg', name: 'Bash', target: 'npm run dev', status: 'running', background: { id: 'task-1', status: 'running', output: '/tmp/x/tasks/task-1.output' } }],
  };
  f.history.set(agent.pane_id, [message]);
  await f.service.refresh();
  let task = f.service.snapshot().backgroundTasks.find(item => item.id === 'task-1');
  assert.ok(task, 'the start record enters the session ledger');
  assert.deepEqual([task.status, task.target, task.output], ['running', 'npm run dev', '/tmp/x/tasks/task-1.output']);

  // The start record has left the tail window; only the completion notice is still there.
  f.history.set(agent.pane_id, []);
  f.backgrounds.set(agent.pane_id, [{ toolId: 'call-bg', taskId: 'task-1', status: 'done', summary: 'Background command "dev" completed (exit code 0)' }]);
  await f.service.refresh();
  task = f.service.snapshot().backgroundTasks.find(item => item.id === 'task-1');
  assert.ok(task);
  assert.deepEqual([task.status, task.summary, task.output], ['done', 'Background command "dev" completed (exit code 0)', '/tmp/x/tasks/task-1.output']);

  // Re-reading the old window must not turn the finished task back into a running one.
  f.history.set(agent.pane_id, [message]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().backgroundTasks.find(item => item.id === 'task-1')?.status, 'done');
});

test('a notice for a foreground tool never invents a background task', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'fg-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  f.history.set(agent.pane_id, [{ id: 'fg-message', panelId: agent.tab_id, agentId: agent.pane_id, role: 'assistant', createdAt, blocks: [{ type: 'tool', id: 'call-fg', name: 'Bash', target: 'npm test', status: 'done' }] }]);
  f.backgrounds.set(agent.pane_id, [{ toolId: 'call-fg', taskId: 'task-fg', status: 'done', summary: 'done' }]);
  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().backgroundTasks, []);
});

test('history pages are pure reads that never grow the snapshot or move the native cursor', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'history-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const nativeMessages = transcript(agent.pane_id, agent.tab_id);
  f.history.set(agent.pane_id, nativeMessages);
  const older: Message[] = [{ id: 'older-message', panelId: agent.tab_id, agentId: agent.pane_id, role: 'assistant', createdAt: '2026-10-27T00:00:00.000Z', blocks: [{ type: 'text', text: 'OLDER_ONLY' }] }];
  f.paging.set(agent.pane_id, { cursor: 42, hasMore: true, older });
  await f.service.refresh();

  const before = f.service.snapshot();
  assert.deepEqual(before.messages.map(message => message.id).sort(), nativeMessages.map(message => message.id).sort(), 'the snapshot carries only the native tail window');
  const history = before.agents[0].history!;
  assert.equal(history.cursor, 42, 'refresh sets the cursor from the window it just read');
  assert.equal(history.hasMore, true, 'refresh carries the native hasMore flag');
  assert.equal(typeof history.identity, 'string', 'the Agent advertises a stable transcript identity');

  const changes: string[] = [];
  const onChange = () => changes.push('change');
  f.service.on('change', onChange);
  const first = await f.service.historyPage(agent.pane_id, 42, history.identity);
  const second = await f.service.historyPage(agent.pane_id, 42, history.identity);
  f.service.off('change', onChange);

  assert.deepEqual(first, second, 'the same cursor returns the same page twice');
  assert.deepEqual(first.messages, older, 'the page comes from the transcript, not the snapshot');
  assert.equal(first.identity, history.identity, 'the page echoes the Agent identity');
  assert.deepEqual(changes, [], 'paging emits no change event');
  assert.deepEqual(f.service.snapshot().messages, before.messages, 'paging does not grow the shared snapshot');
  assert.deepEqual(f.service.snapshot().agents[0].history, history, 'paging does not move the shared cursor');

  await f.service.refresh();
  assert.deepEqual(f.service.snapshot().messages, before.messages, 'refresh never merges a paged window back into the snapshot');
  assert.deepEqual(f.service.snapshot().agents[0].history, history, 'refresh restarts from the native window, not a paged cursor');

  await assert.rejects(f.service.historyPage(agent.pane_id, 42, 'stale-identity'), /会话已变化/);
  assert.deepEqual((await f.service.historyPage(agent.pane_id, 42)).messages, older, 'a client without identity stays compatible');
  await assert.rejects(f.service.historyPage('missing-pane', 42), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
});

test('a transiently unavailable transcript keeps the last history and paging input', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'transient-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const older: Message[] = [{ id: 'older-message', panelId: agent.tab_id, agentId: agent.pane_id, role: 'assistant', createdAt: '2026-10-27T00:00:00.000Z', blocks: [{ type: 'text', text: 'OLDER_ONLY' }] }];
  f.history.set(agent.pane_id, transcript(agent.pane_id, agent.tab_id));
  f.paging.set(agent.pane_id, { cursor: 42, hasMore: true, older });
  await f.service.refresh();
  const before = f.service.snapshot().agents[0].history!;
  assert.equal(before.cursor, 42, 'the initial window seeds the history');

  f.transient.add(agent.pane_id);
  await f.service.refresh();
  const during = f.service.snapshot();
  assert.deepEqual(during.agents[0].history, before, 'a transient read failure keeps identity/cursor/hasMore');
  assert.equal(during.agents[0].historySource, 'terminal', 'the terminal fallback still renders');
  assert.deepEqual((await f.service.historyPage(agent.pane_id, before.cursor, before.identity)).messages.map(message => message.id), ['older-message'], 'paging still resolves against the captured input');

  f.transient.delete(agent.pane_id);
  f.paging.set(agent.pane_id, { cursor: 30, hasMore: true, older });
  await f.service.refresh();
  const after = f.service.snapshot().agents[0].history!;
  assert.equal(after.identity, before.identity, 'recovery keeps the same transcript identity');
  assert.equal(after.cursor, 30, 'recovery takes the cursor from the new native window');
  assert.equal(after.hasMore, true);
});

test('a missing log, a session change or an exited Agent drops the paging input', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'exit-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  f.history.set(agent.pane_id, transcript(agent.pane_id, agent.tab_id));
  f.paging.set(agent.pane_id, { cursor: 42, hasMore: true, older: [] });
  await f.service.refresh();
  const history = f.service.snapshot().agents[0].history!;

  f.missing.add(agent.pane_id);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].history, undefined, 'a missing native log clears the history');
  await assert.rejects(f.service.historyPage(agent.pane_id, history.cursor, history.identity), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  f.missing.delete(agent.pane_id);
  await f.service.refresh();

  f.api.native = nativeSnapshot([{ ...agent, agent_session: { ...agent.agent_session!, value: 'new-session' } }]);
  await f.service.refresh();
  const changed = f.service.snapshot().agents[0].history!;
  assert.notEqual(changed.identity, history.identity, 'a new session has a new identity');
  await assert.rejects(f.service.historyPage(agent.pane_id, history.cursor, history.identity), /会话已变化/);
  assert.equal((await f.service.historyPage(agent.pane_id, changed.cursor, changed.identity)).identity, changed.identity);

  // The pane stays open as a plain terminal, but the Agent is gone.
  f.api.native = nativeSnapshot([{ ...agent, agent: undefined }]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents.length, 0, 'the exited Agent is removed from the snapshot');
  await assert.rejects(f.service.historyPage(agent.pane_id, changed.cursor, changed.identity), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
});

test('transport projection bounds Claude windows and follows identity and lifecycle', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'window-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const messages: Message[] = Array.from({ length: 60 }, (_, index) => ({
    id: `window-${index}`, panelId: agent.tab_id, agentId: agent.pane_id, role: 'assistant', createdAt: `2026-10-28T00:00:${String(index).padStart(2, '0')}.000Z`,
    blocks: [{ type: 'text', text: `message ${index}` }],
  }));
  f.history.set(agent.pane_id, messages);
  f.offsets.set(agent.pane_id, Object.fromEntries(messages.map((message, index) => [message.id, index * 1000])));
  f.paging.set(agent.pane_id, { cursor: 0, hasMore: false, older: [] });
  await f.service.refresh();

  const full = f.service.snapshot();
  assert.equal(full.messages.length, 60, 'the internal snapshot keeps every message');
  const identity = full.agents[0].history!.identity!;
  const projected = f.service.projectForTransport(full, { messages: 40, bytes: Number.POSITIVE_INFINITY });
  assert.deepEqual(projected.messages.map(message => message.id), messages.slice(20).map(message => message.id), 'only the newest 40 messages ship');
  assert.deepEqual(projected.agents[0].history, { cursor: 20_000, hasMore: true, identity }, 'the wire cursor points at the oldest kept message');
  assert.equal(full.messages.length, 60, 'projection never mutates the internal snapshot');

  // F1: a transient read failure keeps history and offsets, so a bounded copy is still possible.
  f.transient.add(agent.pane_id);
  await f.service.refresh();
  const during = f.service.snapshot();
  assert.deepEqual(during.agents[0].history, full.agents[0].history, 'F1 keeps the history');
  assert.equal(f.service.projectForTransport({ ...during, messages }, { messages: 40, bytes: Number.POSITIVE_INFINITY }).messages.length, 40, 'F1 keeps the offsets usable');
  f.transient.delete(agent.pane_id);
  await f.service.refresh();

  // A session change gives the offsets a new identity; a stale snapshot must not be cut with them.
  f.api.native = nativeSnapshot([{ ...agent, agent_session: { ...agent.agent_session!, value: 'window-new-session' } }]);
  await f.service.refresh();
  const changed = f.service.snapshot();
  assert.equal(f.service.projectForTransport(full, { messages: 40, bytes: Number.POSITIVE_INFINITY }), full, 'a stale identity is never cut with the new offsets');
  const fresh = f.service.projectForTransport(changed, { messages: 40, bytes: Number.POSITIVE_INFINITY });
  assert.equal(fresh.messages.length, 40, 'the new session is bounded by its own offsets');
  assert.equal(fresh.agents[0].history!.identity, changed.agents[0].history!.identity);

  // An exited Agent (pane retained) drops its offsets with its history.
  f.api.native = nativeSnapshot([{ ...agent, agent: undefined }]);
  await f.service.refresh();
  assert.equal(f.service.projectForTransport(changed, { messages: 40, bytes: Number.POSITIVE_INFINITY }), changed, 'an exited Agent leaves no offsets behind');
});

test('subagent windows are written, replaced and cleared with their parent', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'child-parent-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const childId = `${agent.pane_id}:subagent:s1`;
  const childMessages: Message[] = Array.from({ length: 10 }, (_, index) => ({
    id: `child-${index}`, panelId: agent.tab_id, agentId: childId, role: 'assistant',
    createdAt: `2026-10-28T01:0${index}:00.000Z`, blocks: [{ type: 'text', text: `child ${index}` }],
  }));
  const childAgent: Agent = { id: childId, panelId: agent.tab_id, parentAgentId: agent.pane_id, kind: 'claude', name: '子代理', status: 'running', model: '', reasoning: '', source: 'herdr', inputReady: false };
  const offsets = Object.fromEntries(childMessages.map((message, index) => [message.id, index * 1000]));
  f.children.set(agent.pane_id, [{ agent: childAgent, messages: childMessages, runs: [], window: { identity: `${childId}:stamp-1`, offsets } }]);
  await f.service.refresh();

  const full = f.service.snapshot();
  assert.equal(full.messages.filter(message => message.agentId === childId).length, 10, 'the internal view keeps every subagent message');
  const projected = f.service.projectForTransport(full, { messages: 40, bytes: Number.POSITIVE_INFINITY }, { messages: 4, bytes: Number.POSITIVE_INFINITY });
  assert.equal(projected.messages.filter(message => message.agentId === childId).length, 4, 'the subagent window keeps its newest messages');
  assert.equal(projected.agents.find(item => item.id === childId)?.history, undefined, 'subagents never gain a history field');

  // A new stamp with no offsets must not inherit the old ones.
  f.children.set(agent.pane_id, [{ agent: childAgent, messages: childMessages, runs: [], window: { identity: `${childId}:stamp-2`, offsets: {} } }]);
  await f.service.refresh();
  const reStamped = f.service.snapshot();
  assert.equal(f.service.projectForTransport(reStamped, { messages: 40, bytes: Number.POSITIVE_INFINITY }, { messages: 4, bytes: Number.POSITIVE_INFINITY }).messages.filter(message => message.agentId === childId).length, 10, 'old offsets no longer cut a re-stamped child');

  // Removing the child clears its offsets; a stale snapshot is then left untouched.
  f.children.set(agent.pane_id, []);
  await f.service.refresh();
  assert.equal(f.service.projectForTransport(full, { messages: 40, bytes: Number.POSITIVE_INFINITY }, { messages: 4, bytes: Number.POSITIVE_INFINITY }), full, 'a removed subagent leaves no offsets behind');
});

test('a reset during refresh still sees subagent windows', async t => {
  const f = await fixture(t);
  const agent = pane(f.cwd, 'mid-refresh-pane', 'claude');
  f.api.native = nativeSnapshot([agent]);
  const childId = `${agent.pane_id}:subagent:mid`;
  const childMessages: Message[] = Array.from({ length: 10 }, (_, index) => ({
    id: `mid-${index}`, panelId: agent.tab_id, agentId: childId, role: 'assistant',
    createdAt: `2026-10-28T02:0${index}:00.000Z`, blocks: [{ type: 'text', text: `mid ${index}` }],
  }));
  const childAgent: Agent = { id: childId, panelId: agent.tab_id, parentAgentId: agent.pane_id, kind: 'claude', name: '子代理', status: 'running', model: '', reasoning: '', source: 'herdr', inputReady: false };
  f.children.set(agent.pane_id, [{ agent: childAgent, messages: childMessages, runs: [], window: { identity: `${childId}:stamp`, offsets: Object.fromEntries(childMessages.map((message, index) => [message.id, index * 1000])) } }]);
  await f.service.refresh();

  const full = f.service.snapshot();
  const limits = { messages: 40, bytes: Number.POSITIVE_INFINITY };
  const childLimits = { messages: 4, bytes: Number.POSITIVE_INFINITY };
  let during: Snapshot | undefined;
  f.readGates.set(agent.pane_id, async () => { during = f.service.projectForTransport(full, limits, childLimits); });
  await f.service.refresh();
  f.readGates.delete(agent.pane_id);

  assert.ok(during, 'the gate ran in the middle of a refresh');
  assert.equal(during!.messages.filter(message => message.agentId === childId).length, 4, 'pane cleanup no longer removes subagent offsets mid-refresh');
  const after = f.service.projectForTransport(f.service.snapshot(), limits, childLimits);
  assert.equal(after.messages.filter(message => message.agentId === childId).length, 4, 'the subagent window is still written after refresh');
});

test('a workspace keeps its first observed checkout when its first tab closes', async t => {
  const f = await fixture(t);
  const other = join(f.root, 'other');
  await mkdir(other);
  const first = { ...pane(f.cwd, 'stable-ws:t1:p1'), workspace_id: 'stable-ws', tab_id: 'stable-ws:t1' };
  const second = { ...pane(other, 'stable-ws:t2:p1'), workspace_id: 'stable-ws', tab_id: 'stable-ws:t2' };
  f.api.native = nativeSnapshot([first, second]);
  await f.service.refresh();
  const projectId = projectIdForPath(f.canonicalCwd);
  assert.deepEqual(f.service.snapshot().projects.map(project => project.id), [projectId]);
  assert.equal(f.service.snapshot().projects[0].path, f.canonicalCwd);

  // The first tab disappears; the remaining tab lives in another directory. The pinned
  // first observation keeps the workspace in its original project.
  f.api.native = nativeSnapshot([{ ...second }]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.projects.map(project => project.id), [projectId]);
  assert.equal(snapshot.projects[0].path, f.canonicalCwd);
  assert.equal(snapshot.sessions[0].id, 'stable-ws', 'one workspace stays one session');
});

test('same-checkout workspaces aggregate into one project while each remains a session', async t => {
  const f = await fixture(t);
  const first = { ...pane(f.cwd, 'shared-a:t1:p1'), workspace_id: 'shared-a', tab_id: 'shared-a:t1' };
  const second = { ...pane(f.cwd, 'shared-b:t1:p1'), workspace_id: 'shared-b', tab_id: 'shared-b:t1' };
  f.api.native = nativeSnapshot([first, second]);
  await f.service.refresh();
  const snapshot = f.service.snapshot();
  assert.deepEqual(snapshot.projects.map(project => project.id), [projectIdForPath(f.canonicalCwd)]);
  assert.deepEqual(snapshot.sessions.map(session => session.id).sort(), ['shared-a', 'shared-b']);
  assert.equal(snapshot.panels.every(panel => panel.projectId === snapshot.projects[0].id), true);
  assert.deepEqual(f.service.workspaces().map(item => item.id).sort(), ['shared-a', 'shared-b'], 'the native workspace list stays per workspace');
});

test('a tab root pane is remembered and survives pane reordering until the tab closes', async t => {
  const f = await fixture(t);
  const root = { ...pane(f.cwd, 'root-ws:t1:p1'), workspace_id: 'root-ws', tab_id: 'root-ws:t1' };
  const sibling = { ...pane(f.cwd, 'root-ws:t1:p2'), workspace_id: 'root-ws', tab_id: 'root-ws:t1' };
  f.api.native = nativeSnapshot([root, sibling]);
  await f.service.refresh();
  assert.equal(f.service.rootPane(root.tab_id), root.pane_id, 'the first pane is the root of a tab seen for the first time');

  f.service.rememberRootPane(root.tab_id, root.pane_id);
  f.api.native.panes.reverse();
  await f.service.refresh();
  assert.equal(f.service.rootPane(root.tab_id), root.pane_id, 'a split sibling never becomes the root');

  f.api.native = nativeSnapshot([]);
  await f.service.refresh();
  assert.equal(f.service.rootPane(root.tab_id), undefined, 'closing the tab drops its root');
});

/* ----- OMP without `herdr integration install omp` ----- */

const OMP_SESSION = '01a1f3e9-4417-7448-968c-c64cbea750d2';
const OMP_OTHER = '01a1f3e9-4417-7448-968c-000000000001';

/**
 * OMP's own session file: a `title` record first, the `session` header second, all under the
 * OMP sessions root the fixture owns. Nothing here touches the real `~/.omp` store.
 */
async function ompSessionFile(f: { ompRoot: string; cwd: string }, id: string, title: string, options: { cwd?: string; started?: string; parentSession?: string } = {}) {
  const project = join(f.ompRoot, '-omp-project');
  await mkdir(project, { recursive: true });
  const path = join(project, `${options.started ?? '2026-11-19T13-05-13-239Z'}_${id}.jsonl`);
  const rows = [
    JSON.stringify({ type: 'title', v: 1, title, source: 'auto', pad: ' '.repeat(16) }),
    JSON.stringify({ type: 'session', version: 3, id, cwd: options.cwd ?? f.cwd, ...(options.parentSession ? { parentSession: options.parentSession } : {}) }),
    JSON.stringify({ type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: title }] } }),
  ];
  await writeFile(path, rows.join('\n') + '\n');
  return path;
}

/** An OMP pane as Herdr reports it without the integration: the agent, but no session. */
function ompPane(cwd: string, title: string, status = 'idle', id = 'native-workspace:tab-7:pane-omp') {
  const base: HerdrPane & { terminal_id: string; focused: boolean; agent_session?: unknown } = { ...pane(cwd, id, 'omp'), agent_status: status, terminal_title_stripped: title };
  delete base.agent_session;
  return base;
}

test('an OMP pane without a Herdr session adopts the session its title names', async t => {
  const f = await fixture(t);
  const path = await ompSessionFile(f, OMP_SESSION, '重构登录页');
  const native = ompPane(f.cwd, '重构登录页');
  f.api.native = nativeSnapshot([native]);
  f.api.terminal.set(native.pane_id, 'OMP 启动横幅');
  f.sessionHistory.set(path, transcript(native.pane_id, native.tab_id));
  f.actives.set(native.pane_id, true);

  await f.service.refresh();
  const snapshot = f.service.snapshot();
  const agent = snapshot.agents[0]!;
  assert.equal(agent.kind, 'omp');
  assert.equal(agent.sessionId, path, 'the absolute session path is what the pane points at');
  assert.equal(agent.historySource, 'native');
  assert.deepEqual(snapshot.messages, transcript(native.pane_id, native.tab_id), 'the conversation comes from the native session, not the terminal');
  assert.equal(agent.status, 'running', 'an unfinished active branch is a running turn');
  const call = f.transcriptCalls.find(item => item.agentId === native.pane_id)!;
  assert.equal(call.kind, 'omp');
  assert.equal(call.session.kind, 'path');
  assert.equal(call.session.value, path, 'the transcript reader receives the exact session file');
  assert.equal(call.cwd, f.cwd);

  // The next refresh sees the branch finished: the same binding keeps the history and reports done.
  f.actives.set(native.pane_id, false);
  await f.service.refresh();
  const done = f.service.snapshot().agents[0]!;
  assert.equal(done.sessionId, path, 'an idle pane keeps the session it adopted');
  assert.equal(done.status, 'done');
  assert.equal(done.historySource, 'native');
  assert.notEqual(done.completedSeq, undefined);

  // A session file that disappears must not leave the pane with a blank conversation.
  f.missing.add(native.pane_id);
  await f.service.refresh();
  const gone = f.service.snapshot();
  assert.equal(gone.agents[0]!.historySource, 'terminal', 'a vanished OMP log falls back to the terminal');
  assert.ok(gone.messages.some(message => message.agentId === native.pane_id
    && message.blocks.some(block => block.type === 'text' && block.text.includes('OMP 启动横幅'))));
});

test('an OMP pane without a session keeps its terminal instead of showing a blank conversation', async t => {
  const f = await fixture(t);
  // Two fresh sessions in the cwd and neither shares the pane title: adopting either would show
  // another pane's turn, so the pane has to stay on its terminal.
  await ompSessionFile(f, OMP_SESSION, '另一个会话');
  await ompSessionFile(f, OMP_OTHER, '第三个会话', { started: '2026-11-19T13-06-00-000Z' });
  const native = ompPane(f.cwd, '重构登录页');
  f.api.native = nativeSnapshot([native]);
  f.api.terminal.set(native.pane_id, 'OMP 正在等待输入\n> ');

  await f.service.refresh();
  const snapshot = f.service.snapshot();
  const agent = snapshot.agents[0]!;
  assert.equal(agent.sessionId, undefined, 'an ambiguous cwd is not guessed');
  assert.equal(agent.historySource, 'terminal');
  assert.ok(snapshot.messages.some(message => message.agentId === native.pane_id
    && message.blocks.some(block => block.type === 'text' && block.text.includes('OMP 正在等待输入'))), 'the terminal output is the conversation until a session is proven');
  assert.deepEqual(f.transcriptCalls, [], 'no session means no transcript read');
  assert.equal(snapshot.runtime.status, 'ready');
});

test('an OMP binding is kept while the pane is unchanged and dropped when its title moves on', async t => {
  const f = await fixture(t);
  const first = await ompSessionFile(f, OMP_SESSION, '第一个会话');
  const native = ompPane(f.cwd, '第一个会话');
  f.api.native = nativeSnapshot([native]);
  f.sessionHistory.set(first, transcript(native.pane_id, native.tab_id));
  f.actives.set(native.pane_id, false);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0]!.sessionId, first);

  // A newer session appears in the same cwd; the idle pane keeps the one it already adopted.
  await ompSessionFile(f, OMP_OTHER, '第二个会话', { started: '2026-11-19T13-06-00-000Z' });
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0]!.sessionId, first, 'an unchanged pane keeps its binding');

  // The pane moves to a session that is not in this cwd; the stale binding must not survive it.
  for (const item of [...f.api.native.panes, ...f.api.native.agents]) item.terminal_title_stripped = '第四个会话';
  f.api.terminal.set(native.pane_id, 'OMP 新终端输出');
  await f.service.refresh();
  const moved = f.service.snapshot().agents[0]!;
  assert.equal(moved.sessionId, undefined, 'a pane that changed its title is re-matched, not inherited');
  assert.equal(moved.historySource, 'terminal');
  assert.ok(f.service.snapshot().messages.some(message => message.agentId === native.pane_id
    && message.blocks.some(block => block.type === 'text' && block.text.includes('OMP 新终端输出'))));
});

test('a blocked Herdr status outranks the OMP log activity', async t => {
  const f = await fixture(t);
  const path = await ompSessionFile(f, OMP_SESSION, '等待审批');
  const native = ompPane(f.cwd, '等待审批', 'blocked');
  f.api.native = nativeSnapshot([native]);
  f.api.terminal.set(native.pane_id, 'Approve this tool call? (y/n)');
  f.sessionHistory.set(path, transcript(native.pane_id, native.tab_id));
  f.actives.set(native.pane_id, true);

  await f.service.refresh();
  const agent = f.service.snapshot().agents[0]!;
  assert.equal(agent.sessionId, path);
  assert.equal(agent.status, 'queued', 'Herdr own wait is never overwritten by the log');
  assert.equal(agent.inputReady, false);
});
