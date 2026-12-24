import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { setImmediate as immediate } from 'node:timers/promises';
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { createApp, type AppOptions } from './app.js';
import { VERSION } from './cli.js';
import { HerdrClientError } from './herdr-client.js';
import { normalizeRelativePath } from './native-path.js';
import { canonicalRoots } from './trust.js';
import { PushService } from './push.js';
import { projectIdForPath, type HerdrPane, type HerdrTransport, type NativeSnapshot } from './herdr-service.js';
import type { Agent, AgentCapability, AgentPrompt, ArchivedProject, LocationsResponse, Message, Panel, Project, Session, SlashCommand, Snapshot, StateEvent } from '../shared/types.js';
import { TerminalPaneSessions, type TerminalClient } from './terminal-sessions.js';
import {
  decodeBinaryTerminalOutput,
  encodeBinaryTerminalOutput,
  TERMINAL_BINARY_OUTPUT_TAG,
  type TerminalCapabilities,
  type TerminalGrid,
} from '../shared/terminal-pane.js';
import type { TerminalScrollRequest } from '../shared/terminal-scroll.js';
import { codexTerminalPrompt } from './agents/codex/prompt.js';
import { piTrustPrompt } from './agents/pi/prompt.js';
import { applyEvent } from '../src/state.js';

// Push fixtures use a placeholder provider host; keep it explicitly allowed.
process.env.BETTER_HERDR_PUSH_HOSTS = 'push.example.com';
const validP256dh = pushKeys().p256dh;
const validAuth = pushKeys().auth;
const validP256dh2 = pushKeys().p256dh;
const validAuth2 = pushKeys().auth;

function pushKeys(): { p256dh: string; auth: string } {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  return {
    p256dh: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, 'base64url'),
      Buffer.from(jwk.y, 'base64url'),
    ]).toString('base64url'),
    auth: Buffer.alloc(16).toString('base64url'),
  };
}

const W1 = 'herdr-workspace-one', W2 = 'herdr-workspace-two';
const T1 = 'herdr-tab-one', T2 = 'herdr-tab-two', A1 = 'herdr-pane-agent';
/** Claude's prompt box between its two rules; typed text carries a foreground color, as in the TUI. */
const EMPTY_CLAUDE_BOX = '────────────────────────────────\n❯ \n────────────────────────────────\n';
const claudeBox = (text: string) => `────────────────────────────────\n❯ \x1b[37m${text}\x1b[0m\n────────────────────────────────\n`;
const capability: AgentCapability = { kind: 'claude', name: 'Claude Code', available: true, models: [{ id: '', name: 'CLI 默认' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'gpt-6-sol', name: 'GPT-6-Sol' }], reasoning: ['', 'low', 'high'], commands: [], supportsSubagents: true };
type Rpc = { method: string; params: Record<string, unknown>; timeoutMs?: number };

class FakeHerdr extends EventEmitter implements HerdrTransport {
  connected = true;
  closeCalls = 0;
  calls: Rpc[] = [];
  output = new Map<string, string>();
  /** Terminal scroll fixtures for `pane.get` / `pane.scroll`, keyed by pane id. */
  terminalScrolls = new Map<string, { offset_from_bottom: number; max_offset_from_bottom: number; viewport_rows: number }>();
  terminalScrollErrors = new Map<string, Error>();
  /** Failures applied only to `pane.scroll`, so a test can keep `pane.get` healthy. */
  terminalScrollWriteErrors = new Map<string, Error>();
  /** Holds a `pane.get` read so a test can prove scroll ordering around the initial state. */
  terminalScrollGate?: () => Promise<void>;
  onStart?: (params: Record<string, unknown>) => void | Promise<void>;
  /** Test-only gate at the start of workspace.create; tests can hold a restore mid-flight. */
  onCreate?: (params: Record<string, unknown>) => void | Promise<void>;
  onPrompt?: (params: Record<string, unknown>) => unknown | Promise<unknown>;
  onRead?: (params: Record<string, unknown>) => void | Promise<void>;
  onSendText?: (params: Record<string, unknown>) => void | Promise<void>;
  /** Lets a test advance the visible menu after a key, the way a real TUI redraws. */
  onSendKeys?: (params: Record<string, unknown>) => void | Promise<void>;
  /** Test-only branch labels for worktree workspaces; Herdr reports branches in worktree.list, not the snapshot. */
  worktreeBranches = new Map<string, string>();
  /** Test-only: holds session reads so a test can prove a route does not wait for a refresh. */
  snapshotGate?: Promise<void>;
  dirtyWorktrees = new Set<string>();
  /** Herdr keeps git worktree metadata across a workspace close; reopening the checkout gets it back. */
  closedWorktrees = new Map<string, NonNullable<NativeSnapshot['workspaces'][number]['worktree']>>();
  /** Branch reported by worktree.list for a checkout whose anchor was closed. */
  closedWorktreeBranches = new Map<string, string>();
  private serial = 0;
  constructor(readonly native: NativeSnapshot) { super(); }
  callsFor(method: string) { return this.calls.filter(call => call.method === method); }
  close() { this.closeCalls++; this.connected = false; }
  async call<T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    assert.ok(this.connected, 'The application must not use a closed transport');
    this.calls.push({ method, params: structuredClone(params), timeoutMs });
    let result: unknown;
    switch (method) {
      case 'session.snapshot':
        if (this.snapshotGate) await this.snapshotGate;
        result = { snapshot: structuredClone({ ...this.native, agents: this.native.panes.filter(pane => pane.agent) }) };
        break;
      case 'agent.read': {
        await this.onRead?.(params);
        const pane = this.native.panes.find(item => item.pane_id === String(params.target));
        const raw = this.output.get(String(params.target)) || '';
        // A Claude pane always has an input box in an idle TUI. An unset fixture screen would
        // otherwise look unreadable to the send gate and block every existing send test.
        result = { read: { text: raw === '' && params.format === 'ansi' && pane?.agent === 'claude' ? EMPTY_CLAUDE_BOX : raw } };
        break;
      }
      case 'pane.list': result = { panes: this.native.panes.map(pane => ({ pane_id: pane.pane_id })) }; break;
      case 'pane.get': {
        const paneId = String(params.pane_id);
        await this.terminalScrollGate?.();
        const failure = this.terminalScrollErrors.get(paneId);
        if (failure) throw failure;
        const pane = this.native.panes.find(item => item.pane_id === paneId);
        const scroll = this.terminalScrolls.get(paneId);
        result = { type: 'pane_info', pane: { pane_id: paneId, ...(pane?.agent ? { agent: pane.agent } : {}), scroll: scroll ? { ...scroll } : null } };
        break;
      }
      case 'pane.scroll': {
        const paneId = String(params.pane_id);
        const failure = this.terminalScrollWriteErrors.get(paneId) ?? this.terminalScrollErrors.get(paneId);
        if (failure) throw failure;
        const scroll = this.terminalScrolls.get(paneId);
        assert.ok(scroll, 'pane.scroll must address a pane with a configured scroll fixture');
        scroll.offset_from_bottom = Number(params.offset_from_bottom);
        result = { type: 'pane_info', pane: { pane_id: paneId, scroll: { ...scroll } } };
        break;
      }
      case 'workspace.create': {
        await this.onCreate?.(params);
        const suffix = ++this.serial, workspace: NativeSnapshot['workspaces'][number] = { workspace_id: `herdr-workspace-created-${suffix}`, label: String(params.label), active_tab_id: `herdr-tab-created-${suffix}` };
        // Herdr attaches repo metadata lazily; a checkout it already knew gets it back on reopen.
        const known = this.closedWorktrees.get(String(params.cwd));
        if (known) workspace.worktree = structuredClone(known);
        const tab = { tab_id: workspace.active_tab_id!, workspace_id: workspace.workspace_id, label: 'Native tab', number: 1 };
        const pane: HerdrPane = { pane_id: `herdr-pane-created-${suffix}`, workspace_id: workspace.workspace_id, tab_id: tab.tab_id, cwd: String(params.cwd), agent_status: 'idle' };
        this.native.workspaces.push(workspace); this.native.tabs.push(tab); this.native.panes.push(pane);
        result = { workspace, tab, pane }; break;
      }
      case 'tab.create': {
        const suffix = ++this.serial, tab = { tab_id: `herdr-tab-added-${suffix}`, workspace_id: String(params.workspace_id), label: 'Native added tab', number: this.native.tabs.length + 1 };
        const pane: HerdrPane = { pane_id: `herdr-pane-added-${suffix}`, workspace_id: tab.workspace_id, tab_id: tab.tab_id, cwd: String(params.cwd), agent_status: 'idle' };
        this.native.tabs.push(tab); this.native.panes.push(pane); result = { tab, pane }; break;
      }
      case 'pane.split': {
        const target = this.native.panes.find(pane => pane.pane_id === params.target_pane_id);
        assert.ok(target, 'Split must address a real fixture pane');
        const pane: HerdrPane = { ...target, pane_id: `herdr-pane-split-${++this.serial}`, cwd: String(params.cwd), agent: undefined, agent_session: undefined, agent_status: 'idle' };
        this.native.panes.push(pane); result = { pane }; break;
      }
      case 'agent.start': {
        await this.onStart?.(params);
        const pane = this.native.panes.find(pane => pane.pane_id === params.pane_id);
        assert.ok(pane, 'Agent must start in an existing pane');
        assert.equal(pane.agent, undefined, 'Do not replace a running or existing Agent');
        Object.assign(pane, { agent: String(params.kind), agent_status: 'idle', interactive_ready: true, name: String(params.name), agent_session: { agent: String(params.kind), kind: 'id', source: 'fixture', value: `fixture-session-${pane.pane_id}` } });
        result = { agent: { pane_id: pane.pane_id } }; break;
      }
      case 'agent.prompt': result = this.onPrompt ? await this.onPrompt(params) : { ok: true }; break;
      case 'pane.send_text': await this.onSendText?.(params); result = { ok: true }; break;
      case 'agent.send_keys': {
        await this.onSendKeys?.(params);
        const pane = this.native.panes.find(pane => pane.pane_id === params.target);
        assert.ok(pane); pane.agent_status = 'idle'; pane.interactive_ready = true; result = { ok: true }; break;
      }
      case 'workspace.focus': {
        const workspace = this.native.workspaces.find(item => item.workspace_id === params.workspace_id);
        if (!workspace) throw new HerdrClientError('workspace_not_found', 'workspace not found');
        result = { ok: true }; break;
      }
      case 'workspace.rename': {
        const workspace = this.native.workspaces.find(item => item.workspace_id === params.workspace_id);
        if (!workspace) throw new HerdrClientError('workspace_not_found', 'workspace not found');
        workspace.label = String(params.label);
        result = { workspace }; break;
      }
      case 'workspace.close': {
        const target = this.native.workspaces.find(workspace => workspace.workspace_id === params.workspace_id);
        const repoKey = target?.worktree?.repo_key;
        const linked = repoKey ? this.native.workspaces.filter(workspace => workspace.worktree?.repo_key === repoKey && workspace.workspace_id !== params.workspace_id) : [];
        if (!params.close_group && linked.length) throw new HerdrClientError('workspace_group_close_required', 'workspace has linked worktree workspaces');
        const workspaceIds = new Set([String(params.workspace_id), ...(params.close_group ? linked.map(workspace => workspace.workspace_id) : [])]);
        const tabs = new Set(this.native.tabs.filter(tab => workspaceIds.has(tab.workspace_id)).map(tab => tab.tab_id));
        // Native Herdr reattaches worktree metadata to a checkout reopened by path.
        for (const workspace of this.native.workspaces) {
          if (!workspaceIds.has(workspace.workspace_id) || !workspace.worktree?.checkout_path) continue;
          this.closedWorktrees.set(workspace.worktree.checkout_path, structuredClone(workspace.worktree));
          const branch = this.worktreeBranches.get(workspace.workspace_id);
          if (branch) this.closedWorktreeBranches.set(workspace.worktree.checkout_path, branch);
          this.worktreeBranches.delete(workspace.workspace_id);
        }
        this.native.workspaces = this.native.workspaces.filter(workspace => !workspaceIds.has(workspace.workspace_id));
        this.native.tabs = this.native.tabs.filter(tab => !tabs.has(tab.tab_id));
        this.native.panes = this.native.panes.filter(pane => !tabs.has(pane.tab_id));
        if (tabs.has(this.native.focused_tab_id || '')) this.native.focused_tab_id = this.native.tabs[0]?.tab_id;
        result = { ok: true }; break;
      }
      case 'pane.close': {
        assert.ok(this.native.panes.some(pane => pane.pane_id === params.pane_id), 'Close must address a real fixture pane');
        this.native.panes = this.native.panes.filter(pane => pane.pane_id !== params.pane_id);
        result = { ok: true }; break;
      }
      case 'worktree.list': result = this.listWorktrees(params); break;
      case 'worktree.create': result = this.makeWorktree(params, 'worktree_created'); break;
      case 'worktree.open': {
        const existing = this.native.workspaces.find(workspace => workspace.worktree?.is_linked_worktree
          && (params.path ? workspace.worktree.checkout_path === params.path : this.worktreeBranches.get(workspace.workspace_id) === params.branch));
        result = existing ? this.worktreeResult(existing, 'worktree_opened', true) : this.makeWorktree(params, 'worktree_opened');
        break;
      }
      case 'worktree.remove': {
        const workspace = this.native.workspaces.find(item => item.workspace_id === params.workspace_id);
        if (!workspace?.worktree) throw new HerdrClientError('not_linked_worktree', 'workspace is not a linked worktree');
        if (this.dirtyWorktrees.has(workspace.workspace_id) && params.force !== true) throw new HerdrClientError('dirty_worktree_requires_force', 'worktree has uncommitted changes');
        const tabs = new Set(this.native.tabs.filter(tab => tab.workspace_id === workspace.workspace_id).map(tab => tab.tab_id));
        this.native.workspaces = this.native.workspaces.filter(item => item.workspace_id !== workspace.workspace_id);
        this.native.tabs = this.native.tabs.filter(tab => !tabs.has(tab.tab_id));
        this.native.panes = this.native.panes.filter(pane => !tabs.has(pane.tab_id));
        result = { type: 'worktree_removed', workspace_id: workspace.workspace_id, path: workspace.worktree.checkout_path, forced: params.force === true };
        break;
      }
      case 'tab.close': {
        const panes = new Set(this.native.panes.filter(pane => pane.tab_id === params.tab_id).map(pane => pane.pane_id));
        this.native.tabs = this.native.tabs.filter(tab => tab.tab_id !== params.tab_id);
        this.native.panes = this.native.panes.filter(pane => !panes.has(pane.pane_id));
        if (this.native.focused_tab_id === params.tab_id) this.native.focused_tab_id = this.native.tabs[0]?.tab_id;
        result = { ok: true }; break;
      }
      case 'tab.focus': {
        assert.ok(this.native.tabs.some(tab => tab.tab_id === params.tab_id), 'Focus must address a real tab');
        this.native.focused_tab_id = String(params.tab_id);
        result = { ok: true }; break;
      }
      case 'tab.rename': {
        const tab = this.native.tabs.find(item => item.tab_id === params.tab_id);
        if (!tab) throw new HerdrClientError('workspace_not_found', 'tab not found');
        tab.label = String(params.label);
        result = { ok: true }; break;
      }
      default: throw new Error(`Unexpected native RPC: ${method}`);
    }
    return result as T;
  }
  private repoSource(params: Record<string, unknown>) {
    const cwd = typeof params.cwd === 'string' ? params.cwd : '';
    const workspace = this.native.workspaces.find(item => item.workspace_id === params.workspace_id)
      ?? this.native.workspaces.find(item => item.worktree?.checkout_path === cwd)
      // Real Herdr discovers the repository from any path inside it.
      ?? this.native.workspaces.find(item => {
        const root = item.worktree?.repo_root;
        return Boolean(root) && (cwd === root || cwd.startsWith(`${root}${sep}`));
      });
    if (workspace?.worktree) return workspace;
    const closed = cwd ? this.closedWorktrees.get(cwd) : undefined;
    if (closed) return { workspace_id: 'closed-worktree', worktree: closed };
    throw new HerdrClientError('worktree_list_failed', 'not a git repository');
  }
  private worktreeResult(workspace: NativeSnapshot['workspaces'][number], type: 'worktree_created' | 'worktree_opened', alreadyOpen: boolean) {
    const tab = this.native.tabs.find(item => item.workspace_id === workspace.workspace_id)!;
    const rootPane = this.native.panes.find(item => item.tab_id === tab.tab_id)!;
    return {
      type, ...(type === 'worktree_opened' ? { already_open: alreadyOpen } : {}),
      workspace, tab, root_pane: rootPane,
      worktree: {
        path: workspace.worktree!.checkout_path, branch: this.worktreeBranches.get(workspace.workspace_id) ?? 'feature',
        label: workspace.label, is_linked_worktree: true, is_detached: false, is_prunable: false, open_workspace_id: workspace.workspace_id,
      },
    };
  }
  private makeWorktree(params: Record<string, unknown>, type: 'worktree_created' | 'worktree_opened') {
    const source = this.repoSource(params);
    const suffix = ++this.serial;
    const branch = String(params.branch || `worktree/generated-${suffix}`);
    const path = String(params.path || join(source.worktree!.repo_root!, 'worktrees', branch.replace(/[\\/]+/g, '-')));
    const label = String(params.label || branch.replace(/[\\/]+/g, '-'));
    const workspace = {
      workspace_id: `herdr-workspace-worktree-${suffix}`, label, active_tab_id: `herdr-tab-worktree-${suffix}`,
      worktree: {
        repo_key: source.worktree!.repo_key, repo_name: source.worktree!.repo_name,
        repo_root: source.worktree!.repo_root, checkout_path: path, is_linked_worktree: true,
      },
    };
    const tab = { tab_id: workspace.active_tab_id, workspace_id: workspace.workspace_id, label: '1', number: this.native.tabs.length + 1 };
    const pane: HerdrPane = { pane_id: `herdr-pane-worktree-${suffix}`, workspace_id: workspace.workspace_id, tab_id: tab.tab_id, cwd: path, agent_status: 'idle' };
    this.native.workspaces.push(workspace); this.native.tabs.push(tab); this.native.panes.push(pane);
    this.worktreeBranches.set(workspace.workspace_id, branch);
    return { type, ...(type === 'worktree_opened' ? { already_open: false } : {}), workspace, tab, root_pane: pane, worktree: { path, branch, label, is_linked_worktree: true, is_detached: false, is_prunable: false, open_workspace_id: workspace.workspace_id } };
  }
  private listWorktrees(params: Record<string, unknown>) {
    const source = this.repoSource(params);
    const repo = source.worktree!;
    const worktrees: Record<string, unknown>[] = this.native.workspaces.filter(workspace => workspace.worktree?.repo_key === repo.repo_key).map(workspace => ({
      path: workspace.worktree!.checkout_path,
      branch: this.worktreeBranches.get(workspace.workspace_id) ?? (workspace.worktree!.is_linked_worktree ? 'feature' : 'main'),
      label: workspace.label, is_linked_worktree: workspace.worktree!.is_linked_worktree,
      is_detached: false, is_prunable: false, open_workspace_id: workspace.workspace_id,
    }));
    // A closed anchor leaves the checkout on disk and in worktree.list, without an open workspace.
    for (const [path, meta] of this.closedWorktrees) {
      if (meta.repo_key !== repo.repo_key) continue;
      if (this.native.workspaces.some(workspace => workspace.worktree?.checkout_path === path)) continue;
      worktrees.push({
        path, branch: this.closedWorktreeBranches.get(path) ?? 'feature', label: basename(path),
        is_linked_worktree: true, is_detached: false, is_prunable: false,
      });
    }
    return {
      type: 'worktree_list',
      source: { repo_key: repo.repo_key, repo_name: repo.repo_name, repo_root: repo.repo_root, source_checkout_path: repo.checkout_path, source_workspace_id: source.workspace_id },
      worktrees,
    };
  }
}

async function setup(t: TestContext, legacy = false, readTranscript: AppOptions['readTranscript'] = async () => ({ messages: [], source: 'unavailable' }), extra: Partial<AppOptions> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-native-api-')));
  const dataDir = join(root, 'data');
  await mkdir(dataDir);
  for (const name of ['one', 'two', 'three']) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, 'hello.txt'), `hello ${name}`);
  }
  if (legacy) {
    const db = new DatabaseSync(join(dataDir, 'state.sqlite'));
    try {
      db.exec('CREATE TABLE records (entity TEXT, id TEXT, data TEXT); CREATE TABLE settings (key TEXT, data TEXT);');
      const insert = db.prepare('INSERT INTO records VALUES (?, ?, ?)');
      insert.run('projects', 'legacy-project', JSON.stringify({ id: 'legacy-project', name: 'LOCAL-LEGACY-PROJECT', path: join(root, 'three') }));
      insert.run('messages', 'legacy-message', JSON.stringify({ id: 'legacy-message', blocks: [{ type: 'text', text: 'LOCAL-LEGACY-MESSAGE' }] }));
      db.prepare('INSERT INTO settings VALUES (?, ?)').run('ui', JSON.stringify({ drafts: { [A1]: { text: 'LOCAL-LEGACY-DRAFT', contexts: [] } } }));
    } finally { db.close(); }
  }
  const native: NativeSnapshot = {
    version: 'fixture-herdr-1', protocol: 1, focused_tab_id: T1,
    workspaces: [{ workspace_id: W1, label: 'one', active_tab_id: T1 }, { workspace_id: W2, label: 'two', active_tab_id: T2 }],
    tabs: [{ tab_id: T1, workspace_id: W1, label: 'Original tab', number: 1 }, { tab_id: T2, workspace_id: W2, label: 'Second tab', number: 1 }],
    panes: [
      { pane_id: A1, workspace_id: W1, tab_id: T1, cwd: join(root, 'one'), agent: 'claude', agent_status: 'idle', interactive_ready: true, revision: 0, agent_session: { agent: 'claude', kind: 'id', source: 'fixture', value: 'fixture-original-session' } },
      { pane_id: 'herdr-pane-empty', workspace_id: W2, tab_id: T2, cwd: join(root, 'two'), agent_status: 'idle' },
    ], agents: [],
  };
  let herdr = new FakeHerdr(native);
  const transcriptCalls: unknown[] = [];
  const options: AppOptions = { dataDir, trustedRoots: [root], previewRoots: [root], token: 'fixture-access-token', capabilities: [capability, { ...capability, kind: 'codex', name: 'Codex' }, { ...capability, kind: 'pi', name: 'Pi' }],
    browserPaneDiscovery: async () => [],
    readTranscript: async (input, page) => { transcriptCalls.push(input); return readTranscript!(input, page); } };
  const peers = new Set<WebSocket>();
  let server: Awaited<ReturnType<typeof createApp>>;
  try { server = await createApp({ ...options, ...extra, herdr }); }
  catch (error) { herdr.close(); await rm(root, { recursive: true, force: true }); throw error; }
  t.after(async () => {
    for (const peer of peers) peer.terminate();
    try { await server.app.close(); } finally { await rm(root, { recursive: true, force: true }); }
  });
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>, headers: Record<string, string> = {}) => server.app.inject({ method, url, payload, headers: { authorization: `Bearer ${server.token}`, 'x-csrf-token': server.csrf, ...headers } });
  const pid = (name: string) => projectIdForPath(join(root, name));
  return { root, dataDir, peers, call, transcriptCalls, pid, get server() { return server; }, get herdr() { return herdr; },
    restart: async () => {
      const state = structuredClone(herdr.native);
      await server.app.close(); herdr = new FakeHerdr(state); server = await createApp({ ...options, ...extra, herdr });
    },
    socket: (url: string, origin?: string) => { const peer = new WebSocket(url, origin ? { headers: { origin } } : {}); peers.add(peer); return peer; },
  };
}

async function rejectedSocket(peer: WebSocket) {
  const [error] = await once(peer, 'error');
  assert.match(error.message, /401/);
}

/**
 * Listen on a throwaway port and subscribe to /api/events. Without `since` the
 * server sends the initial reset; a recent cursor replays only the missed frames.
 */
async function openEvents(f: Awaited<ReturnType<typeof setup>>, since?: number) {
  if (!f.server.app.server.listening) await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address(); assert.ok(address && typeof address === 'object', 'the app must listen on a real port');
  const origin = `http://127.0.0.1:${address.port}`;
  const ticket = await f.call('POST', '/api/events-ticket', {});
  assert.equal(ticket.statusCode, 200, ticket.body);
  const cursor = since === undefined ? '' : `&since=${since}`;
  const peer = f.socket(`ws://127.0.0.1:${address.port}/api/events?ticket=${ticket.json().ticket as string}${cursor}`, origin);
  const frames: StateEvent[] = [];
  peer.on('message', data => frames.push(JSON.parse(String(data)) as StateEvent));
  await once(peer, 'open');
  return { peer, frames, origin };
}

/** Push owns its own two files in the data directory; these tests assert app persistence only. */
async function dataDirFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter(name => !name.startsWith('push-')).sort();
}

function noNativeMutation(herdr: FakeHerdr) {
  assert.deepEqual(herdr.calls.filter(call => !['session.snapshot', 'agent.read', 'pane.list'].includes(call.method)), []);
}

test('Bearer, origin and CSRF protect native APIs; cookies and query tokens do not authorize', async t => {
  const f = await setup(t);
  for (const headers of [{}, { cookie: `bh_session=${f.server.token}` }, { authorization: 'Bearer wrong' }]) {
    assert.equal((await f.server.app.inject({ url: '/api/state', headers })).statusCode, 401);
  }
  assert.equal((await f.server.app.inject({ url: `/api/state?token=${f.server.token}` })).statusCode, 401);
  assert.equal((await f.server.app.inject({ method: 'POST', url: '/api/auth', payload: { token: 'wrong' } })).statusCode, 401);
  const auth = await f.server.app.inject({ method: 'POST', url: '/api/auth', payload: { token: f.server.token } });
  assert.equal(auth.statusCode, 200); assert.equal(auth.json().csrf, f.server.csrf);
  assert.match(String(auth.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await f.call('GET', '/api/state', undefined, { origin: 'https://untrusted.invalid' })).statusCode, 403);
  assert.equal((await f.call('POST', '/api/events-ticket', {}, { 'x-csrf-token': '' })).statusCode, 403);
  assert.equal((await f.call('POST', '/api/events-ticket', {}, { 'x-csrf-token': 'wrong' })).statusCode, 403);
  const session = await f.call('GET', '/api/session');
  assert.equal(session.statusCode, 200); assert.equal(session.json().csrf, f.server.csrf);
  assert.equal(session.headers['cache-control'], 'no-store');
  noNativeMutation(f.herdr);
});

test('diagnostics report the build version instead of a hardcoded one', async t => {
  const f = await setup(t);
  const response = await f.call('GET', '/api/diagnostics');
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().version, VERSION);
});

test('the public root certificate downloads without a bearer token', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-ca-')));
  const caPath = join(root, 'ca.crt');
  await writeFile(caPath, 'ROOT-CERTIFICATE');
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const f = await setup(t, false, async () => ({ messages: [], source: 'unavailable' }), { caCertPath: caPath });
  // A device fetching this has not logged in yet; only the public half is served.
  const response = await f.server.app.inject({ method: 'GET', url: '/api/ca.crt' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/x-x509-ca-cert');
  assert.match(String(response.headers['content-disposition']), /filename="better-herdr-ca\.crt"/);
  assert.equal(response.body, 'ROOT-CERTIFICATE');
});

test('a missing root certificate is a 404 instead of an empty download', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-ca-')));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const f = await setup(t, false, async () => ({ messages: [], source: 'unavailable' }), { caCertPath: join(root, 'absent.crt') });
  const response = await f.server.app.inject({ method: 'GET', url: '/api/ca.crt' });
  assert.equal(response.statusCode, 404);
  assert.match(response.json().error, /没有可下载的根证书/);
});

test('renaming a session updates the Herdr workspace label, and a panel keeps its own tab label', async t => {
  const f = await setup(t);
  const before = f.server.snapshot().sessions.find(item => item.id === W1)!;
  const renamed = await f.call('PATCH', `/api/sessions/${W1}`, { name: '  我的工作台  ' });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().session.title, '我的工作台');
  assert.deepEqual(f.herdr.callsFor('workspace.rename').map(call => call.params), [{ workspace_id: W1, label: '我的工作台' }]);
  assert.equal(f.herdr.native.workspaces.find(workspace => workspace.workspace_id === W1)?.label, '我的工作台', 'Herdr workspace 的 label 真的变了');
  const after = f.server.snapshot().sessions.find(item => item.id === W1)!;
  assert.equal(after.title, '我的工作台');
  assert.equal(after.projectId, before.projectId, '改名不改变会话所属项目');
  assert.equal(f.server.snapshot().projects.find(item => item.id === f.pid('one'))?.name, 'one', '项目名由路径派生，不随会话改名');

  assert.equal((await f.call('PATCH', `/api/sessions/${W1}`, { name: '   ' })).statusCode, 400, '空名称不能保存');
  assert.equal((await f.call('PATCH', `/api/sessions/${W1}`, { name: 'x'.repeat(81) })).statusCode, 400);
  assert.equal((await f.call('PATCH', `/api/sessions/${W1}`, { name: 'bad\u0007name' })).statusCode, 400);
  assert.equal((await f.call('PATCH', '/api/sessions/missing', { name: 'x' })).statusCode, 404);
  assert.equal(f.herdr.callsFor('workspace.rename').length, 1, '被拒绝的输入不能触发 Herdr 改名');

  const tabRenamed = await f.call('PATCH', `/api/panels/${T1}`, { name: '新的对话名' });
  assert.equal(tabRenamed.statusCode, 200, tabRenamed.body);
  assert.equal(tabRenamed.json().panel.title, '新的对话名');
  assert.deepEqual(f.herdr.callsFor('tab.rename').map(call => call.params), [{ tab_id: T1, label: '新的对话名' }]);
  assert.equal((await f.call('PATCH', `/api/panels/${T1}`, { name: '' })).statusCode, 400);

  await f.restart();
  assert.equal(f.server.snapshot().sessions.find(item => item.id === W1)?.title, '我的工作台', '重启后仍以 Herdr label 为准');
});

test('a project rename is a local display alias: the checkout, Herdr and sessions stay untouched', async t => {
  const f = await setup(t);
  const id = f.pid('one');
  const before = f.server.snapshot().projects.find(item => item.id === id)!;
  const renamed = await f.call('PATCH', `/api/projects/${id}`, { name: '  我的项目  ' });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().project.name, '我的项目');
  const after = f.server.snapshot().projects.find(item => item.id === id)!;
  assert.equal(after.name, '我的项目');
  assert.equal(after.path, before.path, '重命名不改磁盘路径');
  assert.equal(f.server.snapshot().sessions.find(item => item.projectId === id)?.title, 'one', '项目别名不影响工作区名');
  assert.equal(f.herdr.calls.some(call => /rename/.test(call.method)), false, '项目改名不调用 Herdr');
  assert.equal(f.server.snapshot().projects.find(item => item.id === f.pid('two'))?.name, 'two', '其他项目不受影响');

  assert.equal((await f.call('PATCH', `/api/projects/${id}`, { name: '   ' })).statusCode, 400, '空名称不能保存');
  assert.equal((await f.call('PATCH', `/api/projects/${id}`, { name: 'x'.repeat(81) })).statusCode, 400);
  assert.equal((await f.call('PATCH', `/api/projects/${id}`, { name: 'bad\u0007name' })).statusCode, 400);
  assert.equal((await f.call('PATCH', `/api/projects/${id}`, {})).statusCode, 400);
  assert.equal((await f.call('PATCH', '/api/projects/missing', { name: 'x' })).statusCode, 404);

  await f.restart();
  assert.equal(f.server.snapshot().projects.find(item => item.id === id)?.name, '我的项目', '重启后别名仍在');
});

test('preview settings validate, persist and survive restart', async t => {
  // The environment would otherwise decide pushProxyEnv and make this assertion host-dependent.
  const savedEnv = { proxy: process.env.BETTER_HERDR_PUSH_PROXY, https: process.env.HTTPS_PROXY, lower: process.env.https_proxy };
  delete process.env.BETTER_HERDR_PUSH_PROXY; delete process.env.HTTPS_PROXY; delete process.env.https_proxy;
  t.after(() => {
    if (savedEnv.proxy !== undefined) process.env.BETTER_HERDR_PUSH_PROXY = savedEnv.proxy;
    if (savedEnv.https !== undefined) process.env.HTTPS_PROXY = savedEnv.https;
    if (savedEnv.lower !== undefined) process.env.https_proxy = savedEnv.lower;
  });
  const f = await setup(t);
  const seeded = { trustedRoots: [f.root], previewRoots: [f.root] };
  assert.equal((await f.server.app.inject({ url: '/api/settings' })).statusCode, 401);
  assert.deepEqual((await f.call('GET', '/api/settings')).json(), { previewScope: 'project', pushProxy: '', pushProxyEnv: '', ...seeded });

  assert.equal((await f.server.app.inject({ method: 'PATCH', url: '/api/settings', payload: { previewScope: 'roots' }, headers: { authorization: `Bearer ${f.server.token}` } })).statusCode, 403);

  assert.equal((await f.call('PATCH', '/api/settings', { previewScope: 'everything' })).statusCode, 400);
  const scoped = await f.call('PATCH', '/api/settings', { previewScope: 'roots' });
  assert.equal(scoped.statusCode, 200);
  assert.deepEqual(scoped.json(), { previewScope: 'roots', pushProxy: '', pushProxyEnv: '', ...seeded });
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')), { ...seeded, previewScope: 'roots' });
  assert.deepEqual((await f.call('GET', '/api/settings')).json(), { previewScope: 'roots', pushProxy: '', pushProxyEnv: '', ...seeded });

  await f.restart();
  assert.deepEqual((await f.call('GET', '/api/settings')).json(), { previewScope: 'roots', pushProxy: '', pushProxyEnv: '', ...seeded });
});

