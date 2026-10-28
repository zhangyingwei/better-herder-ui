import Fastify from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { HerdrClient } from './herdr-client.js';
import { HerdrService, type HerdrTransport } from './herdr-service.js';
import { Preferences } from './preferences.js';
import { SettingsStore, type AppSettings } from './settings.js';
import { BrowserService } from './browser.js';
import { discoverRuntime } from './runtime.js';
import { validateProjectPath, listFiles, readProjectFile, searchFiles, getFilePreview, readProjectAsset } from './files.js';
import { listDirectories } from './directories.js';
import type { AgentCapability, PanelUi, PendingMessage, PreviewScope, Snapshot, UiState } from '../shared/types.js';
import { DEFAULT_PANEL_UI } from '../shared/types.js';
function fail(message: string, statusCode = 400): never { throw Object.assign(new Error(message), { statusCode, expose: true }); }
function equal(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) fail('请求内容无效'); return value as Record<string, unknown>; }
function text(value: unknown, max = 10000) { if (typeof value !== 'string' || value.length > max) fail('文本内容无效或过长'); return value; }
function previewScope(value: unknown): PreviewScope {
  if (value === 'project' || value === 'roots' || value === 'any') return value;
  return fail('文件预览范围设置无效');
}
export interface AppOptions { dataDir: string; allowedRoots: string[]; token?: string; staticDir?: string; allowedOrigins?: string[]; browserOrigins?: string[]; herdrSocket?: string; herdr?: HerdrTransport; capabilities?: AgentCapability[]; readTranscript?: ConstructorParameters<typeof HerdrService>[3] }
export async function createApp(options: AppOptions) {
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
  const token = options.token || randomBytes(32).toString('hex');
  const csrf = createHash('sha256').update(`${token}:csrf`).digest('hex');
  const app = Fastify({ bodyLimit: 256 * 1024, logger: false });
  const preferences = new Preferences(join(options.dataDir, 'ui-preferences.json')); await preferences.load();
  const settings = new SettingsStore(join(options.dataDir, 'settings.json')); await settings.load();
  const transport = options.herdr ?? new HerdrClient({ socketPath: options.herdrSocket });
  const discovered = options.capabilities ?? (await discoverRuntime()).capabilities;
  const capabilities = discovered.map(cap => ({ ...cap, models: [], reasoning: [], commands: [], supportsSubagents: false }));
  const source = new HerdrService(transport, preferences, capabilities, options.readTranscript);
  const browsers = new BrowserService({ allowedOrigins: options.browserOrigins, blockedPorts: [Number(process.env.PORT ?? 4310), 5173] });
  // The launch environment seeds the list on first run. Once the settings page
  // has saved a list, that file is authoritative and replaces the seed.
  const storedBrowserOrigins = settings.settings.browserOrigins;
  if (storedBrowserOrigins !== undefined) {
    try { browsers.applyOrigins(browsers.validateOrigins(storedBrowserOrigins)); }
    catch (error) { console.error('browser-origin-settings-invalid', error instanceof Error ? error.message : error); }
  }
  const roots = await Promise.all(options.allowedRoots.map(p => realpath(p).catch(() => resolve(p))));
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const peers = new Set<WebSocket>(), tickets = new Map<string, number>();
  const submissions = new Map<string, { hash: string; result: Promise<unknown>; expires: number }>();
  const startingAgents = new Set<string>();
  const stoppingRuns = new Map<string, { result: Promise<unknown>; expires: number }>();
  // Messages typed while an Agent is busy wait here; the next idle turn sends the head.
  const pending = new Map<string, PendingMessage[]>();
  const sentAt = new Map<string, number>();
  const allPending = () => [...pending.values()].flat();
  function publishPending() { broadcast({ type: 'pending', pending: allPending() }); }
  function removePending(agentId: string, id: string) {
    const list = pending.get(agentId); if (!list) return;
    list.splice(0, list.length, ...list.filter(entry => entry.id !== id));
    if (list.length) pending.set(agentId, list); else pending.delete(agentId);
    sentAt.delete(id); publishPending();
  }
  let eventSeq = Date.now();
  let previousSnapshot = source.snapshot();
  const snapshot = () => ({ ...source.snapshot(), pending: allPending(), seq: eventSeq });
  const promptText = (item: PendingMessage) => item.text + (item.contexts.length ? `\n\n项目内参考文件：\n${item.contexts.map(path => `- ${path}`).join('\n')}` : '');
  async function deliver(target: { id: string }, item: PendingMessage) {
    item.state = 'sending'; delete item.error; publishPending();
    try {
      await transport.call('agent.prompt', { target: target.id, text: promptText(item) }, 10000);
      item.state = 'sent'; sentAt.set(item.id, Date.now()); publishPending();
    } catch (error) {
      item.state = 'error'; item.error = error instanceof Error ? error.message : '发送失败'; publishPending();
      throw error;
    }
  }
  let draining = false;
  /** The head of each idle Agent's queue is sent once; a running Agent keeps its queue. */
  async function drainPending() {
    if (draining) return;
    draining = true;
    try {
      const current = snapshot();
      for (const [agentId, list] of pending) {
        const target = current.agents.find(agent => agent.id === agentId && !agent.parentAgentId);
        if (!target || !['idle', 'done'].includes(target.status)) continue;
        const item = list.find(entry => entry.state === 'queued');
        if (!item) continue;
        try { await deliver(target, item); } catch { /* the row keeps the error */ }
        break;
      }
    } finally { draining = false; }
  }
  /** A sent row leaves once its text is in the transcript, or after the fallback window. */
  function prunePending() {
    const current = source.snapshot();
    let changed = false;
    for (const [agentId, list] of pending) {
      const users = current.messages.filter(message => message.agentId === agentId && message.role === 'user').slice(-20);
      const kept = list.filter(item => {
        if (item.state !== 'sent') return true;
        const landed = users.some(message => message.blocks.some(block => block.type === 'text' && block.text.includes(item.text)));
        if (!landed && Date.now() - (sentAt.get(item.id) ?? 0) <= 8000) return true;
        sentAt.delete(item.id); return false;
      });
      if (kept.length !== list.length) changed = true;
      if (kept.length) pending.set(agentId, kept); else pending.delete(agentId);
    }
    if (changed) publishPending();
  }
  source.on('change', () => { prunePending(); void drainPending(); });
  function originAllowed(origin: string | undefined, host: string) { return !origin || origin === `http://${host}` || origin === `https://${host}` || allowedOrigins.has(origin); }
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY');
    reply.header('Set-Cookie', 'bh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    if (!originAllowed(request.headers.origin, request.headers.host ?? '')) fail('请求来源未授权', 403);
    if (request.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
      if (request.url.split('?')[0] === '/api/auth') return;
      if (!equal(request.headers.authorization ?? '', `Bearer ${token}`)) fail('请使用本地访问令牌登录', 401);
      if (!['GET', 'HEAD'].includes(request.method) && !equal(String(request.headers['x-csrf-token'] ?? ''), csrf)) fail('请求校验失败，请刷新后重试', 403);
    }
  });
  app.setErrorHandler((caught, _request, reply) => {
    const error = caught as Error & { statusCode?: number; expose?: boolean };
    const status = error.statusCode ?? 500;
    const raw = error.message || '';
    const message = status < 500 || error.expose
      ? raw
      : /timed out|timeout/i.test(raw)
        ? '操作超时，请稍后重试。'
        : /disconnected|connection failed|socket/i.test(raw)
          ? '连接已断开，请稍后重试。'
          : '操作未完成，请稍后重试。';
    reply.code(status).send({ error: message });
  });
  app.post('/api/auth', async request => { if (!equal(text(object(request.body).token, 256), token)) fail('访问令牌不正确', 401); return { csrf }; });
  app.get('/api/session', async () => ({ csrf }));
  app.post('/api/logout', async () => ({ ok: true }));
  app.post('/api/events-ticket', async () => {
    for (const [key, expires] of tickets) if (expires <= Date.now()) tickets.delete(key);
    if (tickets.size >= 64) fail('实时连接请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex'); tickets.set(ticket, Date.now() + 30000); return { ticket };
  });
  app.get('/api/state', async () => { await source.refreshFresh(); return snapshot(); });
  app.get('/api/diagnostics', async () => ({ runtime: snapshot().runtime, capabilities, activeRuns: snapshot().runs.filter(r => ['running', 'queued'].includes(r.status)).length, node: process.version, version: '0.2.0', persistence: '界面偏好；无会话或消息存储' }));
  app.get('/api/settings', async () => ({ browserOrigins: browsers.allowedOrigins, previewScope: settings.settings.previewScope ?? 'project' }));
  app.patch('/api/settings', async request => {
    const body = object(request.body);
    // Partial updates: the settings page saves one section without clobbering the other.
    const origins = body.browserOrigins === undefined ? undefined : browsers.validateOrigins(body.browserOrigins);
    const scope = body.previewScope === undefined ? undefined : previewScope(body.previewScope);
    const patch: AppSettings = {};
    if (origins) patch.browserOrigins = origins;
    if (scope) patch.previewScope = scope;
    if (Object.keys(patch).length) await settings.update(patch);
    if (origins) browsers.applyOrigins(origins);
    return { browserOrigins: browsers.allowedOrigins, previewScope: settings.settings.previewScope ?? 'project' };
  });
  app.post('/api/runtime/refresh', async () => { await source.refreshFresh(); return { capabilities, runtime: snapshot().runtime }; });
  app.get('/api/workspaces', async () => { await source.refreshFresh(); return { workspaces: source.workspaces() }; });
  app.get<{ Querystring: { path?: string } }>('/api/directories', async request => listDirectories(request.query.path, roots));
  app.get<{ Querystring: { path?: string } }>('/api/project-info', async request => {
    const path = await validateProjectPath(text(request.query.path, 4096).trim(), roots);
    const name = snapshot().projects.find(p => p.path === path)?.name || basename(path) || path;
    return { path, name };
  });
  function project(id: string) { const value = snapshot().projects.find(p => p.id === id); if (!value) fail('项目不存在或已关闭', 404); return value; }
  function panel(id: string) { const value = snapshot().panels.find(p => p.id === id); if (!value) fail('会话不存在或已关闭', 404); return value; }
  function agent(id: string) { const value = snapshot().agents.find(a => a.id === id && !a.parentAgentId); if (!value) fail('Agent 不存在或已退出', 404); return value; }
  async function ready() { await source.refreshFresh(); if (snapshot().runtime.status !== 'ready') fail('Herdr 尚未连接，请确认 Herdr 正在运行', 503); }
  app.post('/api/projects', async request => {
    const path = await validateProjectPath(text(object(request.body).path, 4096).trim(), roots); await ready();
    const existing = snapshot().projects.find(p => p.path === path);
    if (existing) {
      const tab = snapshot().panels.find(p => p.id === preferences.ui.lastPanels[existing.id]) ?? snapshot().panels.find(p => p.projectId === existing.id);
      if (tab) await source.updateUi({ activePanelId: tab.id, lastPanels: { [existing.id]: tab.id } });
      return { project: existing, panel: tab };
    }
    const created = await transport.call<any>('workspace.create', { cwd: path, label: basename(path), focus: false });
    await source.refreshFresh();
    const value = project(created.workspace.workspace_id), tab = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: tab.id, lastPanels: { [value.id]: tab.id }, collapsed: preferences.ui.collapsed.filter(id => id !== value.id) });
    return { project: value, panel: tab };
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/panels', async request => {
    await ready(); const owner = project(request.params.id);
    const created = await transport.call<any>('tab.create', { workspace_id: owner.id, cwd: owner.path || null, focus: false });
    await source.refreshFresh(); const value = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: value.id, lastPanels: { [owner.id]: value.id }, collapsed: preferences.ui.collapsed.filter(id => id !== owner.id) }); return value;
  });
  app.delete<{ Params: { id: string } }>('/api/panels/:id', async request => {
    await ready(); const tab = panel(request.params.id);
    if (snapshot().panels.filter(item => item.projectId === tab.projectId).length <= 1) fail('每个项目至少保留一个 Panel');
    const agents = snapshot().agents.filter(agent => agent.panelId === tab.id);
    if (agents.some(agent => ['running', 'queued'].includes(agent.status)) && object(request.body).force !== true) fail('这个 Panel 中的 Agent 正在运行，关闭会终止其中的进程，请先确认', 409);
    await transport.call('tab.close', { tab_id: tab.id });
    let dropped = false;
    for (const agent of agents) {
      for (const item of pending.get(agent.id) ?? []) sentAt.delete(item.id);
      if (pending.delete(agent.id)) dropped = true;
    }
    if (dropped) publishPending();
    await source.refreshFresh();
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/projects/:id', async request => {
    await ready(); const owner = project(request.params.id);
    if (snapshot().projects.length <= 1) fail('至少保留一个项目');
    const tabIds = new Set(snapshot().panels.filter(p => p.projectId === owner.id).map(p => p.id));
    if (snapshot().agents.some(a => tabIds.has(a.panelId) && ['running', 'queued'].includes(a.status)) && object(request.body).force !== true) fail('项目中有 Agent 正在运行，关闭会终止其中的进程，请先确认', 409);
    await transport.call('workspace.close', { workspace_id: owner.id, close_group: false }); await source.refreshFresh(); return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/panels/:id/agents', async request => {
    await ready(); const tab = panel(request.params.id), owner = project(tab.projectId), kind = text(object(request.body).kind, 50);
    const cap = capabilities.find(c => c.kind === kind); if (!cap?.available) fail(cap?.reason || '这个 Agent 当前不可用', 503);
    if (startingAgents.has(tab.id)) fail('正在当前会话启动 Agent，请稍候', 409);
    startingAgents.add(tab.id);
    try {
      const existing = snapshot().agents.find(a => a.panelId === tab.id && a.kind === kind && !a.parentAgentId);
      if (existing) { await source.updateUi({ panels: { [tab.id]: { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[tab.id], activeAgentId: existing.id } } }); return existing; }
      let pane = source.raw?.panes.find(p => p.tab_id === tab.id && !p.agent);
      if (!pane) {
        const target = source.raw?.panes.find(p => p.tab_id === tab.id); if (!target) fail('当前标签页没有可用的终端面板');
        const split = await transport.call<any>('pane.split', { target_pane_id: target.pane_id, direction: 'right', cwd: owner.path || null, focus: false }); pane = split.pane;
      }
      const params = { name: `web-${kind}-${randomUUID().slice(0, 8)}`, kind, pane_id: pane!.pane_id, timeout_ms: 30000 };
      const shellDeadline = Date.now() + 3500;
      let result: any;
      for (;;) {
        try { result = await transport.call<any>('agent.start', params, 35000); break; }
        catch (error) {
          // This Herdr rejection happens before spawning. Only wait for a new shell to finish startup.
          // Timeouts, broken connections and all other uncertain results are never retried.
          if (!(error instanceof Error) || !/not an available shell/.test(error.message) || Date.now() >= shellDeadline) throw error;
          await new Promise(resolve => setTimeout(resolve, 250));
          await source.refreshFresh();
          if (snapshot().agents.some(a => a.id === params.pane_id)) fail('这个终端面板已被其他 Agent 占用，请刷新后重试', 409);
        }
      }
      await source.refreshFresh();
      const projectionDeadline = Date.now() + 3000;
      while (!snapshot().agents.some(a => a.id === result.agent.pane_id) && Date.now() < projectionDeadline) {
        await new Promise(resolve => setTimeout(resolve, 150));
        await source.refreshFresh();
      }
      const value = agent(result.agent.pane_id);
      await source.updateUi({ panels: { [tab.id]: { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[tab.id], activeAgentId: value.id } } }); return value;
    } finally { startingAgents.delete(tab.id); }
  });
  app.patch('/api/ui', async request => {
    const input = object(request.body), patch: Partial<UiState> = {};
    if (typeof input.activePanelId === 'string') { const value = panel(input.activePanelId); patch.activePanelId = value.id; patch.lastPanels = { [value.projectId]: value.id }; }
    if (Array.isArray(input.collapsed) && input.collapsed.every(v => typeof v === 'string')) patch.collapsed = input.collapsed;
    if (input.panels) {
      patch.panels = {};
      for (const [id, raw] of Object.entries(object(input.panels))) {
        if (!snapshot().panels.some(p => p.id === id)) continue;
        const value = object(raw), previous = { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[id] };
        const next: PanelUi = { ...previous };
        if (typeof value.activeAgentId === 'string' && snapshot().agents.some(a => a.id === value.activeAgentId && a.panelId === id && !a.parentAgentId)) next.activeAgentId = value.activeAgentId;
        if (typeof value.toolOpen === 'boolean') next.toolOpen = value.toolOpen;
        if (['browser', 'files', 'subagents'].includes(String(value.toolTab))) next.toolTab = value.toolTab as PanelUi['toolTab'];
        if (typeof value.toolWidth === 'number' && Number.isFinite(value.toolWidth)) next.toolWidth = Math.min(720, Math.max(280, value.toolWidth));
        for (const key of ['selectedFile', 'browserUrl', 'viewport'] as const) if (typeof value[key] === 'string') next[key] = text(value[key], 4096);
        if (typeof value.zoom === 'number' && [50, 75, 100, 125, 150].includes(value.zoom)) next.zoom = value.zoom;
        patch.panels[id] = next;
      }
    }
    if (input.drafts) { patch.drafts = {}; for (const [id, raw] of Object.entries(object(input.drafts))) { if (!snapshot().agents.some(a => a.id === id)) continue; const draft = object(raw); patch.drafts[id] = { text: text(draft.text, 100000), contexts: Array.isArray(draft.contexts) ? draft.contexts.filter((v): v is string => typeof v === 'string').slice(0, 20) : [] }; } }
    if (Array.isArray(input.suggestionsDismissed)) patch.suggestionsDismissed = input.suggestionsDismissed.filter((v): v is string => typeof v === 'string');
    return source.updateUi(patch);
  });
  app.patch('/api/agents/:id', async () => fail('模型与推理设置请在 Herdr 中调整', 409));
  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/agents/:id/history', async request => {
    const before = Number(request.query.before);
    if (!Number.isSafeInteger(before) || before <= 0) fail('历史游标无效');
    return source.historyPage(request.params.id, before);
  });
  app.post<{ Params: { id: string } }>('/api/agents/:id/messages', async request => {
    const input = object(request.body), content = text(input.content, 100000).trim(), requestId = text(input.requestId, 128); if (!content || !requestId) fail('消息内容不能为空');
    const digest = createHash('sha256').update(JSON.stringify([request.params.id, content, input.contexts])).digest('hex');
    for (const [id, value] of submissions) if (value.expires <= Date.now()) submissions.delete(id);
    const previous = submissions.get(requestId); if (previous) { if (previous.hash !== digest) fail('这次发送与之前的请求冲突，请重试', 409); return previous.result; }
    const result = (async () => {
      await ready(); const target = agent(request.params.id);
      if (target.inputReady === false && target.status !== 'queued') fail(target.readOnlyReason || '这个 Agent 暂时不能接收消息', 409);
      const owner = project(panel(target.panelId).projectId);
      const paths = Array.isArray(input.contexts) ? input.contexts.map(p => text(p, 4096)).slice(0, 20) : [];
      for (const path of paths) await readProjectFile(await validateProjectPath(owner.path, roots), path);
      const item: PendingMessage = { id: randomUUID(), agentId: target.id, panelId: target.panelId, text: content, contexts: paths, state: 'queued', createdAt: new Date().toISOString() };
      const list = pending.get(target.id) ?? []; list.push(item); pending.set(target.id, list);
      publishPending();
      await drainPending();
      if (item.state === 'error') { removePending(target.id, item.id); fail('消息提交结果未确认，请先在 Herdr 中查看，避免重复发送。', 502); }
      return { ok: true, pendingId: item.id, queued: item.state === 'queued' };
    })();
    submissions.set(requestId, { hash: digest, result, expires: Date.now() + 300000 }); return result;
  });
  // Send now: hand a queued message to an Agent that is still busy, instead of waiting for idle.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/send', async request => {
    await ready(); const target = agent(request.params.id);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'sent') return { ok: true };
    try { await deliver(target, item); }
    catch (error) { fail(`消息未发送：${error instanceof Error ? error.message : '请重试'}`, 502); }
    await source.refreshFresh(); return { ok: true };
  });
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/discard', async request => {
    await ready(); const target = agent(request.params.id);
    const list = pending.get(target.id) ?? [];
    const index = list.findIndex(entry => entry.id === request.params.pendingId);
    if (index < 0) fail('消息不在队列中', 404);
    if (list[index].state === 'sending') fail('消息正在发送', 409);
    sentAt.delete(list[index].id); list.splice(index, 1);
    if (list.length) pending.set(target.id, list); else pending.delete(target.id);
    publishPending(); return { ok: true };
  });
  // Blocked Agents only accept terminal input; agent.prompt is rejected with agent_blocked.
  const answerKeys = new Set(['enter', 'esc', 'tab', 'space', 'up', 'down', 'left', 'right', 'y', 'n', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  /** Claude navigates its question menu with arrows; the cursor row is the only reliable anchor. */
  async function questionMenu(paneId: string): Promise<{ current: number; count: number; custom?: number } | null> {
    // recent_unwrapped is rejected while the Agent is not idle; the visible screen is the only source.
    const read = await transport.call<any>('agent.read', { target: paneId, source: 'visible', format: 'text', strip_ansi: true });
    const screen = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
    const rows = screen.split('\n').map(line => {
      const match = /^\s*([❯›>])?\s*(\d+)\.\s+(.+)$/.exec(line);
      return match ? { selected: !!match[1], index: Number(match[2]) - 1, label: match[3].trim() } : null;
    }).filter((row): row is { selected: boolean; index: number; label: string } => !!row).slice(-20);
    const special = rows.findIndex(row => /^(?:Type something\.?|Chat about this)$/i.test(row.label));
    const options = special >= 0 ? rows.slice(0, special) : rows;
    const selected = options.find(row => row.selected);
    if (!selected) return null;
    const custom = special >= 0 && /^Type something\.?$/i.test(rows[special].label) ? rows[special].index : undefined;
    return { current: selected.index, count: options.length, ...(custom === undefined ? {} : { custom }) };
  }
  const moves = (delta: number) => Array.from({ length: Math.abs(delta) }, () => delta > 0 ? 'down' : 'up');
  app.post<{ Params: { id: string } }>('/api/agents/:id/input', async request => {
    const input = object(request.body);
    const raw = input.keys === undefined ? [] : Array.isArray(input.keys) ? input.keys : fail('按键格式不正确');
    const keys = raw.filter((key): key is string => typeof key === 'string' && answerKeys.has(key));
    if (keys.length !== raw.length) fail('包含不支持的按键');
    const answer = typeof input.text === 'string' ? input.text : '';
    if (answer.length > 5000) fail('回答内容过长');
    const option = input.option;
    if (option !== undefined && (!Number.isInteger(option) || (option as number) < 0)) fail('选项无效');
    if (!keys.length && !answer.trim() && option === undefined) fail('没有可发送的回答');
    await ready(); const target = agent(request.params.id);
    if (!target.pendingInput) fail('Agent 当前不在等待回答', 409);
    if (option !== undefined) {
      const menu = await questionMenu(target.id);
      if (!menu) fail('没有定位到等待回答的选项，请在终端中处理', 409);
      if ((option as number) >= menu.count) fail('选项超出范围');
      await transport.call('agent.send_keys', { target: target.id, keys: [...moves((option as number) - menu.current), 'enter'] });
    } else if (answer.trim()) {
      // Typing into the menu itself does nothing: open the custom answer row, clear its draft, then type.
      const menu = await questionMenu(target.id);
      if (menu?.custom !== undefined) {
        await transport.call('agent.send_keys', { target: target.id, keys: [...moves(menu.custom - menu.current), 'enter'] });
        await transport.call('agent.send_keys', { target: target.id, keys: ['ctrl+k', 'ctrl+u'] });
      }
      await transport.call('pane.send_text', { pane_id: target.id, text: answer }); await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
    }
    else await transport.call('agent.send_keys', { target: target.id, keys });
    await source.refreshFresh(); return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/stop', async request => {
    const runId = request.params.id;
    for (const [id, value] of stoppingRuns) if (value.expires <= Date.now()) stoppingRuns.delete(id);
    const pending = stoppingRuns.get(runId); if (pending) return pending.result;
    const result = (async () => {
      await ready(); const run = snapshot().runs.find(r => r.id === runId); if (!run) fail('运行状态已变化，请刷新后重试', 404);
      if (!['running', 'queued'].includes(run.status)) return { ok: true, alreadySettled: true };
      agent(run.agentId); await transport.call('agent.send_keys', { target: run.agentId, keys: ['ctrl+c'] }); await source.refreshFresh(); return { ok: true };
    })();
    stoppingRuns.set(runId, { result, expires: Date.now() + 30000 }); return result;
  });
  app.post('/api/runs/:id/retry', async () => fail('请先在 Herdr 中确认上一条消息是否已发送，再决定是否重试。工作台不会自动重发。', 409));
  async function fileRoot(id: string) { return validateProjectPath(project(id).path, roots); }
  const fileAccess = () => ({ scope: settings.settings.previewScope ?? 'project', allowedRoots: roots });
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/files', async request => listFiles(await fileRoot(request.params.id), request.query.path ?? ''));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/file', async request => readProjectFile(await fileRoot(request.params.id), request.query.path ?? '', fileAccess()));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/preview', async request => getFilePreview(await fileRoot(request.params.id), request.query.path ?? '', fileAccess()));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/asset', async (request, reply) => { const asset = await readProjectAsset(await fileRoot(request.params.id), request.query.path ?? '', fileAccess()); reply.header('Content-Security-Policy', "sandbox; default-src 'none'").header('Content-Disposition', 'inline'); return reply.type(asset.mime).send(asset.buffer); });
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/projects/:id/search', async request => searchFiles(await fileRoot(request.params.id), request.query.q ?? ''));
  app.post<{ Params: { id: string } }>('/api/browser/:id/preview', async request => {
    panel(request.params.id); const input = object(request.body), viewport = object(input.viewport), url = text(input.url, 4096);
    try { const value = new URL(url), address = app.server.address(); if (typeof address === 'object' && address && Number(value.port || (value.protocol === 'https:' ? 443 : 80)) === address.port) fail('不能在预览中打开工作台自身'); } catch (error) { if (error instanceof Error && 'statusCode' in error) throw error; fail('请输入有效的项目地址'); }
    return browsers.preview(request.params.id, { url, viewport: { width: Number(viewport.width), height: Number(viewport.height) }, scrollY: input.scrollY === undefined ? undefined : Number(input.scrollY) });
  });
  if (options.staticDir) {
    const root = resolve(options.staticDir);
    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith('/api/')) return reply.code(404).send({ error: '接口不存在' });
      if (!['GET', 'HEAD'].includes(request.method)) return reply.code(405).send({ error: '请求方法不支持' });
      const path = resolve(root, `.${decodeURIComponent(request.url.split('?')[0])}`); if (path !== root && !path.startsWith(root + sep)) return reply.code(404).send();
      let file = path; try { if (!(await stat(file)).isFile()) file = join(root, 'index.html'); } catch { if (request.url.startsWith('/assets/')) return reply.code(404).send({ error: '页面版本已更新，请刷新工作台' }); file = join(root, 'index.html'); }
      reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' blob: ws: wss:; font-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
      const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
      // Hashed assets may cache forever; the HTML must revalidate so a new build is picked up.
      reply.header('Cache-Control', extname(file) === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable');
      try { return reply.type(mime[extname(file)] || 'application/octet-stream').send(await readFile(file)); } catch { return reply.code(503).type('text/plain').send('工作台前端尚未构建，请联系管理员。'); }
    });
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  app.server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost'), ticket = url.searchParams.get('ticket') ?? '', expires = tickets.get(ticket) ?? 0; tickets.delete(ticket);
    if (url.pathname !== '/api/events' || expires <= Date.now() || !request.headers.origin || !originAllowed(request.headers.origin, request.headers.host ?? '')) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, peer => { peers.add(peer); peer.send(JSON.stringify({ type: 'reset', snapshot: snapshot(), seq: snapshot().seq })); peer.on('close', () => peers.delete(peer)); });
  });
  function broadcast(event: Record<string, unknown>) {
    const data = JSON.stringify({ ...event, seq: ++eventSeq });
    for (const peer of peers) if (peer.readyState === WebSocket.OPEN) peer.send(data);
  }
  const publish = (value: Snapshot) => {
    if (JSON.stringify(value.runtime) !== JSON.stringify(previousSnapshot.runtime) || JSON.stringify(value.capabilities) !== JSON.stringify(previousSnapshot.capabilities)) {
      eventSeq++; const data = JSON.stringify({ type: 'reset', snapshot: { ...value, seq: eventSeq }, seq: eventSeq });
      for (const peer of peers) if (peer.readyState === WebSocket.OPEN) peer.send(data);
    } else {
      for (const entity of ['projects', 'panels', 'agents', 'messages', 'runs'] as const) {
        const previous = new Map(previousSnapshot[entity].map(record => [record.id, record]));
        const current = new Set(value[entity].map(record => record.id));
        for (const record of value[entity]) if (JSON.stringify(record) !== JSON.stringify(previous.get(record.id))) broadcast({ type: 'upsert', entity, record });
        for (const id of previous.keys()) if (!current.has(id)) broadcast({ type: 'remove', entity, id });
      }
      if (JSON.stringify(value.ui) !== JSON.stringify(previousSnapshot.ui)) broadcast({ type: 'ui', ui: value.ui });
    }
    previousSnapshot = value;
  };
  source.on('change', publish);
  const keepalive = setInterval(() => { for (const peer of peers) if (peer.readyState === WebSocket.OPEN) peer.ping(); }, 20000); keepalive.unref();
  app.addHook('preClose', async () => { clearInterval(keepalive); source.close(); for (const peer of peers) peer.terminate(); tickets.clear(); });
  app.addHook('onClose', async () => { clearInterval(keepalive); source.close(); source.off('change', publish); wss.close(); await browsers.close(); });
  await source.start();
  return { app, source, token, csrf, snapshot };
}
