import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { AgentCapability, Message, Snapshot } from '../shared/types.js';
import { HerdrService, type HerdrPane, type HerdrTransport, type NativeSnapshot } from './herdr-service.js';
import { Preferences } from './preferences.js';
import type { TranscriptInput } from './transcripts.js';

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
  terminalFailures = new Set<string>();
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
      if (this.terminalFailures.has(String(params.target))) throw new Error('fake agent.read failure');
      return { read: { text: this.terminal.get(String(params.target)) ?? '' } } as T;
    }
    if (method === 'pane.list') return { panes: this.native.panes.map(pane => ({ ...pane, label: this.labels.get(pane.pane_id) })) } as T;
    throw new Error(`Unexpected mutating or unsupported Herdr call: ${method}`);
  }
  close() { this.closeCount++; this.connected = false; }
  get snapshotCalls() { return this.calls.filter(call => call.method === 'session.snapshot').length; }
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'herdr-service-test-'));
  const cwd = join(root, 'workspace');
  await mkdir(cwd);
  const uiPath = join(root, 'preferences', 'ui.json');
  const preferences = new Preferences(uiPath);
  await preferences.load();
  const api = new FakeHerdr();
  const history = new Map<string, Message[]>();
  const transcriptCalls: TranscriptInput[] = [];
  const unavailable = new Set<string>();
  const service = new HerdrService(api, preferences, capabilities, async input => {
    transcriptCalls.push(structuredClone(input));
    if (unavailable.has(input.agentId)) throw new Error('native transcript unavailable');
    return { source: 'native' as const, messages: structuredClone(history.get(input.agentId) ?? transcript(input.agentId, input.panelId)), children: [] };
  });
  t.after(async () => { if (!api.closeCount) service.close(); await rm(root, { recursive: true, force: true }); });
  return { root, cwd, uiPath, preferences, api, service, history, transcriptCalls, unavailable };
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
  assert.ok(f.api.calls.some(call => call.method === 'agent.read'), 'blocked state reads the terminal question');

  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  agent = f.service.snapshot().agents[0];
  assert.equal(agent.pendingInput, undefined);
  assert.equal(agent.inputReady, true);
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
  assert.deepEqual(f.service.snapshot().agents[0].pendingInput, { questions, callId: 'ask' });

  f.history.set(native.pane_id, [base[0], { ...base[1], blocks: [{ type: 'interaction', id: 'ask', questions, answered: true }] }]);
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].pendingInput, undefined);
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
  assert.deepEqual(snapshot.projects.map(project => project.id).sort(), f.api.native.workspaces.map(item => item.workspace_id).sort());
  assert.deepEqual(snapshot.panels.map(panel => [panel.id, panel.projectId]).sort(), f.api.native.tabs.map(item => [item.tab_id, item.workspace_id]).sort());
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
  assert.ok(f.api.calls.every(call => call.method === 'session.snapshot' || call.method === 'pane.list'));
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
  assert.equal(snapshot.projects.length, 2);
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
  assert.deepEqual(domainIds(snapshot), { projects: [added.workspace_id], panels: [added.tab_id], agents: [added.pane_id], messages: transcript(added.pane_id, added.tab_id).map(message => message.id).sort() });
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
    projects: [created.workspace_id], panels: [created.tab_id], agents: [created.pane_id],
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

test('Pi terminal trust confirmation disables input without changing native idle; ordinary terminal stays ready', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd, 'native-workspace:tab-7:pi-pane', 'pi');
  f.api.native = nativeSnapshot([native]);
  f.unavailable.add(native.pane_id);
  const menu = 'Trust project folder?\nAllow this project folder\nCancel';
  f.api.terminal.set(native.pane_id, menu);

  await f.service.refresh();
  let snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].kind, 'pi');
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].inputReady, false);
  assert.match(snapshot.agents[0].readOnlyReason ?? '', /Herdr/);
  assert.equal(f.service.raw?.agents[0].agent_status, 'idle');
  assert.equal(f.service.raw?.agents[0].interactive_ready, true);
  assert.equal(snapshot.messages[0].role, 'system');
  assert.equal(snapshot.messages[0].presentation, 'terminal');
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: menu }]);

  f.api.native = nativeSnapshot([{ ...native, revision: 2 }]);
  const ordinary = 'Pi ready\nType your prompt to continue.';
  f.api.terminal.set(native.pane_id, ordinary);
  await f.service.refresh();
  snapshot = f.service.snapshot();
  assert.equal(snapshot.agents[0].historySource, 'terminal');
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].inputReady, true);
  assert.equal(snapshot.agents[0].readOnlyReason, undefined);
  assert.deepEqual(snapshot.messages[0].blocks, [{ type: 'text', text: ordinary }]);
  assert.ok(f.api.calls.every(call => ['session.snapshot', 'agent.read', 'pane.list'].includes(call.method)), 'never answer the native menu');
});

test('only layout preferences reach ui.json; drafts and native chat/domain records never reach disk', async t => {
  const f = await fixture(t);
  const native = pane(f.cwd);
  f.api.native = nativeSnapshot([native]);
  await f.service.refresh();
  const layout = { toolOpen: true, toolTab: 'files' as const, toolWidth: 501, selectedFile: 'README.md', browserUrl: '', viewport: 'desktop', zoom: 100 };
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