test('the push proxy saves to settings and applies to delivery without a restart', async t => {
  const savedEnv = { proxy: process.env.BETTER_HERDR_PUSH_PROXY, https: process.env.HTTPS_PROXY, lower: process.env.https_proxy };
  delete process.env.BETTER_HERDR_PUSH_PROXY; delete process.env.HTTPS_PROXY; delete process.env.https_proxy;
  t.after(() => {
    if (savedEnv.proxy !== undefined) process.env.BETTER_HERDR_PUSH_PROXY = savedEnv.proxy;
    if (savedEnv.https !== undefined) process.env.HTTPS_PROXY = savedEnv.https;
    if (savedEnv.lower !== undefined) process.env.https_proxy = savedEnv.lower;
  });
  const dir = await mkdtemp(join(tmpdir(), 'bh-push-proxy-route-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const push = await PushService.create({ dataDir: dir, send: async () => undefined });
  const f = await setup(t, false, undefined, { push });

  assert.equal((await f.call('PATCH', '/api/settings', { pushProxy: 'socks5://127.0.0.1:6153' })).statusCode, 400, 'SOCKS 没有实现，明确拒绝');
  assert.equal((await f.call('PATCH', '/api/settings', { pushProxy: 'http://user:pass@127.0.0.1:6152' })).statusCode, 400, '代理凭据只能走环境变量');
  assert.equal((await f.call('PATCH', '/api/settings', { pushProxy: 'not a url' })).statusCode, 400);

  const saved = await f.call('PATCH', '/api/settings', { pushProxy: 'http://127.0.0.1:6152' });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().pushProxy, 'http://127.0.0.1:6152');
  assert.equal(push.proxyConfig?.host, '127.0.0.1', '保存后立即生效，不等重启');
  assert.equal(push.proxyConfig?.port, 6152);
  assert.equal(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')).pushProxy, 'http://127.0.0.1:6152');

  // An empty value clears the saved proxy and falls back to the environment.
  const cleared = await f.call('PATCH', '/api/settings', { pushProxy: '   ' });
  assert.equal(cleared.json().pushProxy, '');
  assert.equal(push.proxyConfig, null);
  assert.equal(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')).pushProxy, undefined);
});

test('the proxy check reports an unreachable proxy instead of pretending it works', async t => {
  const f = await setup(t);
  const saved = await f.call('PATCH', '/api/settings', { pushProxy: 'http://127.0.0.1:1' });
  assert.equal(saved.statusCode, 200, saved.body);
  const check = await f.call('POST', '/api/push/proxy/test', {});
  assert.equal(check.statusCode, 200, check.body);
  assert.equal(check.json().ok, false, '连不上的代理必须报失败');
  assert.equal(check.json().mode, 'proxy');
  assert.equal(typeof check.json().error, 'string');
});

test('WebSocket requires an authorized origin and single-use ticket; shutdown never stops Herdr Agents', { timeout: 5000 }, async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refresh();
  await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address(); assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`, events = `ws://127.0.0.1:${address.port}/api/events`;
  const ticket = async () => { const response = await f.call('POST', '/api/events-ticket', {}); assert.equal(response.statusCode, 200); return response.json().ticket as string; };
  await rejectedSocket(f.socket(`${events}?token=${f.server.token}`, origin));
  await rejectedSocket(f.socket(`${events}?ticket=${await ticket()}`));
  await rejectedSocket(f.socket(`${events}?ticket=${await ticket()}`, 'https://untrusted.invalid'));
  const key = await ticket(), url = `${events}?ticket=${key}`;
  const peer = f.socket(url, origin);
  const message = once(peer, 'message');
  await once(peer, 'open');
  const [frame] = await message, reset = JSON.parse(String(frame));
  assert.equal(reset.type, 'reset'); assert.equal(reset.snapshot.projects[0].id, f.pid('one'));
  await rejectedSocket(f.socket(url, origin));
  const closed = once(peer, 'close');
  await f.server.app.close(); await closed;
  assert.equal(f.herdr.connected, false); assert.ok(f.herdr.closeCalls >= 1);
  assert.equal(f.herdr.native.panes[0].agent_status, 'working');
  noNativeMutation(f.herdr);
});

test('large JSON and static assets compress when the client accepts it', async t => {
  const staticDir = await realpath(await mkdtemp(join(tmpdir(), 'bh-static-')));
  t.after(() => rm(staticDir, { recursive: true, force: true }));
  await mkdir(join(staticDir, 'assets'));
  const script = 'export const value = 42;\n'.repeat(400);
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><div id="root"></div>');
  await writeFile(join(staticDir, 'assets', 'app.js'), script);
  await writeFile(join(staticDir, 'sw.js'), 'self.addEventListener("install", () => {});\n');
  await writeFile(join(staticDir, 'manifest.webmanifest'), '{"name":"Better Herdr"}');
  const f = await setup(t, false, undefined, { staticDir });

  const plain = await f.call('GET', '/api/state');
  assert.equal(plain.statusCode, 200, plain.body);
  const brotli = await f.call('GET', '/api/state', undefined, { 'accept-encoding': 'br' });
  assert.equal(brotli.statusCode, 200, brotli.body);
  assert.equal(brotli.headers['content-encoding'], 'br');
  assert.match(String(brotli.headers.vary), /Accept-Encoding/i);
  assert.ok(brotli.rawPayload.length < plain.rawPayload.length, 'brotli must shrink the snapshot');
  assert.equal(Number(brotli.headers['content-length']), brotli.rawPayload.length, 'the packed length is declared');
  const decoded = JSON.parse(brotliDecompressSync(brotli.rawPayload).toString('utf8')) as Snapshot;
  assert.deepEqual(decoded.projects.map(project => project.id), [f.pid('one'), f.pid('two')]);
  assert.deepEqual(decoded.messages, plain.json<Snapshot>().messages);
  const gzip = await f.call('GET', '/api/state', undefined, { 'accept-encoding': 'gzip' });
  assert.equal(gzip.headers['content-encoding'], 'gzip');
  assert.deepEqual((JSON.parse(gunzipSync(gzip.rawPayload).toString('utf8')) as Snapshot).panels.map(panel => panel.id), [T1, T2]);

  // Static assets take the same path and keep their immutable cache policy.
  const asset = await f.server.app.inject({ url: '/assets/app.js', headers: { 'accept-encoding': 'br' } });
  assert.equal(asset.statusCode, 200);
  assert.equal(asset.headers['content-encoding'], 'br');
  assert.match(String(asset.headers['cache-control']), /immutable/);
  assert.equal(brotliDecompressSync(asset.rawPayload).toString('utf8'), script);
  const rawAsset = await f.server.app.inject({ url: '/assets/app.js' });
  assert.equal(rawAsset.headers['content-encoding'], undefined, 'a client without Accept-Encoding gets the original bytes');
  assert.equal(rawAsset.rawPayload.toString('utf8'), script);
  const cachedAsset = await f.server.app.inject({ url: '/assets/app.js', headers: { 'accept-encoding': 'br' } });
  assert.deepEqual(cachedAsset.rawPayload, asset.rawPayload, 'the second request is served from the compressed cache');

  // The service worker and manifest must revalidate; otherwise a stale worker or
  // manifest outlives the build that produced it.
  const worker = await f.server.app.inject({ url: '/sw.js' });
  assert.equal(worker.statusCode, 200);
  assert.equal(worker.headers['cache-control'], 'no-cache');
  assert.equal(worker.headers['service-worker-allowed'], '/');
  assert.match(String(worker.headers['content-type']), /javascript/);
  const manifest = await f.server.app.inject({ url: '/manifest.webmanifest' });
  assert.equal(manifest.statusCode, 200);
  assert.equal(manifest.headers['cache-control'], 'no-cache');
  assert.match(String(manifest.headers['content-type']), /manifest\+json/);
  const missingWorker = await f.server.app.inject({ url: '/sw.js?missing=1' });
  assert.equal(missingWorker.statusCode, 200, 'the query string must not change which file is served');
  await rm(join(staticDir, 'sw.js'));
  const gone = await f.server.app.inject({ url: '/sw.js' });
  assert.equal(gone.statusCode, 404, 'a missing worker must not fall back to index.html');
});

test('a malformed percent-encoded path is a client error, never a 500', async t => {
  const staticDir = await realpath(await mkdtemp(join(tmpdir(), 'bh-static-bad-url-')));
  t.after(() => rm(staticDir, { recursive: true, force: true }));
  await mkdir(join(staticDir, 'assets'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><div id="root"></div>');
  await writeFile(join(staticDir, 'assets', 'app.js'), 'export const value = 1;\n');
  const f = await setup(t, false, undefined, { staticDir });

  for (const url of ['/%E0%A4%A', '/%', '/%ZZ', '/assets/%C0%AF.js', '/api/%E0%A4%A']) {
    const answer = await f.server.app.inject({ url });
    assert.equal(answer.statusCode, 400, `${url} must be a client error`);
    assert.doesNotMatch(answer.body, /Internal Server Error/i);
  }
});

test('development swaps install artwork while production keeps the original', async t => {
  const staticDir = await realpath(await mkdtemp(join(tmpdir(), 'bh-static-dev-')));
  t.after(() => rm(staticDir, { recursive: true, force: true }));
  await mkdir(join(staticDir, 'dev'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><div id="root"></div>');
  await writeFile(join(staticDir, 'manifest.webmanifest'), '{"name":"Better Herdr"}');
  await writeFile(join(staticDir, 'dev', 'manifest-dev.webmanifest'), '{"name":"Better Herdr 研发"}');
  await writeFile(join(staticDir, 'icon-192.png'), 'production-goat');
  await writeFile(join(staticDir, 'dev', 'icon-192.png'), 'development-goat');
  await writeFile(join(staticDir, 'favicon.ico'), 'production-favicon');
  await writeFile(join(staticDir, 'dev', 'favicon.ico'), 'development-favicon');

  const dev = await setup(t, false, undefined, { staticDir, variant: 'development' });
  const manifest = await dev.server.app.inject({ url: '/manifest.webmanifest' });
  assert.equal(manifest.statusCode, 200);
  assert.equal(manifest.body, '{"name":"Better Herdr 研发"}');
  assert.equal(manifest.headers['cache-control'], 'no-cache', 'the dev manifest must still revalidate');
  assert.equal((await dev.server.app.inject({ url: '/icon-192.png' })).body, 'development-goat');
  const ico = await dev.server.app.inject({ url: '/favicon.ico' });
  assert.equal(ico.body, 'development-favicon');
  assert.match(String(ico.headers['content-type']), /x-icon/, 'an .ico alias keeps the icon content type');

  // A stale dist without the dev files serves the production artwork instead of
  // turning the icon request into the HTML shell.
  await rm(join(staticDir, 'dev', 'icon-192.png'));
  assert.equal((await dev.server.app.inject({ url: '/icon-192.png' })).body, 'production-goat');

  const prod = await setup(t, false, undefined, { staticDir });
  assert.equal((await prod.server.app.inject({ url: '/manifest.webmanifest' })).body, '{"name":"Better Herdr"}');
});

test('event sockets replay only what a client missed instead of resending the snapshot', { timeout: 5000 }, async t => {
  const f = await setup(t);
  await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address(); assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`, events = `ws://127.0.0.1:${address.port}/api/events`;
  const ticket = async () => { const response = await f.call('POST', '/api/events-ticket', {}); assert.equal(response.statusCode, 200); return response.json().ticket as string; };
  const before = f.server.snapshot().seq;
  assert.equal((await f.call('PATCH', '/api/ui', { collapsed: [W1] })).statusCode, 200);
  const after = f.server.snapshot().seq;
  assert.ok(after > before, 'the UI change must advance the event sequence');

  const peer = f.socket(`${events}?ticket=${await ticket()}&since=${before}`, origin);
  const frames: { type: string; seq: number }[] = [];
  peer.on('message', data => frames.push(JSON.parse(String(data))));
  await once(peer, 'open');
  await waitUntil(() => frames.length > 0, 'replayed event');
  assert.ok(frames.every(frame => frame.type !== 'reset'), 'a recent cursor never costs a full snapshot');
  assert.ok(frames.some(frame => frame.type === 'ui' && frame.seq === after), 'the missed frame is delivered');

  const quiet = f.socket(`${events}?ticket=${await ticket()}&since=${f.server.snapshot().seq}`, origin);
  const quietFrames: unknown[] = [];
  quiet.on('message', data => quietFrames.push(data));
  await once(quiet, 'open');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(quietFrames, [], 'a caught-up client receives no duplicate snapshot');
  peer.terminate(); quiet.terminate();
});

test('pane metadata changes arrive as a lightweight panes event, never a reset', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  // T2's label is not numeric, so the pane title changes terminal metadata only.
  f.herdr.native.panes[1].terminal_title_stripped = '新的终端标题';
  await f.server.source.refresh();
  await waitUntil(() => frames.some(frame => frame.type === 'panes'), 'the panes event');

  const panes = frames.find(frame => frame.type === 'panes')!;
  assert.deepEqual(panes.terminalPanes?.map(pane => pane.title), ['新的终端标题'], 'panes carries the changed terminal title');
  assert.deepEqual(panes.browserPanes, [], 'panes carries the complete browser pane list');
  assert.deepEqual(panes.paneOrder, [A1, 'herdr-pane-empty'], 'panes carries the complete pane order');
  assert.equal((panes as { messages?: unknown }).messages, undefined, 'a panes event never carries messages');
  assert.equal(frames.some(frame => frame.type === 'reset'), false, 'pane metadata must not reset the client');
});

test('metadata and entity changes in one publish both reach the client', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  f.herdr.native.tabs[0].label = 'Renamed tab';
  f.herdr.native.panes[1].terminal_title_stripped = '重命名终端';
  await f.server.source.refresh();
  await waitUntil(() => frames.some(frame => frame.type === 'panes')
    && frames.some(frame => frame.type === 'upsert' && frame.entity === 'panels'), 'both the panes and panel events');

  const panel = frames.find(frame => frame.type === 'upsert' && frame.entity === 'panels')!;
  assert.equal((panel.record as Panel).title, 'Renamed tab', 'the panel title still ships as an incremental upsert');
  assert.deepEqual(frames.find(frame => frame.type === 'panes')?.terminalPanes?.[0].title, '重命名终端');
  assert.equal(frames.some(frame => frame.type === 'reset'), false, 'neither change needs a reset');
});

test('background task additions, updates and removals are incremental events', { timeout: 5000 }, async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  const block = (status: 'running' | 'done') => ({
    id: 'call-bg', name: 'Bash', target: 'npm run dev', status,
    background: { id: 'task-1', status },
  });
  transcript = [{ id: 'bg-message', panelId: T1, agentId: A1, role: 'assistant', createdAt: new Date().toISOString(), blocks: [{ type: 'tool', ...block('running') }] }];
  await f.server.source.refreshFresh();
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'backgroundTasks'), 'the background task upsert');
  assert.equal((frames.find(frame => frame.type === 'upsert' && frame.entity === 'backgroundTasks')?.record as { status: string }).status, 'running', 'a new task ships as an upsert');

  frames.length = 0;
  transcript = [{ id: 'bg-message', panelId: T1, agentId: A1, role: 'assistant', createdAt: new Date().toISOString(), blocks: [{ type: 'tool', ...block('done') }] }];
  await f.server.source.refreshFresh();
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'backgroundTasks'), 'the background task update');
  assert.equal((frames.find(frame => frame.type === 'upsert' && frame.entity === 'backgroundTasks')?.record as { status: string }).status, 'done', 'a changed task ships as an upsert');

  frames.length = 0;
  f.herdr.native.panes = f.herdr.native.panes.filter(pane => pane.pane_id !== A1);
  await f.server.source.refreshFresh();
  await waitUntil(() => frames.some(frame => frame.type === 'remove' && frame.entity === 'backgroundTasks' && frame.id === 'task-1'), 'the background task removal');
  assert.equal(frames.some(frame => frame.type === 'reset'), false, 'background task changes never need a reset');
});

test('every reset path carries the same pending queue as /api/state', { timeout: 5000 }, async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: '等待中的消息', requestId: 'reset-pending' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(queued.json().queued, true, 'a working Agent must queue instead of sending');
  const state = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.deepEqual(state.pending.map(item => item.text), ['等待中的消息'], 'the HTTP snapshot carries the queued message');

  const initial = await openEvents(f);
  await waitUntil(() => initial.frames.length > 0, 'the initial reset');
  assert.equal(initial.frames[0].type, 'reset', 'an initial connection starts from a reset');
  assert.deepEqual(initial.frames[0].snapshot?.pending, state.pending, 'the initial reset carries the live queue');

  const stale = await openEvents(f, 1);
  await waitUntil(() => stale.frames.length > 0, 'the stale-cursor reset');
  assert.equal(stale.frames[0].type, 'reset', 'a cursor outside the event log falls back to a reset');
  assert.deepEqual(stale.frames[0].snapshot?.pending, state.pending, 'the reconnect reset carries the same live queue');
});

test('replaying logged events in order reproduces the direct snapshot', { timeout: 5000 }, async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const base = (await f.call('GET', '/api/state')).json<Snapshot>();

  f.herdr.native.tabs[0].label = 'Replay tab';
  f.herdr.native.panes[1].terminal_title_stripped = '重放终端';
  await f.server.source.refresh();
  transcript = [{
    id: 'replay-message', panelId: T1, agentId: A1, role: 'assistant', createdAt: new Date().toISOString(),
    blocks: [{ type: 'tool', id: 'call-replay', name: 'Bash', target: 'npm test', status: 'running', background: { id: 'task-replay', status: 'running' } }],
  }];
  await f.server.source.refreshFresh();
  assert.equal((await f.call('PATCH', '/api/ui', { collapsed: [W1] })).statusCode, 200);

  const final = (await f.call('GET', '/api/state')).json<Snapshot>();
  const { frames } = await openEvents(f, base.seq);
  await waitUntil(() => frames.some(frame => frame.seq === final.seq), 'the last logged event');
  const replayed = frames
    .filter(frame => frame.seq > base.seq && frame.seq <= final.seq)
    .reduce((state, frame) => applyEvent(state, frame), base);
  assert.deepEqual(replayed, final, 'applying the event log in order must equal the direct snapshot');
});

test('browser pane mirror tickets are pane-bound, single-use, and the mirror never injects input', { timeout: 20_000 }, async t => {
  const calls: { id?: number; method: string; params: Record<string, unknown> }[] = [];
  let cdpPort = 0;
  let resolveStop!: () => void;
  const stopped = new Promise<void>(resolve => { resolveStop = resolve; });
  const cdp = createServer((request, response) => {
    if (request.url !== '/json/list') { response.statusCode = 404; response.end(); return; }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify([{ id: 'page', type: 'page', title: '团队空间', url: 'http://127.0.0.1:5175/', webSocketDebuggerUrl: `ws://127.0.0.1:${cdpPort}/devtools/page/page` }]));
  });
  const cdpWs = new WebSocketServer({ server: cdp });
  cdpWs.on('connection', socket => {
    socket.on('message', raw => {
      const message = JSON.parse(String(raw)) as { id?: number; method: string; params: Record<string, unknown> };
      calls.push(message);
      const reply = (result: unknown) => socket.send(JSON.stringify({ id: message.id, result }));
      if (message.method === 'Page.captureScreenshot') reply({ data: Buffer.from('jpeg-first').toString('base64') });
      else if (message.method === 'Page.getLayoutMetrics') reply({ cssVisualViewport: { clientWidth: 944, clientHeight: 1000 } });
      else if (message.method === 'Page.startScreencast') {
        reply({});
        socket.send(JSON.stringify({ method: 'Page.screencastFrame', params: { data: Buffer.from('jpeg-second').toString('base64'), sessionId: 3, metadata: {} } }));
      } else if (message.method === 'Page.stopScreencast') { reply({}); resolveStop(); }
      else reply({});
    });
  });
  await new Promise<void>(resolve => cdp.listen(0, '127.0.0.1', resolve));
  cdpPort = (cdp.address() as { port: number }).port;
  t.after(async () => {
    for (const peer of cdpWs.clients) peer.terminate();
    await new Promise<void>(resolve => cdpWs.close(() => resolve()));
    await new Promise<void>(resolve => cdp.close(() => resolve()));
  });

  const browserPane = { id: 'herdr-pane-empty', panelId: T2, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort, order: 1 };
  const f = await setup(t, false, undefined, { browserPaneDiscovery: async () => [browserPane] });
  await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address(); assert.ok(address && typeof address === 'object');
  const appOrigin = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(f.server.snapshot().browserPanes, [browserPane], 'the snapshot carries the discovered pane');
  assert.deepEqual(f.server.snapshot().paneOrder, [A1, 'herdr-pane-empty'], 'pane order comes from Herdr');

  assert.equal((await f.call('POST', '/api/browser-panes/herdr-pane-unknown/ticket', {})).statusCode, 404, 'unknown panes get no ticket');
  const ticketResponse = await f.call('POST', `/api/browser-panes/${encodeURIComponent(browserPane.id)}/ticket`, {});
  assert.equal(ticketResponse.statusCode, 200, ticketResponse.body);
  const ticket = ticketResponse.json().ticket as string;
  const livePath = `/api/browser-panes/${encodeURIComponent(browserPane.id)}/live?ticket=${ticket}`;
  const peer = f.socket(`ws://127.0.0.1:${address.port}${livePath}`, appOrigin);
  const events: { type: string; pane?: unknown; viewport?: unknown }[] = [];
  let first: Buffer | undefined, second: Buffer | undefined;
  peer.on('message', (data, isBinary) => {
    if (isBinary) { if (first) second ??= Buffer.from(data as Buffer); else first = Buffer.from(data as Buffer); return; }
    events.push(JSON.parse(String(data)));
  });
  await once(peer, 'open');
  await waitUntil(() => events.some(event => event.type === 'ready') && Boolean(first), 'mirror first frame');
  const ready = events.find(event => event.type === 'ready')!;
  assert.deepEqual(ready.pane, browserPane);
  assert.deepEqual(ready.viewport, { width: 944, height: 1000 });
  assert.deepEqual(first, Buffer.from('jpeg-first'));
  await waitUntil(() => Boolean(second), 'mirror screencast frame');
  assert.deepEqual(second, Buffer.from('jpeg-second'));
  assert.equal(calls.filter(call => call.method.startsWith('Input.')).length, 0, 'no input injection');
  assert.ok(calls.some(call => call.method === 'Page.screencastFrameAck'), 'every frame is acknowledged');

  // The ticket was consumed by the first upgrade and is bound to this pane only.
  await rejectedSocket(f.socket(`ws://127.0.0.1:${address.port}${livePath}`, appOrigin));
  peer.close();
  await stopped;

  const focus = await f.call('POST', `/api/panels/${encodeURIComponent(T2)}/focus`, {});
  assert.equal(focus.statusCode, 200, focus.body);
  assert.deepEqual(f.herdr.callsFor('tab.focus').at(-1)?.params, { tab_id: T2 });
  assert.equal((await f.call('POST', '/api/panels/herdr-tab-missing/focus', {})).statusCode, 404);
});

async function waitUntil(predicate: () => boolean, label: string, timeout = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('state uses original Herdr IDs, ignores old SQLite and refreshes only injected terminal content', async t => {
  const f = await setup(t, true), legacy = await readFile(join(f.dataDir, 'state.sqlite'));
  const response = await f.call('GET', '/api/state'); assert.equal(response.statusCode, 200, response.body);
  const state = response.json<Snapshot>();
  assert.deepEqual(state.projects.map(project => project.id), [f.pid('one'), f.pid('two')]);
  assert.deepEqual(state.panels.map(panel => panel.id), [T1, T2]);
  assert.deepEqual(state.agents.map(agent => agent.id), [A1]);
  assert.equal(state.agents[0].sessionId, 'fixture-original-session');
  assert.equal(state.agents[0].source, 'herdr'); assert.equal(state.runtime.name, 'Herdr');
  assert.deepEqual(state.messages, []); assert.deepEqual(state.ui.drafts, {});
  assert.equal('store' in f.server, false); assert.ok(f.transcriptCalls.length > 0);
  f.herdr.output.set(A1, 'FIXTURE TERMINAL OUTPUT'); f.herdr.native.panes[0].revision = 1;
  await f.server.source.refresh();
  assert.deepEqual(f.server.snapshot().messages.map(message => ({ agentId: message.agentId, presentation: message.presentation, blocks: message.blocks })), [{ agentId: A1, presentation: 'terminal', blocks: [{ type: 'text', text: 'FIXTURE TERMINAL OUTPUT' }] }]);
  assert.deepEqual(f.herdr.callsFor('agent.read').at(-1)?.params, { target: A1, source: 'recent_unwrapped', lines: 1000, format: 'text', strip_ansi: true });
  assert.doesNotMatch(JSON.stringify(f.server.snapshot()), /LOCAL-LEGACY-/);
  await f.restart();
  assert.deepEqual(f.server.snapshot().projects.map(project => project.id), [f.pid('one'), f.pid('two')]);
  assert.deepEqual(await readFile(join(f.dataDir, 'state.sqlite')), legacy);
  assert.deepEqual(await dataDirFiles(f.dataDir), ['settings.json', 'state.sqlite', 'ui-preferences.json']);
});

test('Pi trust can be confirmed from the workbench only while Trust is the selected row', async t => {
  const f = await setup(t, false, async () => ({ messages: [], source: 'unavailable', missing: true }));
  const pane = f.herdr.native.panes[0];
  Object.assign(pane, { agent: 'pi', agent_session: { agent: 'pi', kind: 'id', source: 'fixture', value: 'fixture-pi-session' } });
  const menu = 'Trust project folder?\n/workspace\n\n→ Trust\n  Trust parent folder\n  Do not trust\n\n↑↓ navigate  enter select';
  f.herdr.output.set(A1, menu);
  const state = await f.call('GET', '/api/state');
  const agent = state.json<Snapshot>().agents.find(item => item.id === A1)!;
  assert.equal(agent.pendingInput?.callId, 'pi-trust');
  assert.equal(agent.inputReady, false);
  assert.deepEqual(f.herdr.callsFor('agent.read').at(-1)?.params, { target: A1, source: 'visible', format: 'text', strip_ansi: true });
  assert.deepEqual(f.server.snapshot().messages, [], 'the menu never becomes a terminal message');

  // Text and raw keys cannot answer a trust decision.
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { text: 'yes' })).statusCode, 409);
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'] })).statusCode, 409);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 0);

  const confirmed = await f.call('POST', `/api/agents/${A1}/input`, { option: 0 });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });

  // A cursor that moved away from Trust is never confirmed: the choice falls back to Herdr.
  f.herdr.output.set(A1, 'Trust project folder?\n  Trust\n→ Do not trust\n');
  pane.revision = (pane.revision ?? 0) + 1;
  const moved = await f.call('POST', `/api/agents/${A1}/input`, { option: 0 });
  assert.equal(moved.statusCode, 409);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 1);
});

// ── Pi trust through the adapter plan (new-path requests) ───────────────────────────
const piTrustMenu = 'Trust project folder?\n/workspace\n\n→ Trust\n  Trust parent folder\n  Do not trust\n\n↑↓ navigate  enter select';

/** A Pi pane whose snapshot still carries the trust card, as the service would expose it. */
async function pinPiTrust(t: TestContext) {
  const f = await setup(t, false, undefined, { answerVerifyMs: 400 });
  const pane = f.herdr.native.panes[0];
  Object.assign(pane, { agent: 'pi', agent_session: { agent: 'pi', kind: 'id', source: 'fixture', value: 'fixture-pi-session' } });
  await f.server.source.refreshFresh();
  const prompt = piTrustPrompt(piTrustMenu);
  assert.ok(prompt, 'the fixture menu must parse as Pi trust');
  pinPending(t, f, { questions: prompt.questions, callId: 'pi-trust', prompt, kind: 'trust' });
  f.herdr.output.set(A1, piTrustMenu);
  return { f, prompt };
}

test('Pi trust option 0 is confirmed once by the Pi plan through the dispatcher', async t => {
  const { f } = await pinPiTrust(t);
  const promptId = await promptIdFor(f, piTrustMenu);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, 'Pi is ready'); };
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, requestId: 'answer-pi-trust-01', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['enter']],
    'the Pi trust plan is exactly one Enter on the default row');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'pi-trust', 0]]);
});

test('Pi trust keys ["enter"] are confirmed once by the Pi plan', async t => {
  const { f } = await pinPiTrust(t);
  const promptId = await promptIdFor(f, piTrustMenu);
  let enters = 0;
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) { enters += 1; f.herdr.output.set(A1, 'Pi is ready'); } };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'], requestId: 'answer-pi-trust-02', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.equal(enters, 1, 'the plan sends Enter once and stops');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['enter']]);
});

test('a non-default Pi trust option sends no key and stays retryable', async t => {
  const { f } = await pinPiTrust(t);
  const promptId = await promptIdFor(f, piTrustMenu);
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, requestId: 'answer-pi-trust-03', promptId });
  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().code, 'answer_unknown');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'an unsupported trust choice must not press Enter');
});

test('a Pi trust menu whose cursor moved sends no key and stays retryable', async t => {
  const { f } = await pinPiTrust(t);
  f.herdr.output.set(A1, 'Trust project folder?\n  Trust\n→ Do not trust\n');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, requestId: 'answer-pi-trust-04' });
  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().code, 'answer_unknown');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a moved cursor must not be confirmed by a blind Enter');
});

test('a Codex Agent without agent_session shows its terminal once the workbench sends a prompt', async t => {
  const f = await setup(t, false, async () => ({ messages: [], source: 'unavailable', missing: true }));
  const pane = f.herdr.native.panes[0];
  Object.assign(pane, { agent: 'codex', agent_status: 'idle' });
  delete (pane as { agent_session?: unknown }).agent_session;
  f.herdr.output.set(A1, 'OpenAI Codex v0.165\n> ');
  await f.server.source.refresh();
  assert.deepEqual(f.server.snapshot().messages, [], 'the startup banner stays hidden');

  f.herdr.output.set(A1, 'OpenAI Codex v0.165\n> 你好\n收到\n');
  pane.revision = (pane.revision ?? 0) + 1;
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '你好', requestId: 'codex-terminal' });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: '你好', wait: { until: ['working', 'blocked'] } });
  const state = await f.call('GET', '/api/state');
  const messages = state.json<Snapshot>().messages;
  const terminal = messages.find(message => message.presentation === 'terminal');
  assert.ok(terminal, 'the terminal transcript replaces the unreadable native log');
  assert.match(JSON.stringify(terminal.blocks), /收到/);
  assert.equal(messages.filter(message => message.role === 'user').length, 1, 'the prompt itself is still visible');
});

test('message admission reaches the queue without waiting for a full session refresh', async t => {
  const f = await setup(t);
  let release!: () => void;
  f.herdr.snapshotGate = new Promise<void>(resolve => { release = resolve; });
  try {
    const accepted = await Promise.race([
      f.call('POST', `/api/agents/${A1}/messages`, { content: '你好', requestId: 'admission-without-refresh' }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('admission waited for a full session refresh')), 2000)),
    ]);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(accepted.json<{ accepted: boolean }>().accepted, true);
    const queued = f.server.snapshot().pending.find(item => item.agentId === A1);
    assert.ok(queued, 'the message reached the queue before the next full refresh');
  } finally { release(); }
});

test('agent command catalogs are project-scoped and slash sends are guarded', async t => {
  const f = await setup(t);
  const commandsDir = join(f.root, 'one', '.claude', 'commands');
  await mkdir(commandsDir, { recursive: true });
  await writeFile(join(commandsDir, 'demo.md'), '---\ndescription: Demo command\n---\nDo the demo.');
  const listed = await f.call('GET', `/api/agents/${A1}/commands`);
  assert.equal(listed.statusCode, 200, listed.body);
  const commands = listed.json<{ commands: SlashCommand[] }>().commands;
  assert.ok(commands.some(command => command.name === 'demo' && command.source === 'command' && command.origin === 'project'));
  assert.ok(commands.some(command => command.name === 'compact' && command.source === 'builtin'));
  assert.ok(commands.some(command => command.name === 'config' && command.visibility === 'terminal'));

  const run = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/demo', requestId: 'command-demo' });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(f.herdr.callsFor('agent.prompt').at(-1)?.params.text, '/demo');

  const terminal = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/config', requestId: 'command-config' });
  assert.equal(terminal.statusCode, 409);
  assert.match(terminal.json<{ error: string }>().error, /终端/);
  const dialog = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/model', requestId: 'command-model' });
  assert.equal(dialog.statusCode, 409);
  assert.match(dialog.json<{ error: string }>().error, /模型与思考强度/);
  const dangerous = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/clear', requestId: 'command-clear' });
  assert.equal(dangerous.statusCode, 409);
  assert.match(dangerous.json<{ error: string }>().error, /确认/);
  const confirmed = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/clear', requestId: 'command-clear-confirmed', confirm: true });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal(f.herdr.callsFor('agent.prompt').at(-1)?.params.text, '/clear');

  const withContext = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/compact', requestId: 'command-context', contexts: ['hello.txt'] });
  assert.equal(withContext.statusCode, 400);
  assert.match(withContext.json<{ error: string }>().error, /不能附带/);
});

test('a Pi Agent rejected as an unnamed agent is prompted by typing into its TUI', async t => {
  const f = await setup(t);
  const pane = f.herdr.native.panes[0];
  Object.assign(pane, { agent: 'pi', agent_status: 'idle' });
  // Queue admission uses the last poll instead of forcing a refresh; like the app's 750 ms loop,
  // this test has to let that poll observe the pane's new kind before sending.
  await f.server.source.refresh();
  f.herdr.onPrompt = () => { throw new Error(`agent ${A1} is not an active named agent`); };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '你好', requestId: 'pi-typed' });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual(f.herdr.callsFor('pane.send_text').at(-1)?.params, { pane_id: A1, text: '你好' });
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('existing paths activate the original workspace; new paths create an unfocused native workspace without starting Agents', async t => {
  const f = await setup(t);
  const existing = await f.call('POST', '/api/projects', { path: join(f.root, 'two') });
  assert.equal(existing.statusCode, 200, existing.body);
  assert.equal(existing.json().project.id, f.pid('two')); assert.equal(existing.json().panel.id, T2);
  assert.equal(f.server.snapshot().ui.activePanelId, T2);
  assert.equal(f.herdr.callsFor('workspace.create').length, 0);
  const created = await f.call('POST', '/api/projects', { path: join(f.root, 'three') });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().project.id, f.pid('three'));
  assert.equal(created.json().panel.projectId, created.json().project.id);
  assert.deepEqual(f.herdr.callsFor('workspace.create')[0].params, { cwd: join(f.root, 'three'), label: 'three', focus: false });
  assert.equal(f.herdr.native.focused_tab_id, T1, 'Native focus must remain unchanged');
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
  assert.equal(f.herdr.callsFor('pane.split').length, 0);
});

test('worktrees are exposed, created, opened and removed through Herdr without losing the repo link', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'one');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'add', 'hello.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init']);
  const metadata = { repo_key: join(repo, '.git'), repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  f.herdr.native.workspaces[0].worktree = metadata;
  f.herdr.worktreeBranches.set(W1, 'main');
  await f.server.source.refresh();

  const state = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.deepEqual(state.projects.find(project => project.id === f.pid('one'))?.worktree, {
    repoKey: metadata.repo_key, repoName: 'one', repoRoot: repo, checkoutPath: repo, isLinked: false,
  });

  const listing = await f.call('GET', `/api/projects/${f.pid('one')}/worktrees`);
  assert.equal(listing.statusCode, 200, listing.body);
  assert.deepEqual(listing.json().worktrees.map((item: { branch: string }) => item.branch), ['main']);
  assert.equal(listing.json().currentBranch, 'main');
  assert.ok(listing.json().branches.includes('main'));
  assert.equal(listing.json().repoName, 'one');

  const created = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/login', base: 'main' });
  assert.equal(created.statusCode, 200, created.body);
  assert.deepEqual(f.herdr.callsFor('worktree.create').at(-1)?.params, {
    workspace_id: W1, branch: 'feature/login', base: 'main', path: null, label: null, focus: false,
  });
  assert.equal(created.json().project.worktree.isLinked, true);
  assert.equal(created.json().project.worktree.repoKey, metadata.repo_key);
  assert.equal(created.json().panel.projectId, created.json().project.id);
  assert.equal(f.server.snapshot().ui.activePanelId, created.json().panel.id);

  const opened = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees/open`, { path: join(f.root, 'opened-checkout'), branch: 'feature/opened' });
  assert.equal(opened.statusCode, 200, opened.body);
  assert.deepEqual(f.herdr.callsFor('worktree.open').at(-1)?.params, {
    workspace_id: W1, path: join(f.root, 'opened-checkout'), branch: 'feature/opened', focus: false,
  });
  assert.equal(opened.json().project.worktree.isLinked, true);

  const outsideOpen = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees/open`, { path: '/outside-the-roots/checkout' });
  assert.equal(outsideOpen.statusCode, 409, outsideOpen.body);
  assert.equal(outsideOpen.json().code, 'trust_required', '未信任的 Worktree 打开目标必须带上 trust_required');
  assert.equal(f.herdr.callsFor('worktree.open').length, 1, '未信任的目标不能交给 Herdr 打开');

  const outside = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/outside', path: '/outside-the-roots/worktree' });
  assert.equal(outside.statusCode, 409, outside.body);
  assert.equal(outside.json().code, 'trust_required', '未信任的 Worktree 目标必须带上 trust_required');
  assert.equal(f.herdr.callsFor('worktree.create').length, 1, '未信任的目标不能交给 Herdr 创建');
  assert.equal((await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: '../bad' })).statusCode, 400);

  const linkedProjectId = created.json().project.id, linkedSessionId = created.json().session.id;
  f.herdr.dirtyWorktrees.add(linkedSessionId);
  const dirty = await f.call('DELETE', `/api/projects/${linkedProjectId}/worktree`, {});
  assert.equal(dirty.statusCode, 409, dirty.body);
  assert.match(dirty.json().error, /未提交/);
  const removed = await f.call('DELETE', `/api/projects/${linkedProjectId}/worktree`, { force: true });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(f.herdr.callsFor('worktree.remove').at(-1)?.params, { workspace_id: linkedSessionId, force: true });
  assert.equal(f.server.snapshot().projects.some(project => project.id === linkedProjectId), false);

  const another = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/group' });
  assert.equal(another.statusCode, 200, another.body);
  const needsGroup = await f.call('DELETE', `/api/projects/${f.pid('one')}`, { force: true });
  assert.equal(needsGroup.statusCode, 409, needsGroup.body);
  assert.match(needsGroup.json().error, /一起关闭/);
  const closed = await f.call('DELETE', `/api/projects/${f.pid('one')}`, { force: true, group: true });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: true });
  assert.equal(f.server.snapshot().projects.some(project => project.id === another.json().project.id), false, 'group close removes the linked workspace too');
  assert.equal((await f.call('DELETE', '/api/projects/missing/worktree', {})).statusCode, 404);
  assert.equal((await f.call('POST', `/api/projects/${f.pid('two')}/worktrees`, { branch: 'feature/x' })).statusCode, 409);
});

test('purging a project deletes its checkout and leaves other projects alone', async t => {
  const f = await setup(t);
  const purged = await f.call('DELETE', `/api/projects/${f.pid('two')}`, { force: true, purge: true });
  assert.equal(purged.statusCode, 200, purged.body);
  assert.deepEqual(purged.json().removed, [join(f.root, 'two')]);
  await assert.rejects(stat(join(f.root, 'two')), { code: 'ENOENT' }, '磁盘目录已删除');
  assert.equal((await stat(join(f.root, 'one'))).isDirectory(), true, '其他项目的目录保留');

  // The workbench always keeps one project, and a refused purge must not close
  // or delete anything.
  const last = await f.call('DELETE', `/api/projects/${f.pid('one')}`, { force: true, purge: true });
  assert.equal(last.statusCode, 400, last.body);
  assert.equal((await stat(join(f.root, 'one'))).isDirectory(), true, '拒绝时不删除文件');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), true, '拒绝时不关闭项目');
});

test('purging a main checkout closes the Worktree group and removes every checkout', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'one');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'add', 'hello.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init']);
  f.herdr.native.workspaces[0].worktree = { repo_key: join(repo, '.git'), repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  f.herdr.worktreeBranches.set(W1, 'main');
  await f.server.source.refresh();

  const linked = join(f.root, 'purge-linked');
  await mkdir(linked);
  await writeFile(join(linked, 'note.txt'), 'linked');
  const created = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/purge', base: 'main', path: linked });
  assert.equal(created.statusCode, 200, created.body);
  const linkedId = created.json().project.id;
  const sibling = await f.call('DELETE', `/api/projects/${linkedId}`, { force: true, purge: true });
  assert.equal(sibling.statusCode, 409, sibling.body);
  assert.match(sibling.json().error, /Worktree/);

  const purged = await f.call('DELETE', `/api/projects/${f.pid('one')}`, { force: true, purge: true });
  assert.equal(purged.statusCode, 200, purged.body);
  assert.deepEqual(purged.json().removed.sort(), [repo, linked].sort());
  await assert.rejects(stat(repo), { code: 'ENOENT' }, '主目录已删除');
  await assert.rejects(stat(linked), { code: 'ENOENT' }, 'Worktree 目录已删除');
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: true });
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one') || project.id === linkedId), false);
});

test('creates folders only inside trusted roots and surfaces safe errors', async t => {
  const f = await setup(t);
  const created = await f.call('POST', '/api/directories', { path: f.root, name: 'fresh-project' });
  assert.equal(created.statusCode, 200, created.body);
  assert.deepEqual(created.json(), { name: 'fresh-project', path: join(f.root, 'fresh-project') });
  assert.equal((await stat(join(f.root, 'fresh-project'))).isDirectory(), true);
  const listing = await f.call('GET', `/api/directories?path=${encodeURIComponent(f.root)}`);
  assert.ok(listing.json<{ entries: { name: string }[] }>().entries.some(entry => entry.name === 'fresh-project'));

  const anonymous = await f.server.app.inject({ method: 'POST', url: '/api/directories', payload: { path: f.root, name: 'anonymous' } });
  assert.equal(anonymous.statusCode, 401);
  assert.equal((await f.call('POST', '/api/directories', { path: f.root, name: 'fresh-project' })).statusCode, 409);
  assert.equal((await f.call('POST', '/api/directories', { path: f.root, name: '.private' })).statusCode, 403);
  assert.equal((await f.call('POST', '/api/directories', { path: f.root, name: 'a/b' })).statusCode, 400);
  assert.equal((await f.call('POST', '/api/directories', { path: f.root, name: 'x'.repeat(100) })).statusCode, 400);
  const outside = await f.call('POST', '/api/directories', { path: join(f.root, '..'), name: 'escape' });
  assert.equal(outside.statusCode, 409, outside.body);
  assert.equal(outside.json().code, 'trust_required', '未信任的父目录必须带上 trust_required');
  assert.ok(!outside.json<{ error: string }>().error.includes(f.root), 'errors must not expose absolute paths');
  assert.equal(await stat(join(f.root, 'escape')).catch(() => null), null);
});

test('trusted and preview roots are seeded from injected options and persisted once', async t => {
  const f = await setup(t);
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')), { trustedRoots: [f.root], previewRoots: [f.root] });
  const settings = (await f.call('GET', '/api/settings')).json();
  assert.deepEqual(settings.trustedRoots, [f.root], 'snapshot 暴露信任目录');
  assert.deepEqual(settings.previewRoots, [f.root], 'snapshot 暴露预览目录');
  const listing = (await f.call('GET', `/api/directories?path=${encodeURIComponent(f.root)}`)).json<Record<string, unknown>>();
  assert.equal('roots' in listing, false, '目录响应不再携带快捷位置');
  const locations = (await f.call('GET', '/api/locations')).json<LocationsResponse>();
  const expectedPlatform = process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux' ? process.platform : 'other';
  assert.equal(locations.platform, expectedPlatform, '位置响应带平台标识');
  assert.deepEqual(locations.locations.find(entry => entry.path === f.root), { name: basename(f.root), path: f.root, group: 'trusted', kind: 'trusted', trusted: true }, '真实信任根出现在已信任目录并标记为 trusted');
});

test('a worktree destination through a symlink out of a trusted root is refused', async t => {
  const f = await setup(t);
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'bh-wt-outside-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(outside, 'existing'));
  await symlink(outside, join(f.root, 'linked'), 'dir');
  const attempts = [
    { url: `/api/projects/${f.pid('one')}/worktrees`, targets: [join(f.root, 'linked'), join(f.root, 'linked', 'dest'), join(f.root, 'linked', 'existing')] },
    { url: `/api/projects/${f.pid('one')}/worktrees/open`, targets: [join(f.root, 'linked'), join(f.root, 'linked', 'dest'), join(f.root, 'linked', 'existing')] },
  ];
  for (const { url, targets } of attempts) {
    for (const target of targets) {
      const response = await f.call('POST', url, { path: target });
      assert.equal(response.statusCode, 409, `${url} ${target}: ${response.body}`);
      assert.equal(response.json().code, 'trust_required', `${url} ${target} 必须带上 trust_required`);
    }
  }
  assert.equal(f.herdr.callsFor('worktree.create').length, 0, '未信任目标不能调用 worktree.create');
  assert.equal(f.herdr.callsFor('worktree.open').length, 0, '未信任目标不能调用 worktree.open');
});

test('first launch seeds home for trust and the old preview defaults', async t => {
  const saved = process.env.BETTER_HERDR_ROOTS;
  delete process.env.BETTER_HERDR_ROOTS;
  t.after(() => {
    if (saved === undefined) delete process.env.BETTER_HERDR_ROOTS;
    else process.env.BETTER_HERDR_ROOTS = saved;
  });
  const f = await setup(t, false, undefined, { trustedRoots: undefined, previewRoots: undefined });
  const expectedTrusted = await canonicalRoots([homedir()]);
  const expectedPreview = await canonicalRoots([
    join(homedir(), 'Developer'),
    join(homedir(), 'projects'),
    join(homedir(), '.herdr', 'worktrees'),
    process.cwd(),
  ]);
  assert.deepEqual(f.server.snapshot().runtime.status, 'ready');
  const settings = (await f.call('GET', '/api/settings')).json();
  assert.deepEqual(settings.trustedRoots, expectedTrusted, '默认信任 home');
  assert.deepEqual(settings.previewRoots, expectedPreview, '默认预览沿用旧的预览行为');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')), { trustedRoots: expectedTrusted, previewRoots: expectedPreview });
});

test('the legacy BETTER_HERDR_ROOTS list migrates once into both fields', async t => {
  const legacyRoot = await realpath(await mkdtemp(join(tmpdir(), 'bh-legacy-one-')));
  const legacyPreview = await realpath(await mkdtemp(join(tmpdir(), 'bh-legacy-two-')));
  t.after(() => Promise.all([rm(legacyRoot, { recursive: true, force: true }), rm(legacyPreview, { recursive: true, force: true })]));
  const saved = process.env.BETTER_HERDR_ROOTS;
  process.env.BETTER_HERDR_ROOTS = ` ${legacyRoot} , ${legacyPreview} `;
  t.after(() => {
    if (saved === undefined) delete process.env.BETTER_HERDR_ROOTS;
    else process.env.BETTER_HERDR_ROOTS = saved;
  });
  const f = await setup(t, false, undefined, { trustedRoots: undefined, previewRoots: undefined });
  const settings = (await f.call('GET', '/api/settings')).json();
  assert.deepEqual(settings.trustedRoots, [legacyRoot, legacyPreview], '旧变量迁移为信任目录');
  assert.deepEqual(settings.previewRoots, [legacyRoot, legacyPreview], '旧变量同时迁移为预览目录');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')), { trustedRoots: [legacyRoot, legacyPreview], previewRoots: [legacyRoot, legacyPreview] });
  // The migrated roots really allow creation, while an untrusted path still waits for confirmation.
  assert.equal((await f.call('POST', '/api/projects', { path: legacyRoot })).statusCode, 200);
  const denied = await f.call('POST', '/api/projects', { path: join(f.root, 'three') });
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().code, 'trust_required');
});

test('existing Herdr projects stay readable with no trusted roots, while new workspaces need trust', async t => {
  const f = await setup(t, false, undefined, { trustedRoots: [] });
  const files = await f.call('GET', `/api/projects/${f.pid('one')}/files`);
  assert.equal(files.statusCode, 200, files.body);
  assert.ok(files.json<{ name: string }[]>().some(entry => entry.name === 'hello.txt'));
  const existing = await f.call('POST', '/api/projects', { path: join(f.root, 'one') });
  assert.equal(existing.statusCode, 200, '已有项目直接返回，不做信任检查');
  assert.equal(existing.json().project.id, f.pid('one'));
  assert.equal(f.herdr.callsFor('workspace.create').length, 0);

  const listing = await f.call('GET', `/api/directories?path=${encodeURIComponent(join(f.root, 'two'))}`);
  assert.equal(listing.statusCode, 200, '未信任目录的浏览不受限');
  assert.equal('roots' in listing.json<Record<string, unknown>>(), false, '目录响应不再包含快捷位置');
  const noTrust = (await f.call('GET', '/api/locations')).json<LocationsResponse>();
  assert.equal(noTrust.locations.some(entry => entry.group === 'trusted'), false, '没有信任根时已信任目录分组为空');

  const denied = await f.call('POST', '/api/projects', { path: join(f.root, 'three') });
  assert.equal(denied.statusCode, 409, denied.body);
  assert.equal(denied.json().code, 'trust_required', '未信任创建返回 trust_required');
  assert.equal(f.herdr.callsFor('workspace.create').length, 0, '未信任时不能调用 workspace.create');

  const trusted = await f.call('POST', '/api/trusted-roots', { path: join(f.root, 'three') });
  assert.equal(trusted.statusCode, 200, trusted.body);
  assert.deepEqual(trusted.json().trustedRoots, [join(f.root, 'three')]);
  const regrouped = (await f.call('GET', '/api/locations')).json<LocationsResponse>();
  assert.deepEqual(regrouped.locations.filter(entry => entry.group === 'trusted').map(entry => entry.path), [join(f.root, 'three')], '新增信任后位置重新分组');
  const retried = await f.call('POST', '/api/projects', { path: join(f.root, 'three') });
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal(retried.json().project.id, f.pid('three'));
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')).trustedRoots, [join(f.root, 'three')], '新增信任会持久化');
});

test('folder creation inside an untrusted parent returns trust_required and works after adding it', async t => {
  const f = await setup(t, false, undefined, { trustedRoots: [] });
  const parent = join(f.root, 'one');
  const denied = await f.call('POST', '/api/directories', { path: parent, name: 'made-after-trust' });
  assert.equal(denied.statusCode, 409, denied.body);
  assert.equal(denied.json().code, 'trust_required');
  assert.equal(await stat(join(parent, 'made-after-trust')).catch(() => null), null);
  assert.equal((await f.call('POST', '/api/trusted-roots', { path: parent })).statusCode, 200);
  const created = await f.call('POST', '/api/directories', { path: parent, name: 'made-after-trust' });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await stat(join(parent, 'made-after-trust'))).isDirectory(), true);
});

test('trusted-roots add and remove merge parents and stay idempotent', async t => {
  const f = await setup(t, false, undefined, { trustedRoots: [] });
  const child = join(f.root, 'one'), parent = f.root;
  const post = async (path: string) => (await f.call('POST', '/api/trusted-roots', { path })).json<{ trustedRoots: string[] }>().trustedRoots;
  const remove = async (path: string) => (await f.call('DELETE', '/api/trusted-roots', { path })).json<{ trustedRoots: string[] }>().trustedRoots;
  assert.deepEqual(await post(child), [child]);
  assert.deepEqual(await post(child), [child], '重复添加是幂等的');
  assert.deepEqual(await post(parent), [parent], '父根替换被包含的子根');
  assert.deepEqual(await post(child), [parent], '已有根包含新根时列表不变');
  assert.deepEqual(await remove(child), [parent], '删除一个未被单独列出的子根保持原样');
  assert.deepEqual(await remove(parent), []);
  assert.deepEqual(await remove(parent), [], '重复删除是幂等的');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')).trustedRoots, [], '空列表会持久化');
  assert.equal((await f.call('POST', '/api/trusted-roots', { path: 'relative' })).statusCode, 400);
  assert.equal((await f.call('POST', '/api/trusted-roots', { path: join(f.root, 'missing') })).statusCode, 400);
  assert.equal((await f.call('POST', '/api/trusted-roots', {})).statusCode, 400);
  assert.equal((await f.call('DELETE', '/api/trusted-roots', { path: 'relative' })).statusCode, 400);
});

test('previewScope roots uses previewRoots independently of creation trust', async t => {
  const f = await setup(t);
  const one = join(f.root, 'one'), two = join(f.root, 'two');
  assert.equal((await f.call('PATCH', '/api/settings', { previewScope: 'roots' })).statusCode, 200);

  for (const invalid of ['/tmp', [42], ['relative'], [join(f.root, 'missing')], Array.from({ length: 201 }, () => one)]) {
    assert.equal((await f.call('PATCH', '/api/settings', { previewRoots: invalid })).statusCode, 400, `拒绝无效 previewRoots：${String(invalid)}`);
  }
  const saved = await f.call('PATCH', '/api/settings', { previewRoots: [one, one] });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().previewRoots, [one], '规范化并去重');
  assert.deepEqual(saved.json().trustedRoots, [f.root], 'PATCH previewRoots 不修改 trustedRoots');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'settings.json'), 'utf8')).previewRoots, [one]);

  // Preview roots now admit only `one`.
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent(join(one, 'hello.txt'))}`)).statusCode, 200);
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent(join(two, 'hello.txt'))}`)).statusCode, 403, 'preview 不使用 trustedRoots');

  // Trusting `two` for creation must not widen previews.
  await f.call('POST', '/api/trusted-roots', { path: two });
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent(join(two, 'hello.txt'))}`)).statusCode, 403, 'trustedRoots 不参与 previewScope=roots');

  // Adding it to previewRoots is what widens previews.
  assert.equal((await f.call('PATCH', '/api/settings', { previewRoots: [two] })).statusCode, 200);
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent(join(two, 'hello.txt'))}`)).json().content, 'hello two');
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent(join(one, 'hello.txt'))}`)).statusCode, 403, '旧预览根已被整表替换');
});

test('parent-relative previews follow the saved preview scope', async t => {
  const f = await setup(t);
  const two = join(f.root, 'two');
  const request = () => f.call('GET', `/api/projects/${f.pid('one')}/preview?path=${encodeURIComponent('../two/hello.txt')}`);

  assert.equal((await request()).statusCode, 403, 'project scope keeps ../ outside the project');
  await f.call('PATCH', '/api/settings', { previewScope: 'roots', previewRoots: [] });
  assert.equal((await request()).statusCode, 403, 'roots scope needs the target directory');
  await f.call('PATCH', '/api/settings', { previewRoots: [two] });
  assert.equal((await request()).json().content, 'hello two');
  await f.call('PATCH', '/api/settings', { previewScope: 'any' });
  assert.equal((await request()).json().content, 'hello two');
});

test('a restarted server reads the saved lists instead of reseeding', async t => {
  const f = await setup(t, false, undefined, { trustedRoots: [], previewRoots: [] });
  await f.call('PATCH', '/api/settings', { previewRoots: [] });
  await f.restart();
  const settings = (await f.call('GET', '/api/settings')).json();
  assert.deepEqual(settings.trustedRoots, [], '空信任列表不会被重新播种');
  assert.deepEqual(settings.previewRoots, [], '空预览列表不会被重新播种');
});

test('new panels call tab.create; every Agent selection starts a new tab in the current panel', async t => {
  const f = await setup(t);
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
  const created = await f.call('POST', `/api/projects/${f.pid('one')}/panels`, {});
  assert.equal(created.statusCode, 200, created.body);
  const panelId = created.json().id as string;
  assert.deepEqual(f.herdr.callsFor('tab.create')[0].params, { workspace_id: W1, cwd: join(f.root, 'one'), label: null, focus: false });
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
  const selected = await f.call('POST', `/api/panels/${panelId}/agents`, { kind: 'claude' });
  assert.equal(selected.statusCode, 200, selected.body);
  const first = selected.json(), start = f.herdr.callsFor('agent.start')[0];
  assert.equal(first.id, start.params.pane_id); assert.equal(first.panelId, panelId);
  assert.equal(start.params.kind, 'claude'); assert.equal(start.params.timeout_ms, 30000); assert.equal(start.timeoutMs, 35000);
  assert.equal(f.herdr.callsFor('pane.split').length, 0);
  const again = await f.call('POST', `/api/panels/${panelId}/agents`, { kind: 'claude', split: true });
  assert.equal(again.statusCode, 200, again.body); assert.notEqual(again.json().id, first.id);
  assert.deepEqual(f.herdr.callsFor('pane.split')[0].params, { target_pane_id: first.id, direction: 'right', cwd: join(f.root, 'one'), focus: false });
  assert.equal(f.herdr.callsFor('agent.start').length, 2);
  const second = await f.call('POST', `/api/panels/${panelId}/agents`, { kind: 'codex', split: true });
  assert.equal(second.statusCode, 200, second.body); assert.notEqual(second.json().id, again.json().id);
  assert.deepEqual(f.herdr.callsFor('pane.split')[1].params, { target_pane_id: again.json().id, direction: 'right', cwd: join(f.root, 'one'), focus: false });
  assert.equal(f.herdr.callsFor('agent.start').length, 3);
  assert.equal(f.herdr.native.panes.find(pane => pane.pane_id === first.id)?.agent, 'claude');
  const names = f.server.snapshot().agents.filter(agent => agent.panelId === panelId).map(agent => agent.name);
  assert.deepEqual(names, ['Claude Code', 'Claude Code 2', 'Codex']);
});

test('adding an Agent splits beside a browser pane instead of starting on it', async t => {
  const browserPane = { id: 'herdr-pane-empty', panelId: T2, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 1 };
  const f = await setup(t, false, undefined, { browserPaneDiscovery: async () => [browserPane] });
  const added = await f.call('POST', `/api/panels/${T2}/agents`, { kind: 'codex', split: true });
  assert.equal(added.statusCode, 200, added.body);
  const split = f.herdr.callsFor('pane.split');
  assert.equal(split.length, 1, 'a browser pane is not an available shell, so a new pane is split');
  assert.deepEqual(split[0].params, { target_pane_id: browserPane.id, direction: 'right', cwd: join(f.root, 'two'), focus: false });
  const starts = f.herdr.callsFor('agent.start');
  assert.equal(starts.length, 1);
  assert.notEqual(starts[0].params.pane_id, browserPane.id, 'agent.start must target the new pane, not the browser pane');
  assert.equal(added.json().id, starts[0].params.pane_id);
  assert.equal(f.herdr.native.panes.find(pane => pane.pane_id === browserPane.id)?.agent, undefined, 'the browser pane stays untouched');
});

test('a new shell pre-spawn rejection refreshes its empty pane and retries with the identical Agent start name', async t => {
  const f = await setup(t);
  const created = await f.call('POST', `/api/projects/${f.pid('two')}/panels`, {});
  assert.equal(created.statusCode, 200, created.body);
  const panelId = created.json().id as string;
  f.herdr.onStart = params => {
    assert.equal(f.herdr.native.panes.find(pane => pane.pane_id === params.pane_id)?.agent, undefined);
    if (f.herdr.callsFor('agent.start').length === 1) throw new Error('fixture pane is not an available shell');
  };
  const response = await f.call('POST', `/api/panels/${panelId}/agents`, { kind: 'pi' });
  assert.equal(response.statusCode, 200, response.body);
  const attempts = f.herdr.callsFor('agent.start');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0], 'The retry must reuse the name, pane, kind and timeouts');
  assert.match(String(attempts[0].params.name), /^web-pi-/);
  assert.equal(response.json().id, attempts[0].params.pane_id);
  assert.equal(response.json().kind, 'pi');
  const first = f.herdr.calls.indexOf(attempts[0]), second = f.herdr.calls.indexOf(attempts[1]);
  assert.ok(f.herdr.calls.slice(first + 1, second).some(call => call.method === 'session.snapshot'), 'Re-read native pane state before retrying');
});

test('Agent start timeouts and disconnects are uncertain results and are never retried', async t => {
  const f = await setup(t);
  for (const code of ['timeout', 'disconnected']) {
    f.herdr.onStart = () => { throw Object.assign(new Error(`fixture Agent start ${code}`), { code }); };
    const before = f.herdr.callsFor('agent.start').length;
    const response = await f.call('POST', `/api/panels/${T2}/agents`, { kind: 'pi' });
    assert.ok(response.statusCode >= 500, response.body);
    assert.match(response.json().error, code === 'timeout' ? /超时|timeout/i : /断开|disconnect/i);
    assert.equal(f.herdr.callsFor('agent.start').length, before + 1, code);
    assert.equal(f.herdr.native.panes.find(pane => pane.tab_id === T2)?.agent, undefined);
  }
});

test('successful Agent start waits for its delayed snapshot projection without sending start again', async t => {
  const f = await setup(t);
  const created = await f.call('POST', `/api/projects/${f.pid('two')}/panels`, {});
  assert.equal(created.statusCode, 200, created.body);
  const panelId = created.json().id as string;
  const call = f.herdr.call.bind(f.herdr);
  let startedPane: string | undefined;
  const projections: boolean[] = [];
  t.mock.method(f.herdr, 'call', async <T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> => {
    const result = await call<T>(method, params, timeoutMs);
    if (method === 'agent.start') startedPane = String(params.pane_id);
    if (method === 'session.snapshot' && startedPane) {
      const native = (result as { snapshot: NativeSnapshot }).snapshot;
      if (!projections.length) {
        const pane = native.panes.find(pane => pane.pane_id === startedPane);
        assert.ok(pane);
        pane.agent = undefined; pane.agent_session = undefined;
        native.agents = native.agents.filter(agent => agent.pane_id !== startedPane);
      }
      projections.push(native.panes.some(pane => pane.pane_id === startedPane && pane.agent === 'pi'));
    }
    return result;
  });
  const response = await f.call('POST', `/api/panels/${panelId}/agents`, { kind: 'pi' });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(projections.slice(0, 2), [false, true]);
  assert.equal(f.herdr.callsFor('agent.start').length, 1);
  assert.equal(response.json().id, startedPane);
  assert.equal(response.json().kind, 'pi');
  assert.equal(f.server.snapshot().ui.panels[panelId].activeAgentId, startedPane);
});

test('blocked Agents expose their terminal question and accept only whitelisted keys or text', async t => {
  const f = await setup(t);
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { keys: ['1'] })).statusCode, 409);

  f.herdr.native.panes[0].agent_status = 'blocked';
  f.herdr.output.set(A1, 'Do you want to proceed?\n  1. Yes\n  2. No');
  await f.server.source.refresh();
  const blocked = f.server.snapshot().agents.find(agent => agent.id === A1)!;
  assert.equal(blocked.status, 'queued');
  assert.equal(blocked.inputReady, false);
  assert.match(blocked.pendingInput?.text ?? '', /Do you want to proceed\?/);

  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { keys: ['ctrl+c'] })).statusCode, 400);
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, {})).statusCode, 400);
  assert.equal((await f.call('POST', '/api/agents/missing/input', { keys: ['1'] })).statusCode, 404);

  const keyed = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['1'] });
  assert.equal(keyed.statusCode, 200, keyed.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['1'] });

  f.herdr.native.panes[0].agent_status = 'blocked';
  await f.server.source.refresh();
  const answered = await f.call('POST', `/api/agents/${A1}/input`, { text: '使用第二种方案' });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.equal(f.herdr.callsFor('pane.send_text').at(-1)?.params.text, '使用第二种方案');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
});

test('a typed custom answer focuses the custom row without pressing Enter first', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  const marked = t.mock.method(f.server.source, 'markInputAnswered');
  // Real Claude Code layout: "Type something." is an inline text field, not a row Enter opens.
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n  3. Type something.\n  4. Chat about this\n');
  const answered = await f.call('POST', `/api/agents/${A1}/input`, { text: '自定义方案', answered: 0 });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'down'], ['ctrl+k', 'ctrl+u'], ['enter']], 'an Enter on the empty custom row would decline the question');
  assert.equal(f.herdr.callsFor('pane.send_text').at(-1)?.params.text, '自定义方案');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments), [[A1, 'ask', 0]]);
});

test('a typed custom answer in a multi-select question commits through Submit', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  const marked = t.mock.method(f.server.source, 'markInputAnswered');
  f.herdr.output.set(A1, 'Pick some\n❯ 1. [ ] A\n  2. [ ] B\n  3. [ ] Type something\n     Submit\n  4. Chat about this\n');
  // Typing replaces the placeholder; the cursor stays on the custom row, which is now checked.
  f.herdr.onSendText = () => { f.herdr.output.set(A1, 'Pick some\n  1. [ ] A\n  2. [ ] B\n❯ 3. [✔] 自定义多选\n     Submit\n  4. Chat about this\n'); };
  const answered = await f.call('POST', `/api/agents/${A1}/input`, { text: '自定义多选', answered: 0 });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.equal(f.herdr.callsFor('pane.send_text').at(-1)?.params.text, '自定义多选');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'down'], ['ctrl+k', 'ctrl+u'], ['down', 'enter']], 'typing already checks the custom row; Enter there would uncheck it');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments), [[A1, 'ask', 0]]);
});

test('a typed answer is refused when the terminal menu has no custom row', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  const marked = t.mock.method(f.server.source, 'markInputAnswered');
  // Preview questions render a cursor but no custom row; a blind Enter would answer row 1.
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n');
  const answered = await f.call('POST', `/api/agents/${A1}/input`, { text: '自定义方案', answered: 0 });
  assert.equal(answered.statusCode, 409, answered.body);
  assert.equal(f.herdr.callsFor('pane.send_text').length, 0, 'nothing may be typed into a menu the panel cannot fill');
  assert.equal(marked.mock.calls.length, 0);
});

test('a working Agent with a native question accepts a navigated option', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1 });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['down', 'enter'] });
});

test('a delivered answer is recorded so a refresh cannot re-show the question', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  const marked = t.mock.method(f.server.source, 'markInputAnswered');
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n');
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0 })).statusCode, 200);
  assert.deepEqual(marked.mock.calls.map(call => call.arguments), [[A1, 'ask', 0]]);

  // Checking a box is not an answer: the prompt must stay visible after a toggle.
  f.herdr.output.set(A1, 'Pick some\n❯ 1. [ ] A\n  2. [ ] B\n');
  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { option: 0, toggle: true, answered: 0 })).statusCode, 200);
  assert.equal(marked.mock.calls.length, 1);

  assert.equal((await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: -1 })).statusCode, 400);
});

test('an older highlighted menu in the transcript never moves the current cursor', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // The old menu still shows its cursor on row 2; only the bottom block belongs to this question.
  f.herdr.output.set(A1, '  1. Old A\n❯ 2. Old B\nPick a path\n❯ 1. Fast\n  2. Safe\n');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0 });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] }, 'the first option is already selected');
});

// Claude Code 2.1.332 AskUserQuestion layouts captured in `.weeco/tasks/live-evidence.md`:
// a multi-question tab advances with a bare `Next`, a single-question one commits with `Submit`.
const tabRule = '────────────────────────────────────────────────────────';
const multiTwoTab = [
  tabRule,
  '←  ☐ Fruits  ☐ Fix  ✔ Submit  →',
  '',
  'Pick fruits?',
  '',
  '❯ 1. [ ] Apple',
  '         Choose apple',
  '  2. [ ] Pear',
  '         Choose pear',
  '  3. [ ] Type something',
  '     Next',
  tabRule,
  '  4. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
].join('\n');
const multiTwoChecked = multiTwoTab.replace('❯ 1. [ ] Apple', '❯ 1. [✔] Apple');
const multiTwoSecondQuestion = [
  tabRule,
  '←  ☐ Fruits  ☒ Fix  ✔ Submit  →',
  '',
  'Pick one?',
  '',
  '❯ 1. X',
  '         Choose X',
  '  2. Y',
  '         Choose Y',
  '  3. Type something',
  '     Submit',
  tabRule,
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
const multiSingleTab = [
  tabRule,
  '←  ☐ Test  ✔ Submit  →',
  '',
  'Space or Enter?',
  '',
  '❯ 1. [ ] Alpha',
  '         Choose Alpha',
  '  2. [ ] Beta',
  '         Choose Beta',
  '  3. [ ] Type something',
  '     Submit',
  tabRule,
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
const draftedMultiNext = [
  tabRule,
  '←  ☒ Multi  ☐ Single  ✔ Submit  →',
  '',
  'Pick two?',
  '',
  '  1. [ ] A',
  '         Choose A',
  '  2. [ ] B',
  '         Choose B',
  '❯ 3. [✔] 草稿M',
  '     Next',
  tabRule,
  '  4. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in VS Code · Esc to cancel',
].join('\n');
// Verifier counterexample: the highlighted row scrolled above a narrow viewport, so only
// plain numbered rows remain. `Beta` is visible and unticked; row 1 is off-screen.
const clippedEmpty = [
  'Pick some',
  '',
  '  2. [ ] Beta',
  '  3. [ ] Type something',
  '     Submit',
  '───────────────',
  '  4. Chat about this',
].join('\n');
const clippedBetaChecked = clippedEmpty.replace('  2. [ ] Beta', '  2. [✔] Beta');
// Claude's page after confirming an empty multi-select: it must never receive another Enter.
const warningReviewPage = 'Review your answers\n⚠ Some questions are unanswered\n\n❯ 1. Submit answers\n  2. Cancel';

test('multi-select toggles with space and submits through the Submit row', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Space or Enter?', multiSelect: true, options: [{ label: 'Alpha' }, { label: 'Beta' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // Live evidence (2.1.332): Space ticks the current row (`[✔]`); Enter does too, but Space
  // cannot advance or commit if the cursor parse is wrong, so it stays the toggle key.
  f.herdr.output.set(A1, multiSingleTab);
  const toggled = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, toggle: true });
  assert.equal(toggled.statusCode, 200, toggled.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['down', 'space'] }, 'a multi-select row toggles instead of submitting');

  f.herdr.output.set(A1, multiSingleTab.replace('❯ 1. [ ] Alpha', '❯ 1. [✔] Alpha'));
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['down', 'down', 'down', 'enter'] }, 'submit moves to the Submit row first');

  const mixed = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, option: 0 });
  assert.equal(mixed.statusCode, 400, mixed.body);
});

test('an empty multi-select refuses to advance from Next/Submit and sends no key', async t => {
  const f = await setup(t);
  const questions = [
    { question: 'Pick fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] },
    { question: 'Pick one?', options: [{ label: 'X' }, { label: 'Y' }] },
  ];
  const prompt: AgentPrompt = { ...adapterPrompt, title: 'Pick fruits?', questions };
  pinPending(t, f, { questions, callId: 'ask', prompt });
  f.herdr.output.set(A1, multiTwoTab);
  const promptId = await promptIdFor(f, multiTwoTab);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const sends = f.herdr.callsFor('agent.send_keys').length;

  // The production path carries a prompt and is planned by the adapter, so it must be gated too.
  const structured = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-empty-next-1', promptId });
  assert.equal(structured.statusCode, 409, structured.body);
  assert.equal(structured.json<{ code?: string }>().code, 'empty_selection');
  assert.match(structured.json<{ error: string }>().error, /若已勾选，请把光标移到已勾选的选项上/);

  // A legacy request without requestId has no receipt and must be refused the same way.
  const legacy = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(legacy.statusCode, 409, legacy.body);
  assert.equal(legacy.json<{ code?: string }>().code, 'empty_selection');
  assert.match(legacy.json<{ error: string }>().error, /若已勾选，请把光标移到已勾选的选项上/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'an empty commit must not press Next or Submit');
  assert.equal(marked.mock.calls.length, 0);
});

test('a clipped multi-select with no visible tick is refused before any key', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 200 });
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'Alpha' }, { label: 'Beta' }] }];
  const prompt: AgentPrompt = { id: 'ask', kind: 'question', title: 'Pick some', questions, allowCancel: true, source: 'native', confidence: 'exact' };
  pinPending(t, f, { questions, callId: 'ask', prompt });
  f.herdr.output.set(A1, clippedEmpty);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const sends = f.herdr.callsFor('agent.send_keys').length;

  // A clipped frame cannot mint a prompt id (no active cursor), so the new-path request carries
  // only requestId — exactly what the snapshot exposes for this asking.
  const structured = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-clipped-empty' });
  assert.equal(structured.statusCode, 409, structured.body);
  assert.equal(structured.json<{ code?: string }>().code, 'empty_selection');
  assert.match(structured.json<{ error: string }>().error, /若已勾选，请把光标移到已勾选的选项上/);

  const legacy = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(legacy.statusCode, 409, legacy.body);
  assert.equal(legacy.json<{ code?: string }>().code, 'empty_selection');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a clipped empty commit must not send up/down/enter');
  assert.equal(marked.mock.calls.length, 0, 'a refused commit is not marked answered');
});

test('a clipped multi-select with a visible tick still submits', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'Alpha' }, { label: 'Beta' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, clippedBetaChecked);
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: [...Array(5).fill('up'), 'down', 'down', 'down', 'enter'] }, 'the visible tick proves the selection; the clipped Submit row is still reachable');
});

test('a warning review page never receives a confirming Enter', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'Alpha' }, { label: 'Beta' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, warningReviewPage);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const sends = f.herdr.callsFor('agent.send_keys').length;

  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 409, submitted.body);
  assert.equal(submitted.json<{ code?: string }>().code, 'empty_selection');
  const option = await f.call('POST', `/api/agents/${A1}/input`, { option: 0 });
  assert.equal(option.statusCode, 409, option.body);
  assert.equal(option.json<{ code?: string }>().code, 'empty_selection');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'neither submit nor option may touch the warning page');
  assert.equal(marked.mock.calls.length, 0, 'the warning page is never reported as answered');
});

test('an adapter answer that opens the warning review is not confirmed', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 200 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const sends = f.herdr.callsFor('agent.send_keys').length;

  // The warning page is already in front of the adapter: no plan may touch it.
  f.herdr.output.set(A1, warningReviewPage);
  const directSubmit = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'warn-direct-submit' });
  assert.equal(directSubmit.statusCode, 409, directSubmit.body);
  assert.equal(directSubmit.json<{ code?: string }>().code, 'empty_selection');
  const directOption = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'warn-direct-option' });
  assert.equal(directOption.statusCode, 409, directOption.body);
  assert.equal(directOption.json<{ code?: string }>().code, 'empty_selection');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'the adapter must not send on the warning page');
  assert.equal(marked.mock.calls.length, 0);

  // A plan whose answer opens the warning page must not confirm it.
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, warningReviewPage); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-warn-review', promptId });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json<{ code?: string }>().code, 'empty_selection');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').slice(sends).map(call => call.params.keys), [['enter']], 'the warning page must not receive a second Enter');
  assert.equal(marked.mock.calls.length, 0, 'an unconfirmed warning review stays retryable');
});

test('a drafted custom row advances from Next as the multi-select selection', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [
    { question: 'Pick two?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
    { question: 'Pick one?', options: [{ label: 'X' }, { label: 'Y' }] },
  ];
  pinPending(t, f, { questions, callId: 'ask' });
  f.herdr.output.set(A1, draftedMultiNext);
  const promptId = await promptIdFor(f, draftedMultiNext);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, multiTwoSecondQuestion); };
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-draft-next', promptId });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'enter']], 'the draft row is already ticked; only Next remains');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]], 'only the answered question is marked');
});

test('Submit advances through a bare Next and is delivered once the next question appears', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [
    { question: 'Pick fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] },
    { question: 'Pick one?', options: [{ label: 'X' }, { label: 'Y' }] },
  ];
  pinPending(t, f, { questions, callId: 'ask' });
  f.herdr.output.set(A1, multiTwoChecked);
  const promptId = await promptIdFor(f, multiTwoChecked);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, multiTwoSecondQuestion); };
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-next-0001', promptId });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'down', 'down', 'enter']], 'the cursor walks from Apple to the bare Next, then Enter advances');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]], 'the next question must stay visible: mark only this index, never all');
});

test('an adapter-driven Next advance is delivered from the head change, marking only this index', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [
    { question: 'Pick fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] },
    { question: 'Pick one?', options: [{ label: 'X' }, { label: 'Y' }] },
  ];
  const prompt: AgentPrompt = { ...adapterPrompt, title: 'Pick fruits?', questions };
  pinPending(t, f, { questions, callId: 'ask', prompt });
  f.herdr.output.set(A1, multiTwoChecked);
  const promptId = await promptIdFor(f, multiTwoChecked);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const pearCursor = multiTwoChecked.replace('❯ 1. [✔] Apple', '  1. [✔] Apple').replace('  2. [ ] Pear', '❯ 2. [ ] Pear');
  const customCursor = pearCursor.replace('❯ 2. [ ] Pear', '  2. [ ] Pear').replace('  3. [ ] Type something', '❯ 3. [ ] Type something');
  const nextCursor = customCursor.replace('❯ 3. [ ] Type something', '  3. [ ] Type something').replace('     Next', '     ❯ Next');
  // The second question is a preview: numbered rows, no advance row, so the plan stops on it.
  const secondPreview = 'Pick one?\n  1. X\n❯ 2. Y\n';
  let downs = 0;
  f.herdr.onSendKeys = params => {
    const keys = params.keys as string[];
    if (keys.length === 1 && keys[0] === 'down') downs += 1;
    if (downs === 1 && keys[0] === 'down') f.herdr.output.set(A1, pearCursor);
    if (downs === 2 && keys[0] === 'down') f.herdr.output.set(A1, customCursor);
    if (downs === 3 && keys[0] === 'down') f.herdr.output.set(A1, nextCursor);
    if (keys.includes('enter')) f.herdr.output.set(A1, secondPreview);
  };
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-next-adapter', promptId });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down'], ['down'], ['down'], ['enter']], 'the adapter proves the highlight on Next before its Enter');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]], 'the head changed to the next question; only this index is marked');
});

test('an adapter Next advance stops on a complete second question and leaves it answerable', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [
    { question: 'Pick fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Pear' }] },
    { question: 'Pick one?', options: [{ label: 'X' }, { label: 'Y' }] },
  ];
  const prompt: AgentPrompt = { ...adapterPrompt, title: 'Pick fruits?', questions };
  pinPending(t, f, { questions, callId: 'ask', prompt });
  f.herdr.output.set(A1, multiTwoChecked);
  const identity = await f.server.source.promptIdentity(A1, multiTwoChecked);
  assert.ok(identity?.promptId && identity.contentKey, 'the first question must expose a prompt and content key');
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const pearCursor = multiTwoChecked.replace('❯ 1. [✔] Apple', '  1. [✔] Apple').replace('  2. [ ] Pear', '❯ 2. [ ] Pear');
  const customCursor = pearCursor.replace('❯ 2. [ ] Pear', '  2. [ ] Pear').replace('  3. [ ] Type something', '❯ 3. [ ] Type something');
  const nextCursor = customCursor.replace('❯ 3. [ ] Type something', '  3. [ ] Type something').replace('     Next', '     ❯ Next');
  let downs = 0;
  let enters = 0;
  f.herdr.onSendKeys = params => {
    const keys = params.keys as string[];
    if (keys.length === 1 && keys[0] === 'down') downs += 1;
    if (downs === 1 && keys[0] === 'down') f.herdr.output.set(A1, pearCursor);
    if (downs === 2 && keys[0] === 'down') f.herdr.output.set(A1, customCursor);
    if (downs === 3 && keys[0] === 'down') f.herdr.output.set(A1, nextCursor);
    if (keys.includes('enter')) {
      enters += 1;
      // The first Enter advances to the second question's complete menu (its own Submit row).
      f.herdr.output.set(A1, multiTwoSecondQuestion);
    }
  };
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-next-complete', promptId: identity.promptId, contentKey: identity.contentKey });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down'], ['down'], ['down'], ['enter']], 'nothing may be sent on the second question');
  assert.equal(enters, 1, 'the plan must stop after the Enter that advanced');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]], 'only the answered question is marked, never all');
  assert.match(f.herdr.output.get(A1) ?? '', /Pick one\?/, 'the second question stays on screen');

  // The next question keeps answering: an option answer on index 1 is still accepted.
  const answered = 'All tests passed.\n✻ Worked for 3s';
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, answered); };
  const secondId = await promptIdFor(f, multiTwoSecondQuestion);
  const second = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 1, requestId: 'answer-next-second', promptId: secondId });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().outcome, 'delivered');
});

test('a Submit without a locatable Next/Submit row is refused instead of pressing the cursor row', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // A checked list with no advance/submit row: Enter would tick whatever row the cursor holds.
  f.herdr.output.set(A1, 'Pick some\n❯ 1. [✔] A\n  2. [ ] B\n');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const response = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(response.statusCode, 409, response.body);
  assert.match(response.json<{ error: string }>().error, /推进\/提交行/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'no blind Enter may reach the cursor row');
});

test('a bare Submit row without a number is still reachable from the cursor', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }, { label: 'D' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // Real Claude Code multi-select layout: Submit is an unnumbered row after "Type something".
  f.herdr.output.set(A1, 'Pick some\n  1. [✔] A\n❯ 2. [✔] B\n  3. [ ] C\n  4. [ ] D\n  5. [ ] Type something\n     Submit\n  6. Chat about this\nEnter to select · ↑/↓ to navigate · Esc to cancel\n');
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['down', 'down', 'down', 'down', 'enter'] }, 'the cursor must walk from B down to Submit');
});

test('multi-select submit confirms the review screen so the Agent can continue', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // Real Claude Code flow: the Submit row only opens a second "Review your answers" screen.
  f.herdr.output.set(A1, 'Pick some\n  1. [✔] A\n❯ 2. [✔] B\n  3. [ ] C\n  4. [ ] Type something\n     Submit\n  5. Chat about this\n');
  const review = 'Review your answers\n ● Pick some\n   → A, B\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n';
  const native = f.herdr.call.bind(f.herdr);
  t.mock.method(f.herdr, 'call', async (method: string, params: Record<string, unknown>, timeoutMs?: number) => {
    const result = await native(method, params, timeoutMs);
    if (method === 'agent.send_keys' && Array.isArray(params.keys) && (params.keys as string[]).includes('enter')) f.herdr.output.set(A1, review);
    return result;
  });
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  const sends = f.herdr.callsFor('agent.send_keys').map(call => call.params);
  assert.deepEqual(sends.at(-2), { target: A1, keys: ['down', 'down', 'down', 'enter'] }, 'the first Enter opens the review screen');
  assert.deepEqual(sends.at(-1), { target: A1, keys: ['enter'] }, 'the review screen needs its own confirmation');
});

test('submitting from the review screen presses Enter once', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, 'Review your answers\n ● Pick some\n   → A, B\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n');
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params), [{ target: A1, keys: ['enter'] }], 'an already-open review screen must not be confirmed twice');
});

test('a review screen whose cursor sits on Cancel moves up before Enter', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // The highlight is on "2. Cancel": a bare Enter here would cancel the whole answer.
  f.herdr.output.set(A1, 'Review your answers\n ● Pick some\n   → A, B\n\nReady to submit your answers?\n\n  1. Submit answers\n❯ 2. Cancel\n');
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params), [{ target: A1, keys: ['up', 'enter'] }], 'the cursor must reach Submit before the confirming Enter');
});

test('a final single-select answer confirms the review screen too', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n');
  const review = 'Review your answers\n ● Pick a path\n   → Fast\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n';
  const native = f.herdr.call.bind(f.herdr);
  t.mock.method(f.herdr, 'call', async (method: string, params: Record<string, unknown>, timeoutMs?: number) => {
    const result = await native(method, params, timeoutMs);
    if (method === 'agent.send_keys' && Array.isArray(params.keys) && (params.keys as string[]).includes('enter')) f.herdr.output.set(A1, review);
    return result;
  });
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0 });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params), [
    { target: A1, keys: ['enter'] },
    { target: A1, keys: ['enter'] },
  ], 'the last answer of a multi-question flow also needs the review confirmation');
});

test('a review heading in the transcript never draws a stray Enter', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  // The phrase sits in the transcript above; the live menu has its own Submit row and no review screen.
  const transcript = ['Review your answers', ' ● Pick some', '   → A, B', '', 'Ready to submit your answers?', ...Array(12).fill('… earlier output …')].join('\n');
  f.herdr.output.set(A1, `${transcript}\nPick some\n❯ 1. [✔] A\n  2. [ ] B\n     Submit\n`);
  const response = await f.call('POST', `/api/agents/${A1}/input`, { submit: true });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 1, 'only the Submit-row navigation is sent');
});

test('an unanswered question is cancelled with Esc only while its menu is on screen', async t => {
  const f = await setup(t);
  const questions = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput: { questions, callId: 'ask' } } : agent),
  }));
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Fast\n  2. Safe\n');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const cancelled = await f.call('POST', `/api/agents/${A1}/input`, { cancel: true });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['esc'] });

  // A question the Agent already left behind must not receive a stray Esc in its composer.
  f.herdr.output.set(A1, 'Pick a path\n  Fast\n  Safe\n');
  const stale = await f.call('POST', `/api/agents/${A1}/input`, { cancel: true });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.match(stale.json<{ error: string }>().error, /Herdr/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends + 1);

  const mixed = await f.call('POST', `/api/agents/${A1}/input`, { cancel: true, keys: ['enter'] });
  assert.equal(mixed.statusCode, 400, mixed.body);
});

// ── New-path answer tests: requestId + promptId, verification, receipts ──────────────
type Fixture = Awaited<ReturnType<typeof setup>>;
const singleQuestion = [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }];
const singleScreen = 'Pick a path\n❯ 1. Fast\n  2. Safe\n';

function pinPending(t: TestContext, f: Fixture, pendingInput: Record<string, unknown>) {
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  t.mock.method(f.server.source, 'snapshot', () => ({
    ...snapshot(),
    agents: snapshot().agents.map(agent => agent.id === A1 ? { ...agent, pendingInput } : agent),
  }));
}
async function promptIdFor(f: Fixture, screen: string): Promise<string> {
  const identity = await f.server.source.promptIdentity(A1, screen);
  assert.ok(identity?.promptId, 'the visible screen must yield a prompt id');
  return identity.promptId;
}
async function until(condition: () => boolean, label: string, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.ok(condition(), label);
}

test('a new-path single-select answer is confirmed before it is marked answered', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, ''); };
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-single-0001', promptId });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json<{ outcome: string; requestId: string; promptId: string }>();
  assert.equal(body.outcome, 'delivered');
  assert.equal(body.requestId, 'answer-single-0001');
  assert.equal(body.promptId, promptId);
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]]);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 1);
});

test('a new-path custom text answer is confirmed after the menu leaves', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  const screen = 'Pick a path\n❯ 1. Fast\n  2. Safe\n  3. Type something.\n';
  f.herdr.output.set(A1, screen);
  const promptId = await promptIdFor(f, screen);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, ''); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { text: '自定义方案', answered: 0, requestId: 'answer-text-0001', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.equal(f.herdr.callsFor('pane.send_text').at(-1)?.params.text, '自定义方案');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'down'], ['ctrl+k', 'ctrl+u'], ['enter']]);
});

test('a toggle is only applied after the checkbox flips, and a submit walk waits for the review', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [{ question: 'Pick some', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] }];
  pinPending(t, f, { questions, callId: 'ask' });
  const screen = 'Pick some\n❯ 1. [ ] A\n  2. [ ] B\n  3. [ ] C\n     Submit\n';
  f.herdr.output.set(A1, screen);
  const promptId = await promptIdFor(f, screen);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  f.herdr.onSendKeys = params => {
    if ((params.keys as string[]).includes('space')) f.herdr.output.set(A1, 'Pick some\n  1. [ ] A\n  2. [ ] B\n❯ 3. [✔] C\n     Submit\n');
  };
  const toggled = await f.call('POST', `/api/agents/${A1}/input`, { option: 2, toggle: true, answered: 0, requestId: 'answer-toggle-0001', promptId });
  assert.equal(toggled.statusCode, 200, toggled.body);
  assert.equal(toggled.json().outcome, 'applied');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'down', 'space']], '2.1.332 ticks with Space and the checkbox flip is the witness');
  assert.equal(marked.mock.calls.length, 0, 'a toggle is not an answer');

  // The same prompt id is still valid: toggles do not end the asking.
  const review = 'Review your answers\n✔ Q1: A\n✔ Q2: C\n\n❯ 1. Submit answers\n';
  let enters = 0;
  f.herdr.onSendKeys = params => {
    if (!(params.keys as string[]).includes('enter')) return;
    enters += 1;
    f.herdr.output.set(A1, enters === 1 ? review : '');
  };
  const submitted = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-submit-0001', promptId });
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().outcome, 'delivered');
  assert.equal(enters, 2, 'Submit opens the review screen; a second Enter confirms it');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]]);
});

test('a stale prompt id is refused before any key is sent', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 300 });
  const questions = [
    { question: 'FIRST_QUESTION', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { question: 'SECOND_QUESTION', options: [{ label: 'Gamma' }, { label: 'Delta' }] },
  ];
  pinPending(t, f, { questions, callId: 'ask' });
  const first = 'FIRST_QUESTION\n❯ 1. Alpha\n  2. Beta\n';
  f.herdr.output.set(A1, first);
  const promptId = await promptIdFor(f, first);
  const sends = f.herdr.callsFor('agent.send_keys').length;
  // The terminal moved to the next question after the client rendered the first one.
  f.herdr.output.set(A1, 'SECOND_QUESTION\n❯ 1. Gamma\n  2. Delta\n');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-stale-0001', promptId });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a stale answer must not send a key');

  // The second question is a different asking; answering it as index 0 is refused.
  const secondId = await promptIdFor(f, 'SECOND_QUESTION\n❯ 1. Gamma\n  2. Delta\n');
  const wrongIndex = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-index-0001', promptId: secondId });
  assert.equal(wrongIndex.statusCode, 409, wrongIndex.body);
  assert.equal(wrongIndex.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends);
});

test('a menu whose labels changed between render and answer is refused', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 300 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const sends = f.herdr.callsFor('agent.send_keys').length;
  f.herdr.output.set(A1, 'Pick a path\n❯ 1. Slow\n  2. Safer\n');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-changed-0001', promptId });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends);
});

test('a draft reshaping the same question is never delivered', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 200 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  // The plan sends Enter and the same question's frame then grows a draft row. That shape
  // change must not hide the card: the terminal is still waiting on this question.
  f.herdr.onSendKeys = params => {
    if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, 'Pick a path\n  1. Fast\n❯ 2. Safe\n  3. 我的回答\n');
  };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-stale-draft', promptId });
  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().code, 'answer_unknown');
  assert.equal(marked.mock.calls.length, 0, 'a still-waiting question must stay retryable');
});

// A narrow pane wraps every option, which makes the question taller than the viewport. The
// highlighted row then scrolls above it, so the visible frame holds plain numbered rows only.
const clippedScreen = [
  '     直接在当前', '     分支和当前', '     目录上迁移', '     。改动都在',
  '  4. 提交到临时', '     分支再建', '     worktree',
  '  5. Type', '     something.', '───────────────', '  6. Chat about', '  this',
  '', 'Enter to select', '· ↑/↓ to', 'navigate · Esc', 'to cancel',
].join('\n');
const clippedQuestions = [{
  question: '当前 37 个未提交改动（agent 相关新代码）不会进入 worktree，你希望怎么处理？',
  options: [
    { label: '先提交，再建 worktree（推荐）' },
    { label: 'stash 后建 worktree' },
    { label: '直接在当前 checkout 做' },
    { label: '提交到临时分支再建 worktree' },
  ],
}];

test('a clipped menu without a visible cursor answers the clicked option', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: clippedQuestions, callId: 'ask' });
  f.herdr.output.set(A1, clippedScreen);
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, ''); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-clipped-01' });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  // The cursor is anchored on option 1 (Up clamps), then stepped to the clicked option.
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [[...Array(7).fill('up'), 'down', 'enter']]);
});

test('a clipped menu whose visible rows belong to another question is refused', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 300 });
  pinPending(t, f, { questions: clippedQuestions, callId: 'ask' });
  f.herdr.output.set(A1, ['  1. Gamma option', '  2. Delta option', '', 'Enter to select'].join('\n'));
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-clipped-02' });
  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a mismatched clipped menu must not receive a key');
});

test('a clipped multi-select locates its Submit row by absolute row number', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [{ question: '选择要保留的部分', multiSelect: true, options: [{ label: 'A 部分' }, { label: 'B 部分' }] }];
  pinPending(t, f, { questions, callId: 'ask' });
  // The highlighted row scrolled away; Submit follows the numbered rows it belongs to.
  f.herdr.output.set(A1, ['  2. [✔] B 部分', '     Submit', '', 'Enter to select'].join('\n'));
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, ''); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { submit: true, answered: 0, requestId: 'answer-clipped-03' });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [[...Array(5).fill('up'), 'down', 'down', 'enter']]);
});

test('keys that leave the same menu visible are reported unknown, not delivered', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 200 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-unknown-0001', promptId });
  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().code, 'answer_unknown');
  assert.equal(marked.mock.calls.length, 0, 'an unconfirmed answer stays retryable');
});

test('an uncertain answer retires the prompt id so a retry must re-read the question', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 200 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = params => {
    if ((params.keys as string[]).includes('enter')) throw Object.assign(new Error('fixture transport timeout'), { code: 'timeout' });
  };
  const first = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-uncertain-01', promptId });
  assert.equal(first.statusCode, 502, first.body);
  assert.equal(first.json().code, 'answer_unknown');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const after = await f.server.source.promptIdentity(A1);
  assert.ok(after?.promptId);
  assert.notEqual(after.promptId, promptId, 'an uncertain send must advance the asking epoch');
  const retried = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-uncertain-02', promptId });
  assert.equal(retried.statusCode, 409, retried.body);
  assert.equal(retried.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a stale retry must not send another key');
});

test('a duplicate request id joins the in-flight attempt instead of sending twice', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  f.herdr.onSendKeys = async () => { if (!held) { held = true; await gate; } f.herdr.output.set(A1, ''); };
  const payload = { option: 1, answered: 0, requestId: 'answer-dup-0001', promptId };
  const first = f.call('POST', `/api/agents/${A1}/input`, payload);
  await until(() => held, 'the first attempt must reach the terminal');
  const second = f.call('POST', `/api/agents/${A1}/input`, payload);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(b.statusCode, 200, b.body);
  assert.equal(a.json().outcome, 'delivered');
  assert.equal(b.json().outcome, 'delivered');
  assert.equal(b.json().replayed, true);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 1);
});

test('a settled request id replays its outcome and never sends again', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, ''); };
  const payload = { option: 1, answered: 0, requestId: 'answer-replay-0001', promptId };
  const first = await f.call('POST', `/api/agents/${A1}/input`, payload);
  assert.equal(first.statusCode, 200, first.body);
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const second = await f.call('POST', `/api/agents/${A1}/input`, payload);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().outcome, 'delivered');
  assert.equal(second.json().replayed, true);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends);

  const reused = await f.call('POST', `/api/agents/${A1}/input`, { ...payload, option: 0 });
  assert.equal(reused.statusCode, 409, reused.body);
  assert.equal(reused.json().code, 'request_id_reused');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends);
});

test('a terminal-only prompt gets a content prompt id and refuses a changed screen', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 400 });
  const text = 'Do you want to proceed?\n  1. Yes\n  2. No';
  pinPending(t, f, { text });
  f.herdr.output.set(A1, text);
  const promptId = await promptIdFor(f, text);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, '$ done'); };
  const answered = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'], requestId: 'answer-textonly-01', promptId });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.equal(answered.json().outcome, 'delivered');

  const changed = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'], requestId: 'answer-textonly-02', promptId });
  assert.equal(changed.statusCode, 409, changed.body);
  assert.equal(changed.json().code, 'prompt_changed');
});

// ── Adapter-driven answers: a structured prompt is planned one step at a time ────────
const adapterPrompt: AgentPrompt = {
  id: 'ask', kind: 'question', title: 'Pick a path',
  questions: [{ question: 'Pick a path', options: [{ label: 'Fast' }, { label: 'Safe' }] }],
  allowCancel: true, source: 'native', confidence: 'exact',
};
/** What the pane shows once the answer landed. An empty read counts as unreadable, not answered. */
const answeredScreen = 'All tests passed.\n✻ Worked for 3s';

test('a structured prompt is answered by its adapter plan, one key per fresh read', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const moved = 'Pick a path\n  1. Fast\n❯ 2. Safe\n';
  f.herdr.onSendKeys = params => {
    const keys = params.keys as string[];
    if (keys.includes('down')) f.herdr.output.set(A1, moved);
    if (keys.includes('enter')) f.herdr.output.set(A1, answeredScreen);
  };
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-adapter-01', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.equal(response.json().promptId, promptId, 'the validated asking identity is echoed back');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down'], ['enter']],
    'the adapter plans one key at a time instead of a fixed key script');
  assert.ok(f.herdr.callsFor('agent.read').length >= 3, 'the screen is re-read between steps');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]]);
});

test('an adapter answer that ends on Claude review confirms the review page', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 300 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const review = 'Review your answers\n● Pick a path\n   → Fast\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n';
  let enters = 0;
  f.herdr.onSendKeys = params => {
    if (!(params.keys as string[]).includes('enter')) return;
    enters += 1;
    f.herdr.output.set(A1, enters === 1 ? review : answeredScreen);
  };
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-adapter-review', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.equal(enters, 2, 'the review page needs its own Enter after the adapter answer');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]]);
});

test('an adapter cancel marks the whole prompt answered', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('esc')) f.herdr.output.set(A1, answeredScreen); };
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  const response = await f.call('POST', `/api/agents/${A1}/input`, { cancel: true, requestId: 'answer-adapter-cancel', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['esc']], 'cancel is one Escape from the plan');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 'all']]);
});

test('a Codex approval is planned by the Codex adapter, not the Claude one', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  f.herdr.native.panes[0].agent = 'codex';
  await f.server.source.refreshFresh();
  const screen = 'Action Required\nDo you want to proceed?\n❯ 1. Yes, proceed (y)\n  2. No (n)\n';
  // The card comes from the Codex adapter itself, exactly as the snapshot would build it.
  const prompt = codexTerminalPrompt(screen, { agentStatus: 'idle', inputReady: false });
  assert.ok(prompt, 'the fixture screen must parse as a Codex approval');
  pinPending(t, f, { questions: prompt.questions, callId: prompt.id, prompt, kind: 'approval' });
  f.herdr.output.set(A1, screen);
  const promptId = await promptIdFor(f, screen);
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, 'Working...'); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-codex-01', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['y']],
    'Codex advertises a direct y shortcut; the dispatcher uses the key the adapter chose');
});

test('answering the first of two questions is delivered when the screen advances', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  const questions = [
    { question: 'FIRST_QUESTION', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { question: 'SECOND_QUESTION', options: [{ label: 'Gamma' }, { label: 'Delta' }] },
  ];
  const prompt: AgentPrompt = { ...adapterPrompt, questions };
  pinPending(t, f, { questions, callId: 'ask', prompt });
  const first = 'FIRST_QUESTION\n❯ 1. Alpha\n  2. Beta\n';
  f.herdr.output.set(A1, first);
  const promptId = await promptIdFor(f, first);
  const marked = t.mock.method(f.server.source, 'markInputAnsweredFor');
  f.herdr.onSendKeys = () => { f.herdr.output.set(A1, 'SECOND_QUESTION\n❯ 1. Gamma\n  2. Delta\n'); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-adapter-multi', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['enter']],
    'the first question is confirmed once');
  assert.deepEqual(marked.mock.calls.map(call => call.arguments.slice(0, 3)), [[A1, 'ask', 0]],
    'the question the client answered is marked, not the one that replaced it');
});

test('a structured prompt text answer types once and submits through the plan', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  const focused = 'Pick a path\n  1. Fast\n  2. Safe\n❯ 3. Type something.\n';
  f.herdr.output.set(A1, focused);
  const promptId = await promptIdFor(f, focused);
  f.herdr.onSendText = () => { f.herdr.output.set(A1, 'Pick a path\n  1. Fast\n  2. Safe\n❯ 3. 自定义方案\n'); };
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, answeredScreen); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { text: '自定义方案', answered: 0, requestId: 'answer-adapter-02', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('pane.send_text').map(call => call.params.text), ['自定义方案'],
    'text goes through the text channel, not agent.send_keys');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['enter']],
    'the draft replaced the custom row but the plan still submits once');
});

test('an adapter answer replay returns the same receipt without another key', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = params => {
    const keys = params.keys as string[];
    if (keys.includes('down')) f.herdr.output.set(A1, 'Pick a path\n  1. Fast\n❯ 2. Safe\n');
    if (keys.includes('enter')) f.herdr.output.set(A1, answeredScreen);
  };
  const payload = { option: 1, answered: 0, requestId: 'answer-adapter-replay', promptId };
  const first = await f.call('POST', `/api/agents/${A1}/input`, payload);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().outcome, 'delivered');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const second = await f.call('POST', `/api/agents/${A1}/input`, payload);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().replayed, true);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a settled request id never sends again');
});

test('a duplicate adapter request joins the in-flight plan instead of sending twice', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  f.herdr.onSendKeys = async params => {
    const keys = params.keys as string[];
    if (keys.includes('down')) {
      if (!held) { held = true; await gate; }
      f.herdr.output.set(A1, 'Pick a path\n  1. Fast\n❯ 2. Safe\n');
    }
    if (keys.includes('enter')) f.herdr.output.set(A1, answeredScreen);
  };
  const payload = { option: 1, answered: 0, requestId: 'answer-adapter-dup', promptId };
  const first = f.call('POST', `/api/agents/${A1}/input`, payload);
  await until(() => held, 'the first adapter step must reach the terminal');
  const second = f.call('POST', `/api/agents/${A1}/input`, payload);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(b.statusCode, 200, b.body);
  assert.equal(a.json().outcome, 'delivered');
  assert.equal(b.json().replayed, true);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down'], ['enter']],
    'the joined request must not start a second plan');
});

test('an answer whose content key or question index moved is refused before any key', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 300 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const identity = await f.server.source.promptIdentity(A1, singleScreen);
  assert.ok(identity?.contentKey, 'the fixture screen must yield a content key');
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const movedContent = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-adapter-ck', promptId, contentKey: '0000000000000000' });
  assert.equal(movedContent.statusCode, 409, movedContent.body);
  assert.equal(movedContent.json().code, 'prompt_changed');
  const movedIndex = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, requestId: 'answer-adapter-qi', promptId, contentKey: identity.contentKey, questionIndex: 1 });
  assert.equal(movedIndex.statusCode, 409, movedIndex.body);
  assert.equal(movedIndex.json().code, 'prompt_changed');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'a mismatched asking must not receive a key');

  // The exact identity the snapshot exposed is accepted.
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, answeredScreen); };
  const accepted = await f.call('POST', `/api/agents/${A1}/input`, { option: 0, answered: 0, requestId: 'answer-adapter-ok', promptId, contentKey: identity.contentKey });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.json().outcome, 'delivered');
});

test('a prompt the adapter cannot plan sends no key and stays retryable', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 150 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask', prompt: adapterPrompt });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  const sends = f.herdr.callsFor('agent.send_keys').length;
  const response = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'], requestId: 'answer-adapter-none', promptId });
  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().code, 'answer_unknown');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, sends, 'next() undefined must never press a key');
});

test('a pending input without a normalized prompt keeps the legacy single-send path', async t => {
  const f = await setup(t, false, undefined, { answerVerifyMs: 500 });
  pinPending(t, f, { questions: singleQuestion, callId: 'ask' });
  f.herdr.output.set(A1, singleScreen);
  const promptId = await promptIdFor(f, singleScreen);
  f.herdr.onSendKeys = params => { if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, ''); };
  const response = await f.call('POST', `/api/agents/${A1}/input`, { option: 1, answered: 0, requestId: 'answer-legacy-01', promptId });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params.keys), [['down', 'enter']],
    'legacy requests keep their combined key send');
});

test('picked images and files land beside the project while forged images and names cannot escape', async t => {
  const f = await setup(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const saved = await f.call('POST', `/api/agents/${A1}/attachments`, { name: 'shot.png', content_type: 'image/jpeg', data_base64: png });
  assert.equal(saved.statusCode, 200, saved.body);
  const path = saved.json().path as string;
  assert.ok(path.startsWith(join(f.root, 'one', '.herdr-attachments') + sep), path);
  assert.match(path, /-shot\.png$/, 'the stored extension follows the signature, not the claim');
  assert.deepEqual(await readFile(path), Buffer.from(png, 'base64'));
  // The composer only ever holds the project-relative path: context validation refuses absolute ones.
  const relativePath = saved.json().relativePath as string;
  assert.equal(relativePath, normalizeRelativePath(path.slice(join(f.root, 'one').length + 1)));
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '看看这张图', requestId: 'upload-context', contexts: [relativePath] });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.match(String(f.herdr.callsFor('agent.prompt').at(-1)?.params.text), /项目内参考文件：\n- \.herdr-attachments\/.*-shot\.png$/);

  const notes = Buffer.from('# 说明\n', 'utf8');
  const picked = await f.call('POST', `/api/agents/${A1}/attachments`, { name: '发布 说明.md', content_type: 'text/markdown', data_base64: notes.toString('base64') });
  assert.equal(picked.statusCode, 200, picked.body);
  const pickedPath = picked.json().path as string;
  assert.ok(pickedPath.startsWith(join(f.root, 'one', '.herdr-attachments') + sep), pickedPath);
  assert.match(pickedPath, /-发布-说明\.md$/);
  assert.deepEqual(await readFile(pickedPath), notes);

  const traversal = await f.call('POST', `/api/agents/${A1}/attachments`, { name: '../../evil.sh', content_type: 'text/x-shellscript', data_base64: notes.toString('base64') });
  assert.equal(traversal.statusCode, 200, traversal.body);
  const escaped = traversal.json().path as string;
  assert.ok(escaped.startsWith(join(f.root, 'one', '.herdr-attachments') + sep), escaped);
  assert.match(escaped, /-evil\.sh$/);

  const forged = await f.call('POST', `/api/agents/${A1}/attachments`, { name: 'fake.png', content_type: 'image/png', data_base64: Buffer.from('not an image').toString('base64') });
  assert.equal(forged.statusCode, 400);
  assert.match(forged.json().error, /PNG|JPEG|GIF|WebP/);
  assert.equal((await f.call('POST', '/api/agents/missing/attachments', { name: 'a.png', content_type: 'image/png', data_base64: png })).statusCode, 404);
});

test('project files referenced as context only need to exist, including binary ones', async t => {
  const f = await setup(t);
  await writeFile(join(f.root, 'one', 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const response = await f.call('POST', `/api/agents/${A1}/messages`, { content: '看一下这张图', requestId: 'binary-context', contexts: ['shot.png'] });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: '看一下这张图\n\n项目内参考文件：\n- shot.png', wait: { until: ['working', 'blocked'] } });
  const directory = await f.call('POST', `/api/agents/${A1}/messages`, { content: '目录', requestId: 'directory-context', contexts: [''] });
  assert.equal(directory.statusCode, 400);
  const missing = await f.call('POST', `/api/agents/${A1}/messages`, { content: '缺失', requestId: 'missing-context', contexts: ['nope.ts'] });
  assert.equal(missing.statusCode, 404);
});

test('stop refreshes a stale running state and never sends ctrl+c to a settled run', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refreshFresh();
  const running = f.server.snapshot().runs.find(run => run.agentId === A1);
  assert.ok(running);
  f.herdr.native.panes[0].agent_status = 'done';
  const snapshot = f.server.source.snapshot.bind(f.server.source);
  // The empty transcript fixture has no completed history; supply that record at the route boundary.
  t.mock.method(f.server.source, 'snapshot', () => {
    const fresh = snapshot();
    return fresh.agents.find(agent => agent.id === A1)?.status === 'done'
      ? { ...fresh, runs: [{ ...running, status: 'done' as const }] }
      : fresh;
  });
  const before = f.herdr.callsFor('session.snapshot').length;
  const response = await f.call('POST', `/api/runs/${encodeURIComponent(running.id)}/stop`, {});
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { ok: true, alreadySettled: true });
  assert.ok(f.herdr.callsFor('session.snapshot').length > before);
  assert.equal(snapshot().agents.find(agent => agent.id === A1)?.status, 'done');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 0);
});

test('concurrent and repeated stop requests for the same run send native ctrl+c exactly once', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refreshFresh();
  const run = f.server.snapshot().runs.find(run => run.agentId === A1);
  assert.ok(run);
  const call = f.herdr.call.bind(f.herdr);
  let entered!: () => void, release!: () => void, keyAttempts = 0;
  const submitted = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(f.herdr, 'call', async <T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> => {
    if (method === 'agent.send_keys') { keyAttempts++; entered(); await gate; }
    return call<T>(method, params, timeoutMs);
  });
  const url = `/api/runs/${encodeURIComponent(run.id)}/stop`;
  const pending = Promise.all([0, 1, 2].map(() => f.call('POST', url, {})));
  try {
    await Promise.race([submitted, pending.then(() => assert.fail('Stop did not reach the native transport'))]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(keyAttempts, 1, 'Concurrent callers must share the in-flight stop');
  } finally { release(); }
  const responses = await pending;
  for (const response of responses) {
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { ok: true });
  }
  const repeated = await f.call('POST', url, {});
  assert.equal(repeated.statusCode, 200, repeated.body);
  assert.deepEqual(repeated.json(), { ok: true });
  assert.equal(keyAttempts, 1);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params), [{ target: A1, keys: ['ctrl+c'] }]);
});

test('native prompts are idempotent by request ID, validate context files, and drop delivered text from disk', async t => {
  const f = await setup(t), payload = { content: 'FIXTURE PROMPT', contexts: ['hello.txt'], requestId: 'native-request' };
  const replies = await Promise.all([f.call('POST', `/api/agents/${A1}/messages`, payload), f.call('POST', `/api/agents/${A1}/messages`, payload)]);
  for (const response of replies) { assert.equal(response.statusCode, 200, response.body); const body = response.json(); assert.equal(body.ok, true); assert.equal(body.queued, false); assert.equal(typeof body.pendingId, 'string'); }
  const prompts = f.herdr.callsFor('agent.prompt'); assert.equal(prompts.length, 1);
  assert.deepEqual(prompts[0], { method: 'agent.prompt', params: { target: A1, text: 'FIXTURE PROMPT\n\n项目内参考文件：\n- hello.txt', wait: { until: ['working', 'blocked'] } }, timeoutMs: 10000 });
  const shown = f.server.snapshot().messages;
  assert.equal(shown.length, 1, 'the prompt is visible from the workbench before its transcript copy lands');
  assert.equal(shown[0].role, 'user');
  assert.deepEqual(shown[0].blocks, [{ type: 'text', text: 'FIXTURE PROMPT' }]);
  assert.deepEqual(shown[0].contexts, ['hello.txt']);
  assert.equal(typeof shown[0].pendingId, 'string', 'the bubble points back at the queued send');
  assert.equal(shown[0].delivery, undefined, 'a delivered prompt is no longer marked as sending');
  assert.equal((await f.call('POST', `/api/agents/${A1}/messages`, { ...payload, content: 'changed' })).statusCode, 409);
  assert.equal((await f.call('POST', `/api/agents/${A1}/messages`, { content: 'bad context', requestId: 'bad-context', contexts: ['../two/hello.txt'] })).statusCode, 403);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
  const disk = await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8');
  assert.doesNotMatch(disk, /FIXTURE PROMPT|native-request|messages|userMessageId/);
  // A delivered message leaves the durable outbox; only its small request-id receipt remains.
  await new Promise(resolve => setTimeout(resolve, 300));
  const files = await dataDirFiles(f.dataDir);
  assert.ok(files.includes('settings.json') && files.includes('ui-preferences.json'));
  const outbox = files.includes('outbox.json') ? await readFile(join(f.dataDir, 'outbox.json'), 'utf8') : '';
  assert.doesNotMatch(outbox, /FIXTURE PROMPT|hello\.txt/, 'delivered message text must not stay in outbox.json');
});

test('a prompt Herdr reports as stalled is admitted but never shown as sent', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => { throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' }); };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'STALLED PROMPT', requestId: 'stalled-prompt' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the uncertain send to settle as unconfirmed');
  const shown = f.server.snapshot().messages;
  assert.deepEqual(shown.map(message => [message.role, message.delivery]), [['user', 'unconfirmed']]);
  assert.match(shown[0].deliveryError ?? '', /未确认/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'a stalled prompt is never resent automatically');
});

test('an uncertain request ID stays idempotent and a new request ID retries', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => { throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' }); };
  const payload = { content: 'RETRY PROMPT', requestId: 'retry-prompt' };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, payload);
  assert.equal(first.statusCode, 200, first.body);
  const pendingId = first.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the first attempt to become unconfirmed');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);

  // The same request ID is the network retry: it must not type the prompt again.
  const second = await f.call('POST', `/api/agents/${A1}/messages`, payload);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().pendingId, pendingId);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);

  // A deliberate new send mints a new request ID and really reaches Herdr again.
  f.herdr.onPrompt = undefined;
  const third = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'RETRY PROMPT', requestId: 'retry-prompt-2' });
  assert.equal(third.statusCode, 200, third.body);
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === third.json().pendingId && item.state === 'sent'), 'the deliberate retry to send');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 2);
});

test('a delivered prompt stays idempotent for the same request ID', async t => {
  const f = await setup(t);
  const payload = { content: 'ONCE ONLY', requestId: 'once-only' };
  assert.equal((await f.call('POST', `/api/agents/${A1}/messages`, payload)).statusCode, 200);
  assert.equal((await f.call('POST', `/api/agents/${A1}/messages`, payload)).statusCode, 200);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'a delivered prompt is never sent twice');
});

/** A stalled prompt leaves the text in Claude's box; this is the state the workbench must expose. */
async function typedFixture(t: TestContext, text = 'OLD DRAFT') {
  const f = await setup(t);
  f.herdr.onPrompt = () => {
    f.herdr.output.set(A1, claudeBox(text));
    throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' });
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: text, requestId: `typed-${text}` });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'typed_not_submitted'), 'the stalled prompt to become typed_not_submitted');
  return { f, pendingId };
}

test('a stalled prompt left in the box submits with Enter instead of becoming a dead end', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const prompt = '看一下图\n\n项目内参考文件：\n- hello.txt';
  f.herdr.onPrompt = () => {
    // The text reached Claude's box; the encoded Enter did not.
    f.herdr.output.set(A1, claudeBox(prompt));
    throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' });
  };
  f.herdr.onSendKeys = params => {
    if (!(params.keys as string[]).includes('enter')) return;
    f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
    transcript = [{ id: 'native-image-prompt', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text: prompt }], createdAt: new Date().toISOString() }];
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '看一下图', contexts: ['hello.txt'], requestId: 'image-stall' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'sent', 'the stalled prompt to be submitted by the automatic Enter');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the text is never typed a second time');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
  const bubble = f.server.snapshot().messages.find(message => message.pendingId === pendingId)!;
  assert.equal(bubble.delivery, undefined);
});

test('a prompt Claude folded into a paste placeholder is submitted by Enter', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const prompt = '看一下图\n\n项目内参考文件：\n- hello.txt';
  f.herdr.onPrompt = () => {
    // Claude folds the multi-row prompt into a paste row; the encoded Enter did not land.
    f.herdr.output.set(A1, claudeBox('[Pasted text #1 +3 lines]'));
    throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' });
  };
  f.herdr.onSendKeys = params => {
    if (!(params.keys as string[]).includes('enter')) return;
    f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
    transcript = [{ id: 'native-paste-prompt', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text: prompt }], createdAt: new Date().toISOString() }];
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '看一下图', contexts: ['hello.txt'], requestId: 'paste-placeholder' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'sent', 'the folded prompt to be submitted by Enter');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the message is never typed a second time');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
});

test('检查状态 turns a stuck paste placeholder into the actionable 补发 state', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => {
    // The call timed out with the box still empty, so delivery could not be proven.
    throw Object.assign(new Error('timed out'), { code: 'timeout' });
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '看一下图', contexts: ['hello.txt'], requestId: 'paste-stuck' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'unconfirmed', 'the ambiguous send to stay unconfirmed');
  // The user checks the state: the box still holds this message as a paste placeholder.
  f.herdr.output.set(A1, claudeBox('[Pasted text #1 +3 lines]'));
  const reconciled = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/reconcile`, {});
  assert.equal(reconciled.statusCode, 200, reconciled.body);
  assert.equal(reconciled.json().state, 'typed_not_submitted');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.equal(item.state, 'typed_not_submitted');
  assert.match(item.error ?? '', /补发/);
});

test('a failed send keeps the unreadable terminal frame and the answer endpoint forwards keys', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.output.set(A1, 'Switch model?\n❯ 1. Yes, switch to DeepSeek-V4-Pro\n  2. No, go back');
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'hello', requestId: 'modal-stuck' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'error', 'the send to be refused');
  assert.match(f.server.snapshot().pending.find(entry => entry.id === pendingId)?.terminal ?? '', /Switch model\?/, 'the failed message carries the screen the person has to answer');

  f.herdr.onSendKeys = params => {
    if (((params.keys as string[]) ?? []).includes('enter')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const after = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['enter'], pendingId });
  assert.equal(after.statusCode, 200, after.body);
  assert.equal(after.json().outcome, 'delivered');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
  await waitUntil(() => f.server.snapshot().pending.find(entry => entry.id === pendingId)?.terminal === undefined, 'a readable box ends the terminal card');

  const refused = await f.call('POST', `/api/agents/${A1}/input`, { keys: ['rm -rf /'], pendingId });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(refused.json().error, /不支持的按键/);
});

test('a draft already in Claude\'s box blocks a new send instead of merging the two texts', async t => {
  const { f, pendingId: oldId } = await typedFixture(t);
  const typed = f.server.snapshot().pending.find(item => item.id === oldId)!;
  assert.equal(typed.draft, 'OLD DRAFT');
  const bubble = f.server.snapshot().messages.find(message => message.pendingId === oldId)!;
  assert.equal(bubble.delivery, 'typed_not_submitted');
  assert.equal(bubble.deliveryDraft, 'OLD DRAFT');
  assert.equal((await f.call('POST', `/api/agents/${A1}/pending/${oldId}/send`, {})).statusCode, 409);

  const second = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'draft-new' });
  assert.equal(second.statusCode, 200, second.body);
  const newId = second.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === newId && item.state === 'error'), 'the new send to be refused by the old draft');
  const blocked = f.server.snapshot().pending.find(item => item.id === newId)!;
  assert.equal(blocked.blockedBy, oldId);
  assert.equal(blocked.draft, 'OLD DRAFT');
  assert.match(blocked.error ?? '', /上一条未发送/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the new message is never typed over the old draft');
  assert.equal(f.server.snapshot().pending.find(item => item.id === oldId)?.state, 'typed_not_submitted');
  const blockedBubble = f.server.snapshot().messages.find(message => message.pendingId === newId)!;
  assert.equal(blockedBubble.delivery, 'error');
  assert.equal(blockedBubble.deliveryBlockedBy, oldId);
});

test('a stale single-line draft is cleared and replaced by the new message', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, claudeBox('MANUAL DRAFT'));
  f.herdr.onSendKeys = params => {
    if (((params.keys as string[]) ?? []).includes('ctrl+k')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'foreign-draft' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'sent', 'the stale draft to be replaced');
  // A draft nobody is tracking is the user's latest words: the send replaces it instead of
  // stopping on an error the user cannot act on.
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params.keys, ['ctrl+k', 'ctrl+u']);
  assert.equal(f.herdr.callsFor('agent.prompt').at(-1)?.params.text, 'NEW MESSAGE');
});

test('a multi-line draft the clear keys cannot remove still blocks the send', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, claudeBox('first line\nsecond line'));
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'multiline-draft' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the multi-line draft to block the send');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.match(item.error ?? '', /多行或附件/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 0, 'a draft the keys cannot clear is never touched');
});

test('clear-resend replaces the exact foreign draft and sends the message again', async t => {
  const { f, pendingId: oldId } = await typedFixture(t);
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'clear-resend-ok' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the queued draft to block the send');
  assert.equal(f.server.snapshot().pending.find(entry => entry.id === pendingId)?.blockedBy, oldId);
  assert.equal(f.server.snapshot().pending.find(entry => entry.id === pendingId)?.draft, 'OLD DRAFT');
  f.herdr.onPrompt = undefined;
  f.herdr.onSendKeys = params => {
    if (((params.keys as string[]) ?? []).includes('ctrl+k')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const resent = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear-resend`, {});
  assert.equal(resent.statusCode, 200, resent.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params.keys, ['ctrl+k', 'ctrl+u']);
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: 'NEW MESSAGE', wait: { until: ['working', 'blocked'] } });
  await waitUntil(() => f.server.snapshot().pending.find(entry => entry.id === pendingId)?.state === 'sent', 'the replacement message to be sent');
});

test('submit-resend sends the foreign draft first and queues the newest message behind its turn', async t => {
  const { f, pendingId: oldId } = await typedFixture(t);
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'submit-resend-ok' });
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the queued draft to block the send');
  assert.equal(f.server.snapshot().pending.find(entry => entry.id === pendingId)?.blockedBy, oldId);
  f.herdr.onPrompt = undefined;
  f.herdr.onSendKeys = params => {
    if (!((params.keys as string[]) ?? []).includes('enter')) return;
    // Pressing Enter starts the draft's own turn and empties the box.
    f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
    f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  };
  const readied = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/submit-resend`, {});
  assert.equal(readied.statusCode, 200, readied.body);
  assert.deepEqual(JSON.parse(readied.body), { ok: true, state: 'queued', queued: true });
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
  const queued = f.server.snapshot().pending.find(item => item.id === pendingId)!;
  assert.equal(queued.state, 'queued');
  assert.equal(queued.draft, undefined);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the newest message waits for the draft turn');

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === 'NEW MESSAGE'), 'the newest message to be sent after the draft turn');
});

test('submit-resend refuses a box that changed since the failure', async t => {
  const { f } = await typedFixture(t);
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'submit-resend-changed' });
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the queued draft to block the send');
  f.herdr.output.set(A1, claudeBox('DIFFERENT DRAFT'));
  const before = f.herdr.callsFor('agent.send_keys').length;
  const readied = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/submit-resend`, {});
  assert.equal(readied.statusCode, 409, readied.body);
  assert.match(readied.json().error, /不一致/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before, 'a changed draft is never submitted');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.equal(item.state, 'error');
  assert.equal(item.draft, 'DIFFERENT DRAFT');
});

test('clear-resend refuses when the box changed since the send failed', async t => {
  const { f } = await typedFixture(t);
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'clear-resend-changed' });
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the queued draft to block the send');
  // The user typed something new after the failure; that text is theirs again.
  f.herdr.output.set(A1, claudeBox('DIFFERENT DRAFT'));
  const before = f.herdr.callsFor('agent.send_keys').length;
  const resent = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear-resend`, {});
  assert.notEqual(resent.statusCode, 200, resent.body);
  assert.match(resent.json().error, /不一致/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before, 'a changed draft is never cleared');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.equal(item.state, 'error');
  assert.equal(item.draft, 'DIFFERENT DRAFT');
});

test('a non-empty screen without a Claude box fails closed', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, 'REVIEW YOUR ANSWERS\n❯ 1. Submit');
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'no-box' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the unreadable box to block the send');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.match(item.error ?? '', /无法读取 Herdr 输入框/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
});

test('retrying an error whose text is already in the box becomes typed, not a dead end', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => { throw new Error('fixture prompt failure'); };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'ERROR DRAFT', requestId: 'error-draft' });
  assert.equal(first.statusCode, 200, first.body);
  const pendingId = first.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the first attempt to fail definitively');
  // A later TUI frame can reveal that the failed call did type the text after all.
  f.herdr.output.set(A1, claudeBox('ERROR DRAFT'));
  const retried = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/send`, {});
  assert.equal(retried.statusCode, 409, retried.body);
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'typed_not_submitted', 'the retry to expose the existing text as typed');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.equal(item.draft, 'ERROR DRAFT');
  assert.equal(item.blockedBy, undefined);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the retry must not type the same text again');
});

test('a blank visible frame fails closed instead of typing blind', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, '   \n  \n');
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'blank-frame' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'error'), 'the blank frame to block the send');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.match(item.error ?? '', /无法读取 Herdr 输入框/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
});

test('a grey suggestion is not a draft and does not block the send', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, '────────────────────────────────\n❯ \x1b[2m建议的下一句\x1b[0m\n────────────────────────────────\n');
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'suggestion-only' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'sent'), 'a suggestion-only box to allow the send');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('a truecolor prompt suggestion in the footer muted color does not block the send', async t => {
  const f = await setup(t);
  // Claude Code 2.1.357 on Windows (light theme): footer hint and prompt suggestion are
  // both RGB(95,95,95), the suggestion cursor is SGR 7 and no glyph is dim.
  const rule = '\x1b[0m\x1b[38;2;138;138;138m' + '─'.repeat(48) + '\x1b[0m';
  f.herdr.output.set(A1, [
    '\x1b[0m\x1b[38;2;95;95;95m✻ Cogitated for 21s · done 15:58\x1b[0m',
    rule,
    '❯ \x1b[0m\x1b[7m继\x1b[0m\x1b[38;2;95;95;95m续看 validateExcel 和 importCaseClueInfo 的具体实现\x1b[0m',
    rule,
    '  \x1b[0m\x1b[38;2;171;0;63m⏵⏵ bypass permissions on\x1b[0m\x1b[38;2;95;95;95m (shift+tab to cycle)\x1b[0m',
  ].join('\r\n'));
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'prompt-suggestion' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'sent'), 'a prompt suggestion to allow the send');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 0, 'the suggestion is never cleared or submitted');
});

test('补发 sends Enter for the matching box text and never retypes it', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.onSendKeys = params => {
    if ((params.keys as string[]).includes('enter')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const submitted = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/submit`, {});
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().state, 'unconfirmed');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.equal(item.state, 'unconfirmed');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, '补发 must not call agent.prompt again');
});

test('清空 removes the warning only after the matching box is actually empty', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.onSendKeys = async params => {
    if ((params.keys as string[]).includes('ctrl+k')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const cleared = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear`, {});
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal(cleared.json().cleared, 'OLD DRAFT');
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
  const keys = f.herdr.callsFor('agent.send_keys').at(-1)?.params.keys;
  assert.deepEqual(keys, ['ctrl+k', 'ctrl+u']);
  assert.equal(f.server.snapshot().messages.some(message => message.pendingId === pendingId), false);
});

test('a failed 清空 keeps the typed warning instead of hiding the leftover text', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.onSendKeys = () => { /* The TUI did not clear. */ };
  const cleared = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear`, {});
  assert.equal(cleared.statusCode, 409, cleared.body);
  assert.match(cleared.json().error, /清空失败/);
  assert.equal(f.server.snapshot().pending.find(item => item.id === pendingId)?.state, 'typed_not_submitted');
});

test('清空 removes a stale warning when the TUI box is already empty', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  const before = f.herdr.callsFor('agent.send_keys').length;
  const cleared = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear`, {});
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal(cleared.json().cleared, '');
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before, 'nothing is typed into an already empty box');
});

test('补发 resends the message text when the box is already empty', async t => {
  const { f, pendingId } = await typedFixture(t);
  // The text left the box without landing; the transcript has no copy of it.
  f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  f.herdr.onPrompt = undefined;
  const before = f.herdr.callsFor('agent.prompt').length;
  const submitted = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/submit`, {});
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().state, 'sent');
  assert.equal(f.herdr.callsFor('agent.prompt').length, before + 1, 'an empty box gets the message text again');
  assert.equal(f.herdr.callsFor('agent.prompt').at(-1)?.params.text, 'OLD DRAFT');
});

test('a send clears Claude\'s model-switch modal and then delivers', async t => {
  const f = await setup(t);
  // The confirmation modal replaces the input box, so the gate cannot read anything.
  f.herdr.output.set(A1, ['Switch model?', '❯ 1. Yes, switch to DeepSeek-V4-Pro · DeepSeek', '  2. No, go back', ''].join('\n'));
  let confirmed = false;
  f.herdr.onSendKeys = params => {
    if (!((params.keys as string[]) ?? []).includes('enter')) return;
    confirmed = true;
    f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'NEW MESSAGE', requestId: 'switch-modal' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'sent', 'the modal to be confirmed and the message sent');
  assert.equal(confirmed, true, 'the default "Yes, switch" row is confirmed');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('清空 refuses a different draft, while 补发 sends whatever the box now holds', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.output.set(A1, claudeBox('DIFFERENT DRAFT'));
  const before = f.herdr.callsFor('agent.send_keys').length;
  const cleared = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/clear`, {});
  assert.equal(cleared.statusCode, 409, cleared.body);
  assert.match(cleared.json().error, /内容已变化/);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before, 'a draft we cannot identify is never cleared');
  // The retry rule: whatever is in the box is the latest content, so Enter sends it.
  f.herdr.onSendKeys = params => {
    if (((params.keys as string[]) ?? []).includes('enter')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const submitted = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/submit`, {});
  assert.equal(submitted.statusCode, 200, submitted.body);
  assert.equal(submitted.json().state, 'unconfirmed');
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').at(-1)?.params, { target: A1, keys: ['enter'] });
});

test('删除 a typed warning leaves a different draft untouched', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.output.set(A1, claudeBox('DIFFERENT DRAFT'));
  const before = f.herdr.callsFor('agent.send_keys').length;
  const discarded = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/discard`, {});
  assert.equal(discarded.statusCode, 200, discarded.body);
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before, 'the foreign draft is not ours to clear');
});

test('deleting a typed message clears its box before removing the warning', async t => {
  const { f, pendingId } = await typedFixture(t);
  f.herdr.onSendKeys = async params => {
    if ((params.keys as string[]).includes('ctrl+k')) f.herdr.output.set(A1, EMPTY_CLAUDE_BOX);
  };
  const discarded = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/discard`, {});
  assert.equal(discarded.statusCode, 200, discarded.body);
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
  assert.ok(f.herdr.callsFor('agent.send_keys').some(call => Array.isArray(call.params.keys) && (call.params.keys as string[]).includes('ctrl+k')));
});

test('a typed message survives a restart and is never resent automatically', async t => {
  const { f, pendingId } = await typedFixture(t);
  await f.restart();
  const state = f.server.snapshot();
  const item = state.pending.find(entry => entry.id === pendingId);
  assert.equal(item?.state, 'typed_not_submitted');
  assert.equal(item?.draft, 'OLD DRAFT');
  const bubble = state.messages.find(message => message.pendingId === pendingId);
  assert.equal(bubble?.delivery, 'typed_not_submitted');
  assert.equal(bubble?.deliveryDraft, 'OLD DRAFT');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'restoring a typed message must not type it again');
});

test('a typed warning clears once the transcript proves the user submitted it in the TUI', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  f.herdr.onPrompt = () => {
    f.herdr.output.set(A1, claudeBox('SENT BY HAND'));
    throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' });
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'SENT BY HAND', requestId: 'typed-then-manual' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'typed_not_submitted'), 'the stalled prompt to become typed');
  const panelId = f.server.snapshot().agents.find(item => item.id === A1)!.panelId;
  transcript = [{ id: 'manual-row', agentId: A1, panelId, role: 'user', createdAt: new Date().toISOString(), blocks: [{ type: 'text', text: 'SENT BY HAND' }] }];
  const pane = f.herdr.native.panes.find(item => item.pane_id === A1)!;
  pane.revision = (pane.revision ?? 0) + 1;
  await f.server.source.refreshFresh();
  await waitUntil(() => f.server.snapshot().messages.find(message => message.pendingId === pendingId)?.delivery === undefined, 'the manual submit to clear the typed warning');
  const reconciled = f.server.snapshot().pending.find(item => item.id === pendingId);
  assert.ok(!reconciled || reconciled.state === 'sent', 'the typed receipt is either sent or pruned after the transcript proof');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'reconciliation must not type the prompt again');
});

test('a model change is not typed over an existing Claude draft', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.output.set(A1, claudeBox('KEEP MY DRAFT'));
  const changed = await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  assert.equal(changed.statusCode, 409, changed.body);
  assert.match(changed.json().error, /未发送的内容/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)?.pendingConfig?.state, 'error');
});

test('a stalled prompt is not called sent just because the Agent state changed', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => {
    // Another turn starting is not proof that this prompt reached the terminal.
    f.herdr.native.panes[0].agent_status = 'working';
    throw Object.assign(new Error('agent prompt produced no observed working or blocked state within 5000ms'), { code: 'agent_prompt_stalled' });
  };
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'STALLED BUT RUNNING', requestId: 'stalled-running' });
  assert.equal(sent.statusCode, 200, sent.body);
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === sent.json().pendingId && item.state === 'unconfirmed'), 'the stall to stay unconfirmed without transcript evidence');
  const shown = f.server.snapshot().messages;
  assert.deepEqual(shown.map(message => [message.role, message.delivery]), [['user', 'unconfirmed']]);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('a prompt appears before the Agent has taken it and the transcript replaces it in place', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address(); assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const ticket = (await f.call('POST', '/api/events-ticket', {})).json().ticket as string;
  const peer = f.socket(`ws://127.0.0.1:${address.port}/api/events?ticket=${ticket}&since=${f.server.snapshot().seq}`, origin);
  const frames: { type: string; entity?: string; record?: Message }[] = [];
  peer.on('message', data => frames.push(JSON.parse(String(data))));
  await once(peer, 'open');

  let release!: () => void;
  f.herdr.onPrompt = () => new Promise<void>(resolve => { release = resolve; });
  const sending = f.call('POST', `/api/agents/${A1}/messages`, { content: '发送中的消息', requestId: 'early-1' });
  await waitUntil(() => f.server.snapshot().messages.some(message => message.agentId === A1 && message.delivery === 'sending'), 'the prompt to appear while the Agent is still taking it');
  const bubble = f.server.snapshot().messages.find(message => message.agentId === A1)!;
  assert.equal(bubble.role, 'user');
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'messages' && frame.record?.id === bubble.id), 'the bubble to reach clients before delivery settles');
  const response = await sending; assert.equal(response.statusCode, 200, response.body);
  await waitUntil(() => typeof release === 'function', 'the prompt to reach Herdr after admission');
  release();
  await waitUntil(() => f.server.snapshot().messages.find(message => message.id === bubble.id)?.delivery === undefined, 'the sending marker to clear after delivery');
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'messages' && frame.record?.id === bubble.id && frame.record.delivery === undefined), 'the sending marker to clear for connected clients');

  transcript = [{ id: 'native-user-landed', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text: '发送中的消息' }], createdAt: new Date().toISOString() }];
  const pane = f.herdr.native.panes[0];
  pane.agent_status = 'working'; pane.revision = (pane.revision ?? 0) + 1;
  await f.server.source.refreshFresh();
  const messages = f.server.snapshot().messages.filter(message => message.agentId === A1);
  assert.deepEqual(messages.map(message => message.id), [bubble.id], 'the native row is hidden behind the bubble instead of duplicating it');
  assert.equal(f.server.snapshot().runs.find(run => run.agentId === A1)?.userMessageId, bubble.id, 'the run stays anchored to the visible bubble');
  peer.terminate();
});

test('a busy Agent keeps the queued card until the prompt is handed over, then shows the bubble', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working'; await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: '排队消息', requestId: 'queue-bubble' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(queued.json().queued, true);
  assert.deepEqual(f.server.snapshot().messages, [], 'a queued message stays on its card, not in the transcript');
  const pendingId = queued.json().pendingId;

  const steered = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/send`, {});
  assert.equal(steered.statusCode, 200, steered.body);
  const shown = f.server.snapshot().messages;
  assert.deepEqual(shown.map(message => [message.role, message.delivery]), [['user', undefined]]);
  assert.deepEqual(shown[0].blocks, [{ type: 'text', text: '排队消息' }]);
});

test('a failed queued send marks its bubble and discarding the card removes it', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working'; await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: '失败消息', requestId: 'fail-bubble' });
  const pendingId = queued.json().pendingId;
  f.herdr.onPrompt = () => { throw new Error('fixture prompt failure'); };
  const steered = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/send`, {});
  assert.equal(steered.statusCode, 502, steered.body);
  assert.deepEqual(f.server.snapshot().messages.map(message => [message.delivery, message.deliveryError]), [['error', '发送失败，请稍后重试。']]);

  const discarded = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/discard`, {});
  assert.equal(discarded.statusCode, 200, discarded.body);
  assert.deepEqual(f.server.snapshot().messages, []);
});

test('an uncertain prompt keeps an open receipt and is never resent automatically', async t => {
  const f = await setup(t);
  f.herdr.onPrompt = () => { throw Object.assign(new Error('fixture transport timeout'), { code: 'timeout' }); };
  const payload = { content: 'UNCERTAIN PROMPT', requestId: 'uncertain-request' };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, payload);
  assert.equal(first.statusCode, 200, first.body);
  const pendingId = first.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the timeout to settle as unconfirmed');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);

  // A transport retry with the same id replays the receipt instead of typing again.
  const repeated = await f.call('POST', `/api/agents/${A1}/messages`, payload);
  assert.equal(repeated.statusCode, 200, repeated.body);
  assert.equal(repeated.json().pendingId, pendingId);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the receipt is never resent automatically');
  await f.server.source.refresh();
  assert.equal((await f.call('POST', '/api/runs/unknown/retry', { requestId: 'retry-request' })).statusCode, 409);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'the run retry endpoint never re-submits a prompt');
  assert.deepEqual(f.server.snapshot().messages.map(message => message.delivery), ['unconfirmed']);
});

test('an uncertain prompt is reconciled from a new transcript row without sending again', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  f.herdr.onPrompt = () => { throw Object.assign(new Error('fixture transport timeout'), { code: 'timeout' }); };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'LANDED ANYWAY', requestId: 'landed-anyway' });
  const pendingId = first.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the timeout to settle as unconfirmed');

  transcript = [{ id: 'native-landed', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text: 'LANDED ANYWAY' }], createdAt: new Date().toISOString() }];
  await f.server.source.refreshFresh();
  await waitUntil(() => f.server.snapshot().messages.find(message => message.pendingId === pendingId)?.delivery === undefined, 'the transcript row to settle the uncertain bubble');
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false, 'a settled send leaves the queue');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'reconciliation never types the prompt again');
});

test('an old identical transcript row never proves a new uncertain prompt landed', async t => {
  const transcript: Message[] = [{ id: 'native-old', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text: 'REPEAT ME' }], createdAt: new Date(Date.now() - 60_000).toISOString() }];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  f.herdr.onPrompt = () => { throw Object.assign(new Error('fixture transport timeout'), { code: 'timeout' }); };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'REPEAT ME', requestId: 'repeat-me' });
  const pendingId = first.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the timeout to settle as unconfirmed');
  const checked = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/reconcile`, {});
  assert.equal(checked.json().state, 'unconfirmed', 'a stale identical row is not evidence for this send');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('a command chip reconciles an uncertain slash command', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  f.herdr.onPrompt = () => { throw Object.assign(new Error('fixture transport timeout'), { code: 'timeout' }); };
  const first = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/compact', requestId: 'compact-uncertain' });
  const pendingId = first.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === pendingId && item.state === 'unconfirmed'), 'the timeout to settle as unconfirmed');
  transcript = [{ id: 'native-command', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'command', name: '/compact', args: '' }], createdAt: new Date().toISOString() }];
  await f.server.source.refreshFresh();
  await waitUntil(() => f.server.snapshot().messages.find(message => message.pendingId === pendingId)?.delivery === undefined, 'the command chip to settle the uncertain bubble');
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('a validation refusal does not poison the request ID for five minutes', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].interactive_ready = false;
  await f.server.source.refresh();
  const payload = { content: 'RETRY AFTER REFUSAL', requestId: 'refused-retry' };
  assert.equal((await f.call('POST', `/api/agents/${A1}/messages`, payload)).statusCode, 409);
  f.herdr.native.panes[0].interactive_ready = true;
  await f.server.source.refresh();
  const accepted = await f.call('POST', `/api/agents/${A1}/messages`, payload);
  assert.equal(accepted.statusCode, 200, accepted.body);
  await waitUntil(() => f.server.snapshot().pending.some(item => item.id === accepted.json().pendingId && item.state === 'sent'), 'the retried admission to send');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
});

test('a slash command bubble becomes the transcript chip instead of repeating it', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '/compact', requestId: 'command-echo' });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: '/compact' }, 'a command need not start a turn');
  const bubble = f.server.snapshot().messages.find(message => message.agentId === A1)!;
  assert.deepEqual(bubble.blocks, [{ type: 'text', text: '/compact' }]);

  transcript = [{ id: 'native-command', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'command', name: '/compact', args: '' }], createdAt: new Date().toISOString() }];
  await f.server.source.refreshFresh();
  const messages = f.server.snapshot().messages.filter(message => message.agentId === A1);
  assert.deepEqual(messages.map(message => message.id), [bubble.id], 'the chip replaces the text bubble in place');
  assert.deepEqual(messages[0].blocks, [{ type: 'command', name: '/compact', args: '' }]);
});

test('a pasted slash-leading prompt keeps one bubble when the transcript records it as text', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const text = '/weeco 现在，在ask user 的时候，我们提交答案的时候，还是会经常有问题。';
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: text, requestId: 'pasted-command' });
  assert.equal(sent.statusCode, 200, sent.body);
  // Herdr pastes the prompt into the TUI, so Claude records a text row wrapped in
  // <pasted_content>; the parser unwraps it to the same sentence, not a command chip.
  transcript = [{ id: 'native-pasted', panelId: T1, agentId: A1, role: 'user', blocks: [{ type: 'text', text }], createdAt: new Date().toISOString() }];
  await f.server.source.refreshFresh();
  const messages = f.server.snapshot().messages.filter(message => message.agentId === A1);
  assert.equal(messages.length, 1, 'the pasted prompt must render once, not as a permanent queue bubble plus its transcript row');
  assert.deepEqual(messages[0].blocks, [{ type: 'text', text }]);
});

test('a background task exposes the output file its transcript names', async t => {
  let transcript: Message[] = [];
  const f = await setup(t, false, async () => ({ messages: transcript, source: 'native' }));
  const tasks = join(f.root, 'tasks');
  await mkdir(tasks);
  const output = join(tasks, 'task-1.output');
  await writeFile(output, 'listening on 4311\n');
  transcript = [{
    id: 'bg-message', panelId: T1, agentId: A1, role: 'assistant', createdAt: new Date().toISOString(),
    blocks: [{ type: 'tool', id: 'call-bg', name: 'Bash', target: 'npm run dev', status: 'running', background: { id: 'task-1', status: 'running', output } }],
  }];
  const state = await f.call('GET', '/api/state');
  assert.equal(state.statusCode, 200);
  assert.deepEqual(state.json().backgroundTasks.map(({ id, agentId, status, target }: { id: string; agentId: string; status: string; target: string }) => ({ id, agentId, status, target })),
    [{ id: 'task-1', agentId: A1, status: 'running', target: 'npm run dev' }]);
  const read = await f.call('GET', `/api/agents/${A1}/tasks/task-1/output`);
  assert.equal(read.statusCode, 200, read.body);
  assert.deepEqual(read.json(), { id: 'task-1', status: 'running', summary: '', output: 'listening on 4311\n', truncated: false, size: 18 });
  assert.equal((await f.call('GET', `/api/agents/${A1}/tasks/task-missing/output`)).statusCode, 404);
});

/**
 * A three-window transcript fixture: the initial read carries the newest two messages,
 * and each `before` cursor walks two more messages backwards.
 */
function pagedTranscript() {
  const all: Message[] = Array.from({ length: 6 }, (_, index) => ({
    id: `history-${index}`, panelId: T1, agentId: A1, role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text: `消息 ${index}` }],
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
  const reader: NonNullable<AppOptions['readTranscript']> = async (_input, page) => {
    if (page?.before === undefined) return { messages: all.slice(4), cursor: 4, hasMore: true, source: 'native' };
    const end = page.before, start = Math.max(0, end - 2);
    return { messages: all.slice(start, end), cursor: start, hasMore: start > 0, source: 'native' };
  };
  return { all, reader };
}

/**
 * A long Claude transcript with byte offsets: the native read holds every message and
 * pages walk backwards five at a time. Exercises the transport window end to end.
 */
function windowedTranscript(count = 50, pageSize = 5) {
  let all: Message[] = Array.from({ length: count }, (_, index) => ({
    id: `window-${index}`, panelId: T1, agentId: A1, role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text: `窗口消息 ${index}` }],
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
  const offsets = () => Object.fromEntries(all.map((message, index) => [message.id, index * 1000]));
  const reader: NonNullable<AppOptions['readTranscript']> = async (_input, page) => {
    const messageOffsets = offsets();
    if (page?.before === undefined) return { messages: all, cursor: 0, hasMore: false, source: 'native', messageOffsets };
    const older = all.filter(message => messageOffsets[message.id] < page.before!).slice(-pageSize);
    const cursor = older.length ? messageOffsets[older[0].id] : 0;
    return { messages: older, cursor, hasMore: cursor > 0, source: 'native', messageOffsets };
  };
  const add = (id: string) => {
    all = [...all, { id, panelId: T1, agentId: A1, role: 'assistant' as const, blocks: [{ type: 'text' as const, text: id }], createdAt: new Date().toISOString() }];
  };
  return { reader, all: () => all, add };
}

test('history paging is independent per client and never touches the shared snapshot', { timeout: 5000 }, async t => {
  const { reader } = pagedTranscript();
  const f = await setup(t, false, reader);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  const before = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.deepEqual(before.messages.map(message => message.id), ['history-4', 'history-5'], 'the snapshot carries the newest window only');
  const history = before.agents.find(agent => agent.id === A1)!.history!;
  assert.equal(typeof history.identity, 'string', 'the snapshot exposes a stable transcript identity');

  const url = `/api/agents/${A1}/history?before=${history.cursor}&identity=${encodeURIComponent(history.identity!)}`;
  const first = await f.call('GET', url);
  const second = await f.call('GET', url);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(second.statusCode, 200, second.body);
  assert.deepEqual(first.json(), second.json(), 'two readers on the same cursor get the same page');
  assert.deepEqual(first.json().messages.map((message: Message) => message.id), ['history-2', 'history-3']);

  const after = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.deepEqual(after.messages, before.messages, 'paging never grows the shared snapshot');
  assert.deepEqual(after.agents.find(agent => agent.id === A1)!.history, history, 'paging never moves the shared cursor');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(frames.some(frame => frame.type === 'reset' || (frame.type === 'upsert' && frame.entity === 'messages')), false, 'paging broadcasts no messages or resets');
});

test('history pages expose and enforce the transcript identity', async t => {
  const { reader } = pagedTranscript();
  const f = await setup(t, false, reader);
  const history = (await f.call('GET', '/api/state')).json<Snapshot>().agents.find(agent => agent.id === A1)!.history!;

  const withIdentity = await f.call('GET', `/api/agents/${A1}/history?before=${history.cursor}&identity=${encodeURIComponent(history.identity!)}`);
  assert.equal(withIdentity.statusCode, 200, withIdentity.body);
  assert.equal(withIdentity.json().identity, history.identity, 'the page echoes the advertised identity');

  const legacy = await f.call('GET', `/api/agents/${A1}/history?before=${history.cursor}`);
  assert.equal(legacy.statusCode, 200, 'a client that never learned identity keeps reading the current file');
  assert.equal(legacy.json().identity, history.identity);

  const stale = await f.call('GET', `/api/agents/${A1}/history?before=${history.cursor}&identity=stale-identity`);
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /会话已变化/);
});

test('walking history cursors covers every message exactly once', async t => {
  const { all, reader } = pagedTranscript();
  const f = await setup(t, false, reader);
  const state = (await f.call('GET', '/api/state')).json<Snapshot>();
  const pages: Message[][] = [state.messages];
  let history = state.agents.find(agent => agent.id === A1)!.history!;
  while (history.hasMore) {
    const page = await f.call('GET', `/api/agents/${A1}/history?before=${history.cursor}&identity=${encodeURIComponent(history.identity!)}`);
    assert.equal(page.statusCode, 200, page.body);
    pages.push(page.json().messages);
    history = { cursor: page.json().cursor, hasMore: page.json().hasMore, identity: page.json().identity };
  }
  assert.equal(history.cursor, 0, 'the last page starts at the beginning of the transcript');
  const ids = pages.flat().map(message => message.id);
  assert.equal(new Set(ids).size, ids.length, 'no message is returned twice');
  assert.deepEqual([...ids].sort(), all.map(message => message.id).sort(), 'the pages cover the full transcript');
});

test('a session change rejects the old cursor and accepts the new identity', async t => {
  const { reader } = pagedTranscript();
  const f = await setup(t, false, reader);
  const beforeChange = (await f.call('GET', '/api/state')).json<Snapshot>().agents.find(agent => agent.id === A1)!.history!;
  f.herdr.native.panes[0].agent_session = { agent: 'claude', kind: 'id', source: 'fixture', value: 'fixture-new-session' };
  await f.server.source.refreshFresh();
  const afterChange = (await f.call('GET', '/api/state')).json<Snapshot>().agents.find(agent => agent.id === A1)!.history!;
  assert.notEqual(afterChange.identity, beforeChange.identity, 'a new native session has a new identity');

  const stale = await f.call('GET', `/api/agents/${A1}/history?before=${beforeChange.cursor}&identity=${encodeURIComponent(beforeChange.identity!)}`);
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /会话已变化/);
  const fresh = await f.call('GET', `/api/agents/${A1}/history?before=${afterChange.cursor}&identity=${encodeURIComponent(afterChange.identity!)}`);
  assert.equal(fresh.statusCode, 200, fresh.body);
  assert.equal(fresh.json().identity, afterChange.identity);
});

test('a transient transcript failure keeps history through an agent upsert and a reset', { timeout: 5000 }, async t => {
  const { reader } = pagedTranscript();
  let transient = false;
  const switching: NonNullable<AppOptions['readTranscript']> = async (input, page) => {
    if (transient && page?.before === undefined) return { source: 'unavailable', messages: [] };
    return reader(input, page);
  };
  const f = await setup(t, false, switching);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  const state = (await f.call('GET', '/api/state')).json<Snapshot>();
  const history = state.agents.find(agent => agent.id === A1)!.history!;

  transient = true;
  await f.server.source.refreshFresh();
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'agents'), 'the agent upsert');
  const upsert = frames.find(frame => frame.type === 'upsert' && frame.entity === 'agents')!;
  assert.deepEqual((upsert.record as Agent).history, history, 'the upsert keeps the last known history');
  assert.equal((await f.call('GET', '/api/state')).json<Snapshot>().agents.find(agent => agent.id === A1)!.history?.identity, history.identity, 'the HTTP snapshot keeps the same identity');

  // The client had already paged one page deeper than the server's native window.
  const loaded = { id: 'history-loaded', panelId: T1, agentId: A1, role: 'user' as const, blocks: [{ type: 'text' as const, text: 'older' }], createdAt: '2025-12-31T00:00:00.000Z' };
  const localHistory = { cursor: 2, hasMore: true, identity: history.identity };
  let client = { ...state, messages: [loaded, ...state.messages], agents: state.agents.map(agent => agent.id === A1 ? { ...agent, history: localHistory } : agent) } as Snapshot;
  client = applyEvent(client, upsert);
  assert.deepEqual(client.agents.find(agent => agent.id === A1)!.history, localHistory, 'the upsert does not clear the client cursor');

  const resetSnapshot = (await f.call('GET', '/api/state')).json<Snapshot>();
  const reset = { seq: Math.max(resetSnapshot.seq, client.seq + 1), type: 'reset' as const, snapshot: resetSnapshot } as StateEvent;
  const afterReset = applyEvent(client, reset);
  assert.deepEqual(afterReset.agents.find(agent => agent.id === A1)!.history, { ...localHistory, identity: history.identity }, 'a reset keeps the local cursor under the same identity');
  assert.ok(afterReset.messages.some(message => message.id === 'history-loaded'), 'a reset keeps the locally loaded history');

  transient = false;
  await f.server.source.refreshFresh();
  assert.equal(f.server.snapshot().agents.find(agent => agent.id === A1)!.history?.identity, history.identity, 'recovery keeps the same identity');
});

test('transport snapshots bound Claude windows and paging fills the gap', { timeout: 5000 }, async t => {
  const fixture = windowedTranscript();
  const f = await setup(t, false, fixture.reader);
  assert.equal(f.server.snapshot().messages.length, 50, 'the internal snapshot stays complete');

  const wire = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.equal(wire.messages.length, 40, 'the wire snapshot carries the bounded window');
  assert.deepEqual(wire.messages.map(message => message.id), fixture.all().slice(10).map(message => message.id), 'the newest messages remain');
  const history = wire.agents.find(agent => agent.id === A1)!.history!;
  assert.equal(history.cursor, 10_000, 'the wire cursor points at the oldest kept message');
  assert.equal(history.hasMore, true);

  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  assert.equal(frames[0].type, 'reset', 'an initial connection starts from a reset');
  assert.equal(frames[0].snapshot?.messages.length, 40, 'the reset frame carries the same bounded window');

  const pages: Message[][] = [];
  let cursor = history.cursor, hasMore = history.hasMore;
  while (hasMore) {
    const page = await f.call('GET', `/api/agents/${A1}/history?before=${cursor}&identity=${encodeURIComponent(history.identity!)}`);
    assert.equal(page.statusCode, 200, page.body);
    pages.push(page.json().messages);
    cursor = page.json().cursor; hasMore = page.json().hasMore;
  }
  const ids = [...wire.messages, ...pages.flat()].map(message => message.id);
  assert.equal(new Set(ids).size, ids.length, 'window and pages never overlap');
  assert.deepEqual([...ids].sort(), fixture.all().map(message => message.id).sort(), 'window plus pages cover the full transcript');
});

test('new messages arrive as upserts and window eviction never removes', { timeout: 5000 }, async t => {
  const fixture = windowedTranscript();
  const f = await setup(t, false, fixture.reader);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  fixture.add('window-50');
  await f.server.source.refreshFresh();
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'messages' && (frame.record as Message).id === 'window-50'), 'the new message upsert');
  assert.equal(frames.some(frame => frame.type === 'remove' && frame.entity === 'messages'), false, 'window eviction never removes messages');

  const wire = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.equal(wire.messages.length, 40, 'the wire window still stays bounded');
  assert.equal(wire.messages.at(-1)?.id, 'window-50', 'the new message is inside the window');
});

test('busy Agents queue messages, send on idle, and can be steered or discarded', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working'; await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'queue me', requestId: 'queue-1' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(queued.json().queued, true);
  const queuedId = queued.json().pendingId;
  assert.deepEqual(f.server.snapshot().pending.map(item => [item.id, item.state]), [[queuedId, 'queued']]);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);

  const steered = await f.call('POST', `/api/agents/${A1}/pending/${queuedId}/send`, {});
  assert.equal(steered.statusCode, 200, steered.body);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1);
  assert.equal(f.herdr.callsFor('agent.prompt')[0].params.text, 'queue me');

  const waiting = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'auto send me', requestId: 'queue-2' });
  assert.equal(waiting.json().queued, true);
  f.herdr.native.panes[0].agent_status = 'idle'; await f.server.source.refresh();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.herdr.callsFor('agent.prompt').length, 2);
  assert.equal(f.herdr.callsFor('agent.prompt')[1].params.text, 'auto send me');

  const discarded = await f.call('POST', `/api/agents/${A1}/pending/${queuedId}/discard`, {});
  assert.equal(discarded.statusCode, 200, discarded.body);
  assert.deepEqual(f.server.snapshot().pending.map(item => item.id), [waiting.json().pendingId]);
});

test('running workspace close needs confirmation, stop sends native ctrl+c and application close never kills Agents', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working'; await f.server.source.refresh();
  const busy = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'must not send', requestId: 'busy' });
  assert.equal(busy.statusCode, 200, busy.body); assert.equal(busy.json().queued, true); assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
  assert.equal((await f.call('DELETE', `/api/projects/${f.pid('one')}`, {})).statusCode, 409);
  assert.equal(f.herdr.callsFor('workspace.close').length, 0);
  const run = f.server.snapshot().runs.find(run => run.agentId === A1); assert.ok(run);
  const stop = await f.call('POST', `/api/runs/${encodeURIComponent(run.id)}/stop`, {});
  assert.equal(stop.statusCode, 200, stop.body);
  assert.deepEqual(f.herdr.callsFor('agent.send_keys')[0].params, { target: A1, keys: ['ctrl+c'] });
  f.herdr.native.panes[0].agent_status = 'working'; await f.server.source.refresh();
  const closed = await f.call('DELETE', `/api/projects/${f.pid('one')}`, { force: true });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('workspace.close')[0].params, { workspace_id: W1, close_group: false });
  assert.equal((await f.call('DELETE', `/api/projects/${f.pid('two')}`, { force: true })).statusCode, 400);
  assert.equal(await readFile(join(f.root, 'one', 'hello.txt'), 'utf8'), 'hello one');
  const before = f.herdr.calls.length; await f.server.app.close();
  assert.deepEqual(f.herdr.calls.slice(before), []); assert.ok(f.herdr.closeCalls >= 1);
});

test('panels close through Herdr without emptying a project or silently killing a running Agent', async t => {
  const f = await setup(t);
  const created = await f.call('POST', `/api/projects/${f.pid('one')}/panels`, {});
  assert.equal(created.statusCode, 200, created.body);
  const tabId = created.json().id;
  const closed = await f.call('DELETE', `/api/panels/${tabId}`, {});
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('tab.close')[0].params, { tab_id: tabId });
  assert.equal((await f.call('DELETE', `/api/panels/${T1}`, {})).statusCode, 409, 'the last panel of a session stays open');

  const second = await f.call('POST', `/api/projects/${f.pid('one')}/panels`, {});
  const secondId = second.json().id;
  const pane = f.herdr.native.panes.find(pane => pane.tab_id === secondId)!;
  Object.assign(pane, { agent: 'claude', agent_status: 'working', interactive_ready: true, agent_session: { agent: 'claude', kind: 'id', source: 'fixture', value: 'running-panel-session' } });
  await f.server.source.refresh();
  assert.equal((await f.call('DELETE', `/api/panels/${secondId}`, {})).statusCode, 409);
  assert.equal(f.herdr.callsFor('tab.close').length, 1);
  const forced = await f.call('DELETE', `/api/panels/${secondId}`, { force: true });
  assert.equal(forced.statusCode, 200, forced.body);
  assert.equal(f.herdr.callsFor('tab.close').length, 2);
});

test('agents close through Herdr without emptying a panel or silently killing a running Agent', async t => {
  const f = await setup(t);
  const added = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'codex', split: true });
  assert.equal(added.statusCode, 200, added.body);
  const agentId = added.json().id;
  assert.equal(f.server.snapshot().ui.panels[T1]?.activeAgentId, agentId, 'the new Agent becomes active');

  const closed = await f.call('DELETE', `/api/agents/${agentId}`, {});
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('pane.close')[0].params, { pane_id: agentId });
  assert.equal(f.server.snapshot().agents.some(agent => agent.id === agentId), false);
  assert.equal(f.server.snapshot().ui.panels[T1]?.activeAgentId, A1, 'closing the active Agent hands the tab back to a sibling');

  // Verified natively: closing the only pane deletes the whole workspace, so the route refuses.
  const lastAgent = await f.call('DELETE', `/api/agents/${A1}`, {});
  assert.equal(lastAgent.statusCode, 409, lastAgent.body);
  assert.match(lastAgent.json<{ error: string }>().error, /最后一个 Agent/);
  assert.equal(f.herdr.callsFor('pane.close').length, 1, 'the native close never runs for the last Agent');

  const again = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'pi', split: true });
  assert.equal(again.statusCode, 200, again.body);
  const runningId = again.json().id;
  Object.assign(f.herdr.native.panes.find(pane => pane.pane_id === runningId)!, { agent_status: 'working' });
  await f.server.source.refresh();
  assert.equal((await f.call('DELETE', `/api/agents/${runningId}`, {})).statusCode, 409);
  assert.equal(f.herdr.callsFor('pane.close').length, 1);
  const forced = await f.call('DELETE', `/api/agents/${runningId}`, { force: true });
  assert.equal(forced.statusCode, 200, forced.body);
  assert.equal(f.herdr.callsFor('pane.close').length, 2);
});

test('terminal and browser panes close through the pane route without emptying a project', async t => {
  const f = await setup(t);
  f.herdr.native.panes.push({ pane_id: 'herdr-pane-terminal', workspace_id: W1, tab_id: T1, cwd: '/tmp', agent_status: 'idle' } as any);
  await f.server.source.refresh();
  const closed = await f.call('DELETE', '/api/panes/herdr-pane-terminal', {});
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('pane.close').at(-1)?.params, { pane_id: 'herdr-pane-terminal' });
  await f.server.source.refreshFresh();
  assert.equal(f.server.snapshot().terminalPanes.some(pane => pane.id === 'herdr-pane-terminal'), false);

  // The only pane of the only panel in its project would take the tab with it.
  assert.equal((await f.call('DELETE', '/api/panes/herdr-pane-empty', {})).statusCode, 400);
  assert.equal((await f.call('DELETE', '/api/panes/herdr-pane-missing', {})).statusCode, 404);
  assert.equal((await f.call('DELETE', `/api/panes/${A1}`, {})).statusCode, 404, 'Agents keep their own close route');
});

test('an Agent pane can mint a terminal ticket for its own CLI', async t => {
  const f = await setup(t);
  const ticket = await f.call('POST', `/api/panes/${encodeURIComponent(A1)}/terminal-ticket`, {});
  assert.equal(ticket.statusCode, 200, ticket.body);
  assert.match(ticket.json().ticket, /^[0-9a-f]{48}$/);
  assert.equal((await f.call('POST', '/api/panes/herdr-pane-missing/terminal-ticket', {})).statusCode, 404);
});

interface TerminalWsFrame {
  kind: string;
  id?: number;
  sessionId?: string;
  capabilities?: unknown;
  state?: { mode?: string; offsetFromBottom?: number };
  message?: string;
  statusCode?: number;
}

/** Open one pane's terminal WebSocket through its ticket; frames are collected in order. */
async function openTerminal(f: Awaited<ReturnType<typeof setup>>, paneId: string) {
  if (!f.server.app.server.listening) await f.server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = f.server.app.server.address();
  assert.ok(address && typeof address === 'object', 'the app must listen on a real port');
  const origin = `http://127.0.0.1:${address.port}`;
  const ticket = await f.call('POST', `/api/panes/${encodeURIComponent(paneId)}/terminal-ticket`, {});
  assert.equal(ticket.statusCode, 200, ticket.body);
  const peer = f.socket(`ws://127.0.0.1:${address.port}/api/panes/${encodeURIComponent(paneId)}/terminal?ticket=${ticket.json().ticket as string}`, origin);
  const frames: TerminalWsFrame[] = [];
  const binary: Buffer[] = [];
  peer.on('message', (data, isBinary) => {
    if (!isBinary) { frames.push(JSON.parse(String(data)) as TerminalWsFrame); return; }
    binary.push(Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data));
  });
  await once(peer, 'open');
  return { peer, frames, binary, send: (frame: Record<string, unknown>) => peer.send(JSON.stringify(frame)) };
}

/** Replace the shared controller so the WS layer can be tested without spawning Herdr. */
function stubTerminalAttach(t: TestContext, answer: (client: TerminalClient, capabilities?: TerminalCapabilities) => void) {
  return t.mock.method(TerminalPaneSessions.prototype, 'attach', async (paneId: string, client: TerminalClient, _viewport: TerminalGrid, capabilities?: TerminalCapabilities) => {
    answer(client, capabilities);
    return { handle: () => undefined } as never;
  });
}

test('terminal WS forwards capabilities and sends an initial scroll state without touching HTTP scroll', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 });
  const attach = stubTerminalAttach(t, (client, capabilities) => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '', ...(capabilities ? { capabilities } : {}) });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true, binaryOutput: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state'), 'the initial scroll state');
    const attached = ws.frames.find(frame => frame.kind === 'attached');
    assert.ok(attached, 'the client must still receive attached');
    assert.deepEqual(attached.capabilities, { wsScroll: true, binaryOutput: true }, 'the attached frame echoes the negotiated channels');
    assert.deepEqual(attach.mock.calls[0]?.arguments[3], { wsScroll: true, binaryOutput: true }, 'the app forwards the parsed capabilities to the session');
    const initial = ws.frames.find(frame => frame.kind === 'scroll_state');
    assert.ok(initial, 'the connection learns its initial scroll state');
    assert.equal(initial.id, undefined, 'the initial state is unsolicited');
    assert.equal(initial.state?.mode, 'application', 'zero host history is still a scrollable application');
    const http = await f.call('GET', `/api/panes/${encodeURIComponent(A1)}/terminal-scroll`);
    assert.equal(http.statusCode, 200, 'the HTTP scroll route keeps its own behavior');
    assert.deepEqual(http.json(), { mode: 'application', offsetFromBottom: 0, maxOffsetFromBottom: 0, viewportRows: 24, applicationInput: 'herdr' },
      'HTTP and WS read the same truthful state');
  } finally { ws.peer.close(); }
});

test('WS scroll frames run serially in arrival order and answer by request id', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 });
  stubTerminalAttach(t, client => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const releases = new EventEmitter();
  const gates: (() => void)[] = [];
  const started: number[] = [];
  t.mock.method(TerminalPaneSessions.prototype, 'scroll', async (_paneId: string, request: TerminalScrollRequest) => {
    started.push(request.lines);
    const released = once(releases, 'release');
    gates.push(() => { releases.emit('release'); });
    await released;
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state'), 'the initial state warms the application cache');
    ws.send({ kind: 'scroll', id: 1, lines: -1 });
    ws.send({ kind: 'scroll', id: 2, lines: -2 });
    await waitUntil(() => started.length === 1, 'the first scroll starts');
    await immediate();
    assert.deepEqual(started, [-1], 'the second gesture must wait for the first to finish');
    assert.equal(gates.length, 1, 'only one scroll is in flight at a time');
    gates.shift()!();
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state' && frame.id === 1), 'the first answer');
    await waitUntil(() => started.length === 2, 'the second gesture starts only after the first answer');
    gates.shift()!();
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state' && frame.id === 2), 'the second answer');
    assert.deepEqual(started, [-1, -2], 'arrival order is preserved');
    const answered = ws.frames.filter(frame => frame.kind === 'scroll_state' && frame.id !== undefined).map(frame => frame.id);
    assert.deepEqual(answered, [1, 2], 'answers keep the request ids in order');
    assert.equal(ws.frames.filter(frame => frame.kind === 'scroll_state' && frame.id === 1)[0]?.state?.mode, 'application',
      'each answer carries the confirming state');
  } finally { ws.peer.close(); }
});

test('WS scroll and scroll_sync answer with a state or a diagnosable error', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 });
  stubTerminalAttach(t, client => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state'), 'the initial state');
    ws.send({ kind: 'scroll', id: 7, lines: -2 });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state' && frame.id === 7), 'the scroll answer');
    const moved = ws.frames.find(frame => frame.kind === 'scroll_state' && frame.id === 7);
    assert.equal(moved?.state?.mode, 'history', 'native history keeps its mode');
    assert.equal(moved?.state?.offsetFromBottom, 12, 'the answer is Herdr\'s confirmed offset');

    f.herdr.terminalScrollWriteErrors.set(A1, new HerdrClientError('timeout', 'Herdr pane.scroll timed out'));
    ws.send({ kind: 'scroll', id: 8, lines: -1 });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_error' && frame.id === 8), 'the scroll error');
    const failure = ws.frames.find(frame => frame.kind === 'scroll_error' && frame.id === 8);
    assert.equal(failure?.statusCode, 502, 'an unconfirmed upstream write is a bad gateway');
    assert.match(failure?.message ?? '', /未确认|未重试/, 'the error stays diagnosable');

    f.herdr.terminalScrollWriteErrors.delete(A1);
    ws.send({ kind: 'scroll_sync', id: 9 });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state' && frame.id === 9), 'the sync answer');
    const synced = ws.frames.find(frame => frame.kind === 'scroll_state' && frame.id === 9);
    assert.equal(synced?.state?.offsetFromBottom, 12, 'scroll_sync reports the latest confirmed position');
    const before = ws.frames.filter(frame => frame.kind === 'scroll_state').length;
    ws.send({ kind: 'scroll_sync' });
    await waitUntil(() => ws.frames.filter(frame => frame.kind === 'scroll_state').length > before, 'the id-less sync answer');
    const unsolicited = ws.frames.filter(frame => frame.kind === 'scroll_state').at(-1);
    assert.equal(unsolicited?.id, undefined, 'a sync without an id answers without one');
  } finally { ws.peer.close(); }
});

test('a failed initial scroll read is an error frame, not a dead terminal socket', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrollErrors.set(A1, new HerdrClientError('timeout', 'Herdr pane.get timed out'));
  stubTerminalAttach(t, client => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_error'), 'the initial scroll error');
    const failure = ws.frames.find(frame => frame.kind === 'scroll_error');
    assert.equal(failure?.statusCode, 502, 'a read failure is reported with its status');
    assert.equal(failure?.id, undefined, 'the failed initial read has no request id');
    f.herdr.terminalScrollErrors.delete(A1);
    f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 1, max_offset_from_bottom: 10, viewport_rows: 24 });
    ws.send({ kind: 'scroll_sync', id: 4 });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state' && frame.id === 4), 'the socket still serves scroll frames');
  } finally { ws.peer.close(); }
});

test('WS binary output sends raw tagged frames for a negotiated client', { timeout: 15000 }, async t => {
  const f = await setup(t);
  let captured: TerminalClient | undefined;
  stubTerminalAttach(t, client => {
    captured = client;
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { binaryOutput: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'attached'), 'the attached frame');
    assert.ok(captured, 'the app must hand the WS client a binary sink');
    const payload = Buffer.from('你好\x1b[0m', 'utf8');
    captured.sendBinary?.(encodeBinaryTerminalOutput(payload));
    await waitUntil(() => ws.binary.length === 1, 'one binary output frame');
    assert.equal(ws.binary[0]![0], TERMINAL_BINARY_OUTPUT_TAG, 'the frame is tagged as terminal output');
    assert.deepEqual(decodeBinaryTerminalOutput(ws.binary[0]!), payload, 'the raw UTF-8 bytes survive without JSON escaping');
    captured.send({ kind: 'output', data: 'text' });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'output'), 'JSON frames stay text');
    assert.equal(ws.binary.length, 1, 'control frames are never sent as binary');
  } finally { ws.peer.close(); }
});

test('an old client without capabilities keeps JSON output and gets no unsolicited scroll state', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 5, max_offset_from_bottom: 50, viewport_rows: 24 });
  let captured: TerminalClient | undefined;
  const attach = stubTerminalAttach(t, client => {
    captured = client;
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'attached'), 'the attached frame');
    await immediate();
    await immediate();
    assert.equal(attach.mock.calls[0]?.arguments[3], undefined, 'no capabilities means no negotiated channel');
    assert.equal('capabilities' in (ws.frames.find(frame => frame.kind === 'attached') ?? {}), false, 'the old attached frame shape is unchanged');
    assert.equal(ws.frames.some(frame => frame.kind === 'scroll_state'), false, 'an old client never receives an unrequested scroll frame');
    assert.equal(f.herdr.callsFor('pane.get').length, 0, 'no scroll read runs for a client that did not opt in');
    assert.ok(captured, 'the client still receives output');
    captured.send({ kind: 'output', data: 'plain' });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'output'), 'JSON output');
    assert.equal(ws.binary.length, 0, 'an old client never receives binary frames');
    const http = await f.call('POST', `/api/panes/${encodeURIComponent(A1)}/terminal-scroll`, { lines: -2 });
    assert.equal(http.statusCode, 200, 'HTTP scrolling stays available as the old client fallback');
    assert.equal(http.json().offsetFromBottom, 7, 'the HTTP route still returns the confirmed offset');
  } finally { ws.peer.close(); }
});

test('a scroll sent right after attach cannot be overwritten by the initial state read', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 });
  const holds = new EventEmitter();
  let held = false;
  f.herdr.terminalScrollGate = async () => {
    if (held) return;
    held = true;
    await once(holds, 'release');
  };
  stubTerminalAttach(t, client => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } });
    await waitUntil(() => f.herdr.callsFor('pane.get').length === 1, 'the initial read starts');
    ws.send({ kind: 'scroll', id: 11, lines: -2 });
    await immediate();
    await immediate();
    assert.equal(ws.frames.some(frame => frame.kind === 'scroll_state'), false, 'the initial answer is still pending');
    assert.equal(f.herdr.callsFor('pane.get').length, 1, 'the gesture waits behind the initial read');
    holds.emit('release');
    await waitUntil(() => ws.frames.filter(frame => frame.kind === 'scroll_state').length >= 2, 'initial and scroll answers');
    const states = ws.frames.filter(frame => frame.kind === 'scroll_state');
    assert.equal(states[0]?.id, undefined, 'the initial state is answered first');
    assert.equal(states[1]?.id, 11, 'the newer scroll answer follows it, never overwritten');
    assert.equal(states[1]?.state?.offsetFromBottom, 12, 'the scroll answer carries the newer position');
    assert.equal(f.herdr.callsFor('pane.scroll').length, 1, 'one gesture is one native move');
  } finally { ws.peer.close(); }
});

test('a queued scroll does not reach Herdr after the socket closes', { timeout: 15000 }, async t => {
  const f = await setup(t);
  f.herdr.terminalScrolls.set(A1, { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 });
  stubTerminalAttach(t, client => {
    client.send({ kind: 'attached', sessionId: A1, geometry: { cols: 80, rows: 24 }, replay: '' });
  });
  const detachEvents = new EventEmitter();
  t.mock.method(TerminalPaneSessions.prototype, 'detach', () => { detachEvents.emit('detached'); });
  const releases = new EventEmitter();
  const started: number[] = [];
  t.mock.method(TerminalPaneSessions.prototype, 'scroll', async (_paneId: string, request: TerminalScrollRequest) => {
    started.push(request.lines);
    await once(releases, 'release');
  });
  const ws = await openTerminal(f, A1);
  try {
    ws.send({ kind: 'attach', sessionId: A1, viewport: { cols: 80, rows: 24 }, capabilities: { wsScroll: true } });
    await waitUntil(() => ws.frames.some(frame => frame.kind === 'scroll_state'), 'the initial state warms the application cache');
    ws.send({ kind: 'scroll', id: 21, lines: -1 });
    await waitUntil(() => started.length === 1, 'the first gesture starts');
    ws.send({ kind: 'scroll', id: 22, lines: -2 });
    ws.peer.close();
    await once(detachEvents, 'detached');
    releases.emit('release');
    await immediate();
    await immediate();
    assert.deepEqual(started, [-1], 'the queued gesture never reaches the controller after close');
    assert.equal(f.herdr.callsFor('pane.scroll').length, 0, 'nothing reaches Herdr after the socket is gone');
  } finally { ws.peer.close(); }
});

test('a browser pane closes by its pane id like a terminal pane', async t => {
  const browserPane = { id: 'herdr-pane-browser', panelId: T1, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 1 };
  const f = await setup(t, false, undefined, { browserPaneDiscovery: async panes => panes.some(pane => pane.pane_id === browserPane.id) ? [browserPane] : [] });
  f.herdr.native.panes.push({ pane_id: browserPane.id, workspace_id: W1, tab_id: T1, cwd: '/tmp', agent_status: 'idle' } as any);
  await f.server.source.refresh();
  const closed = await f.call('DELETE', `/api/panes/${browserPane.id}`, {});
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('pane.close').at(-1)?.params, { pane_id: browserPane.id });
  await f.server.source.refreshFresh();
  assert.equal(f.server.snapshot().browserPanes.some(pane => pane.id === browserPane.id), false);
});

test('closing an Agent tab selects its right neighbor, the left one at the end, and leaves an inactive tab alone', async t => {
  const f = await setup(t);
  const second = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'codex', split: true });
  const third = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'pi', split: true });
  assert.equal(second.statusCode, 200, second.body); assert.equal(third.statusCode, 200, third.body);
  const secondId = second.json().id, thirdId = third.json().id;
  const active = () => f.server.snapshot().ui.panels[T1]?.activeAgentId;

  assert.equal((await f.call('PATCH', '/api/ui', { panels: { [T1]: { activeAgentId: secondId } } })).statusCode, 200);
  assert.equal((await f.call('DELETE', `/api/agents/${secondId}`, {})).statusCode, 200);
  assert.equal(active(), thirdId, 'the tab to the right becomes active');

  const fourth = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', split: true });
  const fourthId = fourth.json().id;
  assert.equal((await f.call('PATCH', '/api/ui', { panels: { [T1]: { activeAgentId: fourthId } } })).statusCode, 200);
  assert.equal((await f.call('DELETE', `/api/agents/${thirdId}`, {})).statusCode, 200);
  assert.equal(active(), fourthId, 'closing an inactive tab keeps the current one');

  assert.equal((await f.call('DELETE', `/api/agents/${fourthId}`, {})).statusCode, 200);
  assert.equal(active(), A1, 'closing the last tab falls back to the left neighbor');
});

test('ui panel selection persists browser and Agent pane ids but rejects foreign ids', async t => {
  const browserPane = { id: 'herdr-pane-empty', panelId: T2, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 1 };
  const f = await setup(t, false, undefined, { browserPaneDiscovery: async () => [browserPane] });
  const selected = (panelId: string) => f.server.snapshot().ui.panels[panelId];

  assert.equal((await f.call('PATCH', '/api/ui', { panels: { [T2]: { activePaneId: browserPane.id } } })).statusCode, 200);
  assert.equal(selected(T2).activePaneId, browserPane.id, 'a browser pane in this panel is saved');

  assert.equal((await f.call('PATCH', '/api/ui', { panels: { [T1]: { activePaneId: A1 } } })).statusCode, 200);
  assert.equal(selected(T1).activePaneId, A1, 'a top-level Agent pane in this panel is saved');

  // Both selections describe the same panel and must be able to coexist.
  await f.call('PATCH', '/api/ui', { panels: { [T1]: { activeAgentId: A1, activePaneId: A1 } } });
  assert.equal(selected(T1).activeAgentId, A1);
  assert.equal(selected(T1).activePaneId, A1);
  const saved = JSON.parse(await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8'));
  assert.equal(saved.panels[T1].activePaneId, A1, 'the selection reaches the shared preferences file');
  await f.restart();
  assert.equal(selected(T1).activePaneId, A1, 'the selection survives a restart, so other devices see it');
  assert.equal(selected(T2).activePaneId, browserPane.id, 'the browser selection is persisted too');

  await f.call('PATCH', '/api/ui', { panels: { [T2]: { activePaneId: '' } } });
  assert.equal(selected(T2).activePaneId, '', 'an empty string explicitly clears the browser selection');

  // A pane from another panel and an unknown id are ignored without failing the request.
  await f.call('PATCH', '/api/ui', { panels: { [T2]: { activePaneId: A1, selectedFile: 'notes.txt' } } });
  assert.equal(selected(T2).activePaneId, '', 'an Agent from another panel is not saved');
  assert.equal(selected(T2).selectedFile, 'notes.txt', 'the other fields in the same patch still apply');

  await f.call('PATCH', '/api/ui', { panels: { [T1]: { activePaneId: browserPane.id } } });
  assert.notEqual(selected(T1).activePaneId, browserPane.id, 'a browser pane from another panel is not saved');

  await f.call('PATCH', '/api/ui', { panels: { [T2]: { activePaneId: 'herdr-pane-missing' } } });
  assert.equal(selected(T2).activePaneId, '', 'an unknown pane id leaves the previous value alone');
});

test('native project preview and binary assets retain authentication, size and project path boundaries', async t => {
  const f = await setup(t), folder = join(f.root, 'one');
  await writeFile(join(folder, '.private.txt'), 'PRIVATE FIXTURE');
  await symlink(join(f.root, 'two', 'hello.txt'), join(folder, 'outside.txt'));
  await writeFile(join(folder, 'huge.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(folder, 'pixel.png'), png);
  assert.equal((await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/preview?path=hello.txt` })).statusCode, 401);
  const preview = await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=hello.txt`);
  assert.equal(preview.statusCode, 200, preview.body); assert.equal(preview.json().content, 'hello one');
  const asset = await f.call('GET', `/api/projects/${f.pid('one')}/asset?path=pixel.png`);
  assert.equal(asset.statusCode, 200, asset.body); assert.deepEqual(asset.rawPayload, png);
  assert.match(String(asset.headers['content-type']), /^image\/png/);
  assert.match(String(asset.headers['content-security-policy']), /sandbox/);
  for (const path of ['../two/hello.txt', join(f.root, 'two', 'hello.txt'), 'outside.txt']) {
    for (const route of ['preview', 'asset']) {
      const denied = await f.call('GET', `/api/projects/${f.pid('one')}/${route}?path=${encodeURIComponent(path)}`);
      assert.equal(denied.statusCode, 403, denied.body); assert.doesNotMatch(denied.body, /hello two|PRIVATE FIXTURE/);
    }
  }
  const privatePreview = await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=.private.txt`);
  assert.equal(privatePreview.statusCode, 200, privatePreview.body);
  assert.equal(privatePreview.json().content, 'PRIVATE FIXTURE');
  const privateAsset = await f.call('GET', `/api/projects/${f.pid('one')}/asset?path=.private.txt`);
  assert.equal(privateAsset.statusCode, 200, privateAsset.body);
  assert.deepEqual(privateAsset.rawPayload, Buffer.from('PRIVATE FIXTURE'));
  const huge = await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=huge.txt`);
  assert.equal(huge.statusCode, 200, huge.body);
  assert.equal(huge.json().paged, true);
  assert.equal(huge.json().size, 2 * 1024 * 1024 + 1);
  assert.equal(Buffer.byteLength(huge.json().content), 256 * 1024);
  assert.equal((await f.call('GET', `/api/projects/${f.pid('one')}/preview?path=huge.txt&offset=${huge.json().nextOffset}`)).statusCode, 200);
  assert.equal((await f.call('GET', '/api/projects/not-native/preview?path=hello.txt')).statusCode, 404);
  noNativeMutation(f.herdr);
});

test('HTML site preview uses a path ticket so scripts and relative resources load', async t => {
  const f = await setup(t), folder = join(f.root, 'one');
  await mkdir(join(folder, 'docs'), { recursive: true });
  const page = '<!doctype html><link rel="stylesheet" href="app.css"><script src="app.js"></script>';
  await writeFile(join(folder, 'docs', 'page.html'), page);
  await writeFile(join(folder, 'docs', 'app.js'), 'window.site = true;');
  await writeFile(join(folder, 'docs', 'app.css'), 'body { color: red }');
  assert.equal((await f.server.app.inject({ method: 'POST', url: `/api/projects/${f.pid('one')}/site-ticket` })).statusCode, 401);
  const ticket = (await f.call('POST', `/api/projects/${f.pid('one')}/site-ticket`, {})).json().ticket as string;
  assert.match(ticket, /^[a-f0-9]{48}$/);
  const html = await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/${ticket}/docs/page.html` });
  assert.equal(html.statusCode, 200, html.body);
  assert.equal(html.body, page);
  assert.match(String(html.headers['content-type']), /^text\/html/);
  assert.match(String(html.headers['content-security-policy']), /sandbox allow-scripts/);
  assert.equal(html.headers['x-frame-options'], 'SAMEORIGIN');
  const script = await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/${ticket}/docs/app.js` });
  assert.equal(script.statusCode, 200, script.body);
  assert.match(String(script.headers['content-type']), /^text\/javascript/);
  const css = await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/${ticket}/docs/app.css` });
  assert.equal(css.statusCode, 200, css.body);
  assert.match(String(css.headers['content-type']), /^text\/css/);
  // The ticket is bound to its own project and the file path stays inside that project.
  const other = (await f.call('POST', `/api/projects/${f.pid('two')}/site-ticket`, {})).json().ticket as string;
  assert.equal((await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/${other}/docs/page.html` })).statusCode, 403);
  assert.equal((await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/${ticket}/../two/hello.txt` })).statusCode, 403);
  assert.equal((await f.server.app.inject({ url: `/api/projects/${f.pid('one')}/site/forged/docs/page.html` })).statusCode, 403);
  assert.equal((await f.call('POST', '/api/projects/missing/site-ticket', {})).statusCode, 404);
  noNativeMutation(f.herdr);
});

test('download tickets stream files and folder archives, but stay bound to one project and path', async t => {
  const f = await setup(t), folder = join(f.root, 'one');
  await mkdir(join(folder, 'nested', 'empty'), { recursive: true });
  await writeFile(join(folder, 'note.txt'), 'download me');
  await writeFile(join(folder, '中文.txt'), '中文内容');
  await writeFile(join(folder, 'nested', 'inner.txt'), 'inside');
  await writeFile(join(folder, 'huge.bin'), Buffer.alloc(3 * 1024 * 1024, 5));

  assert.equal((await f.server.app.inject({ method: 'POST', url: `/api/projects/${f.pid('one')}/download-ticket`, payload: { path: 'note.txt' } })).statusCode, 401);
  const ticket = await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: 'note.txt' });
  assert.equal(ticket.statusCode, 200, ticket.body);
  assert.equal(ticket.json().name, 'note.txt');
  const file = await f.server.app.inject({ url: ticket.json().url });
  assert.equal(file.statusCode, 200, file.body);
  assert.equal(file.rawPayload.toString(), 'download me');
  assert.match(String(file.headers['content-disposition']), /^attachment; filename="note\.txt"; filename\*=UTF-8''note\.txt/);

  const chinese = await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: '中文.txt' });
  const chineseFile = await f.server.app.inject({ url: chinese.json().url });
  assert.equal(chineseFile.rawPayload.toString(), '中文内容');
  assert.match(String(chineseFile.headers['content-disposition']), /filename\*=UTF-8''%E4%B8%AD%E6%96%87\.txt/);

  // Downloads bypass the 2 MiB preview limit.
  const huge = await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: 'huge.bin' });
  assert.equal((await f.server.app.inject({ url: huge.json().url })).rawPayload.length, 3 * 1024 * 1024);

  const archive = await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: 'nested' });
  assert.equal(archive.statusCode, 200, archive.body);
  assert.equal(archive.json().name, 'nested.zip');
  const zip = await f.server.app.inject({ url: archive.json().url });
  assert.equal(zip.statusCode, 200, zip.body);
  assert.match(String(zip.headers['content-type']), /^application\/zip/);
  assert.equal(zip.rawPayload.subarray(0, 2).toString(), 'PK');

  // A ticket only unlocks its own project and was validated before it was issued.
  const foreign = String(archive.json().url).replace(encodeURIComponent(f.pid('one')), encodeURIComponent(f.pid('two')));
  assert.equal((await f.server.app.inject({ url: foreign })).statusCode, 410);
  assert.equal((await f.server.app.inject({ url: '/api/projects/' + f.pid('one') + '/download/forged' })).statusCode, 410);
  assert.equal((await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: '../two/hello.txt' })).statusCode, 403);
  assert.equal((await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, { path: 'missing.txt' })).statusCode, 404);
  assert.equal((await f.call('POST', `/api/projects/${f.pid('one')}/download-ticket`, {})).statusCode, 200, 'the project root archives as a folder');
  noNativeMutation(f.herdr);
});

test('only layout reaches ui-preferences.json; drafts and terminal content remain in memory and disappear on restart', async t => {
  const f = await setup(t);
  f.herdr.output.set(A1, 'TERMINAL-ONLY-IN-MEMORY'); f.herdr.native.panes[0].revision = 1; await f.server.source.refresh();
  const response = await f.call('PATCH', '/api/ui', {
    activePanelId: T1, collapsed: [W2], panels: { [T1]: { toolOpen: true, toolTab: 'files', toolWidth: 510, selectedFile: 'hello.txt' } },
    drafts: { [A1]: { text: 'DRAFT-ONLY-IN-MEMORY', contexts: ['hello.txt'] } },
    messages: [{ text: 'DO-NOT-PERSIST-MESSAGES' }], agents: [{ id: 'DO-NOT-PERSIST-AGENTS' }], runs: [{ prompt: 'DO-NOT-PERSIST-RUNS' }],
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(f.server.snapshot().ui.drafts[A1].text, 'DRAFT-ONLY-IN-MEMORY');
  const disk = await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8'), saved = JSON.parse(disk);
  assert.equal(saved.activePanelId, T1); assert.equal(saved.panels[T1].toolWidth, 510); assert.equal(saved.panels[T1].selectedFile, 'hello.txt');
  assert.deepEqual(Object.keys(saved).sort(), ['activePanelId', 'activeSessionId', 'archivedProjects', 'attentionSeen', 'collapsed', 'collapsedSessions', 'completionSeen', 'lastPanels', 'panels', 'projectAliases', 'suggestionsDismissed']);
  assert.doesNotMatch(disk, /DRAFT-ONLY|TERMINAL-ONLY|DO-NOT-PERSIST|"(?:messages|drafts|agents|runs|projects|prompt|content)"\s*:/);
  assert.deepEqual(await dataDirFiles(f.dataDir), ['settings.json', 'ui-preferences.json']);
  await f.restart();
  assert.deepEqual(f.server.snapshot().ui.drafts, {}); assert.deepEqual(f.server.snapshot().messages, []);
  assert.equal(f.server.snapshot().ui.panels[T1].toolWidth, 510);
  assert.deepEqual(await dataDirFiles(f.dataDir), ['settings.json', 'ui-preferences.json']);
});

test('ui patch keeps seen watermarks only up to the current sequence', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'done';
  f.herdr.native.panes[0].revision = 1;
  await f.server.source.refresh();
  const done = (await f.call('GET', '/api/state')).json().agents.find((item: { id: string }) => item.id === A1);
  assert.equal(typeof done.completedSeq, 'number');

  // Sequences start from Date.now(), so "future" must be relative to the Agent's current value.
  const completed = await f.call('PATCH', '/api/ui', { completionSeen: { [A1]: done.completedSeq + 1, missing: 4, negative: -2, text: '3' } });
  assert.equal(completed.statusCode, 200, completed.body);
  let ui = (await f.call('GET', '/api/state')).json().ui;
  assert.equal(ui.completionSeen[A1], done.completedSeq);
  assert.equal(ui.completionSeen.missing, undefined);
  assert.equal(ui.completionSeen.negative, undefined);
  assert.equal(ui.completionSeen.text, undefined);

  // attentionSeq only exists while the Agent waits for input; the done watermark must survive.
  f.herdr.native.panes[0].agent_status = 'blocked';
  f.herdr.native.panes[0].revision = 2;
  await f.server.source.refresh();
  const waiting = (await f.call('GET', '/api/state')).json().agents.find((item: { id: string }) => item.id === A1);
  assert.equal(typeof waiting.attentionSeq, 'number');
  const attention = await f.call('PATCH', '/api/ui', { attentionSeen: { [A1]: waiting.attentionSeq + 1, missing: 2 } });
  assert.equal(attention.statusCode, 200, attention.body);
  ui = (await f.call('GET', '/api/state')).json().ui;
  assert.equal(ui.attentionSeen[A1], waiting.attentionSeq);
  assert.equal(ui.attentionSeen.missing, undefined);
  assert.equal(ui.completionSeen[A1], done.completedSeq);
});

test('an idle Agent switches model through its native /model command and keeps the selection', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.output.set(A1, '❯ /model sonnet\n  ⎿  Set model to Sonnet and saved as your default for new sessions');
  const response = await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(JSON.parse(response.body), { ok: true, queued: false, confirmed: true });
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: '/model sonnet' });
  const agent = f.server.snapshot().agents.find(item => item.id === A1)!;
  assert.equal(agent.model, 'sonnet');
  assert.equal(agent.pendingConfig, undefined);
});

test('model switching rejects values the local CLI never declared and never types them', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const before = f.herdr.callsFor('agent.prompt').length;
  const response = await f.call('PATCH', `/api/agents/${A1}`, { model: 'not-listed' });
  assert.equal(response.statusCode, 409, response.body);
  assert.match(JSON.parse(response.body).error, /本机 CLI 的模型列表/);
  assert.equal(f.herdr.callsFor('agent.prompt').length, before);
});

test('a model choice made while the Agent is working waits for idle, then runs before the next message', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  const queued = await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.deepEqual(JSON.parse(queued.body), { ok: true, queued: true });
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.pendingConfig?.state, 'queued');

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  f.herdr.output.set(A1, '❯ /model sonnet\n  ⎿  Set model to Sonnet');
  await f.call('GET', '/api/state');
  for (let i = 0; i < 20 && f.server.snapshot().agents.find(item => item.id === A1)?.model !== 'sonnet'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(f.herdr.callsFor('agent.prompt').at(-1)?.params, { target: A1, text: '/model sonnet' });
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.model, 'sonnet');
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.pendingConfig, undefined);
});

test('cancelling a queued model change releases the message waiting behind it', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const pane = f.herdr.native.panes.find(item => item.pane_id === A1)!;
  pane.agent_status = 'working';
  await f.call('GET', '/api/state');
  assert.equal((await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' })).statusCode, 200);

  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '帮我在浏览器里打开', requestId: 'behind-model' });
  assert.equal(sent.statusCode, 200, sent.body);
  const pendingId = sent.json().pendingId as string;
  assert.equal(f.server.snapshot().pending.find(item => item.id === pendingId)?.state, 'queued', 'the message waits behind the model change');

  const cancelled = await f.call('DELETE', `/api/agents/${A1}/config`);
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.deepEqual(cancelled.json(), { ok: true, cancelled: true });
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.pendingConfig, undefined);
  assert.deepEqual((await f.call('DELETE', `/api/agents/${A1}/config`)).json(), { ok: true, cancelled: false }, 'nothing left to cancel');

  // The dropped change never reaches the terminal; the message goes as soon as the turn ends.
  pane.agent_status = 'idle';
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === '帮我在浏览器里打开'), 'the waiting message to be delivered');
  assert.equal(f.herdr.callsFor('agent.prompt').some(call => call.params.text === '/model sonnet'), false);
});

test('a model change already being applied cannot be cancelled', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(item => item.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  f.server.source.setPendingConfig(A1, { model: 'sonnet', state: 'sending' });
  const refused = await f.call('DELETE', `/api/agents/${A1}/config`);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json<{ error: string }>().error, /正在切换/);
});

test('a model change re-reads the Agent after taking the lock instead of trusting a stale idle snapshot', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  // The snapshot served a moment ago says idle; a turn begins before the PATCH takes the lock.
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  const response = await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(JSON.parse(response.body), { ok: true, queued: true });
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'the model command must not land in a running turn');
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.pendingConfig?.state, 'queued');

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  f.herdr.output.set(A1, '❯ /model sonnet\n  ⎿  Set model to Sonnet');
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === '/model sonnet'), 'the model change to apply once idle');
});

test('a Pi model switch verifies the visible frame and confirms from the native model_change', async t => {
  const f = await setup(t, false, async () => ({ messages: [], model: 'sonnet', source: 'native' }));
  const PI = 'herdr-pane-pi-agent';
  f.herdr.native.panes.push({ pane_id: PI, workspace_id: W1, tab_id: T1, cwd: join(f.root, 'one'), agent: 'pi', agent_status: 'idle', interactive_ready: true, revision: 0, agent_session: { agent: 'pi', kind: 'path', source: 'fixture', value: join(f.root, 'pi-session.jsonl') } });
  await f.call('GET', '/api/state');
  // Pi redraws its status in place; an older selector in scrollback must not be read as this result.
  f.herdr.output.set(PI, '  Model: sonnet');
  const response = await f.call('PATCH', `/api/agents/${PI}`, { model: 'sonnet' });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(JSON.parse(response.body), { ok: true, queued: false, confirmed: true });
  assert.ok(f.herdr.callsFor('agent.read').some(call => call.params.target === PI && call.params.source === 'visible'), 'Pi verification reads the visible screen');
});

test('a Pi slash command swallowed by its autocomplete is submitted with one more Enter', async t => {
  // The native log has no model yet, so the requested value is a real change, not a no-op.
  let transcriptModel = '';
  const f = await setup(t, false, async () => ({ messages: [], model: transcriptModel, source: 'native' }));
  const PI = 'herdr-pane-pi-autocomplete';
  f.herdr.native.panes.push({ pane_id: PI, workspace_id: W1, tab_id: T1, cwd: join(f.root, 'one'), agent: 'pi', agent_status: 'idle', interactive_ready: true, revision: 0, agent_session: { agent: 'pi', kind: 'path', source: 'fixture', value: join(f.root, 'pi-session.jsonl') } });
  // Unnamed Pi Agents reject agent.prompt; the typed fallback is the only path.
  f.herdr.onPrompt = async () => { throw new HerdrClientError('agent_not_ready', 'not an active named agent'); };
  await f.call('GET', '/api/state');
  // The pasted command makes Pi open its completion popup, so the first Enter accepts the
  // completion and the command stays in the editor.
  f.herdr.onSendText = () => { f.herdr.output.set(PI, '  /model sonnet'); };
  let enters = 0;
  f.herdr.onSendKeys = params => {
    if (!((params.keys as string[]) ?? []).includes('enter')) return;
    enters++;
    if (enters === 2) { f.herdr.output.set(PI, '  Model: sonnet'); transcriptModel = 'sonnet'; }
  };
  const response = await f.call('PATCH', `/api/agents/${PI}`, { model: 'sonnet' });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(JSON.parse(response.body), { ok: true, queued: false, confirmed: true });
  assert.equal(enters, 2, 'the still-typed command gets a second Enter');
});

test('an open Pi picker never receives the retry Enter', async t => {
  const f = await setup(t);
  const PI = 'herdr-pane-pi-picker';
  f.herdr.native.panes.push({ pane_id: PI, workspace_id: W1, tab_id: T1, cwd: join(f.root, 'one'), agent: 'pi', agent_status: 'idle', interactive_ready: true, revision: 0, agent_session: { agent: 'pi', kind: 'path', source: 'fixture', value: join(f.root, 'pi-session.jsonl') } });
  f.herdr.onPrompt = async () => { throw new HerdrClientError('agent_not_ready', 'not an active named agent'); };
  await f.call('GET', '/api/state');
  f.herdr.onSendText = () => { f.herdr.output.set(PI, '/model sonnet\n\n  No matching models\n\n  Enter to select · Escape/Ctrl+C to cancel'); };
  let enters = 0;
  f.herdr.onSendKeys = params => { if (((params.keys as string[]) ?? []).includes('enter')) enters++; };
  const response = await f.call('PATCH', `/api/agents/${PI}`, { model: 'sonnet' });
  assert.equal(response.statusCode, 409, response.body);
  assert.match(JSON.parse(response.body).error, /没有找到这个模型/);
  assert.equal(enters, 1, 'Enter over a picker would select a different row');
});

test('a blocked send reports a Chinese actionable error instead of the raw Herdr code', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.onPrompt = async () => { throw new HerdrClientError('agent_blocked', 'agent_blocked: agent is waiting for input'); };
  const accepted = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'hello', requestId: 'blocked-send' });
  assert.equal(accepted.statusCode, 200, accepted.body);
  const pendingId = accepted.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'error', 'the send to be rejected');
  const item = f.server.snapshot().pending.find(entry => entry.id === pendingId)!;
  assert.match(item.error ?? '', /等待回答或审批/);
  assert.doesNotMatch(item.error ?? '', /agent_blocked/);
  const bubble = f.server.snapshot().messages.find(message => message.pendingId === pendingId)!;
  assert.match(bubble.deliveryError ?? '', /等待回答或审批/);
});

test('an accepted queued message survives a restart and is delivered exactly once', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  const accepted = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'survive restart', requestId: 'restart-queued' });
  assert.equal(accepted.statusCode, 200, accepted.body);
  const pendingId = accepted.json().pendingId;
  assert.equal(accepted.json().state, 'queued');

  await f.restart();
  await f.call('GET', '/api/state');
  assert.equal(f.server.snapshot().pending.find(item => item.id === pendingId)?.state, 'queued', 'the accepted message is still queued after restart');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === 'survive restart'), 'the restored message to deliver');
  assert.equal(f.herdr.callsFor('agent.prompt').filter(call => call.params.text === 'survive restart').length, 1);
});

test('a request id accepted before a restart replays without admitting the message twice', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  const accepted = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'restart idempotent', requestId: 'restart-idempotent' });
  assert.equal(accepted.statusCode, 200, accepted.body);
  const pendingId = accepted.json().pendingId;

  await f.restart();
  await f.call('GET', '/api/state');
  const replay = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'restart idempotent', requestId: 'restart-idempotent' });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().pendingId, pendingId, 'the persisted receipt replays the original admission');
  assert.equal(f.server.snapshot().pending.filter(item => item.text === 'restart idempotent').length, 1, 'no second copy is admitted');

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === 'restart idempotent'), 'the original message to deliver');
  assert.equal(f.herdr.callsFor('agent.prompt').filter(call => call.params.text === 'restart idempotent').length, 1);
});

test('a message caught mid-send by a restart becomes unconfirmed and is never resent', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.onPrompt = () => new Promise(() => { /* held in flight across the restart */ });
  const accepted = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'mid send restart', requestId: 'restart-sending' });
  assert.equal(accepted.statusCode, 200, accepted.body);
  const pendingId = accepted.json().pendingId;
  await waitUntil(() => f.server.snapshot().pending.find(item => item.id === pendingId)?.state === 'sending', 'the prompt to be in flight');
  await new Promise(resolve => setTimeout(resolve, 300)); // let the debounced outbox write land

  await f.restart();
  await f.call('GET', '/api/state');
  const restored = f.server.snapshot().pending.find(item => item.id === pendingId);
  assert.equal(restored?.state, 'unconfirmed');
  assert.match(restored?.error ?? '', /服务重启前/);
  const bubble = f.server.snapshot().messages.find(message => message.pendingId === pendingId);
  assert.equal(bubble?.delivery, 'unconfirmed', 'the warning stays beside the message after restart');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'an uncertain in-flight send is never replayed');
});

test('new Agents start with the chosen model and effort as native CLI arguments', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const response = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', model: 'sonnet', reasoning: 'high', split: true });
  assert.equal(response.statusCode, 200, response.body);
  const started = f.herdr.callsFor('agent.start').at(-1)!;
  assert.deepEqual(started.params.args, ['--model', 'sonnet', '--effort', 'high']);
});

test('new Claude Agents start with the chosen permission mode before model and effort', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const response = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', permissionMode: 'plan', model: 'sonnet', reasoning: 'high', split: true });
  assert.equal(response.statusCode, 200, response.body);
  const started = f.herdr.callsFor('agent.start').at(-1)!;
  assert.deepEqual(started.params.args, ['--permission-mode', 'plan', '--model', 'sonnet', '--effort', 'high']);
});

test('a permission mode is refused for another agent kind and for an unknown mode', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const codex = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'codex', permissionMode: 'plan' });
  assert.equal(codex.statusCode, 400, codex.body);
  assert.match(JSON.parse(codex.body).error, /Claude Code/);
  const bad = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', permissionMode: 'yolo' });
  assert.equal(bad.statusCode, 400, bad.body);
  assert.match(JSON.parse(bad.body).error, /权限模式/);
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
});

test('a queued model change is applied before the next queued message, not after it', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  await f.call('POST', `/api/agents/${A1}/messages`, { content: 'hello after switch', requestId: 'queue-one' });
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  f.herdr.output.set(A1, `❯ /model sonnet\n  ⎿  Set model to Sonnet\n${EMPTY_CLAUDE_BOX}`);
  await f.call('GET', '/api/state');
  for (let i = 0; i < 30 && f.herdr.callsFor('agent.prompt').length < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(f.herdr.callsFor('agent.prompt').map(call => call.params.text), ['/model sonnet', 'hello after switch']);
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.model, 'sonnet');
});

test('send now while a model change is queued keeps the message queued instead of failing it', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'working';
  await f.call('GET', '/api/state');
  const model = await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet' });
  assert.equal(model.statusCode, 200, model.body);
  assert.equal(f.server.snapshot().agents.find(item => item.id === A1)!.pendingConfig?.state, 'queued');

  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'after the switch', requestId: 'config-race' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(queued.json().state, 'queued');
  const pendingId = queued.json().pendingId;

  const steered = await f.call('POST', `/api/agents/${A1}/pending/${pendingId}/send`, {});
  assert.equal(steered.statusCode, 200, steered.body);
  assert.equal(steered.json().waitingForConfig, true);
  const waiting = f.server.snapshot().pending.find(item => item.id === pendingId)!;
  assert.equal(waiting.state, 'queued', 'the message must not be marked failed by the model switch');
  assert.equal(waiting.error, undefined);
  assert.deepEqual(f.server.snapshot().messages, [], 'a requeued send leaves no sending bubble behind');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'neither the model change nor the message may type while the Agent is working');

  f.herdr.native.panes.find(pane => pane.pane_id === A1)!.agent_status = 'idle';
  f.herdr.output.set(A1, `❯ /model sonnet\n  ⎿  Set model to Sonnet\n${EMPTY_CLAUDE_BOX}`);
  await f.call('GET', '/api/state');
  await waitUntil(() => f.herdr.callsFor('agent.prompt').some(call => call.params.text === 'after the switch'), 'the queued message to send after the model change');
  assert.deepEqual(f.herdr.callsFor('agent.prompt').map(call => call.params.text), ['/model sonnet', 'after the switch']);
});

test('push routes hand out only the public key and persist browser subscriptions', async t => {
  const f = await setup(t);
  const key = await f.call('GET', '/api/push/key');
  assert.equal(key.statusCode, 200, key.body);
  const body = key.json<{ available: boolean; publicKey: string; reason?: string; privateKey?: string }>();
  assert.equal(body.available, true, body.reason);
  assert.match(body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(body.reason, undefined);
  assert.equal(body.privateKey, undefined, 'the private key must never reach the browser');
  const savedKey = JSON.parse(await readFile(join(f.dataDir, 'push-vapid.json'), 'utf8'));
  assert.equal(body.publicKey, savedKey.publicKey);
  assert.ok(savedKey.privateKey.length > 0, 'the private key must be persisted for sending');

  // Global auth still guards the new routes.
  assert.equal((await f.server.app.inject({ url: '/api/push/key' })).statusCode, 401);
  const record = { endpoint: 'https://push.example.com/browser-one', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } };
  assert.equal((await f.server.app.inject({ method: 'POST', url: '/api/push/subscribe', payload: record })).statusCode, 401);

  const subscribed = await f.call('POST', '/api/push/subscribe', record);
  assert.equal(subscribed.statusCode, 200, subscribed.body);
  assert.deepEqual(subscribed.json(), { ok: true });
  const subscriptionPath = join(f.dataDir, 'push-subscriptions.json');
  assert.equal((await stat(subscriptionPath)).mode & 0o777, 0o600);
  let stored = JSON.parse(await readFile(subscriptionPath, 'utf8'));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].endpoint, record.endpoint);
  assert.equal(stored[0].keys.p256dh, validP256dh);
  assert.ok(stored[0].updatedAt > 0, 'recency survives a restart');

  // Re-subscribing the same endpoint repairs its keys instead of duplicating it.
  const repaired = await f.call('POST', '/api/push/subscribe', { ...record, keys: { p256dh: validP256dh2, auth: validAuth2 } });
  assert.equal(repaired.statusCode, 200, repaired.body);
  stored = JSON.parse(await readFile(subscriptionPath, 'utf8'));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].keys.p256dh, validP256dh2);

  assert.equal((await f.call('POST', '/api/push/subscribe', { ...record, endpoint: 'http://insecure.example.com' })).statusCode, 400);
  assert.equal((await f.call('POST', '/api/push/subscribe', { endpoint: record.endpoint })).statusCode, 400);
  assert.equal((await f.call('POST', '/api/push/unsubscribe', { endpoint: 'http://insecure.example.com' })).statusCode, 400);
  const unsubscribed = await f.call('POST', '/api/push/unsubscribe', { endpoint: record.endpoint });
  assert.equal(unsubscribed.statusCode, 200, unsubscribed.body);
  assert.deepEqual(unsubscribed.json(), { ok: true });
  assert.deepEqual(JSON.parse(await readFile(subscriptionPath, 'utf8')), []);
});

test('the push test route reports how many devices were targeted', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bh-push-test-route-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const sent: string[] = [];
  const push = await PushService.create({ dataDir: dir, send: async (_subscription, payload) => { sent.push(payload); } });
  const f = await setup(t, false, undefined, { push });
  const record = { endpoint: 'https://push.example.com/browser-one', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } };
  assert.equal((await f.call('POST', '/api/push/subscribe', record)).statusCode, 200);
  const result = await f.call('POST', '/api/push/test', {});
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.json(), { ok: true, devices: 1, failed: 0, error: '', removed: 0 });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /推送测试/);
});

test('push routes explain a disabled service in Chinese', async t => {
  const disabledDir = await mkdtemp(join(tmpdir(), 'bh-push-disabled-'));
  t.after(async () => { await rm(disabledDir, { recursive: true, force: true }); });
  await writeFile(join(disabledDir, 'push-vapid.json'), '{ broken key file', { mode: 0o600 });
  const push = await PushService.create({ dataDir: disabledDir, log: () => {} });
  const f = await setup(t, false, undefined, { push });

  const key = await f.call('GET', '/api/push/key');
  assert.equal(key.statusCode, 200, key.body);
  const body = key.json<{ available: boolean; publicKey: string; reason?: string }>();
  assert.equal(body.available, false);
  assert.equal(body.publicKey, '');
  assert.match(body.reason ?? '', /推送密钥文件格式无效/);

  const record = { endpoint: 'https://push.example.com/browser-one', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } };
  const subscribed = await f.call('POST', '/api/push/subscribe', record);
  assert.equal(subscribed.statusCode, 503, subscribed.body);
  assert.match(subscribed.json().error, /推送暂不可用/);
  const unsubscribed = await f.call('POST', '/api/push/unsubscribe', { endpoint: record.endpoint });
  assert.equal(unsubscribed.statusCode, 503, unsubscribed.body);
  assert.match(unsubscribed.json().error, /推送暂不可用/);
});

/** Add an open workspace to the fixture the way Herdr's own snapshot would show it. */
function addWorkspace(f: Awaited<ReturnType<typeof setup>>, id: string, label: string, path: string, worktree?: NativeSnapshot['workspaces'][number]['worktree']) {
  const tabId = `${id}-tab`;
  f.herdr.native.workspaces.push({ workspace_id: id, label, active_tab_id: tabId, ...(worktree ? { worktree } : {}) });
  f.herdr.native.tabs.push({ tab_id: tabId, workspace_id: id, label: '1', number: f.herdr.native.tabs.length + 1 });
  f.herdr.native.panes.push({ pane_id: `${id}-pane`, workspace_id: id, tab_id: tabId, cwd: path, agent_status: 'idle' });
  return tabId;
}

test('archiving a main project closes its workspace, records what was open and survives a restart', async t => {
  const f = await setup(t);
  const path = join(f.root, 'one');
  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, { force: true });
  assert.equal(archived.statusCode, 200, archived.body);
  const record = archived.json().archived;
  assert.equal(record.name, 'one');
  assert.equal(record.path, path);
  assert.match(record.archivedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(record.sessions, 1, '记录组内所有 Panel 数量');
  assert.deepEqual(record.worktrees, []);
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: false }, '归档关闭工作区');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false, '归档后工作区已关闭');
  assert.deepEqual(f.server.snapshot().ui.archivedProjects.map(item => item.path), [path]);

  const saved = JSON.parse(await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8'));
  assert.deepEqual(saved.archivedProjects.map((item: { path: string }) => item.path), [path], '归档记录写入 ui-preferences.json');

  await f.restart();
  assert.deepEqual(f.server.snapshot().ui.archivedProjects.map(item => item.path), [path], '重启后归档记录仍在');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false, '重启后工作区不会复活');
  assert.equal(await readFile(join(path, 'hello.txt'), 'utf8'), 'hello one', '归档不触碰磁盘');
});

test('archiving a running Agent requires confirmation, and the last project can be archived', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refresh();
  const refused = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, {});
  assert.equal(refused.statusCode, 409, refused.body);
  assert.match(refused.json().error, /Agent/);
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), true, '未确认时项目保持运行');
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, [], '未确认时不写归档记录');

  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, { force: true });
  assert.equal(archived.statusCode, 200, archived.body);
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: false }, '确认后终止 Agent');
  assert.equal(f.server.snapshot().agents.find(agent => agent.id === A1), undefined, 'Agent 已停止');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false);

  // Unlike delete, archiving the final project is allowed: it keeps a recoverable record.
  const last = await f.call('POST', `/api/projects/${f.pid('two')}/archive`, { force: true });
  assert.equal(last.statusCode, 200, last.body);
  assert.equal(f.server.snapshot().projects.length, 0, '两个工作区都关闭');
  assert.equal(f.server.snapshot().ui.archivedProjects.length, 2);
  assert.equal(await readFile(join(f.root, 'one', 'hello.txt'), 'utf8'), 'hello one', '归档不触碰磁盘');
});

test('archiving a main project records its linked Worktrees and closes the whole group', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'one'), checkout = join(f.root, 'wt-feature');
  f.herdr.native.workspaces[0].worktree = { repo_key: 'repo-one', repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  addWorkspace(f, 'linked-wt', 'feature', checkout, { repo_key: 'repo-one', repo_name: 'one', repo_root: repo, checkout_path: checkout, is_linked_worktree: true });
  await f.server.source.refresh();
  assert.equal(f.server.snapshot().projects.length, 3);

  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, { force: true });
  assert.equal(archived.statusCode, 200, archived.body);
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: true }, '归档一次关闭整组');
  assert.deepEqual(archived.json().archived.worktrees, [{ path: checkout, name: 'wt-feature', sessions: ['feature'] }]);
  assert.equal(archived.json().archived.sessions, 2, 'the legacy field still counts tabs');
  assert.equal(archived.json().archived.sessionCount, 2, 'two workspaces are two sessions');
  assert.deepEqual(archived.json().archived.checkouts, [
    { path: repo, sessions: ['one'] },
    { path: checkout, sessions: ['feature'] },
  ]);
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('wt-feature')), false, 'Worktree 工作区也关闭');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false);
});

test('restoring a closed archive recreates the recorded workspaces without restarting Agents', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'one'), checkout = join(f.root, 'wt-feature');
  await mkdir(checkout);
  f.herdr.native.workspaces[0].worktree = { repo_key: 'repo-one', repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  addWorkspace(f, 'linked-wt', 'feature', checkout, { repo_key: 'repo-one', repo_name: 'one', repo_root: repo, checkout_path: checkout, is_linked_worktree: true });
  await f.server.source.refresh();
  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, { force: true });
  assert.equal(archived.statusCode, 200, archived.body);
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false, '归档后项目已关闭');

  const restored = await f.call('POST', `/api/archive/${archived.json().archived.id}/restore`, {});
  assert.equal(restored.statusCode, 200, restored.body);
  const body = restored.json();
  assert.equal(body.project.id, f.pid('one'));
  assert.equal(body.project.path, repo);
  assert.deepEqual(body.failedWorktrees, []);
  assert.equal(f.herdr.callsFor('workspace.create').length, 1, '主工作区被重建');
  assert.equal(f.herdr.callsFor('worktree.open').length, 1, 'Worktree 被重新打开');
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('wt-feature')), true);
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, []);
  assert.equal(f.server.snapshot().ui.activeSessionId, body.session.id);
  assert.equal(f.server.snapshot().ui.activePanelId, body.panel.id);
  assert.equal(f.server.snapshot().agents.length, 0, '恢复只重建工作区，不重新启动 Agent');
  assert.equal(await readFile(join(repo, 'hello.txt'), 'utf8'), 'hello one');
});

test('restoring a stale record checks the directory and trust before recreating', async t => {
  const f = await setup(t);
  const missingPath = join(f.root, 'three');
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'missing-three', name: 'three', path: missingPath, archivedAt: new Date().toISOString(), sessions: 0, worktrees: [] }],
  });
  await rm(missingPath, { recursive: true, force: true });
  const missing = await f.call('POST', '/api/archive/missing-three/restore', {});
  assert.equal(missing.statusCode, 409, missing.body);
  assert.match(missing.json().error, /项目目录不存在或无法访问/);
  assert.equal(f.server.snapshot().ui.archivedProjects.length, 1, '目录缺失时记录保留');
  assert.equal(f.herdr.callsFor('workspace.create').length, 0, '目录不可用时不能创建 workspace');

  const outside = await realpath(await mkdtemp(join(tmpdir(), 'bh-archive-outside-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await f.server.source.updateUi({
    archivedProjects: [...f.server.snapshot().ui.archivedProjects, { id: 'outside', name: 'outside', path: outside, archivedAt: new Date().toISOString(), sessions: 0, worktrees: [] }],
  });
  const refused = await f.call('POST', '/api/archive/outside/restore', {});
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json().code, 'trust_required');
  assert.ok(f.server.snapshot().ui.archivedProjects.some(item => item.id === 'outside'), '未信任时记录保留');
  assert.equal(f.herdr.callsFor('workspace.create').length, 0);
});

test('restoring a record whose project is already open reuses it without creating a workspace', async t => {
  const f = await setup(t);
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'already-open', name: 'one', path: join(f.root, 'one'), archivedAt: new Date().toISOString(), sessions: 1, worktrees: [] }],
  });
  const restored = await f.call('POST', '/api/archive/already-open/restore', {});
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().project.id, f.pid('one'));
  assert.equal(restored.json().panel.id, T1);
  assert.deepEqual(f.herdr.callsFor('workspace.create'), [], '已有活跃项目时不再创建 workspace');
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, []);
  assert.equal(f.server.snapshot().ui.activePanelId, T1);
});

test('removing an archive record only touches preferences and never Herdr', async t => {
  const f = await setup(t);
  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, {});
  assert.equal(archived.statusCode, 200, archived.body);
  const before = f.herdr.calls.length;
  const removed = await f.call('DELETE', `/api/archive/${archived.json().archived.id}`, {});
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(removed.json(), { ok: true });
  assert.deepEqual(f.herdr.calls.slice(before), [], '移除记录不调用任何 Herdr 方法');
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, []);
  assert.equal(f.server.snapshot().projects.some(project => project.id === f.pid('one')), false, '移除记录不会把已关闭的工作区重新拉起来');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8')).archivedProjects, []);
  assert.equal((await f.call('DELETE', `/api/archive/${archived.json().archived.id}`, {})).statusCode, 404);
});

test('a legacy record for a still-running project survives snapshots and refreshes', async t => {
  const f = await setup(t);
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'legacy-live', name: 'one', path: join(f.root, 'one'), archivedAt: new Date().toISOString(), sessions: 1, worktrees: [] }],
  });
  await f.server.source.refresh();
  assert.deepEqual(f.server.snapshot().ui.archivedProjects.map(item => item.path), [join(f.root, 'one')], '活跃的 workspace 不能自动抹掉归档记录');
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'ui-preferences.json'), 'utf8')).archivedProjects.map((item: { path: string }) => item.path), [join(f.root, 'one')]);
});

test('archiving the same path twice keeps one record and puts the newest first', async t => {
  const f = await setup(t);
  const first = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, {});
  assert.equal(first.statusCode, 200, first.body);
  const second = await f.call('POST', `/api/projects/${f.pid('two')}/archive`, {});
  assert.equal(second.statusCode, 200, second.body);
  // Bring the first project back so the same path can be archived a second time.
  const restored = await f.call('POST', `/api/archive/${first.json().archived.id}/restore`, {});
  assert.equal(restored.statusCode, 200, restored.body);
  const again = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, {});
  assert.equal(again.statusCode, 200, again.body);
  const records = f.server.snapshot().ui.archivedProjects;
  assert.deepEqual(records.map(item => item.path), [join(f.root, 'one'), join(f.root, 'two')], '新记录排最前，同一路径只保留一条');
  assert.equal(records[0].id, again.json().archived.id);
  assert.notEqual(records[0].id, first.json().archived.id);
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** A broken gate must fail the test, never leave the test process waiting forever. */
async function withTimeout<T>(promise: Promise<T>, message: string, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

test('a restore mid-flight keeps archives written by another client', async t => {
  const f = await setup(t);
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'stale-three', name: 'three', path: join(f.root, 'three'), archivedAt: new Date().toISOString(), sessions: 0, worktrees: [] }],
  });
  const entered = deferred(), release = deferred();
  f.herdr.onCreate = async () => { entered.resolve(); await release.promise; };
  t.after(() => release.resolve());
  const restoring = f.call('POST', '/api/archive/stale-three/restore', {});
  await withTimeout(entered.promise, 'workspace.create was not called');
  // Another client archives its own project while the restore waits inside workspace.create.
  const second = await f.call('POST', `/api/projects/${f.pid('two')}/archive`, {});
  assert.equal(second.statusCode, 200, second.body);
  release.resolve();
  const restored = await restoring;
  assert.equal(restored.statusCode, 200, restored.body);
  assert.deepEqual(f.server.snapshot().ui.archivedProjects.map(item => item.path), [join(f.root, 'two')], '恢复不能覆盖并发写入的归档记录');
  assert.equal(f.server.snapshot().ui.archivedProjects[0].id, second.json().archived.id);
});

test('a restore mid-flight never revives an archive record removed meanwhile', async t => {
  const f = await setup(t);
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'stale-three', name: 'three', path: join(f.root, 'three'), archivedAt: new Date().toISOString(), sessions: 0, worktrees: [] }],
  });
  const second = await f.call('POST', `/api/projects/${f.pid('two')}/archive`, {});
  assert.equal(second.statusCode, 200, second.body);
  const entered = deferred(), release = deferred();
  f.herdr.onCreate = async () => { entered.resolve(); await release.promise; };
  t.after(() => release.resolve());
  const restoring = f.call('POST', '/api/archive/stale-three/restore', {});
  await withTimeout(entered.promise, 'workspace.create was not called');
  const removed = await f.call('DELETE', `/api/archive/${second.json().archived.id}`, {});
  assert.equal(removed.statusCode, 200, removed.body);
  release.resolve();
  const restored = await restoring;
  assert.equal(restored.statusCode, 200, restored.body);
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, [], '恢复完成后被移除的记录不能复活');
});

test('two concurrent restores of one stale archive create exactly one workspace', async t => {
  const f = await setup(t);
  await f.server.source.updateUi({
    archivedProjects: [{ id: 'stale-three', name: 'three', path: join(f.root, 'three'), archivedAt: new Date().toISOString(), sessions: 0, worktrees: [] }],
  });
  const entered = deferred(), release = deferred();
  f.herdr.onCreate = async () => { entered.resolve(); await release.promise; };
  t.after(() => release.resolve());
  const first = f.call('POST', '/api/archive/stale-three/restore', {});
  await withTimeout(entered.promise, 'workspace.create was not called');
  const second = await f.call('POST', '/api/archive/stale-three/restore', {});
  assert.equal(second.statusCode, 409, second.body);
  assert.match(second.json().error, /正在恢复/);
  release.resolve();
  const restored = await first;
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(f.herdr.callsFor('workspace.create').length, 1, '并发恢复只创建一次 workspace');
  assert.equal(f.server.snapshot().projects.filter(project => project.path === join(f.root, 'three')).length, 1);
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, []);
});

test('the top-level transport window keeps a usable first screen', { timeout: 5000 }, async t => {
  const messages: Message[] = Array.from({ length: 40 }, (_, index) => ({
    id: `wide-${index}`, panelId: T1, agentId: A1, role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text: `宽消息 ${index} ${'大'.repeat(700)}` }],
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
  const offsets = Object.fromEntries(messages.map((message, index) => [message.id, index * 1000]));
  const reader: NonNullable<AppOptions['readTranscript']> = async () => ({ messages, cursor: 0, hasMore: false, source: 'native', messageOffsets: offsets });
  const f = await setup(t, false, reader);

  const wire = (await f.call('GET', '/api/state')).json<Snapshot>();
  const shipped = wire.messages.filter(message => message.agentId === A1);
  const bytes = Buffer.byteLength(JSON.stringify(shipped));
  assert.ok(bytes > 12 * 1024, 'the top-level window is not the narrow 12 KB fallback');
  assert.ok(bytes <= 48 * 1024 + 4096, 'the top-level window stays within its byte budget');
  assert.ok(shipped.length > 5, 'a long conversation still shows a usable first screen');
  const history = wire.agents.find(agent => agent.id === A1)!.history!;
  assert.equal(history.cursor, offsets[shipped[0].id], 'the cursor is the oldest kept message');
});

test('subagent messages are bounded without a history field', { timeout: 5000 }, async t => {
  const childId = `${A1}:subagent:child-1`;
  const childMessages: Message[] = Array.from({ length: 60 }, (_, index) => ({
    id: `child-${index}`, panelId: T1, agentId: childId, role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text: `子代理 ${index} ${'内'.repeat(300)}` }],
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 1, index)).toISOString(),
  }));
  const offsets = Object.fromEntries(childMessages.map((message, index) => [message.id, index * 1000]));
  const reader: NonNullable<AppOptions['readTranscript']> = async () => ({
    messages: [], source: 'native', cursor: 0, hasMore: false,
    children: [{
      agent: { id: childId, panelId: T1, parentAgentId: A1, kind: 'claude', name: '子代理', status: 'running', model: '', reasoning: '', source: 'herdr', inputReady: false },
      messages: childMessages, runs: [], window: { identity: `${childId}:stamp`, offsets },
    }],
  });
  const f = await setup(t, false, reader);
  assert.equal(f.server.snapshot().messages.filter(message => message.agentId === childId).length, 60, 'the internal view keeps every subagent message');

  const wire = (await f.call('GET', '/api/state')).json<Snapshot>();
  const shipped = wire.messages.filter(message => message.agentId === childId);
  assert.ok(shipped.length > 0 && shipped.length < 60, 'the subagent window cuts the transcript');
  assert.ok(Buffer.byteLength(JSON.stringify(shipped)) <= 32 * 1024 + 4096, 'the subagent window respects its byte budget');
  assert.equal(wire.agents.find(agent => agent.id === childId)?.history, undefined, 'subagents never get a paging cursor');
});

test('a new session creates one workspace and a new conversation only creates a tab', async t => {
  const f = await setup(t);
  const mismatch = await f.call('POST', '/api/sessions', { projectId: f.pid('one'), path: join(f.root, 'two') });
  assert.equal(mismatch.statusCode, 409, 'a projectId and path naming different checkouts must not create a session');
  const created = await f.call('POST', '/api/sessions', { projectId: f.pid('one') });
  assert.equal(created.statusCode, 200, created.body);
  const body = created.json() as { project: { id: string }; session: Session; panel: Panel };
  assert.equal(body.project.id, f.pid('one'));
  assert.equal(body.session.projectId, f.pid('one'));
  assert.equal(body.panel.sessionId, body.session.id);
  assert.deepEqual(f.herdr.callsFor('workspace.create').map(call => call.params), [{ cwd: join(f.root, 'one'), label: 'one', focus: false }]);
  assert.equal(f.herdr.callsFor('tab.create').length, 0, 'a session already starts with one conversation');
  assert.deepEqual(f.server.snapshot().sessions.filter(item => item.projectId === f.pid('one')).map(item => item.id).sort(), [W1, body.session.id].sort(), 'one project now holds two sessions');
  assert.equal(f.server.snapshot().ui.activeSessionId, body.session.id);
  assert.equal(f.server.snapshot().ui.lastPanels[body.session.id], body.panel.id);
  const focused = await f.call('POST', `/api/sessions/${body.session.id}/focus`, {});
  assert.equal(focused.statusCode, 200, focused.body);
  assert.deepEqual(f.herdr.callsFor('workspace.focus').at(-1)?.params, { workspace_id: body.session.id });

  const conversation = await f.call('POST', `/api/sessions/${body.session.id}/panels`, {});
  assert.equal(conversation.statusCode, 200, conversation.body);
  const panel = conversation.json() as Panel;
  assert.equal(panel.sessionId, body.session.id);
  assert.equal(panel.projectId, f.pid('one'));
  assert.equal(f.herdr.callsFor('tab.create')[0].params.workspace_id, body.session.id);
  assert.equal(f.herdr.callsFor('pane.split').length, 0);

  const started = await f.call('POST', `/api/panels/${panel.id}/agents`, { kind: 'claude' });
  assert.equal(started.statusCode, 200, started.body);
  assert.equal(f.herdr.callsFor('pane.split').length, 0, 'a new conversation starts in the tab root, never splits');
  const rootPane = f.herdr.native.panes.find(item => item.tab_id === panel.id);
  assert.equal(f.herdr.callsFor('agent.start')[0].params.pane_id, rootPane?.pane_id);
  assert.equal(f.server.snapshot().agents.find(item => item.panelId === panel.id)?.sessionId ?? '', `fixture-session-${rootPane?.pane_id}`);
  assert.equal(f.server.snapshot().sessions.find(item => item.id === body.session.id)?.updatedAt !== undefined, true);
});

test('a conversation whose root pane is occupied refuses to start even with an empty sibling', async t => {
  const f = await setup(t);
  f.herdr.native.panes.push({ pane_id: 'herdr-pane-sibling', workspace_id: W1, tab_id: T1, cwd: join(f.root, 'one'), agent_status: 'idle' });
  await f.server.source.refresh();
  const response = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'codex' });
  assert.equal(response.statusCode, 409, response.body);
  assert.match(response.json<{ error: string }>().error, /已被占用，请新建对话/);
  assert.equal(f.herdr.callsFor('pane.split').length, 0, 'a new conversation never splits into a sibling');
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
});

test('closing the last conversation is refused while closing the session works', async t => {
  const f = await setup(t);
  const refused = await f.call('DELETE', `/api/panels/${T1}`, {});
  assert.equal(refused.statusCode, 409, refused.body);
  assert.match(refused.json<{ error: string }>().error, /最后一个对话/);
  assert.equal(f.herdr.callsFor('tab.close').length, 0, 'the native last-tab call must never run');
  assert.equal(f.server.snapshot().sessions.some(item => item.id === W1), true);

  const closed = await f.call('DELETE', `/api/sessions/${W1}`, {});
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(f.herdr.callsFor('workspace.close')[0].params, { workspace_id: W1, close_group: false });
  assert.deepEqual(f.server.snapshot().sessions.map(item => item.id), [W2]);
  assert.equal(f.server.snapshot().panels.some(item => item.id === T1), false);
  assert.equal(f.server.snapshot().agents.some(item => item.id === A1), false);
  assert.equal((await f.call('DELETE', `/api/sessions/${W1}`, {})).statusCode, 404);
});

test('session changes reach other clients as sessions upserts and removes', { timeout: 8000 }, async t => {
  const f = await setup(t);
  const { frames } = await openEvents(f);
  await waitUntil(() => frames.length > 0, 'the initial reset');
  frames.length = 0;

  const created = await f.call('POST', '/api/sessions', { projectId: f.pid('one') });
  assert.equal(created.statusCode, 200, created.body);
  const sessionId = (created.json() as { session: Session }).session.id;
  await waitUntil(() => frames.some(frame => frame.type === 'upsert' && frame.entity === 'sessions' && (frame.record as Session).id === sessionId), 'the new session upsert');
  const closed = await f.call('DELETE', `/api/sessions/${sessionId}`, {});
  assert.equal(closed.statusCode, 200, closed.body);
  await waitUntil(() => frames.some(frame => frame.type === 'remove' && frame.entity === 'sessions' && frame.id === sessionId), 'the session remove');
  const state = (await f.call('GET', '/api/state')).json<Snapshot>();
  assert.deepEqual(state.sessions.map(item => item.id).sort(), [W1, W2].sort(), 'a reset-style snapshot keeps the same sessions');
  assert.equal(frames.some(frame => frame.type === 'reset'), false, 'incremental changes never need a reset');
});

test('queued text never reaches a replaced native conversation, and external closes drop the queue', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'queued for the old conversation', requestId: 'identity-check' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(f.server.snapshot().pending.length, 1);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'a busy Agent keeps the message queued');

  // The pane id survives, but the CLI starts a different native conversation behind it.
  f.herdr.native.panes[0].agent_status = 'idle';
  f.herdr.native.panes[0].agent_session = { agent: 'claude', kind: 'id', source: 'fixture', value: 'a-brand-new-native-session' };
  await f.server.source.refresh();
  await waitUntil(() => f.server.snapshot().pending.every(item => item.state !== 'queued'), 'the stale queue to settle');
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0, 'the old text must not reach the new native conversation');
  assert.equal(f.server.snapshot().pending[0].state, 'error');

  // An Agent that disappears externally takes its queue with it.
  const pendingId = f.server.snapshot().pending[0].id;
  f.herdr.native.panes = [];
  await f.server.source.refresh();
  assert.deepEqual(f.server.snapshot().pending, []);
  assert.equal(f.server.snapshot().pending.some(item => item.id === pendingId), false);
});

test('removing a Worktree closes sibling sessions before the anchor', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'one');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'add', 'hello.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init']);
  f.herdr.native.workspaces[0].worktree = { repo_key: join(repo, '.git'), repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  f.herdr.worktreeBranches.set(W1, 'main');
  await f.server.source.refresh();

  const created = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/sibling' });
  assert.equal(created.statusCode, 200, created.body);
  const linked = created.json() as { project: { id: string }; session: Session };
  const sibling = await f.call('POST', '/api/sessions', { projectId: linked.project.id });
  assert.equal(sibling.statusCode, 200, sibling.body);
  const siblingSession = (sibling.json() as { session: Session }).session;
  assert.equal(siblingSession.projectId, linked.project.id, 'a second session shares the worktree checkout project');

  // Closing the source session alone must surface the native group requirement.
  const sourceClose = await f.call('DELETE', `/api/sessions/${W1}`, {});
  assert.equal(sourceClose.statusCode, 409, sourceClose.body);
  assert.match(sourceClose.json<{ error: string }>().error, /一起关闭/);
  assert.deepEqual(f.herdr.callsFor('workspace.close').at(-1)?.params, { workspace_id: W1, close_group: false });
  const removed = await f.call('DELETE', `/api/projects/${linked.project.id}/worktree`, { force: true });
  assert.equal(removed.statusCode, 200, removed.body);
  const closes = f.herdr.callsFor('workspace.close').map(call => call.params.workspace_id);
  assert.ok(closes.includes(siblingSession.id), 'the sibling session is closed');
  assert.ok(!closes.includes(linked.session.id), 'the anchor stays alive for removal');
  assert.deepEqual(f.herdr.callsFor('worktree.remove').at(-1)?.params, { workspace_id: linked.session.id, force: true });
  const closeIndex = f.herdr.calls.findIndex(call => call.method === 'workspace.close' && call.params.workspace_id === siblingSession.id);
  const removeIndex = f.herdr.calls.findIndex(call => call.method === 'worktree.remove');
  assert.ok(closeIndex >= 0 && closeIndex < removeIndex, 'siblings close before worktree.remove');
});

test('session and tab creation accept both pane and root_pane response shapes', async t => {
  const f = await setup(t);
  const call = f.herdr.call.bind(f.herdr);
  t.mock.method(f.herdr, 'call', async <T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> => {
    const result = await call<T>(method, params, timeoutMs);
    const value = result as Record<string, unknown>;
    if ((method === 'workspace.create' || method === 'tab.create') && value.pane) {
      value.root_pane = value.pane; delete value.pane;
    }
    return result;
  });
  const created = await f.call('POST', '/api/sessions', { projectId: f.pid('one') });
  assert.equal(created.statusCode, 200, created.body);
  const session = (created.json() as { session: Session }).session;
  const conversation = await f.call('POST', `/api/sessions/${session.id}/panels`, {});
  assert.equal(conversation.statusCode, 200, conversation.body);
  const panel = conversation.json() as Panel;
  const started = await f.call('POST', `/api/panels/${panel.id}/agents`, { kind: 'codex' });
  assert.equal(started.statusCode, 200, started.body);
  assert.equal(f.herdr.callsFor('pane.split').length, 0);
  assert.equal(f.herdr.callsFor('agent.start')[0].params.pane_id, f.herdr.native.panes.find(item => item.tab_id === panel.id)?.pane_id);
});

test('PATCH /api/ui keeps lastPanels keyed by the panel session and accepts collapse lists', async t => {
  const f = await setup(t);
  const ui = () => f.server.snapshot().ui;
  assert.equal((await f.call('PATCH', '/api/ui', { lastPanels: { [W1]: T1 } })).statusCode, 200);
  assert.equal(ui().lastPanels[W1], T1);
  // A panel never becomes "last" for a session it does not belong to.
  await f.call('PATCH', '/api/ui', { lastPanels: { [W2]: T1 } });
  assert.equal(ui().lastPanels[W2], undefined);
  // An old project-keyed write is folded onto the panel's real session.
  await f.call('PATCH', '/api/ui', { lastPanels: { 'old-project-id': T2 } });
  assert.equal(ui().lastPanels[W2], T2);
  const collapsed = await f.call('PATCH', '/api/ui', { collapsed: [f.pid('one')], collapsedSessions: [W2], activeSessionId: W1 });
  assert.equal(collapsed.statusCode, 200, collapsed.body);
  assert.deepEqual(ui().collapsedSessions, [W2]);
  assert.deepEqual(ui().collapsed, [f.pid('one')]);
  assert.equal(ui().activeSessionId, W1);
  assert.equal((await f.call('PATCH', '/api/ui', { activeSessionId: 'missing' })).statusCode, 404);
});

async function lostAnchorFixture(t: TestContext) {
  const f = await setup(t);
  const repo = join(f.root, 'one');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'add', 'hello.txt']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init']);
  f.herdr.native.workspaces[0].worktree = { repo_key: join(repo, '.git'), repo_name: 'one', repo_root: repo, checkout_path: repo, is_linked_worktree: false };
  f.herdr.worktreeBranches.set(W1, 'main');
  await f.server.source.refresh();
  const created = await f.call('POST', `/api/projects/${f.pid('one')}/worktrees`, { branch: 'feature/lost' });
  assert.equal(created.statusCode, 200, created.body);
  const linked = created.json() as { project: { id: string }; session: Session };
  const sibling = await f.call('POST', '/api/sessions', { projectId: linked.project.id });
  assert.equal(sibling.statusCode, 200, sibling.body);
  const siblingSession = (sibling.json() as { session: Session }).session;
  const anchor = f.herdr.native.workspaces.find(workspace => workspace.workspace_id === linked.session.id)!;
  const checkout = anchor.worktree!.checkout_path!;
  return { f, linked, siblingSession, anchor, checkout };
}

test('a lost Worktree anchor is reopened from worktree list before removal', async t => {
  const { f, linked, siblingSession, anchor, checkout } = await lostAnchorFixture(t);
  // Herdr closed the anchor externally; the checkout and a sibling session remain.
  f.herdr.closedWorktrees.set(checkout, structuredClone(anchor.worktree!));
  f.herdr.closedWorktreeBranches.set(checkout, 'feature/lost');
  const tabs = new Set(f.herdr.native.tabs.filter(tab => tab.workspace_id === linked.session.id).map(tab => tab.tab_id));
  f.herdr.native.workspaces = f.herdr.native.workspaces.filter(workspace => workspace.workspace_id !== linked.session.id);
  f.herdr.native.tabs = f.herdr.native.tabs.filter(tab => !tabs.has(tab.tab_id));
  f.herdr.native.panes = f.herdr.native.panes.filter(pane => !tabs.has(pane.tab_id));
  await f.server.source.refresh();
  assert.equal(f.server.snapshot().sessions.some(item => item.id === linked.session.id), false);
  assert.equal(f.server.snapshot().sessions.some(item => item.id === siblingSession.id), true, 'the sibling session keeps the project visible');

  const removed = await f.call('DELETE', `/api/projects/${linked.project.id}/worktree`, { force: true });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(f.herdr.callsFor('worktree.list').at(-1)?.params, { cwd: checkout }, 'the checkout is located by path');
  const opened = f.herdr.callsFor('worktree.open').at(-1)?.params;
  assert.equal(opened?.path, checkout);
  assert.equal(opened?.branch, 'feature/lost');
  assert.equal(opened?.workspace_id, W1, 'the source workspace is reused instead of creating one implicitly');
  assert.equal(opened?.label, undefined, 'an existing session is never renamed');
  const reopenedId = f.herdr.callsFor('worktree.remove').at(-1)?.params.workspace_id;
  assert.match(String(reopenedId), /^herdr-workspace-worktree-/);
  assert.notEqual(reopenedId, linked.session.id, 'remove targets the rebuilt anchor');
  assert.ok(f.herdr.callsFor('workspace.close').map(call => call.params.workspace_id).includes(siblingSession.id), 'siblings close before removal');
  assert.equal(f.server.snapshot().projects.some(item => item.id === linked.project.id), false);
});

test('a failed anchor rebuild leaves sibling sessions open', async t => {
  const { f, linked, siblingSession, anchor } = await lostAnchorFixture(t);
  // The anchor is gone and worktree.list does not report this checkout anymore.
  const tabs = new Set(f.herdr.native.tabs.filter(tab => tab.workspace_id === linked.session.id).map(tab => tab.tab_id));
  f.herdr.native.workspaces = f.herdr.native.workspaces.filter(workspace => workspace.workspace_id !== linked.session.id);
  f.herdr.native.tabs = f.herdr.native.tabs.filter(tab => !tabs.has(tab.tab_id));
  f.herdr.native.panes = f.herdr.native.panes.filter(pane => !tabs.has(pane.tab_id));
  f.herdr.closedWorktrees.delete(anchor.worktree!.checkout_path!);
  await f.server.source.refresh();
  const closesBefore = f.herdr.callsFor('workspace.close').length;

  const removed = await f.call('DELETE', `/api/projects/${linked.project.id}/worktree`, { force: true });
  assert.equal(removed.statusCode, 409, removed.body);
  assert.match(removed.json<{ error: string }>().error, /Worktree/);
  assert.equal(f.herdr.callsFor('workspace.close').length, closesBefore, 'a failed rebuild must not close siblings');
  assert.equal(f.herdr.callsFor('worktree.remove').length, 0);
  assert.equal(f.server.snapshot().sessions.some(item => item.id === siblingSession.id), true);
});

test('a native identity that appears after admission is not a replaced Agent', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_session = undefined;
  f.herdr.native.panes[0].agent_status = 'working';
  await f.server.source.refresh();
  const queued = await f.call('POST', `/api/agents/${A1}/messages`, { content: 'identity appears later', requestId: 'unknown-then-known' });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 0);

  // Herdr publishes the CLI session while the message waits; that is the same Agent.
  f.herdr.native.panes[0].agent_status = 'idle';
  f.herdr.native.panes[0].agent_session = { agent: 'claude', kind: 'id', source: 'fixture', value: 'appeared-later' };
  await f.server.source.refresh();
  await waitUntil(() => f.herdr.callsFor('agent.prompt').length === 1, 'the queued message to be delivered');
  assert.equal(f.herdr.callsFor('agent.prompt')[0].params.text, 'identity appears later');
  await waitUntil(() => f.server.snapshot().pending.every(item => !['queued', 'sending'].includes(item.state)), 'the delivery to settle');
  assert.notEqual(f.server.snapshot().pending[0]?.state, 'error');
});

test('a failed browser discovery never tears down a pane that still exists', async t => {
  const browserPane = { id: 'herdr-pane-browser-live', panelId: T1, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 1 };
  let discoveryFails = false;
  const f = await setup(t, false, undefined, {
    browserPaneDiscovery: async panes => {
      if (discoveryFails) throw new Error('terminal-browser unavailable');
      return panes.some(pane => pane.pane_id === browserPane.id) ? [browserPane] : [];
    },
  });
  f.herdr.native.panes.push({ pane_id: browserPane.id, workspace_id: W1, tab_id: T1, cwd: '/tmp', agent_status: 'idle' } as any);
  await f.server.source.refresh();
  assert.equal(f.server.snapshot().browserPanes.some(pane => pane.id === browserPane.id), true);
  const close = t.mock.method(TerminalPaneSessions.prototype, 'close');

  discoveryFails = true;
  await f.server.source.refresh();
  assert.equal(f.server.snapshot().browserPanes.length, 0, 'the projection loses the pane while discovery is down');
  assert.equal(close.mock.calls.length, 0, 'the native pane still exists, so mirrors, tickets and terminals stay');

  f.herdr.native.panes = f.herdr.native.panes.filter(pane => pane.pane_id !== browserPane.id);
  await f.server.source.refresh();
  assert.ok(close.mock.calls.some(call => call.arguments[0] === browserPane.id), 'a real native pane removal still cleans up');
});

test('archiving records every session on its checkout while the legacy field stays the tab count', async t => {
  const f = await setup(t);
  const second = await f.call('POST', '/api/sessions', { projectId: f.pid('one'), label: 'second-session' });
  assert.equal(second.statusCode, 200, second.body);
  const secondSession = (second.json() as { session: Session }).session;
  const extraTab = await f.call('POST', `/api/sessions/${W1}/panels`, {});
  assert.equal(extraTab.statusCode, 200, extraTab.body);

  const archived = await f.call('POST', `/api/projects/${f.pid('one')}/archive`, {});
  assert.equal(archived.statusCode, 200, archived.body);
  const record = archived.json().archived as ArchivedProject;
  assert.equal(record.sessions, 3, 'legacy `sessions` stays the number of tabs');
  assert.equal(record.sessionCount, 2);
  assert.equal(record.checkouts?.length, 1);
  assert.equal(record.checkouts?.[0].path, join(f.root, 'one'));
  assert.deepEqual(record.checkouts?.[0].sessions.slice().sort(), ['one', 'second-session'].sort());
  assert.deepEqual(record.worktrees, []);
  assert.equal(f.server.snapshot().sessions.some(item => item.id === W1 || item.id === secondSession.id), false, '归档后两个会话都已关闭');
});

test('a stale archive recreates every recorded session on one checkout', async t => {
  const f = await setup(t);
  const path = join(f.root, 'three');
  await f.server.source.updateUi({
    archivedProjects: [{
      id: 'stale-multi', name: 'three', path, archivedAt: new Date().toISOString(),
      sessions: 2, sessionCount: 2, checkouts: [{ path, sessions: ['alpha', 'beta'] }], worktrees: [],
    }],
  });
  const restored = await f.call('POST', '/api/archive/stale-multi/restore', {});
  assert.equal(restored.statusCode, 200, restored.body);
  const body = restored.json() as { project: Project; sessions?: Session[]; failedCheckouts?: { path: string; error: string }[]; failedWorktrees: unknown[] };
  assert.deepEqual(f.herdr.callsFor('workspace.create').map(call => call.params), [
    { cwd: path, label: 'alpha', focus: false },
    { cwd: path, label: 'beta', focus: false },
  ]);
  assert.equal(body.sessions?.length, 2, 'both empty sessions are reported as created');
  assert.deepEqual(body.sessions?.map(item => item.title).sort(), ['alpha', 'beta']);
  assert.deepEqual(body.failedCheckouts, []);
  assert.deepEqual(body.failedWorktrees, []);
  assert.equal(body.project.path, path);
  assert.equal(f.server.snapshot().sessions.filter(item => item.projectId === body.project.id).length, 2);
  assert.deepEqual(f.server.snapshot().ui.archivedProjects, []);
});

test('a failed checkout is reported while other checkouts still restore', async t => {
  const f = await setup(t);
  const path = join(f.root, 'three'), missing = join(f.root, 'missing-checkout');
  await f.server.source.updateUi({
    archivedProjects: [{
      id: 'partial', name: 'three', path, archivedAt: new Date().toISOString(),
      sessions: 2, sessionCount: 2,
      checkouts: [{ path, sessions: ['main-alpha'] }, { path: missing, sessions: ['lost-beta'] }],
      worktrees: [{ path: missing, name: 'lost', sessions: ['lost-beta'] }],
    }],
  });
  const restored = await f.call('POST', '/api/archive/partial/restore', {});
  assert.equal(restored.statusCode, 200, restored.body);
  const body = restored.json() as { project: Project; sessions?: Session[]; failedCheckouts?: { path: string; error: string }[]; failedWorktrees: { path: string }[] };
  assert.deepEqual(f.herdr.callsFor('workspace.create').map(call => call.params), [{ cwd: path, label: 'main-alpha', focus: false }]);
  assert.equal(f.herdr.callsFor('worktree.open').length, 0, 'a missing checkout never reaches worktree.open');
  assert.equal(body.sessions?.length, 1);
  assert.equal(body.sessions?.[0].title, 'main-alpha');
  assert.equal(body.failedCheckouts?.length, 1);
  assert.equal(body.failedCheckouts?.[0].path, missing);
  assert.match(body.failedCheckouts?.[0].error ?? '', /不存在|无法访问/);
  assert.equal(body.failedWorktrees.length, 1, 'the legacy failure list stays populated');
  assert.equal(f.server.snapshot().sessions.some(item => item.title === 'lost-beta'), false);
});

test('a legacy archive without checkouts still creates one workspace and its Worktrees', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'three'), checkout = join(f.root, 'three-wt');
  await mkdir(checkout, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init', '--allow-empty']);
  f.herdr.closedWorktrees.set(repo, { repo_key: join(repo, '.git'), repo_name: 'three', repo_root: repo, checkout_path: repo, is_linked_worktree: false });
  await f.server.source.updateUi({
    archivedProjects: [{
      id: 'legacy-wt', name: 'three', path: repo, archivedAt: new Date().toISOString(),
      sessions: 1, worktrees: [{ path: checkout, name: 'wt' }],
    }],
  });
  const restored = await f.call('POST', '/api/archive/legacy-wt/restore', {});
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(f.herdr.callsFor('workspace.create').length, 1, 'a legacy record still creates exactly one workspace');
  const opened = f.herdr.callsFor('worktree.open');
  assert.equal(opened.length, 1);
  const anchor = f.herdr.native.workspaces.find(workspace => workspace.workspace_id.startsWith('herdr-workspace-created-') && workspace.worktree?.checkout_path === repo);
  assert.ok(anchor, 'the recreated main workspace owns the Worktree');
  assert.deepEqual(opened[0].params, { workspace_id: anchor!.workspace_id, path: checkout, focus: false });
  const body = restored.json() as { project: Project; sessions?: Session[]; failedWorktrees: unknown[] };
  assert.equal(body.sessions, undefined, 'legacy restore keeps the old response shape');
  assert.deepEqual(body.failedWorktrees, []);
});

test('a stale archive reopens a linked checkout and adds its extra sessions', async t => {
  const f = await setup(t);
  const repo = join(f.root, 'three'), checkout = join(f.root, 'three-wt');
  await mkdir(checkout, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'fixture@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init', '--allow-empty']);
  f.herdr.closedWorktrees.set(repo, { repo_key: join(repo, '.git'), repo_name: 'three', repo_root: repo, checkout_path: repo, is_linked_worktree: false });
  await f.server.source.updateUi({
    archivedProjects: [{
      id: 'stale-linked', name: 'three', path: repo, archivedAt: new Date().toISOString(),
      sessions: 3, sessionCount: 3,
      checkouts: [{ path: repo, sessions: ['main'] }, { path: checkout, sessions: ['linked-a', 'linked-b'] }],
      worktrees: [{ path: checkout, name: 'wt', sessions: ['linked-a', 'linked-b'] }],
    }],
  });
  const restored = await f.call('POST', '/api/archive/stale-linked/restore', {});
  assert.equal(restored.statusCode, 200, restored.body);
  const body = restored.json() as { project: Project; sessions?: Session[]; failedCheckouts?: unknown[] };
  const created = f.herdr.callsFor('workspace.create').map(call => call.params);
  assert.deepEqual(created, [
    { cwd: repo, label: 'main', focus: false },
    { cwd: checkout, label: 'linked-b', focus: false },
  ], 'the linked anchor accounts for the first recorded session, the rest are created');
  const opened = f.herdr.callsFor('worktree.open');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].params.path, checkout);
  assert.equal(opened[0].params.label, undefined, 'worktree.open never renames an existing session');
  assert.equal(body.sessions?.length, 3, 'main, linked anchor and the extra linked session');
  const titles = body.sessions?.map(item => item.title) ?? [];
  assert.ok(titles.includes('main') && titles.includes('linked-b'), 'the recorded titles are recreated');
  // The reopened anchor deliberately receives no label, so its title stays checkout-derived.
  assert.equal(titles.filter(title => title === 'main' || title === 'linked-b').length, 2);
  assert.deepEqual(body.failedCheckouts, []);
  const linkedSession = body.sessions?.find(item => item.title === 'linked-b');
  assert.ok(linkedSession);
  assert.equal(f.server.snapshot().projects.find(item => item.id === linkedSession!.projectId)?.path, checkout);
});

// --- member identity gate -------------------------------------------------
// A member surface names the native session it was opened for. Every write route
// must refuse a replacement pane before admission, transport or a file write.

const memberSession = 'fixture-original-session';
const replacementSession = 'fixture-replacement-session';

test('member writes refuse a stale native session before transport', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.call('GET', '/api/state');
  const run = f.server.snapshot().runs.find(item => item.agentId === A1);
  assert.ok(run, 'the working fixture produces a running record');
  // Herdr reused the pane: the native conversation behind A1 is no longer the one
  // the client opened. The next request must not reach that new conversation.
  f.herdr.native.panes[0].agent_session!.value = replacementSession;
  const before = {
    prompts: f.herdr.callsFor('agent.prompt').length,
    keys: f.herdr.callsFor('agent.send_keys').length,
    closes: f.herdr.callsFor('pane.close').length,
    projects: await readdir(join(f.root, 'one')),
  };
  const stale = (response: { statusCode: number; json: () => any }) => {
    assert.equal(response.statusCode, 409, JSON.stringify(response.json()));
    assert.equal(response.json().code, 'session_mismatch');
  };

  stale(await f.call('POST', `/api/agents/${A1}/messages`, { content: '不要发错人', requestId: 'gate-stale-message', expectedSession: memberSession }));
  stale(await f.call('POST', `/api/agents/${A1}/input`, { text: 'yes', expectedSession: memberSession }));
  stale(await f.call('PATCH', `/api/agents/${A1}`, { model: 'sonnet', expectedSession: memberSession }));
  stale(await f.call('DELETE', `/api/agents/${A1}/config`, { expectedSession: memberSession }));
  stale(await f.call('DELETE', `/api/agents/${A1}`, { expectedSession: memberSession }));
  for (const action of ['send', 'submit', 'clear', 'clear-resend', 'submit-resend', 'reconcile', 'discard']) {
    stale(await f.call('POST', `/api/agents/${A1}/pending/missing/${action}`, { expectedSession: memberSession }));
  }
  stale(await f.call('POST', `/api/runs/${encodeURIComponent(run.id)}/stop`, { expectedAgentId: A1, expectedSession: memberSession }));
  stale(await f.call('POST', `/api/agents/${A1}/attachments`, { name: 'note.txt', content_type: 'text/plain', data_base64: Buffer.from('note').toString('base64'), expectedSession: memberSession }));

  assert.equal(f.herdr.callsFor('agent.prompt').length, before.prompts, 'no prompt reached the replacement pane');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, before.keys, 'no key reached the replacement pane');
  assert.equal(f.herdr.callsFor('pane.close').length, before.closes, 'the replacement Agent was not closed');
  assert.deepEqual(await readdir(join(f.root, 'one')), before.projects, 'a refused attachment leaves no file or directory');
  assert.equal(f.server.snapshot().pending.some(item => item.text === '不要发错人'), false, 'a refused message was not admitted');
});

test('a write without an expected session keeps pane-only behavior', async t => {
  const f = await setup(t);
  const sent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '老客户端', requestId: 'gate-legacy-send' });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(sent.json().accepted, true);
  await waitUntil(() => f.herdr.callsFor('agent.prompt').length === 1, 'the legacy send to reach the pane');
  assert.equal(f.herdr.callsFor('agent.prompt').at(-1)?.params.text, '老客户端');
});

test('the same request id under a different session claim is refused, not replayed', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const first = await f.call('POST', `/api/agents/${A1}/messages`, { content: '幂等身份', requestId: 'gate-replay-001', expectedSession: memberSession });
  assert.equal(first.statusCode, 200, first.body);
  await waitUntil(() => f.herdr.callsFor('agent.prompt').length === 1, 'the first copy to land');

  // UUIDs are case-insensitive to `sameSession`, so both claims name the live session
  // while the raw request payload (and therefore the digest) differs.
  const second = await f.call('POST', `/api/agents/${A1}/messages`, { content: '幂等身份', requestId: 'gate-replay-001', expectedSession: memberSession.toUpperCase() });
  assert.equal(second.statusCode, 409, second.body);
  assert.match(second.json().error, /冲突/);
  const third = await f.call('POST', `/api/agents/${A1}/messages`, { content: '幂等身份', requestId: 'gate-replay-001', expectedSession: memberSession });
  assert.equal(third.statusCode, 200, third.body);
  assert.equal(f.herdr.callsFor('agent.prompt').length, 1, 'a replay never sends the text again');
  assert.equal(f.server.snapshot().pending.filter(item => item.text === '幂等身份').length, 1);
});

test('a member surface names run and member key; a stale run claim never reaches transport', async t => {
  const runsRoot = await realpath(await mkdtemp(join(tmpdir(), 'bh-weeco-runs-')));
  t.after(() => rm(runsRoot, { recursive: true, force: true }));
  const f = await setup(t, false, undefined, { weecoRunsRoot: runsRoot });
  // A second live Agent in the lead's tab is the team member.
  f.herdr.native.panes.push({
    pane_id: 'member-pane', workspace_id: W1, tab_id: T1, cwd: join(f.root, 'one'),
    agent: 'claude', agent_status: 'idle', interactive_ready: true, revision: 0,
    agent_session: { agent: 'claude', kind: 'id', source: 'fixture', value: 'fixture-member-session' },
  });
  await f.call('GET', '/api/state');
  assert.ok(f.server.snapshot().agents.some(item => item.id === 'member-pane'), 'the member pane is live');
  const runDir = join(runsRoot, 'r-member');
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, 'run.json'), JSON.stringify({
    id: 'r-member', lead_pane: A1, lead_session: memberSession, tab_id: T1,
    members: { coder: { name: 'coder', kind: 'claude', pane_id: 'member-pane', session: 'fixture-member-session', state: 'running' } },
  }));
  const claim = { runId: 'r-member', memberKey: 'coder', expectedSession: 'fixture-member-session' };
  const opened = await f.call('GET', `/api/weeco/member?runId=r-member&memberKey=coder&agentId=member-pane&expectedSession=fixture-member-session`);
  assert.equal(opened.statusCode, 200, opened.body);
  assert.equal(opened.json().agentId, 'member-pane');
  const openedStale = await f.call('GET', `/api/weeco/member?runId=r-member&memberKey=coder&agentId=member-pane&expectedSession=another-session`);
  assert.equal(openedStale.statusCode, 409, openedStale.body);
  assert.equal(openedStale.json().code, 'session_mismatch');
  const before = f.herdr.callsFor('agent.prompt').length;
  const staleClaims = [
    { ...claim, runId: 'missing-run' },
    { ...claim, memberKey: 'missing-member' },
    { ...claim, expectedSession: 'another-session' },
  ];
  for (const [index, stale] of staleClaims.entries()) {
    const response = await f.call('POST', '/api/agents/member-pane/messages', { content: `不要发错人${index}`, requestId: `member-claim-${index}`, ...stale });
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().code, 'session_mismatch');
  }
  // The claim must name the member's real pane, not any other live Agent.
  const wrongAgent = await f.call('POST', `/api/agents/${A1}/messages`, { content: '错 pane', requestId: 'member-claim-4', ...claim });
  assert.equal(wrongAgent.statusCode, 409, wrongAgent.body);
  assert.equal(f.herdr.callsFor('agent.prompt').length, before, 'no stale claim reached transport');
  assert.equal(f.server.snapshot().pending.some(item => item.text.startsWith('不要发错人')), false);

  // Herdr reuses the member pane: the recorded session is gone and the claim is refused.
  f.herdr.native.panes.find(item => item.pane_id === 'member-pane')!.agent_session!.value = replacementSession;
  const reused = await f.call('POST', '/api/agents/member-pane/messages', { content: '复用后', requestId: 'member-claim-5', ...claim });
  assert.equal(reused.statusCode, 409, reused.body);
  const reopenStale = await f.call('GET', `/api/weeco/member?runId=r-member&memberKey=coder&agentId=member-pane&expectedSession=fixture-member-session`);
  assert.equal(reopenStale.statusCode, 409, reopenStale.body);
  assert.equal(f.herdr.callsFor('agent.prompt').length, before);
});

test('stop requires the run agent and the native session to match', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'working';
  await f.call('GET', '/api/state');
  const run = f.server.snapshot().runs.find(item => item.agentId === A1);
  assert.ok(run);
  const url = `/api/runs/${encodeURIComponent(run.id)}/stop`;
  const wrongAgent = await f.call('POST', url, { expectedAgentId: 'another-agent', expectedSession: memberSession });
  assert.equal(wrongAgent.statusCode, 409, wrongAgent.body);
  assert.equal(wrongAgent.json().code, 'session_mismatch');
  const wrongSession = await f.call('POST', url, { expectedAgentId: A1, expectedSession: replacementSession });
  assert.equal(wrongSession.statusCode, 409, wrongSession.body);
  assert.equal(wrongSession.json().code, 'session_mismatch');
  assert.equal(f.herdr.callsFor('agent.send_keys').length, 0, 'a refused stop sends no ctrl+c');

  const stopped = await f.call('POST', url, { expectedAgentId: A1, expectedSession: memberSession });
  assert.equal(stopped.statusCode, 200, stopped.body);
  assert.deepEqual(stopped.json(), { ok: true });
  assert.deepEqual(f.herdr.callsFor('agent.send_keys').map(call => call.params), [{ target: A1, keys: ['ctrl+c'] }]);
});
