import Fastify from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HerdrClient, HerdrClientError } from './herdr-client.js';
import { expandHomePath, normalizeRelativePath, samePath } from './native-path.js';
import { HerdrService, projectIdForPath, type HerdrPane, type HerdrTransport } from './herdr-service.js';
import { Preferences } from './preferences.js';
import { SettingsStore, type AppSettings } from './settings.js';
import { BrowserPaneMirror } from './browser-pane-mirror.js';
import { TerminalPaneSessions, type TerminalClient, type TerminalSession } from './terminal-sessions.js';
import { createTerminalScroll, parseTerminalScrollRequest, TerminalScrollError } from './terminal-scroll.js';
import { parseTerminalClientFrame, type TerminalClientFrame, type TerminalServerFrame } from '../shared/terminal-pane.js';
import { resolveHerdrSocketPath } from './herdr-socket.js';
import { compress, preferredEncoding } from './compression.js';
import { discoverRuntime } from './runtime.js';
import { discoverCommands } from './commands.js';
import { commandForm, parseTypedCommand } from '../shared/commands.js';
import { configCommands, parseConfigScreen, resolveConfig, type AgentConfigPatch } from './agent-config.js';
import { validateProjectFile, listFiles, readProjectFile, searchFiles, getFilePreview, readProjectAsset, readProjectSiteFile, describeProjectDownload, openProjectDownload, createProjectArchive, resolveProjectPath } from './files.js';
import { createDirectory, listDirectories } from './directories.js';
import { listLocations } from './locations.js';
import { addTrustedRoot, canonicalDirectory, canonicalRoots, isTrusted, isWithinRoot, parseRootList, removeTrustedRoot } from './trust.js';
import { readTaskOutput, TaskOutputError } from './task-output.js';
import { defaultPushProxy, parsePushProxy, parsePushSubscription, probePushService, PushService } from './push.js';
import { checkedLabel, normalizeLine, parseQuestionMenu, parseScreen, reviewing, type Menu, type MenuRow, type ParsedScreen, type PromptShape } from './question-menu.js';
import { parseClaudeInput, pastePlaceholder, previewClaudeInput, sameClaudeInput, switchModelPrompt, type ClaudeInputState } from './claude-input.js';
import { readOutbox, writeOutbox, type OutboxReceipt } from './outbox.js';
import { VERSION } from './cli.js';
import { discoverTeam, resolveMemberClaim, sameSession, weecoRunsRoot } from './weeco-runs.js';
import { SESSION_MISMATCH, verifyExpectedSession } from './member-identity.js';
import type { AgentCapability, AgentKind, ArchivedProject, AnswerResponse, Message, PanelUi, PendingAgentConfig, PendingInput, PendingMessage, PreviewScope, Project, Session, SlashCommand, Snapshot, UiState, WorktreeListing, WorktreeSummary } from '../shared/types.js';
import { agentAdapter } from './agents/index.js';
import { dispatchAnswer } from './agents/answer-dispatch.js';
import type { AnswerChoice } from './agents/types.js';
import { DEFAULT_PANEL_UI } from '../shared/types.js';
import { isClaudePermissionMode, permissionModeArgs, type ClaudePermissionMode } from '../shared/permission-modes.js';
function fail(message: string, statusCode = 400, code?: string): never { throw Object.assign(new Error(message), { statusCode, expose: true, ...(code ? { code } : {}) }); }
const TRUST_REQUIRED = '此目录尚未信任，请确认后添加信任。';
function equal(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) fail('请求内容无效'); return value as Record<string, unknown>; }
/** DELETE bodies are optional; an absent body must stay equivalent to an empty claim. */
function optionalObject(value: unknown): Record<string, unknown> {
  return value === undefined || value === null ? {} : object(value);
}
function text(value: unknown, max = 10000) { if (typeof value !== 'string' || value.length > max) fail('文本内容无效或过长'); return value; }
function previewScope(value: unknown): PreviewScope {
  if (value === 'project' || value === 'roots' || value === 'any') return value;
  return fail('文件预览范围设置无效');
}
/** Attachment names survive non-ASCII files through RFC 5987 while keeping an ASCII fallback. */
function attachmentDisposition(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/["\\]/g, '_').trim() || 'download';
  const fallback = clean.replace(/[^\x20-\x7e]/g, '_').slice(0, 150) || 'download';
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
/** Herdr's native worktree errors are codes; the interface needs a sentence and a stable status. */
const worktreeErrors: Record<string, string> = {
  workspace_group_close_required: '这个项目还有 Worktree 工作区开着，需要一起关闭。',
  dirty_worktree_requires_force: 'Worktree 里还有未提交的改动，勾选强制删除后再试。',
  ambiguous_worktree_branch: '这个分支对应多个 Worktree，请在 Herdr 中确认是哪一个。',
  worktree_not_found: '找不到这个 Worktree，它可能已经被移除。',
  not_linked_worktree: '这个项目不是 Worktree 工作区。',
  worktree_operation_in_progress: '另一个 Worktree 操作正在进行，请稍后重试。',
  worktree_busy: '另一个 Worktree 操作正在进行，请稍后重试。',
  not_git_worktree: '这个项目不是 Git 仓库，没有可删除的 Worktree。',
  stale_worktree_operation: 'Worktree 状态已经变化，请刷新后重试。',
  workspace_trust_blocked: 'Herdr 需要先信任这个 Git 仓库，请在 Herdr 中确认后再试。',
  worktree_create_failed: 'Herdr 无法创建这个 Worktree，请检查分支和目录后重试。',
  worktree_open_failed: 'Herdr 无法打开这个 Worktree，请检查目录后重试。',
  worktree_remove_failed: 'Herdr 无法删除这个 Worktree，请确认没有进程占用它。',
  worktree_list_failed: 'Herdr 无法读取这个项目的 Worktree，请确认它是 Git 仓库。',
};
function worktreeFailure(error: unknown): never {
  if (error instanceof HerdrClientError) fail(worktreeErrors[error.code] ?? '无法完成 Worktree 操作，请检查分支和目录后重试。', 409);
  throw error;
}
function optionalText(value: unknown, max: number): string {
  if (value === undefined || value === null || value === '') return '';
  return text(value, max).trim();
}
/** Destination inputs follow the rest of the app: `~` means the server account's home. */
function expandHome(value: string): string {
  return expandHomePath(value);
}
function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function cleanText(value: unknown): string {
  return typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';
}
function worktreeSummary(value: unknown): WorktreeSummary | null {
  const item = plainObject(value);
  const path = cleanText(item.path);
  if (!path) return null;
  const openWorkspaceId = cleanText(item.open_workspace_id);
  return {
    path, branch: cleanText(item.branch), label: cleanText(item.label) || basename(path),
    isLinked: item.is_linked_worktree === true, isDetached: item.is_detached === true, isPrunable: item.is_prunable === true,
    ...(openWorkspaceId ? { openWorkspaceId } : {}),
  };
}
const execFileAsync = promisify(execFile);
async function gitBranches(path: string): Promise<{ branches: string[]; current: string }> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', path, 'branch', '--format=%(refname:short)', '--sort=-committerdate'], { timeout: 3000, maxBuffer: 256 * 1024 });
    const branches = stdout.split('\n').map(line => line.trim()).filter(name => name && !/[\x00-\x1f\x7f]/.test(name)).slice(0, 200);
    let current = '';
    try { current = (await execFileAsync('git', ['-C', path, 'branch', '--show-current'], { timeout: 2000 })).stdout.trim(); } catch { /* Detached HEAD. */ }
    return { branches, current };
  } catch { return { branches: [], current: '' }; }
}
async function validBranchName(path: string, branch: string): Promise<boolean> {
  try { await execFileAsync('git', ['-C', path, 'check-ref-format', '--branch', branch], { timeout: 2000 }); return true; } catch { return false; }
}

/**
 * Saved proxy wins over the environment; an empty string clears it so the
 * launch default (BETTER_HERDR_PUSH_PROXY / HTTPS_PROXY) applies again.
 * Credentials stay in the environment: they must not round-trip through an
 * API response, a settings file, or a log line.
 */
function pushProxySetting(value: unknown): string | null {
  if (typeof value !== 'string') fail('推送代理地址无效');
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = parsePushProxy(trimmed);
  if (!parsed) fail('推送代理必须是 http:// 地址，例如 http://127.0.0.1:6152；不支持 SOCKS 和其他协议');
  if (parsed.auth) fail('带用户名密码的代理请改用 BETTER_HERDR_PUSH_PROXY 环境变量');
  return trimmed;
}
/** Attachments live inside the project so Agents can read them without a permission prompt. */
const attachmentDirectory = '.herdr-attachments';
const maxAttachmentBytes = 20 * 1024 * 1024;
const attachmentExtensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const imageTypes = new Set(Object.keys(attachmentExtensions));
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
/** A signature check, not a decode: the browser often guesses the type from the file name. */
function imageSignature(data: Buffer): string | null {
  const has = (offset: number, signature: string) => data.subarray(offset, offset + signature.length).equals(Buffer.from(signature, 'latin1'));
  if (has(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (has(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (has(0, 'GIF87a') || has(0, 'GIF89a')) return 'image/gif';
  if (has(0, 'RIFF') && has(8, 'WEBP')) return 'image/webp';
  return null;
}
/** Uploaded names are only labels: drop every directory part and character the file system may dislike. */
function attachmentName(value: unknown): { base: string; extension: string } {
  const name = typeof value === 'string' ? value.replace(/\\/g, '/').split('/').pop() ?? '' : '';
  const extension = extname(name).toLowerCase();
  return {
    base: basename(name, extname(name)).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'file',
    extension: /^\.[a-z\d]{1,10}$/.test(extension) ? extension : '',
  };
}
export interface AppOptions { dataDir: string; /** Where weeco run records live; tests point this at a temp directory. */ weecoRunsRoot?: string; /** Roots that allow creating workspaces, folders and worktree destinations. Missing means "seed from settings or defaults". */ trustedRoots?: string[]; /** Roots used only by `previewScope === "roots"`. Missing means "seed from settings or defaults". */ previewRoots?: string[]; token?: string; staticDir?: string; allowedOrigins?: string[]; herdrSocket?: string; herdr?: HerdrTransport; capabilities?: AgentCapability[]; readTranscript?: ConstructorParameters<typeof HerdrService>[3]; /** Test seam for terminal-browser pane discovery. */ browserPaneDiscovery?: ConstructorParameters<typeof HerdrService>[4]; tls?: { cert: Buffer; key: Buffer }; /** Public root certificate offered at `/api/ca.crt`. */ caCertPath?: string; push?: PushService; /** `development` swaps the install artwork so dev and production home-screen icons differ. */ variant?: 'development' | 'production'; /** How long a new-path answer waits for the terminal to confirm delivery. Tests shorten it. */ answerVerifyMs?: number }

/**
 * Install-time artwork is the only thing a phone keeps from the page after it is
 * added to the home screen, so the development server rewrites these fixed URLs
 * to its own marked-up copies. Everything else, including production, is served
 * unchanged.
 */
const DEV_STATIC_ALIASES: Record<string, string> = {
  '/manifest.webmanifest': '/dev/manifest-dev.webmanifest',
  '/icon-192.png': '/dev/icon-192.png',
  '/icon-512.png': '/dev/icon-512.png',
  '/icon-maskable-512.png': '/dev/icon-maskable-512.png',
  '/apple-touch-icon.png': '/dev/apple-touch-icon.png',
  '/favicon.png': '/dev/favicon.png',
  '/favicon.ico': '/dev/favicon.ico',
};
export async function createApp(options: AppOptions) {
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
  const outboxPath = join(options.dataDir, 'outbox.json');
  const teamRunsRoot = options.weecoRunsRoot ?? weecoRunsRoot();
  const restoredOutbox = await readOutbox(outboxPath);
  const token = options.token || randomBytes(32).toString('hex');
  const csrf = createHash('sha256').update(`${token}:csrf`).digest('hex');
  const app = Fastify({ bodyLimit: 256 * 1024, logger: false, ...(options.tls ? { https: options.tls } : {}) });
  const preferences = new Preferences(join(options.dataDir, 'ui-preferences.json')); await preferences.load();
  const settings = new SettingsStore(join(options.dataDir, 'settings.json')); await settings.load();
  /**
   * Trust is a creation boundary, not a read boundary. Seed each field
   * independently: a saved list (including an empty one) wins, then the
   * injected options, then the deprecated environment variable, then the
   * launch default. The seeded lists are written back once so later starts
   * read the settings file instead of the environment.
   */
  const legacyRoots = parseRootList(process.env.BETTER_HERDR_ROOTS);
  const migrated: string[] = [];
  let trustedRoots: string[];
  if (settings.settings.trustedRoots !== undefined) trustedRoots = [...settings.settings.trustedRoots];
  else if (options.trustedRoots !== undefined) trustedRoots = await canonicalRoots(options.trustedRoots);
  else if (legacyRoots.length) { trustedRoots = await canonicalRoots(legacyRoots); migrated.push('trustedRoots'); }
  else trustedRoots = await canonicalRoots([homedir()]);
  let previewRoots: string[];
  if (settings.settings.previewRoots !== undefined) previewRoots = [...settings.settings.previewRoots];
  else if (options.previewRoots !== undefined) previewRoots = await canonicalRoots(options.previewRoots);
  else if (legacyRoots.length) { previewRoots = await canonicalRoots(legacyRoots); migrated.push('previewRoots'); }
  else previewRoots = await canonicalRoots([
    join(homedir(), 'Developer'),
    join(homedir(), 'projects'),
    join(homedir(), '.herdr', 'worktrees'),
    process.cwd(),
  ]);
  const seed: AppSettings = {};
  if (settings.settings.trustedRoots === undefined) seed.trustedRoots = trustedRoots;
  if (settings.settings.previewRoots === undefined) seed.previewRoots = previewRoots;
  if (Object.keys(seed).length) await settings.update(seed);
  if (migrated.length) {
    console.warn(`Better Herdr: BETTER_HERDR_ROOTS 已弃用，本次已迁移为设置中的 ${migrated.join('、')}；请改用设置页的访问目录。`);
  } else if (legacyRoots.length) {
    console.warn('Better Herdr: BETTER_HERDR_ROOTS 已弃用；设置文件中已有 trustedRoots/previewRoots，环境变量被忽略。');
  }
  // Tests inject a service; production creates one from the data directory. create()
  // never throws, so a broken key file degrades push instead of the whole workbench.
  const savedProxy = settings.settings.pushProxy;
  const push = options.push ?? await PushService.create({
    dataDir: options.dataDir,
    proxy: savedProxy ? parsePushProxy(savedProxy) : defaultPushProxy(),
  });
  /** What the proxy setting resolves to right now, for the settings page. */
  const effectivePushProxy = (): ReturnType<typeof defaultPushProxy> => parsePushProxy(settings.settings.pushProxy) ?? defaultPushProxy();
  const transport = options.herdr ?? new HerdrClient({ socketPath: options.herdrSocket });
  const discovered = options.capabilities ?? (await discoverRuntime()).capabilities;
  // Herdr owns the Agent process, but the local CLIs still declare their models and effort levels.
  // Keep those lists so the composer can send native /model and /effort commands; slash commands
  // are discovered per project on demand (they depend on the cwd and its command files).
  let capabilities = discovered.map(cap => ({ ...cap, commands: [], supportsSubagents: false }));
  const canRediscover = !options.capabilities;
  const source = new HerdrService(transport, preferences, capabilities, options.readTranscript, options.browserPaneDiscovery, undefined);
  // Command files change rarely; the menu asks once a minute at most. Sending reads the same cache
  // so a typed terminal-only command cannot slip past the guard while the browser is closed.
  const commandCache = new Map<string, { at: number; commands: SlashCommand[] }>();
  async function commandsFor(kind: AgentKind, cwd: string): Promise<SlashCommand[]> {
    const key = `${kind}\0${cwd}`;
    const cached = commandCache.get(key);
    if (cached && Date.now() - cached.at < 60_000) return cached.commands;
    const commands = await discoverCommands(kind, cwd);
    if (commandCache.size >= 100) commandCache.delete(commandCache.keys().next().value!);
    commandCache.set(key, { at: Date.now(), commands });
    return commands;
  }
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const peers = new Set<WebSocket>(), tickets = new Map<string, number>();
  const browserPaneTickets = new Map<string, { expires: number; paneId: string }>();
  /** One shared Herdr terminal controller per plain terminal pane. */
  const terminalTickets = new Map<string, { expires: number; paneId: string }>();
  const terminalSessions = new TerminalPaneSessions({
    socketPath: resolveHerdrSocketPath({ socketPath: options.herdrSocket }),
    binary: process.env.BETTER_HERDR_BIN,
    // A VT mode switch or a dead session makes the cached scroll mode stale;
    // invalidating here is what keeps the application fast path truthful.
    onModeTransition: paneId => terminalScroll.invalidate(paneId),
    onSessionClosed: paneId => terminalScroll.invalidate(paneId),
    // A joining viewer needs one screen, not history: Herdr owns scrollback and
    // its read API has no cursor. Only a truncated replay asks for this.
    readScreen: async paneId => {
      const response = await transport.call<{ read?: { text?: unknown } }>('pane.read', {
        pane_id: paneId,
        source: 'visible',
        format: 'ansi',
        strip_ansi: false,
      }, 1200);
      const text = response?.read?.text;
      if (typeof text !== 'string') throw new Error('Herdr 未返回终端画面。');
      return text;
    },
  });
  /** Keep native offsets; delegate application scrolling to the existing controller. */
  const terminalScroll = createTerminalScroll(transport, (paneId, request) => terminalSessions.scroll(paneId, request));
  /** One live mirror per connection; closing the socket stops its screencast. */
  const paneMirrors = new Set<BrowserPaneMirror>();
  const submissions = new Map<string, { hash: string; result: Promise<unknown>; expires: number; pendingId?: string; state?: PendingMessage['state'] }>();
  /**
   * One answer attempt under its request id. The receipt is written before any key is sent;
   * a settled attempt is replayed instead of being sent twice, and `pending` is shared so a
   * second request with the same id joins the one already in flight.
   */
  type SettledAnswer =
    | { ok: true; response: AnswerResponse }
    | { ok: false; status: number; code: string; message: string };
  interface AnswerSubmission { digest: string; expires: number; result: Promise<AnswerResponse | { ok: true }>; settled?: SettledAnswer }
  const answers = new Map<string, AnswerSubmission>();
  const answerKey = (agentId: string, requestId: string) => `${agentId}\u0000${requestId}`;
  const answerReceiptTtl = 10 * 60_000;
  const answerVerifyMs = options.answerVerifyMs ?? 4000;
  const startingAgents = new Set<string>();
  const stoppingRuns = new Map<string, { result: Promise<unknown>; expires: number }>();
  /** One restore per archive record at a time; two tabs must not create the same workspace twice. */
  const restoringArchives = new Set<string>();
  // Messages typed while an Agent is busy wait here; the next idle turn sends the head.
  const pending = new Map<string, PendingMessage[]>();
  /** Native CLI identity each admitted message was queued for; pane ids can be reused. */
  const admittedIdentities = new Map<string, string>();
  /** Native identity a queued model/effort change was admitted for; applied only to the same session. */
  const pendingConfigSessions = new Map<string, string>();
  /**
   * A prompt typed in the workbench is shown as a user message as soon as it is handed
   * to the Agent, not when its native transcript copy appears. Once that row lands it is
   * hidden in favour of this bubble, so the message never shows twice and never remounts.
   */
  const provisional = new Map<string, { message: Message; item: PendingMessage; claimed?: string; claimedAt?: number }>();
  const provisionalId = (pendingId: string) => `pending:${pendingId}`;
  // Model switches and prompts share one ordered channel per Agent: both type into the same TUI.
  const agentLocks = new Map<string, Promise<unknown>>();
  function withAgentLock<T>(agentId: string, task: () => Promise<T>): Promise<T> {
    const previous = agentLocks.get(agentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const tail = next.then(() => undefined, () => undefined);
    agentLocks.set(agentId, tail);
    void tail.finally(() => { if (agentLocks.get(agentId) === tail) agentLocks.delete(agentId); });
    return next;
  }
  const sentAt = new Map<string, number>();
  const allPending = () => [...pending.values()].flat();
  /** A receipt outlives a phone's offline gap, so a restored client retry cannot duplicate text. */
  const requestReceiptTtlMs = 24 * 60 * 60_000;
  let outboxTimer: ReturnType<typeof setTimeout> | undefined;
  let outboxDirty = false;
  let outboxClosed = false;
  let outboxWriting: Promise<void> = Promise.resolve();
  function outboxPending() {
    const cutoff = Date.now() - 7 * 24 * 60 * 60_000;
    return allPending()
      .filter(item => (item.state === 'queued' || item.state === 'sending' || item.state === 'unconfirmed' || item.state === 'typed_not_submitted') && Date.parse(item.createdAt) >= cutoff)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      // A hard cap keeps a pathological queue from turning every snapshot into a large object.
      .slice(-500);
  }
  function outboxReceipts(): OutboxReceipt[] {
    return [...submissions.entries()].flatMap(([requestId, entry]) => {
      if (!entry.pendingId || entry.expires <= Date.now()) return [];
      const current = allPending().find(item => item.id === entry.pendingId);
      return [{ requestId, hash: entry.hash, pendingId: entry.pendingId, expires: entry.expires, state: current?.state ?? entry.state ?? 'sent' }];
    });
  }
  function outboxIdentities(): Record<string, string> | undefined {
    const entries: Record<string, string> = {};
    for (const item of outboxPending()) {
      const session = admittedIdentities.get(item.id);
      if (session) entries[item.id] = session;
    }
    return Object.keys(entries).length ? entries : undefined;
  }
  function queueOutboxWrite() {
    if (outboxClosed) return;
    // Serialize writes: an overlapping rename of the same temp file could leave a corrupt
    // outbox, and an unreadable outbox degrades to an empty queue on the next boot.
    outboxWriting = outboxWriting
      .catch(() => undefined)
      .then(() => { const identities = outboxIdentities(); return writeOutbox(outboxPath, { pending: outboxPending(), receipts: outboxReceipts(), ...(identities ? { identities } : {}) }); })
      .catch(error => console.error('outbox-save-failed', error instanceof Error ? error.message : error));
  }
  function scheduleOutboxSave() {
    if (outboxClosed) return;
    outboxDirty = true;
    if (outboxTimer) return;
    outboxTimer = setTimeout(() => {
      outboxTimer = undefined;
      if (outboxClosed || !outboxDirty) return;
      outboxDirty = false;
      queueOutboxWrite();
    }, 200);
    outboxTimer.unref();
  }
  async function flushOutbox() {
    if (outboxTimer) { clearTimeout(outboxTimer); outboxTimer = undefined; }
    // A debounced write may already be running; let it land before deciding whether the last
    // state needs one more write. Loop a few times so an in-flight delivery that finishes
    // during the write still lands before the data directory is removed on shutdown.
    for (let pass = 0; pass < 5; pass++) {
      await outboxWriting.catch(() => undefined);
      if (!outboxDirty) break;
      outboxDirty = false;
      try { const identities = outboxIdentities(); await writeOutbox(outboxPath, { pending: outboxPending(), receipts: outboxReceipts(), ...(identities ? { identities } : {}) }); }
      catch (error) { console.error('outbox-save-failed', error instanceof Error ? error.message : error); }
    }
    if (outboxTimer) { clearTimeout(outboxTimer); outboxTimer = undefined; }
    outboxClosed = true;
  }
  // Accepted messages are the only durable work here: a queued one resumes delivery, an
  // unconfirmed one keeps its bubble and is reconciled, and a sending one is never replayed.
  // The same week/cap as the writer bounds a restored queue from a long-abandoned data dir.
  const restoredCutoff = Date.now() - 7 * 24 * 60 * 60_000;
  for (const stored of restoredOutbox.pending.filter(item => Date.parse(item.createdAt) >= restoredCutoff).slice(-500)) {
    if (stored.state === 'sent' || stored.state === 'error') continue;
    const item = stored.state === 'sending'
      ? { ...stored, state: 'unconfirmed' as const, error: '服务重启前这条消息正在发送；送达未确认，请先在 Herdr 中查看，避免重复发送。' }
      : stored;
    const list = pending.get(item.agentId) ?? []; list.push(item); pending.set(item.agentId, list);
    if (item.state === 'unconfirmed' || item.state === 'typed_not_submitted') hydrateProvisional(item);
  }
  // The outbox keeps the native session each message was admitted for. Without
  // this, a restart plus a reused pane would deliver queued text to the wrong Agent.
  for (const item of allPending()) {
    const session = restoredOutbox.identities?.[item.id];
    if (session) admittedIdentities.set(item.id, session);
  }
  for (const stored of restoredOutbox.receipts) {
    if (stored.expires <= Date.now()) continue;
    const current = allPending().find(item => item.id === stored.pendingId);
    const state = current?.state ?? stored.state;
    // Replay is a receipt, not a resend: the same requestId must never admit the text twice.
    submissions.set(stored.requestId, { hash: stored.hash, expires: stored.expires, pendingId: stored.pendingId, state, result: Promise.resolve({ ok: true, accepted: true, pendingId: stored.pendingId, state }) });
  }
  function publishPending() { broadcast({ type: 'pending', pending: allPending() }); scheduleOutboxSave(); }
  function removePending(agentId: string, id: string) {
    const list = pending.get(agentId); if (!list) return;
    list.splice(0, list.length, ...list.filter(entry => entry.id !== id));
    if (list.length) pending.set(agentId, list); else pending.delete(agentId);
    sentAt.delete(id); admittedIdentities.delete(id); publishPending();
  }
  let eventSeq = Date.now();
  let previousSnapshot = source.snapshot();
  /** Recent frames let a reconnecting client catch up instead of downloading the whole snapshot again. */
  const eventLog: { seq: number; data: string; bytes: number }[] = [];
  let eventLogBytes = 0;
  const maxEventLogBytes = 4 * 1024 * 1024;
  const maxEventLogEntries = 1000;
  function emit(data: string, seq: number) {
    // JSON is UTF-16 in memory; counting bytes keeps the bound honest for CJK transcripts.
    const bytes = data.length * 2;
    eventLog.push({ seq, data, bytes }); eventLogBytes += bytes;
    while (eventLog.length > 1 && (eventLogBytes > maxEventLogBytes || eventLog.length > maxEventLogEntries)) {
      const dropped = eventLog.shift()!; eventLogBytes -= dropped.bytes;
    }
    for (const peer of peers) if (peer.readyState === WebSocket.OPEN) peer.send(data);
  }
  const visible = (value: Snapshot) => {
    reconcileProvisional(value);
    return applyProvisional(value);
  };
  /**
   * A reset replaces the client wholesale, so its pending queue must match every other
   * full snapshot: `source.snapshot().pending` is only the service view and may lag the
   * live queue built by pending admission and delivery.
   */
  const resetSnapshot = (value: Snapshot): Snapshot => ({ ...value, pending: allPending(), seq: eventSeq });
  const snapshot = () => resetSnapshot(visible(source.snapshot()));
  /**
   * The wire snapshot adds the bounded Claude transcript windows on top of the live
   * projection. Business logic keeps reading `snapshot()`; clients page the trimmed
   * messages back through the history endpoint.
   */
  const transportSnapshot = () => resetSnapshot(source.projectForTransport(visible(source.snapshot())));
  const promptText = (item: PendingMessage) => item.text + (item.contexts.length ? `\n\n项目内参考文件：\n${item.contexts.map(path => `- ${path}`).join('\n')}` : '');
  const screenText = (read: any) => String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
  async function readAgentScreen(targetId: string, from: 'recent_unwrapped' | 'visible' = 'recent_unwrapped') {
    try {
      const read = await transport.call<any>('agent.read', { target: targetId, source: from, ...(from === 'recent_unwrapped' ? { lines: 200 } : {}), format: 'text', strip_ansi: true });
      return screenText(read);
    } catch (error) {
      // Scrollback is unavailable while a turn is running; the visible screen still is.
      if (from !== 'visible' && (error as { code?: string })?.code === 'agent_not_idle') {
        const read = await transport.call<any>('agent.read', { target: targetId, source: 'visible', format: 'text', strip_ansi: true });
        return screenText(read);
      }
      throw error;
    }
  }
  /**
   * Claude's prompt is an append-only text box: `agent.prompt` adds to whatever is already
   * typed there. Reading the box before and after a send is the only way to tell an old draft
   * from our own text without a second message database.
   */
  type ClaudeBox = { state: ClaudeInputState; raw: string };
  type ClaudeGateBlock = { code: 'input_draft' | 'input_unreadable'; message: string; draft?: string; ownerId?: string; self?: boolean };
  const TYPED_NOT_SUBMITTED_ERROR = '已填入 Herdr 输入框，但未能确认发送。请补发或清空。';
  const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const claudeBoxMatches = (draft: string, item: PendingMessage) =>
    sameClaudeInput(draft, promptText(item)) || sameClaudeInput(draft, item.text);
  /**
   * Claude folds a multi-row prompt (the message plus its attachment references) into one
   * `[Pasted text #1 +3 lines]` row. The text is in Claude's paste cache, not on screen, so the
   * row count is the only proof this placeholder is the prompt we just typed: it counts the
   * prompt's own rows. Only a multi-row prompt is folded, so a bare placeholder never matches.
   */
  const claudePlaceholderMatches = (draft: string, item: PendingMessage) => {
    const placeholder = pastePlaceholder(draft);
    if (!placeholder?.lines || placeholder.lines < 2) return false;
    return promptText(item).split('\n').length === placeholder.lines;
  };
  const claudeDraftMatches = (draft: string, item: PendingMessage) =>
    claudeBoxMatches(draft, item) || claudePlaceholderMatches(draft, item);
  async function readClaudeBox(targetId: string): Promise<ClaudeBox> {
    const read = async () => screenText(await transport.call<any>('agent.read', {
      target: targetId, source: 'visible', format: 'ansi', strip_ansi: false,
    }, 2000));
    let raw = '';
    try { raw = await read(); }
    catch { return { state: { kind: 'unreadable', reason: 'ansi' }, raw }; }
    let state = parseClaudeInput(raw);
    // A TUI redraw can be caught between the two horizontal rules. One short retry absorbs that
    // torn frame; a still unreadable box fails closed instead of typing into unknown content.
    if (state.kind === 'unreadable') {
      await pause(120);
      try { raw = await read(); state = parseClaudeInput(raw); } catch { /* Keep the first result. */ }
    }
    return { state, raw };
  }
  /** Find the pending message whose text is already sitting in the box, newest first. */
  function claudeDraftOwner(agentId: string, draft: string, excludeId?: string) {
    return allPending()
      .filter(item => item.agentId === agentId && item.id !== excludeId
        && (item.state === 'unconfirmed' || item.state === 'error' || item.state === 'typed_not_submitted'))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .find(item => claudeBoxMatches(draft, item));
  }
  /**
   * A model switch can leave Claude's "Switch model?" confirmation open. That modal hides the
   * input box, so the send gate reads nothing and refuses every message. The workbench asked
   * for that switch, so confirm its default row and wait for the box to come back.
   */
  async function resolveSwitchModelPrompt(target: { id: string; kind?: string }): Promise<boolean> {
    if (target.kind !== 'claude') return false;
    const read = async () => screenText(await transport.call<any>('agent.read', { target: target.id, source: 'visible', format: 'ansi', strip_ansi: false }, 2000));
    const raw = await read().catch(() => '');
    if (!switchModelPrompt(raw)) return false;
    await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] }, 5000);
    for (let attempt = 0; attempt < 6; attempt++) {
      await pause(attempt ? 250 : 200);
      const box = await readClaudeBox(target.id);
      if (box.state.kind !== 'unreadable' && box.state.kind !== 'none') return true;
    }
    return false;
  }
  /** A non-empty box blocks the send; it never authorizes clearing text we cannot identify. */
  async function claudeSendGate(target: { id: string; kind?: string }, item: PendingMessage): Promise<ClaudeGateBlock | null> {
    if (target.kind !== 'claude') return null;
    let { state } = await readClaudeBox(target.id);
    if (state.kind === 'unreadable' || state.kind === 'none') {
      // The model-switch modal is the one unreadable screen the workbench itself can clear.
      if (await resolveSwitchModelPrompt(target)) ({ state } = await readClaudeBox(target.id));
    }
    if (state.kind === 'empty' || state.kind === 'suggestion') return null;
    // A completely blank visible frame can be a TUI redraw or a pane that has not drawn yet.
    // Treat it like an unreadable box: never type into a screen we cannot identify.
    if (state.kind === 'none' || state.kind === 'unreadable') return { code: 'input_unreadable', message: '无法读取 Herdr 输入框，请稍后重试。' };
    const draft = previewClaudeInput(state.content);
    // A retry can find its own text from an earlier attempt that Herdr failed to confirm. That
    // is not a foreign draft: expose it as typed so the bubble offers 补发/清空 instead of a
    // dead-end error whose only actions would type the same text again.
    if (claudeDraftMatches(state.content, item)) {
      return { code: 'input_draft', message: '这条消息的文本已在输入框中，请补发或清空。', draft, self: true };
    }
    const owner = claudeDraftOwner(target.id, state.content, item.id);
    if (owner) return { code: 'input_draft', message: 'Herdr 输入框里还有上一条未发送的内容，请先补发或清空。', draft, ownerId: owner.id };
    return {
      code: 'input_draft',
      // A single-row draft can be replaced by the send itself; the ones the clear keys cannot
      // remove (multi-line, paste placeholders) must be dealt with in the terminal.
      message: state.clearable
        ? 'Herdr 输入框里有未发送的内容，请先在 Herdr 中处理。'
        : 'Herdr 输入框里有多行或附件草稿，无法自动清空，请先在 Herdr 中处理。',
      draft,
    };
  }
  /**
   * After a failed prompt, prove whether the text is still in the box. A stalled call usually
   * means the text was typed but Enter was not consumed; that is a distinct, actionable state.
   */
  async function claudeTypedAfterFailure(targetId: string, item: PendingMessage, trusted = false): Promise<string | null> {
    let matched = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await pause(200);
      const { state } = await readClaudeBox(targetId);
      if (state.kind === 'draft') {
        // `trusted` means the box was empty right before this send typed into it: whatever
        // draft is there now came from our own attempt, even when Claude folded it into a
        // paste placeholder whose summary cannot be compared with the original text.
        if (!trusted && !claudeDraftMatches(state.content, item)) return null;
        // Require two consecutive frames. A single torn redraw can still show the pre-submit
        // box while the turn is already starting; a real leftover draft persists.
        if (matched) return previewClaudeInput(state.content);
        matched = true;
        continue;
      }
      if (state.kind === 'unreadable') { matched = false; continue; }
      return null;
    }
    return null;
  }
  /**
   * Herdr writes the text and the encoded Enter in one submission, but it can lose the Enter:
   * the exact message then sits in Claude's box unsubmitted. Press Enter once for that proven
   * draft — never agent.prompt again, which would append a second copy — and read the box back
   * to prove the key was consumed.
   */
  async function enterClaudeDraft(target: { id: string; kind?: string }, item: PendingMessage, trusted = false) {
    if (target.kind !== 'claude') return false;
    const box = await readClaudeBox(target.id);
    if (box.state.kind !== 'draft' || (!trusted && !claudeDraftMatches(box.state.content, item))) return false;
    await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] }, 5000);
    for (let attempt = 0; attempt < 4; attempt++) {
      await pause(attempt ? 250 : 150);
      const after = await readClaudeBox(target.id);
      if (after.state.kind === 'empty' || after.state.kind === 'suggestion' || after.state.kind === 'none') return true;
      if (after.state.kind === 'unreadable') continue;
      if (after.state.kind === 'draft' && claudeBoxMatches(after.state.content, item)) continue;
      return false;
    }
    return false;
  }
  /** Clear keys and prove the box is actually empty; a failed clear must keep the warning. */
  async function clearClaudeBox(targetId: string) {
    await transport.call('agent.send_keys', { target: targetId, keys: ['ctrl+k', 'ctrl+u'] }, 5000);
    for (let attempt = 0; attempt < 4; attempt++) {
      await pause(attempt ? 250 : 120);
      const { state } = await readClaudeBox(targetId);
      if (state.kind === 'empty' || state.kind === 'suggestion' || state.kind === 'none') return;
      if (state.kind === 'unreadable') continue;
    }
    fail('清空失败，请在 Herdr 中处理。', 409);
  }
  /** Deleting a typed warning must not leave the same text in the TUI to merge with the next send. */
  async function discardTypedItem(target: { id: string; kind?: string }, item: PendingMessage) {
    const box = await readClaudeBox(target.id);
    if (box.state.kind === 'unreadable' || box.state.kind === 'none') fail('无法读取 Herdr 输入框，请稍后重试。', 502);
    if (box.state.kind === 'empty' || box.state.kind === 'suggestion') return;
    if (box.state.kind === 'draft' && claudeBoxMatches(box.state.content, item)) {
      if (!box.state.clearable) fail('草稿包含多行或附件，请在 Herdr 中处理。', 409);
      await clearClaudeBox(target.id);
    }
    // A different draft is not ours; removing the bubble leaves it untouched.
  }
  /**
   * Herdr acknowledges a prompt once the text and Enter are queued, not when the Agent starts a
   * turn. An unfocused pane in a busy panel can swallow that submission while the call still
   * succeeds. Asking for the first working/blocked state turns that silent loss into an explicit
   * agent_prompt_stalled; commands are excluded because they need not start a turn.
   */
  const promptStalled = (error: unknown) => (error as { code?: string })?.code === 'agent_prompt_stalled'
    || /agent_prompt_stalled|produced no observed working or blocked state/i.test(error instanceof Error ? error.message : '');
  /**
   * Herdr can lose its reply after the text has already reached the terminal, and a timeout or a
   * dropped socket says nothing about whether Enter landed. These outcomes are "unknown", never
   * "failed": retrying automatically could duplicate the prompt.
   */
  const uncertainDelivery = (error: unknown) => {
    if (promptStalled(error)) return true;
    const code = String((error as { code?: unknown })?.code ?? '');
    if (['timeout', 'disconnected', 'connection_failed', 'closed', 'protocol_error', 'frame_too_large'].includes(code)) return true;
    return /timed out|disconnected|connection (?:failed|reset)|socket|network error|failed to fetch/i.test(error instanceof Error ? error.message : '');
  };
  const configBlocking = (agentId: string) => {
    const config = source.pendingConfig(agentId);
    return config && config.state !== 'error' ? config : undefined;
  };
  /** The Agent surface normally takes text; Pi/OMP can have no registered name until their first turn. */
  async function submitAgentText(target: { id: string; kind?: string }, value: string, options: { confirmTurn?: boolean } = {}) {
    const wait = options.confirmTurn ? { until: ['working', 'blocked'] } : undefined;
    try {
      await transport.call('agent.prompt', { target: target.id, text: value, ...(wait ? { wait } : {}) }, 10000);
    } catch (error) {
      // Pi/OMP's Herdr integration can leave the Agent unnamed, so agent.prompt is rejected with
      // agent_not_ready even while its TUI sits at the prompt. Typing the same text is equivalent.
      if (!['pi', 'omp'].includes(target.kind ?? '') || !(error instanceof Error) || !/not an active named agent/i.test(error.message)) throw error;
      // Never type into a trust decision; only the explicit "信任此目录" choice may answer it.
      if (/Trust project folder\?/.test(await readAgentScreen(target.id, 'visible'))) throw error;
      await transport.call('pane.send_text', { pane_id: target.id, text: value });
      await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
      // Pi's slash-command autocomplete opens after the pasted burst and swallows the first
      // Enter as "accept the completion", leaving the command unsubmitted in the editor. Press
      // Enter again only while that exact command is still there — never over an open picker,
      // where it would select whichever row happens to be highlighted. OMP shares the TUI.
      if (value.trimStart().startsWith('/')) {
        await pause(250);
        const screen = await readAgentScreen(target.id, 'visible').catch(() => '');
        const typed = value.trim().split('\n')[0].slice(0, 40);
        if (typed && screen.includes(typed) && !/Enter to select|Escape\/Ctrl\+C/i.test(screen)) {
          await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
        }
      }
    }
  }
  const messageText = (message: Message) => message.blocks.map(block => block.type === 'text' ? block.text : '').filter(Boolean).join('\n');
  /** Slash commands land in the transcript as a command chip, not as user text. */
  function typedCommand(text: string) {
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    return match ? { name: `/${match[1]}`, args: (match[2] ?? '').trim() } : null;
  }
  /** The transcript chip that records this exact slash command, when the CLI logged one. */
  function commandChip(message: Message, command: { name: string; args: string } | null) {
    if (!command) return undefined;
    return message.blocks.find(block => block.type === 'command' && block.name === command.name && (block.args ?? '').trim() === command.args);
  }
  /**
   * Herdr delivers prompts as a paste, so a slash-leading message can be recorded as plain
   * text (`<pasted_content>`) instead of a command chip. Both are the same sentence and must
   * claim the pending bubble; otherwise the optimistic bubble and the transcript row both stay.
   */
  function recordsPrompt(message: Message, item: PendingMessage, command: { name: string; args: string } | null) {
    if (commandChip(message, command)) return true;
    const body = messageText(message);
    // Agents may wrap the prompt; anything much longer is a different message.
    return body.startsWith(item.text) || (body.includes(item.text) && body.length <= item.text.length + 2048);
  }
  /**
   * Match each visible prompt to the transcript row that recorded it. The transcript is
   * the authority, but it arrives a poll later; claiming keeps the bubble's stable id
   * while hiding the row that would otherwise duplicate it.
   */
  function reconcileProvisional(value: Snapshot) {
    if (!provisional.size) return;
    const claimed = new Set([...provisional.values()].map(entry => entry.claimed).filter((id): id is string => !!id));
    for (const [id, entry] of provisional) {
      if (!value.agents.some(agent => agent.id === entry.item.agentId)) { provisional.delete(id); continue; }
      if (entry.claimed) {
        // Long after the hand-off the transcript row can take over unattended; keeping
        // every prompt in memory would grow without bound on a long-running server.
        if (Date.now() - (entry.claimedAt ?? Date.now()) > 10 * 60_000 && value.messages.some(message => message.id === entry.claimed)) provisional.delete(id);
        continue;
      }
      const command = typedCommand(entry.item.text), after = Date.parse(entry.message.createdAt) - 2000;
      const match = value.messages.find(message => {
        if (message.agentId !== entry.item.agentId || message.role !== 'user' || claimed.has(message.id)) return false;
        if (message.createdAt && Date.parse(message.createdAt) < after) return false;
        return recordsPrompt(message, entry.item, command);
      });
      if (match) {
        entry.claimed = match.id; entry.claimedAt = Date.now(); claimed.add(match.id);
        // A command chip is richer than the text the composer showed for a moment, but a
        // pasted text row is the same sentence; only a real chip replaces the bubble.
        if (commandChip(match, command)) entry.message.blocks = match.blocks;
      }
    }
  }
  /** Render the claimed transcript rows as the bubbles the workbench already showed. */
  function applyProvisional(value: Snapshot): Snapshot {
    if (!provisional.size) return value;
    const hidden = new Set([...provisional.values()].map(entry => entry.claimed).filter((id): id is string => !!id));
    const messages = value.messages.filter(message => !hidden.has(message.id));
    // A copy, not the live record: previousSnapshot holds the array, and mutating a
    // shared message object later would make the diff miss the delivery change.
    for (const entry of provisional.values()) messages.push({ ...entry.message });
    messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId));
    // Run cards anchor to the transcript's user row; point them at the visible bubble instead.
    const alias = new Map([...provisional.entries()].flatMap(([id, entry]) => entry.claimed ? [[entry.claimed, id] as const] : []));
    const runs = alias.size ? value.runs.map(run => alias.has(run.userMessageId) ? { ...run, userMessageId: alias.get(run.userMessageId)! } : run) : value.runs;
    return { ...value, messages, runs };
  }
  function publishView() { publish(source.snapshot()); }
  /**
   * A restored unconfirmed message has no provisional bubble in memory after a restart. Rebuild
   * it so the delivery warning is visible beside the message instead of only in an internal queue.
   */
  function hydrateProvisional(item: PendingMessage) {
    if (provisional.has(provisionalId(item.id))) return;
    provisional.set(provisionalId(item.id), {
      item,
      message: {
        id: provisionalId(item.id), panelId: item.panelId, agentId: item.agentId, role: 'user',
        blocks: [{ type: 'text', text: item.text }], contexts: item.contexts, createdAt: item.createdAt,
        delivery: item.state === 'typed_not_submitted' ? 'typed_not_submitted' : item.state === 'error' ? 'error' : 'unconfirmed',
        deliveryError: item.error ?? (item.state === 'typed_not_submitted' ? TYPED_NOT_SUBMITTED_ERROR : '送达未确认；请先在 Herdr 中查看，避免重复发送。'),
        ...(item.draft ? { deliveryDraft: item.draft } : {}), ...(item.blockedBy ? { deliveryBlockedBy: item.blockedBy } : {}),
        pendingId: item.id,
      },
    });
  }
  function showProvisional(item: PendingMessage) {
    const id = provisionalId(item.id), existing = provisional.get(id);
    if (existing) {
      existing.message.delivery = 'sending';
      delete existing.message.deliveryError; delete existing.message.deliveryDraft; delete existing.message.deliveryBlockedBy;
    } else {
      provisional.set(id, {
        item,
        message: {
          id, panelId: item.panelId, agentId: item.agentId, role: 'user',
          blocks: [{ type: 'text', text: item.text }], contexts: item.contexts,
          // Shown when the prompt reaches the Agent, so a queued message lands at the end.
          createdAt: new Date().toISOString(), delivery: 'sending', pendingId: item.id,
        },
      });
    }
    publishView();
  }
  function markProvisionalSent(item: PendingMessage) {
    const entry = provisional.get(provisionalId(item.id));
    if (!entry) return;
    entry.message.delivery = undefined;
    delete entry.message.deliveryError; delete entry.message.deliveryDraft; delete entry.message.deliveryBlockedBy;
    publishView();
  }
  function markProvisionalError(item: PendingMessage, error: unknown) {
    const entry = provisional.get(provisionalId(item.id));
    if (!entry) return;
    entry.message.delivery = 'error';
    entry.message.deliveryError = item.error ?? deliveryErrorText(error);
    if (item.draft) entry.message.deliveryDraft = item.draft; else delete entry.message.deliveryDraft;
    if (item.blockedBy) entry.message.deliveryBlockedBy = item.blockedBy; else delete entry.message.deliveryBlockedBy;
    publishView();
  }
  function markProvisionalUnconfirmed(item: PendingMessage) {
    const entry = provisional.get(provisionalId(item.id));
    if (!entry) return;
    entry.message.delivery = 'unconfirmed';
    entry.message.deliveryError = item.error || '送达未确认；请先在 Herdr 中查看，避免重复发送。';
    delete entry.message.deliveryDraft; delete entry.message.deliveryBlockedBy;
    publishView();
  }
  function markProvisionalTyped(item: PendingMessage) {
    const entry = provisional.get(provisionalId(item.id));
    if (!entry) return;
    entry.message.delivery = 'typed_not_submitted';
    entry.message.deliveryError = item.error || TYPED_NOT_SUBMITTED_ERROR;
    if (item.draft) entry.message.deliveryDraft = item.draft; else delete entry.message.deliveryDraft;
    delete entry.message.deliveryBlockedBy;
    publishView();
  }
  function dropProvisional(item: PendingMessage) {
    if (provisional.delete(provisionalId(item.id))) publishView();
  }
  function deliveryErrorText(error: unknown) {
    if (promptStalled(error)) return 'Agent 没有开始处理这条消息，可能没有送达；请先在 Herdr 中确认。';
    const code = String((error as { code?: unknown })?.code ?? '');
    if (code === 'agent_blocked') return 'Agent 正在等待回答或审批，暂时不能接收消息；请先处理它的问题。';
    if (code === 'agent_not_idle') return 'Agent 正在处理当前轮次，请稍后重试。';
    if (code === 'agent_not_found' || code === 'pane_not_found') return 'Agent 已退出或不存在，请刷新后重试。';
    if (code === 'invalid_params' || code === 'invalid_request') return 'Herdr 拒绝了这条消息，请检查内容后重试。';
    const message = error instanceof Error ? error.message : '';
    // The bubble is user-facing; an internal English error is less useful than a clear retry hint.
    return /[一-鿿]/.test(message) ? message : '发送失败，请稍后重试。';
  }
  /**
   * A stall or timeout is Herdr saying it cannot tell whether the prompt landed; it is not proof
   * that the text was lost, because state detection and replies can lag behind a real turn. Trust
   * a live turn or the transcript row before telling the user the message never went through.
   */
  async function landedAfterUncertain(target: { id: string }, item: PendingMessage, error: unknown) {
    if (!uncertainDelivery(error)) return false;
    await source.refreshFresh();
    return landedNow(item);
  }
  /** Evidence that an uncertain prompt did land, against the snapshot already refreshed by the caller. */
  function landedNow(item: PendingMessage) {
    const claimed = new Set([...provisional.values()].filter(entry => entry.item.id !== item.id).map(entry => entry.claimed).filter((id): id is string => !!id));
    return transcriptLanded(item, source.snapshot().messages.filter(message => !claimed.has(message.id)));
  }
  /**
   * A recovered submission is proven by the transcript, which lags the box by a poll. Give that
   * poll a moment so a send that already went through is not flashed as uncertain first.
   */
  async function waitForTranscriptLanding(item: PendingMessage, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await source.refreshFresh();
      if (landedNow(item)) return true;
      if (Date.now() >= deadline) return false;
      await pause(250);
    }
  }
  /**
   * A transcript row proves delivery only when it is new enough to be this send, not claimed by
   * another pending message, and carries this text or this command chip. A live working state is
   * not proof: another client can start a turn, and an old identical prompt can already exist.
   */
  function transcriptLanded(item: PendingMessage, messages: Message[]) {
    const since = Date.parse(item.createdAt) - 2000;
    const command = typedCommand(item.text);
    return messages.some(message => {
      if (message.agentId !== item.agentId || message.role !== 'user') return false;
      const at = Date.parse(message.createdAt);
      if (Number.isFinite(at) && Number.isFinite(since) && at < since) return false;
      return recordsPrompt(message, item, command);
    });
  }
  type DeliveryOutcome = 'sent' | 'unconfirmed' | 'error' | 'requeue' | 'typed';
  async function deliver(target: { id: string; kind?: string }, item: PendingMessage, options: { clearForeignDraft?: boolean; expectedSession?: string } = {}): Promise<DeliveryOutcome> {
    // The pane id survived, but the native conversation behind it did not: never deliver
    // text admitted for the previous Agent into a freshly started one.
    // Only a known, different native conversation is a replacement. An identity that was
    // unknown at admission may appear later on the same Agent; that is not a switch.
    const admitted = admittedIdentities.get(item.id);
    const liveAgent = snapshot().agents.find(agent => agent.id === target.id);
    if (admitted && liveAgent?.sessionId && liveAgent.sessionId !== admitted) {
      item.state = 'error'; item.error = '这个对话已经更换了底层 Agent，消息未发送；请重新发送。';
      publishPending(); markProvisionalError(item, new Error(item.error));
      return 'error';
    }
    const blockedByConfig = configBlocking(target.id);
    if (blockedByConfig) {
      // A queued message stays queued behind the model change; it is not a failed send.
      dropProvisional(item);
      if (item.state !== 'queued') { item.state = 'queued'; delete item.error; publishPending(); }
      return 'requeue';
    }
    // A failed send recorded what was sitting in the box; only that exact text may be cleared.
    const failedDraft = item.draft;
    // A claim refused inside the lock is a stale surface, not a failed delivery: keep the
    // queue item exactly as the client left it while the 409 propagates.
    const beforeDelivery = {
      state: item.state,
      error: item.error,
      draft: item.draft,
      blockedBy: item.blockedBy,
      terminal: item.terminal,
    };
    item.state = 'sending'; delete item.error; delete item.draft; delete item.blockedBy; delete item.terminal; publishPending();
    showProvisional(item);
    let gate: ClaudeGateBlock | null = null;
    let typedDraft: string | null = null;
    // Read through functions so TypeScript does not narrow the captured values to their
    // initialization; the assignments happen inside the Agent-lock callback.
    const currentGate = () => gate;
    const currentTyped = () => typedDraft;
    try {
      await withAgentLock(target.id, async () => {
        // The pane id can be reused between admission and delivery; the last check
        // inside the shared TUI lock runs before any key or prompt is sent.
        if (options.expectedSession) await source.refreshFresh();
        verifyExpectedSession(options.expectedSession ?? '', snapshot().agents.find(agent => agent.id === target.id && !agent.parentAgentId)?.sessionId);
        // A change requested in the composer owns the prompt surface until it is applied.
        if (configBlocking(target.id)) throw Object.assign(new Error('模型设置正在应用，请稍后发送。'), { requeue: true });
        gate = await claudeSendGate(target, item);
        if (gate?.code === 'input_draft') {
          const box = await readClaudeBox(target.id);
          if (box.state.kind !== 'draft') {
            // Already cleared or submitted in the TUI; just re-evaluate the empty box.
            gate = await claudeSendGate(target, item);
          } else {
            const current = previewClaudeInput(box.state.content);
            // 清空并重发 replaces only the exact text this message reported failing on. A plain
            // send replaces any stale single-line draft nobody owns: the box is treated as
            // "the user's latest words", and sending from the workbench wins. Text belonging
            // to a still-queued message, or this send's own text, keeps its precise actions.
            const replaceable = options.clearForeignDraft
              ? failedDraft !== undefined && current === failedDraft
              : !gate.self && !gate.ownerId && box.state.clearable;
            if (!replaceable) {
              // 清空并重发 refuses anything but the exact text it reported; a plain send keeps
              // the precise gate (own text → 补发, older queued message → its own actions).
              if (options.clearForeignDraft) {
                const message = 'Herdr 输入框内容和发送失败时不一致，请在终端中确认后再试。';
                gate = { ...gate, message, draft: current };
                throw Object.assign(new Error(message), { claudeGate: gate });
              }
            } else if (!box.state.clearable) {
              const message = '输入框里的草稿包含多行或附件，请在 Herdr 中处理。';
              gate = { ...gate, message, draft: current };
              throw Object.assign(new Error(message), { claudeGate: gate });
            } else {
              try { await clearClaudeBox(target.id); }
              catch {
                const message = '清空 Herdr 输入框失败，请在终端中手动清空。';
                gate = { ...gate, message, draft: current };
                throw Object.assign(new Error(message), { claudeGate: gate });
              }
              gate = await claudeSendGate(target, item);
            }
          }
        }
        if (gate) throw Object.assign(new Error(gate.message), { claudeGate: gate });
        try {
          await submitAgentText(target, promptText(item), { confirmTurn: !item.text.trim().startsWith('/') && !['pi', 'omp'].includes(target.kind ?? '') });
        } catch (error) {
          // A failed call may still have typed the text. Read before classifying so a stall
          // becomes an actionable "补发/清空" state instead of a failed message that gets retyped.
          if (target.kind === 'claude') typedDraft = await claudeTypedAfterFailure(target.id, item, currentGate() === null);
          throw error;
        }
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === 'session_mismatch') {
        item.state = beforeDelivery.state;
        if (beforeDelivery.error === undefined) delete item.error;
        else item.error = beforeDelivery.error;
        if (beforeDelivery.draft === undefined) delete item.draft;
        else item.draft = beforeDelivery.draft;
        if (beforeDelivery.blockedBy === undefined) delete item.blockedBy;
        else item.blockedBy = beforeDelivery.blockedBy;
        if (beforeDelivery.terminal === undefined) delete item.terminal;
        else item.terminal = beforeDelivery.terminal;
        dropProvisional(item);
        publishPending();
        throw error;
      }
      if ((error as { requeue?: boolean }).requeue) {
        dropProvisional(item);
        item.state = 'queued'; delete item.error; delete item.draft; delete item.blockedBy; delete item.terminal; publishPending();
        return 'requeue';
      }
      const blocked = currentGate();
      if (blocked) {
        if (blocked.self) {
          // Our own unsubmitted text is actionable: it becomes the same typed state as a
          // failed post-send read, so 补发/清空 are offered instead of another blind retry.
          item.state = 'typed_not_submitted'; item.error = TYPED_NOT_SUBMITTED_ERROR;
          if (blocked.draft !== undefined) item.draft = blocked.draft; else delete item.draft;
          delete item.blockedBy; publishPending(); markProvisionalTyped(item);
          return 'typed';
        }
        // Never clear someone else's draft, and never type the new message over it. The new
        // message becomes an error the user can retry after resolving the older one. When the
        // screen cannot be read at all (a dialog owns it), keep the frame on the item so the
        // same terminal card that renders a question can show it and forward keys.
        if (blocked.code === 'input_unreadable') {
          const frame = await readAgentScreen(target.id, 'visible').catch(() => '');
          const screen = frame.replace(/\s+$/, '').split('\n').slice(-40).join('\n');
          if (screen) item.terminal = screen; else delete item.terminal;
        }
        item.state = 'error'; item.error = blocked.message;
        if (blocked.draft !== undefined) item.draft = blocked.draft; else delete item.draft;
        if (blocked.ownerId) item.blockedBy = blocked.ownerId; else delete item.blockedBy;
        publishPending(); markProvisionalError(item, error);
        return 'error';
      }
      const typed = currentTyped();
      if (typed !== null) {
        // The box holds exactly this message, so the only missing step is the Enter. Submit it
        // once and continue as a normal send when the transcript confirms it; otherwise leave
        // the actionable typed warning for the user.
        let submitted = false;
        try { submitted = await withAgentLock(target.id, () => enterClaudeDraft(target, item, true)); }
        catch { /* An unreadable box or a failed key press falls back to the typed warning. */ }
        if (submitted && await waitForTranscriptLanding(item)) {
          // Recovered; fall through to the sent state below.
        } else if (submitted) {
          item.state = 'unconfirmed';
          item.error = '已自动补发，等待确认；请稍后检查状态。';
          delete item.draft; delete item.blockedBy; publishPending(); markProvisionalUnconfirmed(item);
          return 'unconfirmed';
        } else {
          item.state = 'typed_not_submitted'; item.error = TYPED_NOT_SUBMITTED_ERROR; item.draft = typed; delete item.blockedBy;
          publishPending(); markProvisionalTyped(item);
          return 'typed';
        }
      } else if (await landedAfterUncertain(target, item, error)) {
        // The prompt did land despite the uncertain reply; fall through to the sent state.
      } else if (uncertainDelivery(error)) {
        item.state = 'unconfirmed';
        item.error = '送达未确认；请先在 Herdr 中查看，避免重复发送。';
        publishPending(); markProvisionalUnconfirmed(item);
        return 'unconfirmed';
      } else {
        item.state = 'error'; item.error = deliveryErrorText(error); publishPending();
        markProvisionalError(item, error);
        return 'error';
      }
    }
    // A delivered prompt means the terminal now holds a conversation, so the
    // startup-banner suppression must stop even when Herdr omits agent_session.
    source.markPrompted(target.id);
    item.state = 'sent'; sentAt.set(item.id, Date.now()); publishPending();
    markProvisionalSent(item);
    return 'sent';
  }
  /**
   * An uncertain prompt keeps its receipt open. Reconcile it against the transcript and the live
   * Agent state; never resend it automatically. This runs on every source change and on demand.
   */
  function reconcileUnconfirmed() {
    // Establish transcript claims for every provisional bubble first. Otherwise two pending
    // messages with the same text can both match the same unclaimed row during this pass.
    reconcileProvisional(source.snapshot());
    let changed = false;
    for (const item of allPending()) {
      if ((item.state !== 'unconfirmed' && item.state !== 'typed_not_submitted') || !landedNow(item)) continue;
      // A user can press Enter in the TUI themselves; the transcript then proves the text did
      // leave the box. The typed warning must not outlive that evidence.
      item.state = 'sent'; delete item.error; delete item.draft; delete item.blockedBy; sentAt.set(item.id, Date.now());
      markProvisionalSent(item);
      changed = true;
    }
    if (changed) publishPending();
  }
  const liveAgent = (id: string) => snapshot().agents.find(agent => agent.id === id && !agent.parentAgentId);
  /** Poll the native log first, then the terminal, for the exact model/effort we asked for. */
  async function verifyConfig(target: { id: string; kind: string }, requested: AgentConfigPatch, resolved: { model?: string; reasoning?: string }, commands: string[]): Promise<{ confirmed: boolean; error?: string }> {
    const deadline = Date.now() + 2500;
    let switchConfirmed = false;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 200));
      let screen = '';
      // Pi redraws its status in place and leaves old selectors in scrollback; only the visible
      // frame tells whether *this* command opened a picker. A stale "No matching models" line
      // used to make a valid switch look failed, and the Esc below then aborted it. OMP shares
      // the same TUI and the same redraw behavior.
      try { screen = await readAgentScreen(target.id, ['pi', 'omp'].includes(target.kind) ? 'visible' : 'recent_unwrapped'); } catch { /* Keep polling the source. */ }
      // Switching models in a long conversation asks for confirmation, and that modal hides
      // the input box. Confirm it once (the default row is "Yes, switch"), or the Agent stays
      // blocked behind it and every later send reads an unreadable box.
      if (target.kind === 'claude' && !switchConfirmed) {
        const visible = await readAgentScreen(target.id, 'visible').catch(() => '');
        if (switchModelPrompt(visible)) {
          try { await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] }); } catch { /* It may already be gone. */ }
          switchConfirmed = true;
          await new Promise(resolve => setTimeout(resolve, 300));
          continue;
        }
      }
      const parsed = parseConfigScreen(target.kind as 'claude' | 'codex' | 'pi' | 'omp', screen);
      if (parsed.status === 'error') {
        // Pi/OMP's invalid-model path opens a picker; always leave the TUI usable again.
        if (['pi', 'omp'].includes(target.kind)) { try { await transport.call('agent.send_keys', { target: target.id, keys: ['esc'] }); } catch { /* The picker may already be gone. */ } }
        return { confirmed: false, error: parsed.error };
      }
      // Claude writes the command result and Pi writes model_change immediately.
      await source.refreshFresh();
      const updated = liveAgent(target.id);
      if (updated) {
        const modelOk = requested.model === undefined || (resolved.model !== undefined && updated.model === resolved.model);
        const reasoningOk = requested.reasoning === undefined || (resolved.reasoning !== undefined && updated.reasoning === resolved.reasoning);
        if (modelOk && reasoningOk) return { confirmed: true };
      }
      if (parsed.status === 'ok') {
        // Codex only records the new model in its next turn; the on-screen line is its confirmation.
        if (target.kind === 'codex') return { confirmed: true };
        // Claude may be routed to a different provider model; its command echo is the evidence.
        if (commands.every(command => screen.includes(command))) return { confirmed: true };
      }
    }
    return { confirmed: false };
  }
  /**
   * A queued model/effort change keeps the native session it was admitted for.
   * The queue outlives the request, so the claim must travel with it; otherwise
   * a pane reused in the meantime would receive the /model keystrokes.
   */
  function setConfigState(targetId: string, config: PendingAgentConfig | null, expectedSession = '') {
    source.setPendingConfig(targetId, config);
    if (config?.state === 'queued') {
      if (expectedSession) pendingConfigSessions.set(targetId, expectedSession);
      // A claim-less update keeps an existing pin: it can only tighten the
      // binding, and dropping it would let a reused pane receive the command.
    } else {
      pendingConfigSessions.delete(targetId);
    }
  }
  /** Apply a model/effort request now, or queue it until Herdr reports the Agent idle. */
  async function applyConfig(targetId: string, requested: AgentConfigPatch, expectedSession = ''): Promise<{ ok: boolean; queued?: boolean; confirmed?: boolean; error?: string }> {
    const target = liveAgent(targetId);
    if (!target) return { ok: false, error: 'Agent 不存在或已退出' };
    verifyExpectedSession(expectedSession, target.sessionId);
    const capability = capabilities.find(item => item.kind === target.kind);
    if (!capability?.available) return { ok: false, error: capability?.reason || '这个 Agent 当前不可用' };
    const resolved = resolveConfig(target.kind, capability, requested);
    if ('error' in resolved) return { ok: false, error: resolved.error };
    if (!['idle', 'done'].includes(target.status) || target.inputReady === false || target.pendingInput) {
      verifyExpectedSession(expectedSession, liveAgent(target.id)?.sessionId);
      // Coalesce repeated selections; the next idle refresh applies the latest one.
      setConfigState(target.id, { ...source.pendingConfig(target.id), ...requested, state: 'queued', error: undefined }, expectedSession);
      return { ok: true, queued: true };
    }
    // The transcript/launch value is the current baseline; a queued request has not been sent yet.
    const plan = configCommands(target.kind, { model: target.model, reasoning: target.reasoning }, resolved);
    if (plan.error) return { ok: false, error: plan.error };
    if (!plan.commands.length) { setConfigState(target.id, null); return { ok: true, queued: false, confirmed: true }; }
    setConfigState(target.id, { ...requested, state: 'sending' });
    let commands: string[] = [];
    try {
      await withAgentLock(target.id, async () => {
        // A prompt may have started a turn while this request waited for the shared TUI lock.
        // The snapshot polls every 750 ms, so re-read before typing: a stale idle status used to
        // let /model land in a turn that had just begun.
        await source.refreshFresh();
        const current = liveAgent(target.id);
        verifyExpectedSession(expectedSession, current?.sessionId);
        if (!current || !['idle', 'done'].includes(current.status) || current.inputReady === false || current.pendingInput) {
          throw Object.assign(new Error('Agent 正在处理当前轮次'), { requeue: true });
        }
        const fresh = configCommands(current.kind, { model: current.model, reasoning: current.reasoning }, resolved);
        if (fresh.error) throw new Error(fresh.error);
        // A model command is typed into the same box. Never append it to a draft the user is
        // still editing; the TUI has no way to tell the two apart once they merge.
        if (current.kind === 'claude') {
          const box = await readClaudeBox(current.id);
          if (box.state.kind === 'draft') throw new Error('Herdr 输入框里有未发送的内容，请先补发或清空，再切换模型。');
        }
        commands = fresh.commands;
        for (const command of commands) await submitAgentText(current, command);
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === 'session_mismatch') {
        setConfigState(target.id, null);
        throw error;
      }
      if ((error as { requeue?: boolean }).requeue) {
        setConfigState(target.id, { ...source.pendingConfig(target.id), ...requested, state: 'queued', error: undefined }, expectedSession);
        return { ok: true, queued: true };
      }
      const message = error instanceof Error ? error.message : '切换失败';
      setConfigState(target.id, { ...requested, state: 'error', error: message });
      return { ok: false, error: message };
    }
    if (!commands.length) { setConfigState(target.id, null); return { ok: true, queued: false, confirmed: true }; }
    const verified = await verifyConfig(target, requested, resolved, commands);
    if (verified.error) {
      setConfigState(target.id, { ...requested, state: 'error', error: verified.error });
      return { ok: false, error: verified.error };
    }
    source.setModelState(target.id, {
      ...(requested.model !== undefined ? { model: resolved.model } : {}),
      ...(requested.reasoning !== undefined ? { reasoning: resolved.reasoning } : {}),
    });
    setConfigState(target.id, null);
    void source.refreshFresh();
    return { ok: true, queued: false, confirmed: verified.confirmed };
  }
  let draining = false;
  /** The head of each idle Agent's queue is sent once; a running Agent keeps its queue. */
  async function drainPending() {
    if (draining) return;
    draining = true;
    try {
      const current = snapshot();
      // A model/effort change requested while the Agent was busy runs before the next message.
      for (const { agentId, config } of source.pendingConfigs()) {
        if (config.state !== 'queued') continue;
        const target = current.agents.find(agent => agent.id === agentId && !agent.parentAgentId);
        if (!target || !['idle', 'done'].includes(target.status) || target.inputReady === false || target.pendingInput) continue;
        try {
          // The claim captured when the change was queued, not the pane's current session.
          await applyConfig(agentId, { model: config.model, reasoning: config.reasoning }, pendingConfigSessions.get(agentId) ?? '');
        } catch (error) {
          if ((error as { code?: unknown })?.code !== 'session_mismatch') throw error;
          setConfigState(agentId, null);
        }
        break;
      }
      for (const [agentId, list] of pending) {
        const target = current.agents.find(agent => agent.id === agentId && !agent.parentAgentId);
        if (!target || !['idle', 'done'].includes(target.status)) continue;
        // Do not start a turn with the old model while a requested change is still in flight.
        const config = source.pendingConfig(agentId);
        if (config && config.state !== 'error') continue;
        const item = list.find(entry => entry.state === 'queued');
        if (!item) continue;
        try { await deliver(target, item); } catch (error) { markProvisionalError(item, error); }
        break;
      }
    } finally { draining = false; }
  }
  /** A sent row leaves once its text is in the transcript, or after the fallback window. */
  function prunePending() {
    const current = source.snapshot();
    let changed = false;
    const stale = Date.now() - 7 * 24 * 60 * 60_000;
    for (const [agentId, list] of pending) {
      const kept = list.filter(item => {
        if (item.state !== 'sent') {
          // Unconfirmed/error/typed receipts cannot hold the queue forever; the bubble is the
          // record until it is reconciled, cleared or discarded, and a week is long enough.
          if ((item.state === 'unconfirmed' || item.state === 'error' || item.state === 'typed_not_submitted') && Date.parse(item.createdAt) < stale) {
            dropProvisional(item);
            changed = true; return false;
          }
          return true;
        }
        // A row claimed by another pending message is not this send's evidence.
        const claimed = new Set([...provisional.values()].filter(entry => entry.item.id !== item.id).map(entry => entry.claimed).filter((id): id is string => !!id));
        const landed = transcriptLanded(item, current.messages.filter(message => !claimed.has(message.id)));
        if (!landed && Date.now() - (sentAt.get(item.id) ?? 0) <= 8000) return true;
        sentAt.delete(item.id); changed = true; return false;
      });
      if (kept.length !== list.length) changed = true;
      if (kept.length) pending.set(agentId, kept); else pending.delete(agentId);
    }
    if (admittedIdentities.size) {
      const live = new Set(allPending().map(item => item.id));
      for (const id of admittedIdentities.keys()) if (!live.has(id)) admittedIdentities.delete(id);
    }
    if (changed) publishPending();
  }
  source.on('change', () => { reconcileUnconfirmed(); prunePending(); void drainPending(); });
  function originAllowed(origin: string | undefined, host: string) { return !origin || origin === `http://${host}` || origin === `https://${host}` || allowedOrigins.has(origin); }
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY');
    reply.header('Set-Cookie', 'bh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    if (!originAllowed(request.headers.origin, request.headers.host ?? '')) fail('请求来源未授权', 403);
    if (request.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
      if (request.url.split('?')[0] === '/api/auth') return;
      // A new device must be able to fetch the public root certificate before it
      // has logged in; the private key is never served.
      if (request.url.split('?')[0] === '/api/ca.crt') return;
      // The site route authenticates its own path ticket; an iframe cannot send headers.
      if (request.routeOptions?.url === '/api/projects/:id/site/:ticket/*') return;
      // Download tickets are short-lived and bound to one project; the browser navigates
      // to the URL directly so the file can stream to disk instead of page memory.
      if (request.routeOptions?.url === '/api/projects/:id/download/:ticket') return;
      if (!equal(request.headers.authorization ?? '', `Bearer ${token}`)) fail('请使用本地访问令牌登录', 401);
      if (!['GET', 'HEAD'].includes(request.method) && !equal(String(request.headers['x-csrf-token'] ?? ''), csrf)) fail('请求校验失败，请刷新后重试', 403);
    }
  });
  app.setErrorHandler((caught, _request, reply) => {
    const error = caught as Error & { statusCode?: number; expose?: boolean; code?: unknown };
    const status = error.statusCode ?? 500;
    const raw = error.message || '';
    const message = status < 500 || error.expose
      ? raw
      : /timed out|timeout/i.test(raw)
        ? '操作超时，请稍后重试。'
        : /disconnected|connection failed|socket/i.test(raw)
          ? '连接已断开，请稍后重试。'
          : '操作未完成，请稍后重试。';
    // Only our own stable codes cross the API; filesystem error codes stay internal.
    const answerCodes = new Set(['prompt_changed', 'not_waiting', 'request_id_reused', 'answer_not_supported', 'answer_unknown', 'session_mismatch', 'empty_selection']);
    const code = error.code === 'trust_required' || (typeof error.code === 'string' && answerCodes.has(error.code)) ? error.code : undefined;
    reply.code(status).send({ error: message, ...(code ? { code } : {}) });
  });
  // The workbench snapshot reaches several megabytes; phones on the LAN pay for every byte.
  app.addHook('onSend', async (request, reply, payload) => {
    if (!request.url.startsWith('/api/')) return payload;
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
    if (reply.getHeader('content-encoding')) return payload;
    if (!/^application\/json\b/.test(String(reply.getHeader('content-type') ?? ''))) return payload;
    const body = typeof payload === 'string' ? Buffer.from(payload) : payload;
    if (body.length < 1024) return payload;
    const encoding = preferredEncoding(request.headers['accept-encoding']);
    if (!encoding) return payload;
    const packed = await compress(body, encoding);
    reply.header('Content-Encoding', encoding).header('Vary', 'Accept-Encoding').header('Content-Length', packed.length);
    return packed;
  });
  app.post('/api/auth', async request => { if (!equal(text(object(request.body).token, 256), token)) fail('访问令牌不正确', 401); return { csrf }; });
  app.get('/api/ca.crt', async (_request, reply) => {
    if (!options.caCertPath) fail('当前没有可下载的根证书。', 404);
    let certificate: Buffer;
    try { certificate = await readFile(options.caCertPath); }
    catch { fail('当前没有可下载的根证书。', 404); }
    // `.crt` with this MIME type is what iOS, Android and Windows treat as an
    // installable certificate rather than a text file.
    return reply
      .header('Content-Type', 'application/x-x509-ca-cert')
      .header('Content-Disposition', 'attachment; filename="better-herdr-ca.crt"')
      .header('Cache-Control', 'no-cache')
      .send(certificate);
  });
  /**
   * A member surface names its run and member key. Resolve that claim from
   * run.json and the live snapshot before any agent/run route can admit a
   * message, type an answer, stop a turn, change a model or write an attachment.
   * The per-route expectedSession checks still re-run after a refresh and
   * inside the Agent lock; this closes the window where the roster was up to
   * one poll old and the pane had already been reused.
   */
  app.addHook('preHandler', async request => {
    const url = request.url;
    if (!url.startsWith('/api/agents/') && !url.startsWith('/api/runs/')) return;
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    const input = body as Record<string, unknown>;
    const runId = optionalText(input.runId, 128);
    const memberKey = optionalText(input.memberKey, 200);
    if (!runId && !memberKey) return;
    if (!runId || !memberKey) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    const claim = await resolveMemberClaim(runId, memberKey, snapshot(), teamRunsRoot);
    const expectedSession = optionalText(input.expectedSession, 4096);
    if (!claim || !sameSession(expectedSession, claim.session)) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    const params = request.params as Record<string, string> | undefined;
    if (url.startsWith('/api/agents/') && params?.id && params.id !== claim.agentId) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    if (url.startsWith('/api/runs/')) {
      const expectedAgentId = optionalText(input.expectedAgentId, 4096);
      if (!expectedAgentId || expectedAgentId !== claim.agentId) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    }
  });
  app.get('/api/session', async () => ({ csrf }));
  app.post('/api/logout', async () => ({ ok: true }));
  app.post('/api/events-ticket', async () => {
    for (const [key, expires] of tickets) if (expires <= Date.now()) tickets.delete(key);
    if (tickets.size >= 64) fail('实时连接请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex'); tickets.set(ticket, Date.now() + 30000); return { ticket };
  });
  app.get('/api/state', async () => { await source.refreshFresh(); return transportSnapshot(); });
  // The team belongs to the lead conversation, not to the caller: the lead Agent
  // is resolved from the live snapshot and members are bound by native session.
  app.get<{ Querystring: { agentId?: string } }>('/api/weeco/team', async request => {
    const lead = agent(request.query.agentId ?? '');
    return { team: await discoverTeam(lead, snapshot(), teamRunsRoot) };
  });
  // The roster polls; a member can be reused in between. Before the rail renders
  // a transcript, re-prove the pane still belongs to the member's recorded session.
  app.get<{ Querystring: { runId?: string; memberKey?: string; agentId?: string; expectedSession?: string } }>('/api/weeco/member', async request => {
    const runId = optionalText(request.query.runId, 128);
    const memberKey = optionalText(request.query.memberKey, 200);
    const agentId = optionalText(request.query.agentId, 200);
    const expectedSession = optionalText(request.query.expectedSession, 4096);
    if (!runId || !memberKey || !agentId || !expectedSession) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    // This check exists to prevent *reading* a reused pane's transcript, so it
    // must start from a freshly polled snapshot rather than the last cache.
    await ready();
    const claim = await resolveMemberClaim(runId, memberKey, snapshot(), teamRunsRoot);
    if (!claim || claim.agentId !== agentId || !sameSession(expectedSession, claim.session)) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    return { ok: true, agentId: claim.agentId, panelId: claim.panelId, projectId: claim.projectId };
  });
  app.get('/api/diagnostics', async () => ({ runtime: snapshot().runtime, capabilities, activeRuns: snapshot().runs.filter(r => ['running', 'queued'].includes(r.status)).length, node: process.version, version: VERSION, persistence: '界面偏好；已受理未投递消息（outbox.json）；无对话历史存储' }));
  /** Validate a full replacement list for the settings page. */
  async function rootList(value: unknown): Promise<string[]> {
    if (!Array.isArray(value)) fail('访问目录必须是字符串数组');
    if (value.length > 200) fail('访问目录最多 200 个');
    const roots: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string' || !item.length || item.length > 4096) fail('访问目录条目无效');
      let root: string;
      try { root = await canonicalDirectory(item); }
      catch (error) { fail(error instanceof Error ? error.message : '访问目录无效'); }
      if (!roots.some(existing => samePath(existing, root))) roots.push(root);
    }
    return roots;
  }
  /** Push proxy state, trust lists, and what the environment alone would use. */
  function settingsSnapshot() {
    const env = defaultPushProxy();
    return {
      previewScope: settings.settings.previewScope ?? 'project',
      pushProxy: settings.settings.pushProxy ?? '',
      pushProxyEnv: env ? `${env.host}:${env.port}` : '',
      trustedRoots: [...trustedRoots],
      previewRoots: [...previewRoots],
    };
  }
  app.get('/api/settings', async () => settingsSnapshot());
  app.patch('/api/settings', async request => {
    const body = object(request.body);
    // Partial updates: the settings page saves one section without clobbering the other.
    const scope = body.previewScope === undefined ? undefined : previewScope(body.previewScope);
    const proxy = body.pushProxy === undefined ? undefined : pushProxySetting(body.pushProxy);
    // Preview roots are a full replacement, independent of creation trust.
    const preview = body.previewRoots === undefined ? undefined : await rootList(body.previewRoots);
    const patch: AppSettings = {};
    if (scope) patch.previewScope = scope;
    // An explicit null removes the key, which restores the environment default.
    if (proxy !== undefined) patch.pushProxy = proxy ?? undefined;
    if (preview) patch.previewRoots = preview;
    if (Object.keys(patch).length) await settings.update(patch);
    if (preview) previewRoots = [...preview];
    // Applied in-process: the next notification uses it without a restart.
    if (proxy !== undefined) push.setProxy(proxy ? parsePushProxy(proxy) : defaultPushProxy());
    return settingsSnapshot();
  });
  // Trusted roots are added and removed one at a time; reading an existing
  // Herdr project never consults this list.
  app.post('/api/trusted-roots', async request => {
    const body = object(request.body);
    const path = text(body.path, 4096).trim();
    if (!path) fail('请提供要信任的目录');
    trustedRoots = await addTrustedRoot(trustedRoots, path);
    await settings.update({ trustedRoots });
    return { trustedRoots: [...trustedRoots] };
  });
  app.delete('/api/trusted-roots', async request => {
    const body = object(request.body);
    const path = text(body.path, 4096).trim();
    if (!path) fail('请提供要移除的目录');
    trustedRoots = await removeTrustedRoot(trustedRoots, path);
    await settings.update({ trustedRoots });
    return { trustedRoots: [...trustedRoots] };
  });
  // A probe proves the tunnel before the first real notification discovers it.
  app.post('/api/push/proxy/test', async () => {
    const proxy = effectivePushProxy();
    try {
      await probePushService('fcm.googleapis.com:443', proxy);
      return { ok: true, mode: proxy ? 'proxy' : 'direct', target: 'fcm.googleapis.com:443' };
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : String(caught);
      return { ok: false, mode: proxy ? 'proxy' : 'direct', target: 'fcm.googleapis.com:443', error: detail };
    }
  });
  // The public VAPID key is safe to hand out; the private key and subscription
  // endpoints stay server-side.
  app.get('/api/push/key', async () => push.available
    ? { available: true, publicKey: push.publicKey }
    : { available: false, publicKey: '', reason: push.reason });
  app.post('/api/push/subscribe', async request => {
    if (!push.available) fail(`推送暂不可用：${push.reason}`, 503);
    const subscription = parsePushSubscription(object(request.body));
    if (!subscription) fail('推送订阅无效', 400);
    await push.add(subscription);
    return { ok: true };
  });
  app.post('/api/push/test', async () => {
    if (!push.available) fail(`推送暂不可用：${push.reason}`, 503);
    return { ok: true, ...(await push.sendTest()) };
  });
  app.post('/api/push/unsubscribe', async request => {
    if (!push.available) fail(`推送暂不可用：${push.reason}`, 503);
    const body = object(request.body);
    const endpoint = text(body.endpoint, 4096).trim();
    if (!/^https:\/\//i.test(endpoint)) fail('推送订阅地址无效', 400);
    await push.remove(endpoint);
    return { ok: true };
  });
  app.post('/api/runtime/refresh', async () => {
    if (canRediscover) {
      const fresh = (await discoverRuntime()).capabilities;
      capabilities = fresh.map(cap => ({ ...cap, commands: [], supportsSubagents: false }));
      source.setCapabilities(capabilities);
    }
    await source.refreshFresh();
    return { capabilities, runtime: snapshot().runtime };
  });
  /** Read-only observe mirror counters; null means the runtime was disabled for this server. */
  app.get('/api/workspaces', async () => { await source.refreshFresh(); return { workspaces: source.workspaces() }; });
  // Browsing is unrestricted; the picker's sidebar asks /api/locations for
  // places, drives and volumes, and the trusted roots separately.
  app.get('/api/locations', async () => listLocations(trustedRoots));
  app.get<{ Querystring: { path?: string } }>('/api/directories', async request => listDirectories(request.query.path));
  app.post('/api/directories', async request => {
    const body = object(request.body);
    return createDirectory(text(body.path, 4096).trim(), text(body.name, 200), trustedRoots);
  });
  app.get<{ Querystring: { path?: string } }>('/api/project-info', async request => {
    const path = await resolveProjectPath(text(request.query.path, 4096).trim());
    const name = snapshot().projects.find(p => samePath(p.path, path))?.name || basename(path) || path;
    return { path, name };
  });
  function project(id: string) { const value = snapshot().projects.find(p => p.id === id); if (!value) fail('项目不存在或已关闭', 404); return value; }
  function session(id: string) { const value = snapshot().sessions.find(s => s.id === id); if (!value) fail('工作区不存在或已关闭', 404); return value; }
  function panel(id: string) { const value = snapshot().panels.find(p => p.id === id); if (!value) fail('对话不存在或已关闭', 404); return value; }
  function agent(id: string) { const value = snapshot().agents.find(a => a.id === id && !a.parentAgentId); if (!value) fail('Agent 不存在或已退出', 404); return value; }
  /**
   * Refuse a stale member surface against the cached snapshot before `ready()` can
   * refresh, call transport or write a file. The route checks again after the refresh
   * and once more inside the per-Agent lock.
   */
  function verifySessionClaim(agentId: string, expectedSession: string) {
    if (!expectedSession) return;
    verifyExpectedSession(expectedSession, agent(agentId).sessionId);
  }
  /** A stop names both the run's Agent and its native session; either mismatch is a stale view. */
  function verifyStopClaim(runAgentId: string, expectedAgentId: string, expectedSession: string) {
    if (expectedAgentId && runAgentId !== expectedAgentId) fail(SESSION_MISMATCH, 409, 'session_mismatch');
    verifyExpectedSession(expectedSession, snapshot().agents.find(item => item.id === runAgentId && !item.parentAgentId)?.sessionId);
  }
  /** Herdr run ids are `${agentId}:herdr-run:…`; a vanished run still names its owner. */
  function runAgentFromId(runId: string) {
    const marker = runId.indexOf(':herdr-run:');
    return marker > 0 ? runId.slice(0, marker) : '';
  }
  /** A project groups every session on one canonical checkout. */
  function sessionsOf(projectId: string) { return snapshot().sessions.filter(item => item.projectId === projectId); }
  /** The session an old project-scoped call should target: the active one, then the last used, then the newest. */
  function recentSession(projectId: string, preferred?: string): Session | undefined {
    const list = sessionsOf(projectId);
    if (!list.length) return undefined;
    if (preferred) { const match = list.find(item => item.id === preferred); if (match) return match; }
    const ui = preferences.ui;
    const active = ui.activePanelId ? snapshot().panels.find(item => item.id === ui.activePanelId && item.projectId === projectId) : undefined;
    if (active) { const match = list.find(item => item.id === active.sessionId); if (match) return match; }
    for (const panelId of Object.values(ui.lastPanels)) {
      const value = snapshot().panels.find(item => item.id === panelId);
      if (!value || value.projectId !== projectId) continue;
      const match = list.find(item => item.id === value.sessionId);
      if (match) return match;
    }
    return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt))[0];
  }
  /** Herdr's delete anchor must be a live linked worktree workspace, never a project id. */
  function worktreeAnchor(projectId: string, preference: 'linked' | 'source' = 'source') {
    const list = sessionsOf(projectId);
    if (!list.length) return undefined;
    const linked = list.find(item => source.sessionWorktree(item.id)?.isLinked);
    if (preference === 'linked') return linked ?? list[0];
    return list.find(item => !source.sessionWorktree(item.id)?.isLinked) ?? list[0];
  }
  /** A checkout path may be a symlink spelling; compare real paths, not strings. */
  async function canonicalOrSelf(value: string) {
    try { return await realpath(value); } catch { return resolve(value); }
  }
  /**
   * A purge deletes real files, so every target is resolved and vetted before
   * anything is closed. Paths come from Herdr's snapshot, never from the
   * request, and the obvious catastrophes are refused here instead of relying
   * on the confirmation UI: the home directory (or an ancestor), the app's own
   * data directory, and paths shared with another open project.
   */
  async function purgeDirectory(path: string): Promise<string> {
    if (!path) fail('项目没有可用目录，无法删除磁盘文件', 409);
    const canonical = await canonicalOrSelf(path);
    const info = await stat(canonical).catch(() => null);
    if (!info?.isDirectory()) fail('项目目录不存在或不是文件夹，无法删除磁盘文件', 409);
    const home = await canonicalOrSelf(homedir());
    if (isWithinRoot(canonical, home)) fail('不能删除主目录或其上级目录', 403);
    const dataDir = await canonicalOrSelf(options.dataDir);
    if (isWithinRoot(canonical, dataDir)) fail('不能删除包含应用数据的目录', 403);
    return canonical;
  }
  /**
   * A linked anchor can disappear externally while a sibling session keeps the project
   * on screen. Find the checkout in `worktree list` and reopen its anchor before the
   * sibling → remove sequence; a failed reopen must leave every session untouched.
   * Reopening never passes a label, so an already-open workspace keeps its name.
   */
  async function rebuildWorktreeAnchor(owner: Project): Promise<Session> {
    const listing = await transport.call<any>('worktree.list', { cwd: owner.path }).catch(worktreeFailure);
    const wanted = await canonicalOrSelf(owner.path);
    let entry: Record<string, unknown> | undefined;
    for (const raw of Array.isArray(listing?.worktrees) ? listing.worktrees : []) {
      const item = plainObject(raw);
      const path = cleanText(item.path);
      if (!path || item.is_linked_worktree !== true) continue;
      if (await canonicalOrSelf(path) === wanted) { entry = item; break; }
    }
    if (!entry) fail('这个项目不是 Worktree 工作区', 409);
    // Reuse the source checkout's workspace so worktree.open cannot create one implicitly.
    const repoKey = cleanText(plainObject(listing?.source).repo_key) || owner.worktree?.repoKey || '';
    const sourceProject = snapshot().projects.find(item => repoKey && item.worktree?.repoKey === repoKey && !item.worktree.isLinked);
    const sourceSession = sourceProject ? worktreeAnchor(sourceProject.id, 'source') : undefined;
    const opened = await transport.call<any>('worktree.open', {
      ...(sourceSession ? { workspace_id: sourceSession.id } : { cwd: owner.path }),
      path: cleanText(entry.path),
      ...(cleanText(entry.branch) ? { branch: cleanText(entry.branch) } : {}),
      focus: false,
    }).catch(worktreeFailure);
    await source.refreshFresh();
    const id = opened?.workspace?.workspace_id;
    if (typeof id !== 'string' || !source.sessionWorktree(id)?.isLinked) fail('Herdr 无法重新打开这个 Worktree，请稍后重试', 409);
    return session(id);
  }
  /** Path lookup for POST /api/projects: the id is derived from the canonical checkout. */
  function projectForPath(path: string) {
    return snapshot().projects.find(item => samePath(item.path, path)) ?? snapshot().projects.find(item => item.id === projectIdForPath(path));
  }
  /**
   * Herdr removes a closed workspace and its panes without per-pane close events, so the
   * workbench has to drop everything it kept for those panels itself. Closing a project,
   * an archived group and a removed Worktree all land here so the three cannot drift.
   */
  async function closePanels(tabIds: Set<string>) {
    let dropped = false;
    const current = snapshot();
    // A closed tab takes its browser-pane mirrors and plain terminals with it.
    for (const pane of [...current.browserPanes, ...current.terminalPanes].filter(item => tabIds.has(item.panelId))) {
      terminalSessions.close(pane.id);
      for (const mirror of [...paneMirrors]) if (mirror.paneId === pane.id) mirror.stop();
      for (const [key, entry] of browserPaneTickets) if (entry.paneId === pane.id) browserPaneTickets.delete(key);
      for (const [key, entry] of terminalTickets) if (entry.paneId === pane.id) terminalTickets.delete(key);
    }
    for (const item of current.agents.filter(entry => tabIds.has(entry.panelId))) {
      terminalSessions.close(item.id);
      for (const [key, entry] of terminalTickets) if (entry.paneId === item.id) terminalTickets.delete(key);
      source.clearAgentConfig(item.id);
      pendingConfigSessions.delete(item.id);
      for (const message of pending.get(item.id) ?? []) sentAt.delete(message.id);
      if (pending.delete(item.id)) dropped = true;
    }
    if (dropped) publishPending();
  }
  /** Herdr refuses to close a main workspace while its linked Worktrees are open. */
  async function closeWorkspaceGroup(workspaceId: string, closeGroup: boolean) {
    try {
      await transport.call('workspace.close', { workspace_id: workspaceId, close_group: closeGroup });
    } catch (error) {
      if (error instanceof HerdrClientError && error.code === 'workspace_group_close_required') fail(worktreeErrors.workspace_group_close_required!, 409);
      throw error;
    }
  }
  /** Archive mirrors the sidebar's grouping: the main project plus every open linked Worktree of its repo. */
  function projectGroup(owner: Project): Project[] {
    const repoKey = owner.worktree?.repoKey;
    if (!repoKey) return [owner];
    return [owner, ...snapshot().projects.filter(item => item.id !== owner.id && item.worktree?.repoKey === repoKey && item.worktree.isLinked)];
  }
  /**
   * Close every workspace the sidebar treats as one project. A group with linked
   * Worktrees must close in one Herdr call; otherwise each session closes alone,
   * which is also the scope a plain project close has always used.
   */
  async function closeProjectWorkspaces(owner: Project, targets: Set<string>, group: boolean) {
    if (group) {
      const members = snapshot().projects.filter(item => targets.has(item.id));
      const anchorProject = members.find(item => item.worktree && !item.worktree.isLinked) ?? owner;
      const anchor = worktreeAnchor(anchorProject.id, 'source');
      if (!anchor) fail('项目下没有可用的工作区', 409);
      await closeWorkspaceGroup(anchor.id, true);
      return;
    }
    // A session close must not silently widen to the repository group.
    for (const item of snapshot().sessions.filter(s => targets.has(s.projectId))) await closeWorkspaceGroup(item.id, false);
  }
  async function ready() { await source.refreshFresh(); if (snapshot().runtime.status !== 'ready') fail('Herdr 尚未连接，请确认 Herdr 正在运行', 503); }
  /**
   * Queue admission never talks to Herdr: delivery runs later in `drainPending`. Waiting for a
   * full refresh there held Enter for one to three seconds before the message reached the queue,
   * while the composer had already cleared. The 750 ms poll is fresh enough for the status check.
   */
  function readyForQueue() { if (snapshot().runtime.status !== 'ready') fail('Herdr 尚未连接，请确认 Herdr 正在运行', 503); }
  app.post('/api/projects', async request => {
    // Resolve the path first: an existing Herdr project is readable regardless
    // of trust, and only a new workspace needs a trusted root.
    const path = await resolveProjectPath(text(object(request.body).path, 4096).trim()); await ready();
    const existing = projectForPath(path);
    if (existing) {
      const target = recentSession(existing.id);
      const tab = target ? (snapshot().panels.find(p => p.id === preferences.ui.lastPanels[target.id]) ?? snapshot().panels.find(p => p.sessionId === target.id)) : undefined;
      if (target) await source.updateUi({ ...(tab ? { activePanelId: tab.id, lastPanels: { [target.id]: tab.id } } : {}), activeSessionId: target.id });
      return { project: existing, session: target, panel: tab };
    }
    if (!(await isTrusted(path, trustedRoots))) fail(TRUST_REQUIRED, 409, 'trust_required');
    const created = await transport.call<any>('workspace.create', { cwd: path, label: basename(path), focus: false });
    source.rememberRootPane(created?.tab?.tab_id, created?.root_pane?.pane_id ?? created?.pane?.pane_id);
    await source.refreshFresh();
    const createdSession = session(created.workspace.workspace_id), value = project(createdSession.projectId), tab = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: tab.id, activeSessionId: createdSession.id, lastPanels: { [createdSession.id]: tab.id }, collapsed: preferences.ui.collapsed.filter(id => id !== value.id) });
    return { project: value, session: createdSession, panel: tab };
  });
  /** A newly created or opened worktree always becomes the active panel. */
  async function enterWorktree(created: any) {
    await source.refreshFresh();
    const value = session(created?.workspace?.workspace_id), owner = project(value.projectId), tab = panel(created?.tab?.tab_id ?? created?.root_pane?.tab_id);
    await source.updateUi({ activePanelId: tab.id, activeSessionId: value.id, lastPanels: { [value.id]: tab.id }, collapsed: preferences.ui.collapsed.filter(id => id !== owner.id) });
    return { project: owner, session: value, panel: tab };
  }
  app.get<{ Params: { id: string } }>('/api/projects/:id/worktrees', async request => {
    await ready(); const owner = project(request.params.id);
    const anchor = worktreeAnchor(owner.id); if (!anchor) fail('项目下没有可用的工作区', 409);
    const result = await transport.call<any>('worktree.list', { workspace_id: anchor.id }).catch(worktreeFailure);
    const worktrees = (Array.isArray(result?.worktrees) ? result.worktrees : []).map((item: unknown) => worktreeSummary(item)).filter((item: WorktreeSummary | null): item is WorktreeSummary => Boolean(item));
    const { branches, current } = await gitBranches(owner.path);
    return {
      worktrees, branches, currentBranch: current,
      repoName: cleanText(result?.source?.repo_name) || owner.worktree?.repoName || owner.name,
      repoRoot: cleanText(result?.source?.repo_root) || owner.worktree?.repoRoot || '',
    } satisfies WorktreeListing;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/worktrees', async request => {
    await ready(); const owner = project(request.params.id), body = object(request.body);
    const anchor = worktreeAnchor(owner.id); if (!anchor) fail('项目下没有可用的工作区', 409);
    const branch = optionalText(body.branch, 200), base = optionalText(body.base, 200);
    const label = optionalText(body.label, 120), destination = expandHome(optionalText(body.path, 4096));
    if (branch && !(await validBranchName(owner.path, branch))) fail('分支名称无效');
    if (destination) {
      if (!isAbsolute(destination)) fail('Worktree 目录必须是绝对路径');
      // The checkout does not exist yet, so only containment is checked here;
      // the trusted roots are already canonical.
      if (!(await isTrusted(destination, trustedRoots))) fail(TRUST_REQUIRED, 409, 'trust_required');
    }
    // pass the source workspace explicitly, otherwise Herdr creates an extra
    // source-checkout workspace just because `--cwd` has none.
    const created = await transport.call<any>('worktree.create', {
      workspace_id: anchor.id, branch: branch || null, base: base || null,
      path: destination || null, label: label || null, focus: false,
    }).catch(worktreeFailure);
    return enterWorktree(created);
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/worktrees/open', async request => {
    await ready(); const owner = project(request.params.id), body = object(request.body);
    const anchor = worktreeAnchor(owner.id); if (!anchor) fail('项目下没有可用的工作区', 409);
    const destination = expandHome(optionalText(body.path, 4096)), branch = optionalText(body.branch, 200);
    if (!destination && !branch) fail('请选择一个 Worktree');
    if (destination) {
      if (!isAbsolute(destination)) fail('Worktree 目录必须是绝对路径');
      if (!(await isTrusted(destination, trustedRoots))) fail(TRUST_REQUIRED, 409, 'trust_required');
    }
    const opened = await transport.call<any>('worktree.open', {
      workspace_id: anchor.id, path: destination || null, branch: branch || null, focus: false,
    }).catch(worktreeFailure);
    return enterWorktree(opened);
  });
  app.delete<{ Params: { id: string } }>('/api/projects/:id/worktree', async request => {
    await ready(); const owner = project(request.params.id), body = plainObject(request.body);
    if (snapshot().projects.length <= 1) fail('至少保留一个项目');
    let anchor = worktreeAnchor(owner.id, 'linked');
    // The linked anchor can be closed externally while a sibling session keeps the
    // project visible. Rebuild it first; a failed rebuild must not close any sibling.
    if (!anchor || !source.sessionWorktree(anchor.id)?.isLinked) {
      if (owner.worktree && !owner.worktree.isLinked) fail('这个项目不是 Worktree 工作区');
      anchor = await rebuildWorktreeAnchor(owner);
    }
    // The sibling sessions on this checkout must be closed first: Herdr removes only the
    // anchor workspace and leaves those pointing at a deleted directory.
    for (const sibling of sessionsOf(owner.id)) {
      if (sibling.id === anchor.id) continue;
      await transport.call('workspace.close', { workspace_id: sibling.id });
    }
    const removed = await transport.call<any>('worktree.remove', { workspace_id: anchor.id, force: body.force === true }).catch(worktreeFailure);
    // The same cleanup a closed tab/project performs, because Herdr removes the
    // workspace and its panes without individual close events.
    await closePanels(new Set(snapshot().panels.filter(item => item.projectId === owner.id).map(item => item.id)));
    await source.refreshFresh();
    return { ok: true, path: cleanText(removed?.path) || owner.path };
  });
  /** A project's name is a local display alias; the checkout path and Herdr stay untouched. */
  app.patch<{ Params: { id: string } }>('/api/projects/:id', async request => {
    await ready();
    const owner = project(request.params.id);
    const raw = object(request.body).name;
    if (typeof raw !== 'string') fail('项目名称无效', 400);
    const name = raw.trim();
    if (!name) fail('项目名称不能为空', 400);
    if (name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) fail('项目名称最多 80 个字符，且不能包含控制字符', 400);
    await source.updateUi({ projectAliases: { [owner.id]: name } });
    return { project: project(owner.id) };
  });
  /** The workspace label is the session name; a project name is its checkout folder or a local alias. */
  app.patch<{ Params: { id: string } }>('/api/sessions/:id', async request => {
    await ready();
    const owner = session(request.params.id);
    const raw = object(request.body).name;
    if (typeof raw !== 'string') fail('工作区名称无效', 400);
    const name = raw.trim();
    if (!name) fail('工作区名称不能为空', 400);
    if (name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) fail('工作区名称最多 80 个字符，且不能包含控制字符', 400);
    try {
      await source.renameSession(owner.id, name);
    } catch (error) {
      if (error instanceof HerdrClientError) {
        if (error.code === 'workspace_not_found' || error.code === 'not_found') fail('工作区不存在或已关闭', 404);
        if (error.code === 'timeout' || error.code === 'closed' || error.code === 'protocol_error') {
          fail('Herdr 连接已中断，改名结果未确认；请刷新后检查名称。', 503);
        }
        fail('Herdr 无法重命名这个工作区，请稍后重试。', 409);
      }
      throw error;
    }
    return { session: session(owner.id) };
  });
  app.patch<{ Params: { id: string } }>('/api/panels/:id', async request => {
    await ready();
    const owner = panel(request.params.id);
    const raw = object(request.body).name;
    if (typeof raw !== 'string') fail('对话名称无效', 400);
    const name = raw.trim();
    if (!name) fail('对话名称不能为空', 400);
    if (name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) fail('对话名称最多 80 个字符，且不能包含控制字符', 400);
    try {
      await transport.call('tab.rename', { tab_id: owner.id, label: name });
    } catch (error) {
      if (error instanceof HerdrClientError) {
        if (error.code === 'workspace_not_found' || error.code === 'tab_not_found' || error.code === 'not_found') fail('对话不存在或已关闭', 404);
        fail('Herdr 无法重命名这个对话，请稍后重试。', 409);
      }
      throw error;
    }
    await source.refreshFresh();
    return { panel: panel(owner.id) };
  });
  app.post('/api/sessions', async request => {
    const body = object(request.body); await ready();
    // A new session is a new workspace on the same checkout; the path form also
    // covers "open this folder" without a project row.
    const rawPath = optionalText(body.path, 4096);
    const requested = typeof body.projectId === 'string' ? project(body.projectId) : undefined;
    const path = rawPath ? await resolveProjectPath(expandHome(rawPath)) : requested?.path;
    // Both forms may arrive together; they must name the same checkout, never two.
    if (rawPath && requested && !samePath(requested.path, path!) && projectIdForPath(path!) !== requested.id) fail('项目与工作区路径不一致', 409);
    if (!path) fail(requested ? '项目没有可用目录，无法新建工作区' : '缺少项目路径或项目', requested ? 409 : 400);
    const owner = requested ?? projectForPath(path);
    if (!(await isTrusted(path, trustedRoots))) fail(TRUST_REQUIRED, 409, 'trust_required');
    const created = await transport.call<any>('workspace.create', { cwd: path, label: optionalText(body.label, 120) || owner?.name || basename(path), focus: false });
    source.rememberRootPane(created?.tab?.tab_id, created?.root_pane?.pane_id ?? created?.pane?.pane_id);
    await source.refreshFresh();
    const value = session(created.workspace.workspace_id), parent = project(value.projectId), tab = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: tab.id, activeSessionId: value.id, lastPanels: { [value.id]: tab.id }, collapsed: preferences.ui.collapsed.filter(id => id !== parent.id) });
    return { project: parent, session: value, panel: tab };
  });
  app.post<{ Params: { id: string } }>('/api/sessions/:id/focus', async request => {
    await ready(); const owner = session(request.params.id);
    await transport.call('workspace.focus', { workspace_id: owner.id });
    const tab = snapshot().panels.find(item => item.sessionId === owner.id);
    if (tab) await source.updateUi({ activePanelId: tab.id, activeSessionId: owner.id, lastPanels: { [owner.id]: tab.id } });
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async request => {
    await ready(); const owner = session(request.params.id), body = plainObject(request.body);
    const tabIds = new Set(snapshot().panels.filter(item => item.sessionId === owner.id).map(item => item.id));
    if (snapshot().agents.some(a => tabIds.has(a.panelId) && ['running', 'queued'].includes(a.status)) && body.force !== true) fail('这个工作区中有 Agent 正在运行，关闭会终止其中的进程，请先确认', 409);
    try {
      await closeWorkspaceGroup(owner.id, false);
    } catch (error) {
      // A session close never silently widens into a repository-group close.
      if (error instanceof HerdrClientError) {
        if (error.code === 'workspace_not_found' || error.code === 'not_found') fail('工作区不存在或已关闭', 404);
        if (error.code === 'confirmation_required') fail('这个工作区属于一个 Worktree 组，请先关闭整组或删除 Worktree。', 409);
      }
      throw error;
    }
    await closePanels(tabIds);
    await source.refreshFresh();
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/sessions/:id/panels', async request => {
    await ready(); const owner = session(request.params.id), body = plainObject(request.body);
    const label = optionalText(body.label, 120);
    const created = await transport.call<any>('tab.create', { workspace_id: owner.id, cwd: source.sessionPath(owner.id) || null, label: label || null, focus: false });
    source.rememberRootPane(created?.tab?.tab_id, created?.root_pane?.pane_id ?? created?.pane?.pane_id);
    await source.refreshFresh();
    const value = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: value.id, activeSessionId: owner.id, lastPanels: { [owner.id]: value.id }, collapsed: preferences.ui.collapsed.filter(id => id !== owner.projectId) });
    return value;
  });
  /**
   * Compatibility route while the client moves to `/api/sessions/:id/panels`:
   * it only creates a tab in one of the project's sessions, never a split.
   */
  app.post<{ Params: { id: string } }>('/api/projects/:id/panels', async request => {
    await ready(); const owner = project(request.params.id);
    const ownerSession = recentSession(owner.id, typeof object(request.body).sessionId === 'string' ? String(object(request.body).sessionId) : undefined);
    if (!ownerSession) fail('项目下没有可用的工作区', 409);
    const created = await transport.call<any>('tab.create', { workspace_id: ownerSession.id, cwd: source.sessionPath(ownerSession.id) || null, label: optionalText(object(request.body).label, 120) || null, focus: false });
    source.rememberRootPane(created?.tab?.tab_id, created?.root_pane?.pane_id ?? created?.pane?.pane_id);
    await source.refreshFresh(); const value = panel(created.tab.tab_id);
    await source.updateUi({ activePanelId: value.id, activeSessionId: ownerSession.id, lastPanels: { [ownerSession.id]: value.id }, collapsed: preferences.ui.collapsed.filter(id => id !== owner.id) }); return value;
  });
  // The mirror is read-only; "view in terminal" asks Herdr to focus the owning tab.
  app.post<{ Params: { id: string } }>('/api/panels/:id/focus', async request => {
    await ready(); const tab = panel(request.params.id);
    await transport.call('tab.focus', { tab_id: tab.id });
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/panels/:id', async request => {
    await ready(); const tab = panel(request.params.id), body = plainObject(request.body);
    // Contract: closing the last tab deletes the whole workspace and kills its
    // processes, while `tab.close` still answers ok. Refuse before calling it.
    if (snapshot().panels.filter(item => item.sessionId === tab.sessionId).length <= 1) fail('这是工作区的最后一个对话，请关闭工作区', 409);
    const agents = snapshot().agents.filter(agent => agent.panelId === tab.id);
    if (agents.some(agent => ['running', 'queued'].includes(agent.status)) && body.force !== true) fail('这个对话中的 Agent 正在运行，关闭会终止其中的进程，请先确认', 409);
    await transport.call('tab.close', { tab_id: tab.id });
    await closePanels(new Set([tab.id]));
    await source.refreshFresh();
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/projects/:id', async request => {
    await ready(); const owner = project(request.params.id); const body = plainObject(request.body);
    const purge = body.purge === true;
    if (purge && owner.worktree?.isLinked) fail('Worktree 工作区请用「关闭并删除磁盘目录」', 409);
    const repoKey = owner.worktree?.repoKey;
    // A purge cleans the whole checkout group: deleting the main clone while a
    // linked Worktree stays open would leave Herdr pointing at missing files.
    const group = purge
      ? Boolean(repoKey && snapshot().projects.some(item => item.id !== owner.id && item.worktree?.isLinked && item.worktree.repoKey === repoKey))
      : body.group === true;
    const targets = group && repoKey
      ? new Set(snapshot().projects.filter(item => item.worktree?.repoKey === repoKey).map(item => item.id))
      : new Set([owner.id]);
    if (snapshot().projects.length <= targets.size) fail('至少保留一个项目');
    const tabIds = new Set(snapshot().panels.filter(p => targets.has(p.projectId)).map(p => p.id));
    if (snapshot().agents.some(a => tabIds.has(a.panelId) && ['running', 'queued'].includes(a.status)) && body.force !== true) fail('项目中有 Agent 正在运行，关闭会终止其中的进程，请先确认', 409);
    // Vet every directory before closing anything: a refused purge must leave
    // the project and its files exactly where they were.
    const purgeTargets: string[] = [];
    if (purge) {
      const shared = await Promise.all(snapshot().projects.filter(item => !targets.has(item.id) && item.path).map(item => canonicalOrSelf(item.path)));
      const directories = await Promise.all([...new Set(snapshot().projects.filter(item => targets.has(item.id)).map(item => item.path))].map(purgeDirectory));
      for (const directory of directories) {
        if (shared.some(path => isWithinRoot(directory, path))) fail('这个项目的目录中还包含其他项目，不能删除', 409);
        if (!purgeTargets.includes(directory)) purgeTargets.push(directory);
      }
    }
    // Only an explicit group close uses close_group; it closes the worktree group but
    // never deletes a checkout. A session close never widens to the repository group.
    await closeProjectWorkspaces(owner, targets, group);
    await closePanels(tabIds);
    // A purge must not stop one step short: the workspaces are already closed,
    // so a slow snapshot should not leave the files behind with no row to retry.
    try { await source.refreshFresh(); } catch (error) { if (!purge) throw error; }
    if (purge) {
      // Deepest first: a nested Worktree goes before the clone that contains it.
      for (const directory of purgeTargets.sort((a, b) => b.length - a.length)) {
        try {
          await rm(directory, { recursive: true, force: false, maxRetries: 2 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
          const code = (error as NodeJS.ErrnoException)?.code;
          fail(`项目已关闭，但删除磁盘目录失败：${directory}${code ? `（${code}）` : ''}`, 500);
        }
      }
      return { ok: true, removed: purgeTargets };
    }
    return { ok: true };
  });
  /**
   * Archiving closes the project's whole workspace group and keeps a record of
   * what was open. Files stay on disk; restore recreates the workspaces from the
   * record instead of resuming the Agents that were terminated here.
   */
  app.post<{ Params: { id: string } }>('/api/projects/:id/archive', async request => {
    await ready();
    const owner = project(request.params.id);
    const body = plainObject(request.body);
    if (owner.worktree?.isLinked) fail('请归档主项目', 409);
    if (!owner.path) fail('项目没有可用目录，无法归档', 409);
    const members = projectGroup(owner);
    const targets = new Set(members.map(item => item.id));
    const group = members.some(item => item.worktree?.isLinked);
    const tabIds = new Set(snapshot().panels.filter(item => targets.has(item.projectId)).map(item => item.id));
    if (snapshot().agents.some(a => tabIds.has(a.panelId) && ['running', 'queued'].includes(a.status)) && body.force !== true) {
      fail('归档会关闭项目中的工作区并终止正在运行的 Agent，请先确认', 409);
    }
    // Sessions are recorded per checkout: the main checkout plus every linked Worktree.
    // Titles are ordered by creation (then id) so a stale restore recreates them in a
    // stable order even when several sessions share a title.
    const titlesFor = (projectId: string) => snapshot().sessions
      .filter(item => item.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(item => item.title);
    const checkoutGroups = members.map(item => ({ project: item, sessions: titlesFor(item.id) }));
    const record: ArchivedProject = {
      id: randomUUID(), name: owner.name, path: owner.path, archivedAt: new Date().toISOString(),
      // Legacy `sessions` stays the tab count; new clients read `sessionCount`.
      sessions: tabIds.size,
      sessionCount: checkoutGroups.reduce((count, groupSize) => count + groupSize.sessions.length, 0),
      checkouts: checkoutGroups.map(groupSize => ({ path: groupSize.project.path, sessions: groupSize.sessions })),
      worktrees: checkoutGroups.filter(groupSize => groupSize.project.id !== owner.id).map(groupSize => ({
        path: groupSize.project.path, name: groupSize.project.name, sessions: groupSize.sessions,
      })),
    };
    // Record first: it is what lets restore recreate the sessions once they are
    // closed below. A failed close rolls the preference back so a running
    // project is never hidden by an archive that did not happen.
    const previous = preferences.ui.archivedProjects;
    const replaced = previous.find(item => samePath(item.path, record.path));
    await source.updateUi({ archivedProjects: [record, ...previous.filter(item => !samePath(item.path, record.path))] });
    try {
      await closeProjectWorkspaces(owner, targets, group);
    } catch (error) {
      const rollback = preferences.ui.archivedProjects.flatMap(item => item.id === record.id ? (replaced ? [replaced] : []) : [item]);
      await source.updateUi({ archivedProjects: rollback }).catch(() => undefined);
      throw error;
    }
    await closePanels(tabIds);
    // The workspaces are gone; a slow snapshot must not turn a completed archive
    // into an error the user would try to repeat on a row that no longer exists.
    await source.refreshFresh().catch(() => undefined);
    return { archived: record };
  });
  /** Restore reuses a still-open workspace (legacy records) or recreates the recorded sessions. */
  app.post<{ Params: { id: string } }>('/api/archive/:id/restore', async request => {
    // Look the record up before any refresh so a restore always starts from a real record.
    const record = source.snapshot().ui.archivedProjects.find(item => item.id === request.params.id);
    if (!record) fail('归档记录不存在', 404);
    if (restoringArchives.has(record.id)) fail('这个归档项目正在恢复，请稍候', 409);
    restoringArchives.add(record.id);
    try {
      await ready();
      // Legacy records left the workspace running: unhide it without touching Herdr.
      const existing = projectForPath(record.path);
      if (existing) {
        const ownerSession = recentSession(existing.id);
        const tab = ownerSession ? (snapshot().panels.find(item => item.id === preferences.ui.lastPanels[ownerSession.id]) ?? snapshot().panels.find(item => item.sessionId === ownerSession.id)) : undefined;
        await source.updateUi({
          // Read the list at the write point: another client may have archived or
          // removed records while this restore was awaiting.
          archivedProjects: preferences.ui.archivedProjects.filter(item => item.id !== record.id),
          ...(ownerSession ? { activeSessionId: ownerSession.id } : {}),
          ...(tab && ownerSession ? { activePanelId: tab.id, lastPanels: { [ownerSession.id]: tab.id } } : {}),
          collapsed: preferences.ui.collapsed.filter(id => id !== existing.id),
        });
        return { project: existing, session: ownerSession, panel: tab, failedWorktrees: [] };
      }
      const path = await resolveProjectPath(record.path).catch(() => fail('项目目录不存在或无法访问，请检查路径后重试', 409));
      if (!(await isTrusted(path, trustedRoots))) fail(TRUST_REQUIRED, 409, 'trust_required');
      const failedWorktrees: { name: string; path: string; error: string }[] = [];
      const failedCheckouts: { path: string; error: string }[] = [];
      const createdIds: string[] = [];
      const messageOf = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
      const createError = (error: unknown) => messageOf(error, '无法创建工作区');
      const worktreeError = (error: unknown) => error instanceof HerdrClientError
        ? worktreeErrors[error.code] ?? 'Herdr 无法打开这个 Worktree，请检查目录后重试。'
        : messageOf(error, '无法打开这个 Worktree');
      const createSession = async (cwd: string, title: string) => {
        const label = title.trim() || basename(cwd) || '新工作区';
        const created = await transport.call<any>('workspace.create', { cwd, label, focus: false });
        createdIds.push(String(created.workspace.workspace_id));
        return String(created.workspace.workspace_id);
      };

      let restoredSession: Session;
      if (record.checkouts?.length) {
        // New record: recreate the recorded sessions per checkout. The first main session
        // is the project anchor; a linked checkout reopens one anchor and adds the rest.
        const main = record.checkouts.find(item => samePath(item.path, record.path) || samePath(item.path, path)) ?? { path: record.path, sessions: [] };
        const mainTitles = main.sessions.length ? main.sessions : [record.name || basename(path)];
        let anchorId = '';
        try { anchorId = await createSession(path, mainTitles[0]); }
        catch { fail('无法恢复这个项目，请检查 Herdr 连接后重试', 503); }
        let mainFailure = '';
        for (const title of mainTitles.slice(1)) {
          try { await createSession(path, title); }
          catch (error) { mainFailure ||= createError(error); }
        }
        if (mainFailure) failedCheckouts.push({ path: main.path, error: mainFailure });
        for (const checkout of record.checkouts) {
          if (checkout === main || samePath(checkout.path, main.path)) continue;
          let worktreePath: string;
          try {
            worktreePath = await resolveProjectPath(checkout.path);
            if (!(await isTrusted(worktreePath, trustedRoots))) throw new Error(TRUST_REQUIRED);
          } catch (error) {
            const message = createError(error);
            failedCheckouts.push({ path: checkout.path, error: message });
            failedWorktrees.push({ name: basename(checkout.path), path: checkout.path, error: message });
            continue;
          }
          const titles = checkout.sessions.length ? checkout.sessions : [basename(worktreePath) || '新工作区'];
          let failure = '';
          try {
            // The anchor accounts for the checkout's first session. No label is passed, so an
            // already-open workspace keeps its name.
            const opened = await transport.call<any>('worktree.open', { workspace_id: anchorId, path: worktreePath, focus: false });
            if (typeof opened?.workspace?.workspace_id === 'string') createdIds.push(opened.workspace.workspace_id);
            for (const title of titles.slice(1)) await createSession(worktreePath, title);
          } catch (error) {
            failure = worktreeError(error);
          }
          if (failure) {
            failedCheckouts.push({ path: checkout.path, error: failure });
            failedWorktrees.push({ name: basename(checkout.path), path: checkout.path, error: failure });
          }
        }
        await source.refreshFresh();
        restoredSession = session(anchorId);
      } else {
        // Legacy record: one workspace plus the recorded Worktrees, exactly as before.
        let created: any;
        try {
          created = await transport.call<any>('workspace.create', { cwd: path, label: record.name || basename(path), focus: false });
        } catch {
          fail('无法恢复这个项目，请检查 Herdr 连接后重试', 503);
        }
        createdIds.push(created.workspace.workspace_id);
        for (const worktree of record.worktrees) {
          try {
            const worktreePath = await resolveProjectPath(worktree.path).catch(() => { throw new Error('目录不存在或无法访问'); });
            if (!(await isTrusted(worktreePath, trustedRoots))) throw new Error(TRUST_REQUIRED);
            await transport.call('worktree.open', { workspace_id: created.workspace.workspace_id, path: worktreePath, focus: false });
          } catch (error) {
            failedWorktrees.push({ name: worktree.name, path: worktree.path, error: worktreeError(error) });
          }
        }
        await source.refreshFresh();
        restoredSession = session(created.workspace.workspace_id);
      }
      const restored = project(restoredSession.projectId);
      const tab = snapshot().panels.find(item => item.sessionId === restoredSession.id);
      const restoredSessions = createdIds.flatMap(id => {
        const value = snapshot().sessions.find(item => item.id === id);
        return value ? [value] : [];
      });
      // Same write-point read: a record archived or removed during the awaits above must survive.
      await source.updateUi({
        archivedProjects: preferences.ui.archivedProjects.filter(item => item.id !== record.id),
        ...(tab ? { activePanelId: tab.id } : {}), activeSessionId: restoredSession.id,
        ...(tab ? { lastPanels: { [restoredSession.id]: tab.id } } : {}),
        collapsed: preferences.ui.collapsed.filter(id => id !== restored.id),
      });
      return {
        project: restored, session: restoredSession, panel: tab, failedWorktrees,
        ...(record.checkouts?.length ? { sessions: restoredSessions, failedCheckouts } : {}),
      };
    } finally {
      restoringArchives.delete(record.id);
    }
  });
  /** Forgetting an archive entry is preference-only: no Herdr call and no disk access. */
  app.delete<{ Params: { id: string } }>('/api/archive/:id', async request => {
    const archivedProjects = preferences.ui.archivedProjects;
    if (!archivedProjects.some(item => item.id === request.params.id)) fail('归档记录不存在', 404);
    await source.updateUi({ archivedProjects: archivedProjects.filter(item => item.id !== request.params.id) });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/panels/:id/agents', async request => {
    await ready(); const tab = panel(request.params.id), owner = project(tab.projectId), body = object(request.body), kind = text(body.kind, 50);
    const cap = capabilities.find(c => c.kind === kind); if (!cap?.available) fail(cap?.reason || '这个 Agent 当前不可用', 503);
    const model = body.model === undefined || body.model === '' ? '' : text(body.model, 256);
    const reasoning = body.reasoning === undefined || body.reasoning === '' ? '' : text(body.reasoning, 32);
    const rawPermissionMode = body.permissionMode === undefined || body.permissionMode === '' ? undefined : text(body.permissionMode, 40);
    if (rawPermissionMode !== undefined) {
      if (kind !== 'claude') fail('只有 Claude Code 支持权限模式');
      if (!isClaudePermissionMode(rawPermissionMode)) fail('无效的权限模式');
    }
    const permissionMode = rawPermissionMode as ClaudePermissionMode | undefined;
    if (model && !cap.models.some(item => item.id === model)) fail('这个模型不在本机 CLI 的模型列表中');
    if (reasoning && !cap.reasoning.includes(reasoning)) fail('这个思考强度不在本机 CLI 的选项中');
    const args: string[] = permissionModeArgs(kind, permissionMode);
    if (model) args.push('--model', model);
    if (reasoning) {
      if (kind === 'claude') args.push('--effort', reasoning);
      else if (kind === 'codex') args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
      else args.push('--thinking', reasoning);
    }
    if (startingAgents.has(tab.id)) fail('正在当前对话启动 Agent，请稍候', 409);
    startingAgents.add(tab.id);
    try {
      // A new conversation starts its Agent in the tab's root pane only; `split: true`
      // is the explicit split path and is never used by the new-conversation flow.
      const browserPaneIds = new Set(snapshot().browserPanes.map(item => item.id));
      const tabPanes = source.raw?.panes.filter(item => item.tab_id === tab.id) ?? [];
      const rootId = source.rootPane(tab.id) ?? tabPanes[0]?.pane_id;
      const root = tabPanes.find(item => item.pane_id === rootId);
      let pane: HerdrPane | undefined;
      if (body.split === true) {
        const activeId = preferences.ui.panels[tab.id]?.activeAgentId;
        const target = tabPanes.find(item => item.pane_id === activeId) ?? root ?? tabPanes[0];
        if (!target) fail('当前对话没有可用的终端面板');
        const split = await transport.call<any>('pane.split', { target_pane_id: target.pane_id, direction: 'right', cwd: owner.path || null, focus: false }); pane = split.pane;
      } else {
        if (!root) fail('当前对话没有可用的终端面板');
        if (root.agent || browserPaneIds.has(root.pane_id)) fail('当前对话的终端已被占用，请新建对话', 409);
        pane = root;
      }
      const params = { name: `web-${kind}-${randomUUID().slice(0, 8)}`, kind, pane_id: pane!.pane_id, timeout_ms: 30000, ...(args.length ? { args } : {}) };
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
      if (model || reasoning) source.setModelState(value.id, { ...(model ? { model } : {}), ...(reasoning ? { reasoning } : {}) });
      await source.updateUi({ panels: { [tab.id]: { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[tab.id], activeAgentId: value.id } } }); return value;
    } finally { startingAgents.delete(tab.id); }
  });
  app.patch('/api/ui', async request => {
    const input = object(request.body), patch: Partial<UiState> = {};
    if (typeof input.activePanelId === 'string') { const value = panel(input.activePanelId); patch.activePanelId = value.id; patch.activeSessionId = value.sessionId; patch.lastPanels = { [value.sessionId]: value.id }; }
    if (typeof input.activeSessionId === 'string') patch.activeSessionId = session(input.activeSessionId).id;
    if (Array.isArray(input.collapsed) && input.collapsed.every(v => typeof v === 'string')) patch.collapsed = input.collapsed;
    if (Array.isArray(input.collapsedSessions) && input.collapsedSessions.every(v => typeof v === 'string')) patch.collapsedSessions = input.collapsedSessions;
    // `lastPanels` is keyed by session id; an old project-keyed write is folded onto
    // the panel's real session so the two shapes cannot disagree.
    if (input.lastPanels) {
      patch.lastPanels = {};
      for (const [key, raw] of Object.entries(object(input.lastPanels))) {
        if (typeof raw !== 'string' || !raw) continue;
        const target = snapshot().panels.find(item => item.id === raw);
        if (!target) continue;
        const sessionId = snapshot().sessions.some(item => item.id === key) ? key : target.sessionId;
        if (target.sessionId !== sessionId) continue;
        patch.lastPanels[sessionId] = target.id;
      }
    }
    if (input.panels) {
      patch.panels = {};
      for (const [id, raw] of Object.entries(object(input.panels))) {
        if (!snapshot().panels.some(p => p.id === id)) continue;
        const value = object(raw), previous = { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[id] };
        const next: PanelUi = { ...previous };
        if (typeof value.activeAgentId === 'string' && snapshot().agents.some(a => a.id === value.activeAgentId && a.panelId === id && !a.parentAgentId)) next.activeAgentId = value.activeAgentId;
        // The selected pane follows the same rule as the Agent selection: an empty
        // string clears it, otherwise it must name a pane that lives in this panel.
        if (typeof value.activePaneId === 'string') {
          const paneId = value.activePaneId;
          const known = paneId === ''
            || snapshot().agents.some(a => a.id === paneId && a.panelId === id && !a.parentAgentId)
            || snapshot().browserPanes.some(pane => pane.id === paneId && pane.panelId === id)
            || snapshot().terminalPanes.some(pane => pane.id === paneId && pane.panelId === id);
          if (known) next.activePaneId = paneId;
        }
        if (typeof value.toolOpen === 'boolean') next.toolOpen = value.toolOpen;
        if (['files', 'subagents', 'background'].includes(String(value.toolTab))) next.toolTab = value.toolTab as PanelUi['toolTab'];
        if (typeof value.toolWidth === 'number' && Number.isFinite(value.toolWidth)) next.toolWidth = Math.min(720, Math.max(280, value.toolWidth));
        if (typeof value.selectedFile === 'string') next.selectedFile = text(value.selectedFile, 4096);
        patch.panels[id] = next;
      }
    }
    if (input.drafts) { patch.drafts = {}; for (const [id, raw] of Object.entries(object(input.drafts))) { if (!snapshot().agents.some(a => a.id === id)) continue; const draft = object(raw); patch.drafts[id] = { text: text(draft.text, 100000), contexts: Array.isArray(draft.contexts) ? draft.contexts.filter((v): v is string => typeof v === 'string').slice(0, 20) : [] }; } }
    if (Array.isArray(input.suggestionsDismissed)) patch.suggestionsDismissed = input.suggestionsDismissed.filter((v): v is string => typeof v === 'string');
    // A watermark may only point at a sequence the Agent really produced; anything newer is clamped,
    // so a client can never hide an event that has not happened yet.
    for (const key of ['completionSeen', 'attentionSeen'] as const) {
      if (!input[key]) continue;
      const field = key === 'completionSeen' ? 'completedSeq' : 'attentionSeq';
      patch[key] = {};
      for (const [id, raw] of Object.entries(object(input[key]))) {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
        const target = snapshot().agents.find(agent => agent.id === id);
        const current = target?.[field];
        if (current === undefined) continue;
        patch[key]![id] = Math.min(Math.floor(raw), current);
      }
    }
    return source.updateUi(patch);
  });
  app.patch<{ Params: { id: string } }>('/api/agents/:id', async request => {
    const input = object(request.body), patch: AgentConfigPatch = {};
    const expectedSession = optionalText(input.expectedSession, 4096);
    if (input.model !== undefined) patch.model = text(input.model, 256);
    if (input.reasoning !== undefined) patch.reasoning = text(input.reasoning, 32);
    if (patch.model === undefined && patch.reasoning === undefined) fail('没有可应用的设置');
    verifySessionClaim(request.params.id, expectedSession);
    await ready();
    const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const result = await applyConfig(target.id, patch, expectedSession);
    if (!result.ok) fail(result.error || '设置未应用', 409);
    return result;
  });
  app.delete<{ Params: { id: string } }>('/api/agents/:id/config', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready();
    const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    return withAgentLock(target.id, async () => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      const config = source.pendingConfig(target.id);
      if (!config) return { ok: true, cancelled: false };
      // A change already being typed into the terminal cannot be recalled safely.
      if (config.state === 'sending') fail('模型设置正在切换，请稍后再试。', 409);
      source.setPendingConfig(target.id, null);
      pendingConfigSessions.delete(target.id);
      // Messages queued behind this change were waiting on it; let them move on now.
      void drainPending();
      return { ok: true, cancelled: true };
    });
  });
  app.delete<{ Params: { id: string } }>('/api/agents/:id', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready();
    const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const peers = snapshot().agents.filter(item => item.panelId === target.panelId && !item.parentAgentId);
    // Native behavior (verified 2026-11-10, herdr 0.9.3): closing a tab's only pane
    // deletes the whole workspace, exactly like closing the last tab. Keep the guard
    // until Herdr offers a way to close just the Agent and leave a shell behind.
    if (peers.length <= 1) fail('这是对话的最后一个 Agent，关闭会删除整个对话，请改为关闭对话', 409);
    if (['running', 'queued'].includes(target.status) && optionalObject(request.body).force !== true) fail('这个 Agent 正在运行，关闭会终止它的进程，请先确认', 409);
    await withAgentLock(target.id, async () => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      await transport.call('pane.close', { pane_id: target.id });
    });
    terminalSessions.close(target.id);
    for (const [key, entry] of terminalTickets) if (entry.paneId === target.id) terminalTickets.delete(key);
    source.clearAgentConfig(target.id);
    pendingConfigSessions.delete(target.id);
    for (const item of pending.get(target.id) ?? []) sentAt.delete(item.id);
    if (pending.delete(target.id)) publishPending();
    const activeId = preferences.ui.panels[target.panelId]?.activeAgentId;
    if (!activeId || activeId === target.id) {
      // Land on the tab that was next to the closed one, matching what the strip now shows.
      const index = peers.findIndex(item => item.id === target.id);
      const neighbor = peers[index + 1] ?? peers[index - 1];
      if (neighbor) await source.updateUi({ panels: { [target.panelId]: { ...DEFAULT_PANEL_UI, ...preferences.ui.panels[target.panelId], activeAgentId: neighbor.id } } });
    }
    await source.refreshFresh();
    return { ok: true };
  });
  // A plain terminal or a terminal-browser pane is closed by its pane id. The
  // UI asks first; the server only enforces that a project keeps one session.
  app.delete<{ Params: { id: string } }>('/api/panes/:id', async request => {
    await ready();
    const current = snapshot();
    const pane = current.terminalPanes.find(item => item.id === request.params.id)
      ?? current.browserPanes.find(item => item.id === request.params.id);
    if (!pane) fail('分屏不存在或已关闭', 404);
    const siblings = [
      ...current.agents.filter(item => item.panelId === pane.panelId && !item.parentAgentId),
      ...current.browserPanes.filter(item => item.panelId === pane.panelId),
      ...current.terminalPanes.filter(item => item.panelId === pane.panelId),
    ];
    const tab = current.panels.find(item => item.id === pane.panelId);
    // The last pane closes its tab with it; closing the session's last tab would
    // delete the whole workspace and every Agent in it.
    if (siblings.length <= 1 && tab && current.panels.filter(item => item.sessionId === tab.sessionId).length <= 1) {
      fail('这是工作区的最后一个对话，请关闭工作区');
    }
    await transport.call('pane.close', { pane_id: pane.id });
    terminalSessions.close(pane.id);
    for (const mirror of [...paneMirrors]) if (mirror.paneId === pane.id) mirror.stop();
    const panelPrefs = preferences.ui.panels[pane.panelId];
    if (panelPrefs?.activePaneId === pane.id) {
      await source.updateUi({ panels: { [pane.panelId]: { ...DEFAULT_PANEL_UI, ...panelPrefs, activePaneId: '' } } });
    }
    // The pane is already gone from Herdr; don't hold the close dialog on a full
    // transcript refresh. The change event lands the removal in the snapshot.
    void source.refreshFresh().catch(() => undefined);
    return { ok: true };
  });
  app.get<{ Params: { id: string }; Querystring: { before?: string; identity?: string } }>('/api/agents/:id/history', async request => {
    const before = Number(request.query.before);
    if (!Number.isSafeInteger(before) || before <= 0) fail('历史游标无效');
    return source.historyPage(request.params.id, before, request.query.identity);
  });
  /** The transcript names the file; the client only ever passes the task ID it was shown. */
  app.get<{ Params: { id: string; taskId: string } }>('/api/agents/:id/tasks/:taskId/output', async request => {
    const task = snapshot().backgroundTasks.find(item => item.agentId === request.params.id && item.id === request.params.taskId);
    if (!task) fail('找不到这个后台任务', 404);
    if (!task.output) fail('这个后台任务没有可读取的输出。', 404);
    try {
      return { id: task.id, status: task.status, summary: task.summary ?? '', ...(await readTaskOutput(task.output, task.id)) };
    } catch (error) {
      fail(error instanceof TaskOutputError ? error.message : '后台任务输出读取失败', 404);
    }
  });
  app.get<{ Params: { id: string } }>('/api/agents/:id/commands', async request => {
    await ready();
    const target = agent(request.params.id);
    const owner = project(panel(target.panelId).projectId);
    return { commands: await commandsFor(target.kind, await resolveProjectPath(owner.path)) };
  });
  app.post<{ Params: { id: string } }>('/api/agents/:id/messages', async request => {
    const input = object(request.body), content = text(input.content, 100000).trim(), requestId = text(input.requestId, 128); if (!content || !requestId) fail('消息内容不能为空');
    // A member surface can outlive the native session it was opened for. When the
    // caller names the session it approved, a reused pane is refused before
    // anything is admitted instead of delivering to the new occupant.
    const expectedSession = optionalText(input.expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    const digest = createHash('sha256').update(JSON.stringify([request.params.id, content, input.contexts, input.confirm === true, expectedSession])).digest('hex');
    for (const [id, value] of submissions) if (value.expires <= Date.now()) submissions.delete(id);
    const previous = submissions.get(requestId); if (previous) { if (previous.hash !== digest) fail('这次发送与之前的请求冲突，请重试', 409); return previous.result; }
    const result = (async () => {
      // The receipt entry below is registered right after this promise is created; yield once so
      // admission updates that entry instead of running before it exists. The removed refresh
      // used to provide the same gap.
      await Promise.resolve();
      readyForQueue();
      return withAgentLock(request.params.id, async () => {
        // Legacy pane-only callers keep the fast admission path. A member surface named a
        // native session, so read the current one under the lock instead of trusting the poll.
        if (expectedSession) await source.refreshFresh();
        const target = agent(request.params.id);
        // The lock serializes this workbench's writes, but Herdr can still restart the
        // native conversation underneath it: re-read the identity immediately before
        // admitting, so a stale claim cannot enter the queue.
        verifyExpectedSession(expectedSession, target.sessionId);
        if (target.inputReady === false && target.status !== 'queued') fail(target.readOnlyReason || '这个 Agent 暂时不能接收消息', 409);
        const owner = project(panel(target.panelId).projectId);
        const paths = Array.isArray(input.contexts) ? input.contexts.map(p => text(p, 4096)).slice(0, 20) : [];
        if (paths.length) {
          const root = await resolveProjectPath(owner.path);
          for (const path of paths) await validateProjectFile(root, path);
        }
        if (content.startsWith('/')) {
          if (paths.length) fail('斜杠命令不能附带文件上下文，请先移除附件。');
          const commands = await commandsFor(target.kind, await resolveProjectPath(owner.path));
          const typed = parseTypedCommand(commands, content);
          if (typed) {
            const form = commandForm(typed.command, typed.argument);
            if (form?.interaction === 'terminal') fail('这个命令需要在 Herdr 终端中完成。', 409);
            if (form?.interaction === 'dialog') fail('请使用输入框下方的模型与思考强度选择器。', 409);
            if (typed.command.danger && input.confirm !== true) fail('这个命令会清空或结束当前会话，请确认后再发送。', 409);
          }
        }
        const item: PendingMessage = { id: randomUUID(), agentId: target.id, panelId: target.panelId, text: content, contexts: paths, state: 'queued', createdAt: new Date().toISOString() };
        // Pane ids are reused: remember which native CLI conversation admitted this text so a
        // recycled pane cannot receive a message meant for the previous conversation. An Agent
        // without a native session has no identity to persist; it must not inherit a stale one.
        if (target.sessionId) admittedIdentities.set(item.id, target.sessionId);
        else admittedIdentities.delete(item.id);
        const list = pending.get(target.id) ?? []; list.push(item); pending.set(target.id, list);
        publishPending();
        // The admission receipt is written whenever the accepted message changes state, so a
        // restart can answer the same requestId without admitting a second copy.
        const receipt = submissions.get(requestId);
        if (receipt) { receipt.pendingId = item.id; receipt.state = item.state; scheduleOutboxSave(); }
        // Admission is the acknowledgement; delivery is an observable state of its own. Holding the
        // HTTP request open until Herdr sees a working/blocked turn turned every slow or ambiguous
        // start into a failed send the user could only clear by refreshing.
        void drainPending();
        // `state` is a moment-in-time snapshot and may already be 'sending'; `accepted` is the
        // stable admission receipt. Clients use pendingId and the event stream for the rest.
        return { ok: true, accepted: true, pendingId: item.id, state: item.state, queued: item.state === 'queued' || item.state === 'unconfirmed' };
      });
    })();
    const submission = { hash: digest, result, expires: Date.now() + requestReceiptTtlMs };
    submissions.set(requestId, submission);
    scheduleOutboxSave();
    // Only an accepted submission is a receipt. A validation refusal committed nothing, so the
    // same request ID must be allowed to reach admission again once its cause is gone.
    result.catch(() => { if (submissions.get(requestId) === submission) { submissions.delete(requestId); scheduleOutboxSave(); } });
    return result;
  });
  // Send now: hand a queued message to an Agent that is still busy, instead of waiting for idle.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/send', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'sent') return { ok: true, state: 'sent' as const };
    if (item.state === 'typed_not_submitted') fail('这条消息已填入输入框，请使用补发或清空。', 409);
    if (item.state === 'unconfirmed') fail('这条消息的送达结果还未确认，请先检查状态', 409);
    if (configBlocking(target.id)) {
      // The model change owns the prompt surface. Keep the message queued and let drain send it
      // after the change applies; marking it failed here was an avoidable dead end.
      item.state = 'queued'; delete item.error; delete item.draft; delete item.blockedBy; publishPending();
      await source.refreshFresh();
      return { ok: true, state: 'queued' as const, queued: true, waitingForConfig: true };
    }
    const outcome = await deliver(target, item, { expectedSession });
    if (outcome === 'requeue') {
      await source.refreshFresh();
      return { ok: true, state: 'queued' as const, queued: true, waitingForConfig: true };
    }
    if (outcome === 'typed') fail('消息已填入输入框但未发送，请补发或清空。', 409, 'typed_not_submitted');
    if (outcome === 'error') fail(`消息未发送：${item.error || '发送失败'}`, 502);
    await source.refreshFresh();
    return { ok: true, state: outcome, queued: outcome === 'unconfirmed' };
  });
  // Send the failed message again: Enter for whatever the box already holds, or the original
  // text when the box is empty. Never a blind second copy and never a text-match dead end.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/submit', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sent') return { ok: true, state: 'sent' as const };
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state !== 'typed_not_submitted') fail('这条消息不在输入框中，不能补发。', 409);
    const outcome = await withAgentLock(target.id, async (): Promise<'submitted' | 'redeliver'> => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      // Two clients can click 补发 together; the first Enter moves the item out of typed.
      if (!allPending().includes(item)) fail('消息不在队列中', 404);
      if (item.state !== 'typed_not_submitted') fail('这条消息状态已变化，请刷新后重试。', 409);
      const box = await readClaudeBox(target.id);
      if (box.state.kind === 'unreadable' || box.state.kind === 'none') fail('无法读取 Herdr 输入框，请稍后重试。', 502);
      if (box.state.kind !== 'draft') {
        // The text left the box on its own (submitted or cleared in the TUI). The transcript
        // decides whether it landed; if not, the message is sent again from its own text.
        // `sending` keeps the queue from picking the item up while that decision is pending.
        item.state = 'sending'; delete item.error; delete item.draft; delete item.blockedBy; delete item.terminal; publishPending();
        return 'redeliver';
      }
      // Whatever the box holds came from this message's failed attempt (the box was empty right
      // before it): press Enter instead of comparing text Claude may have folded into a chip.
      await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] }, 5000);
      for (let attempt = 0; attempt < 4; attempt++) {
        await pause(attempt ? 250 : 150);
        const after = await readClaudeBox(target.id);
        if (after.state.kind === 'empty' || after.state.kind === 'suggestion' || after.state.kind === 'none') {
          // The Enter was consumed; the transcript is still the authority on whether a turn started.
          item.state = 'unconfirmed'; item.error = '补发后等待确认；请稍后检查状态。';
          delete item.draft; delete item.blockedBy; publishPending(); markProvisionalUnconfirmed(item);
          return 'submitted';
        }
        if (after.state.kind === 'unreadable' || after.state.kind === 'draft') continue;
        fail('Herdr 输入框内容已变化，请在终端中确认。', 409);
      }
      fail('补发后内容仍在输入框，请先在 Herdr 中查看。', 409);
    });
    if (outcome === 'redeliver') {
      if (await waitForTranscriptLanding(item)) {
        item.state = 'sent'; delete item.error; delete item.draft; delete item.blockedBy; sentAt.set(item.id, Date.now());
        publishPending(); markProvisionalSent(item);
        await source.refreshFresh();
        return { ok: true, state: 'sent' as const };
      }
      const delivered = await deliver(target, item, { expectedSession });
      if (delivered === 'requeue') {
        await source.refreshFresh();
        return { ok: true, state: 'queued' as const, queued: true, waitingForConfig: true };
      }
      if (delivered === 'typed') fail('消息已填入输入框但未发送，请补发或清空。', 409, 'typed_not_submitted');
      if (delivered === 'error') fail(`消息未发送：${item.error || '发送失败'}`, 502);
      await source.refreshFresh();
      return { ok: true, state: delivered === 'sent' ? 'sent' as const : 'unconfirmed' as const, queued: delivered === 'unconfirmed' };
    }
    await source.refreshFresh();
    return { ok: true, state: 'unconfirmed' as const };
  });
  // Clear only the exact text this pending message left behind; never a draft we cannot identify.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/clear', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'sent') fail('这条消息已经发送，不能再清空输入框。', 409);
    if (item.state !== 'typed_not_submitted') fail('这条消息不在输入框中，不能清空。', 409);
    const cleared = await withAgentLock(target.id, async () => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      if (!allPending().includes(item)) fail('消息不在队列中', 404);
      if (item.state !== 'typed_not_submitted') fail('这条消息状态已变化，请刷新后重试。', 409);
      const box = await readClaudeBox(target.id);
      if (box.state.kind === 'unreadable' || box.state.kind === 'none') fail('无法读取 Herdr 输入框，请稍后重试。', 502);
      // The text is already gone (the user cleared or submitted it in the TUI). Removing the
      // stale warning is safe; there is nothing to type and no draft to preserve.
      if (box.state.kind === 'empty' || box.state.kind === 'suggestion') return '';
      if (box.state.kind !== 'draft' || !claudeBoxMatches(box.state.content, item)) fail('Herdr 输入框内容已变化，请在终端中确认。', 409);
      if (!box.state.clearable) fail('草稿包含多行或附件，请在 Herdr 中处理。', 409);
      const preview = previewClaudeInput(box.state.content);
      await clearClaudeBox(target.id);
      return preview;
    });
    dropProvisional(item);
    removePending(target.id, item.id);
    await source.refreshFresh();
    return { ok: true, cleared };
  });
  // Resend after replacing a draft this message did not leave behind. The user sees the
  // draft text in the UI and confirms; only that exact text is ever cleared.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/clear-resend', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    if (target.kind !== 'claude') fail('只有 Claude 会把未发送的内容留在输入框里。', 400);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'sent') fail('这条消息已经发送。', 409);
    if (item.state !== 'error' || item.draft === undefined) fail('这条消息不需要清空输入框，请直接重新发送。', 409);
    const outcome = await deliver(target, item, { clearForeignDraft: true, expectedSession });
    if (outcome === 'requeue') {
      await source.refreshFresh();
      return { ok: true, state: 'queued' as const, queued: true, waitingForConfig: true };
    }
    if (outcome === 'typed') fail('消息已填入输入框但未发送，请补发或清空。', 409, 'typed_not_submitted');
    if (outcome === 'error') fail(`消息未发送：${item.error || '发送失败'}`, 502);
    await source.refreshFresh();
    return { ok: true, state: outcome, queued: outcome === 'unconfirmed' };
  });
  // Send the draft first, then queue this message behind that turn. Only Enter is pressed;
  // the draft itself is never retyped and is never destroyed.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/submit-resend', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    if (target.kind !== 'claude') fail('只有 Claude 会把未发送的内容留在输入框里。', 400);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'sent') fail('这条消息已经发送。', 409);
    if (item.state !== 'error' || item.draft === undefined) fail('这条消息不需要先发送输入框内容，请直接重新发送。', 409);
    const live = snapshot().agents.find(entry => entry.id === target.id);
    if (!live || !['idle', 'done'].includes(live.status) || live.inputReady === false) fail('Agent 正在处理当前轮次，等它空闲后再试。', 409);
    await withAgentLock(target.id, async () => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      if (!allPending().includes(item)) fail('消息不在队列中', 404);
      if (item.state !== 'error' || item.draft === undefined) fail('这条消息状态已变化，请刷新后重试。', 409);
      const box = await readClaudeBox(target.id);
      if (box.state.kind === 'unreadable' || box.state.kind === 'none') fail('无法读取 Herdr 输入框，请稍后重试。', 502);
      // The draft may already be gone (sent or cleared in the TUI); then only the queue remains.
      if (box.state.kind === 'draft') {
        const current = previewClaudeInput(box.state.content);
        if (current !== item.draft) {
          item.error = 'Herdr 输入框内容和发送失败时不一致，请在终端中确认后再试。';
          item.draft = current; publishPending(); markProvisionalError(item, new Error(item.error));
          fail(item.error, 409);
        }
        await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] }, 5000);
        // Prove the draft left the box; a running turn can hide it, so allow the pane to go busy.
        for (let attempt = 0; attempt < 4; attempt++) {
          await pause(attempt ? 250 : 150);
          const after = await readClaudeBox(target.id);
          if (after.state.kind === 'empty' || after.state.kind === 'suggestion' || after.state.kind === 'none') break;
          if (after.state.kind === 'unreadable') continue;
          if (attempt === 3) fail('回车后内容仍在输入框，请先在 Herdr 中确认。', 409);
        }
      }
    });
    // The draft's turn now owns the prompt surface; deliver this message after it becomes idle.
    dropProvisional(item);
    item.state = 'queued'; delete item.error; delete item.draft; delete item.blockedBy; publishPending();
    await source.refreshFresh();
    return { ok: true, state: 'queued' as const, queued: true };
  });
  // Recheck an uncertain delivery without sending it again.
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/reconcile', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const item = (pending.get(target.id) ?? []).find(entry => entry.id === request.params.pendingId);
    if (!item) fail('消息不在队列中', 404);
    if (item.state === 'sent') return { ok: true, state: 'sent' as const };
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'queued') return { ok: true, state: 'queued' as const };
    if (item.state === 'error') return { ok: true, state: 'error' as const, message: item.error || '发送失败' };
    if (item.state === 'typed_not_submitted') return { ok: true, state: 'typed_not_submitted' as const, message: item.error || TYPED_NOT_SUBMITTED_ERROR };
    // Checking delivery reads the pane and may dismiss the model-switch modal; hold the
    // shared TUI lock so a second client cannot type while this probe names the session.
    const reconciled = await withAgentLock(target.id, async (): Promise<{ kind: 'sent' } | { kind: 'box'; box: ClaudeBox }> => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      await source.refreshFresh();
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      if (landedNow(item)) return { kind: 'sent' };
      // The transcript lagging is not the only reason a send stays unconfirmed: Claude can hold
      // the prompt in its box when the typed Enter was lost. The message then never left, so
      // offer 补发 instead of the same dead end. No text comparison: the box was empty right
      // before this send typed into it, so whatever draft is there belongs to this message.
      let box = await readClaudeBox(target.id);
      if ((box.state.kind === 'unreadable' || box.state.kind === 'none') && switchModelPrompt(box.raw)) {
        if (await resolveSwitchModelPrompt(target)) box = await readClaudeBox(target.id);
      }
      return { kind: 'box', box };
    });
    if (reconciled.kind === 'sent') {
      item.state = 'sent'; delete item.error; sentAt.set(item.id, Date.now());
      publishPending(); markProvisionalSent(item);
      return { ok: true, state: 'sent' as const };
    }
    const box = reconciled.box;
    if (box.state.kind === 'draft') {
      item.state = 'typed_not_submitted'; item.error = TYPED_NOT_SUBMITTED_ERROR;
      item.draft = previewClaudeInput(box.state.content); delete item.blockedBy;
      publishPending(); markProvisionalTyped(item);
      return { ok: true, state: 'typed_not_submitted' as const, message: TYPED_NOT_SUBMITTED_ERROR };
    }
    item.error = '仍未确认送达；请先在 Herdr 中查看，避免重复发送。';
    publishPending(); markProvisionalUnconfirmed(item);
    return { ok: true, state: 'unconfirmed' as const, message: item.error };
  });
  app.post<{ Params: { id: string; pendingId: string } }>('/api/agents/:id/pending/:pendingId/discard', async request => {
    const expectedSession = optionalText(optionalObject(request.body).expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const list = pending.get(target.id) ?? [];
    const index = list.findIndex(entry => entry.id === request.params.pendingId);
    if (index < 0) fail('消息不在队列中', 404);
    const item = list[index];
    if (item.state === 'sending') fail('消息正在发送', 409);
    if (item.state === 'typed_not_submitted') {
      // Deleting the warning must not leave the text in the TUI to merge with the next send.
      await withAgentLock(target.id, async () => {
        verifyExpectedSession(expectedSession, agent(target.id).sessionId);
        if (!list.includes(item)) fail('消息不在队列中', 404);
        if (item.state !== 'typed_not_submitted') fail('这条消息状态已变化，请刷新后重试。', 409);
        await discardTypedItem(target, item);
      });
    }
    dropProvisional(item);
    sentAt.delete(item.id);
    const current = list.indexOf(item);
    if (current >= 0) list.splice(current, 1);
    if (list.length) pending.set(target.id, list); else pending.delete(target.id);
    publishPending(); return { ok: true };
  });
  // Blocked Agents only accept terminal input; agent.prompt is rejected with agent_blocked.
  /**
   * Keys a question answer may carry. The same whitelist serves a screen the workbench cannot
   * parse, where a key-only answer acts on the failed message's captured terminal frame.
   */
  const answerKeys = new Set(['enter', 'esc', 'tab', 'space', 'backspace', 'up', 'down', 'left', 'right', 'y', 'n', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  /** Keep a bounded trail so a click that could not be delivered can be diagnosed from the log. */
  function warnNoMenu(paneId: string, screen: string) {
    console.warn(`[better-herdr] no question menu for ${paneId}:\n${screen.trimEnd().split('\n').slice(-30).join('\n')}`);
  }
  /** The card's option list for the question the client just answered. */
  function expectedOptions(pending: PendingInput, answered?: number, questionIndex?: number): { label: string }[] {
    return pending.questions?.[answered ?? questionIndex ?? 0]?.options ?? [];
  }
  /**
   * A narrow pane wraps every option, which makes the question block taller than the viewport;
   * Claude's highlighted row then scrolls out of view and the menu parser (which needs `❯`) sees
   * only plain numbered rows. Those rows are still absolute and still name the question, so they
   * can answer it: the numbers say which option each row is, and the visible label is the first
   * wrapped line of that option's label. Any row that belongs to a different question refuses.
   */
  function optionRowsMatch(parsed: ParsedScreen | null, options: { label: string }[]): boolean {
    if (!parsed || !options.length) return false;
    const visible = parsed.block.filter(row => row.index < options.length);
    if (!visible.length) return false;
    return visible.every(row => {
      const shown = normalizeLine(row.label);
      const full = normalizeLine(options[row.index]?.label ?? '');
      return Boolean(shown && full) && (full.startsWith(shown) || shown.startsWith(full));
    });
  }
  /** The numbered rows that identify a clipped menu, kept for the post-send confirmation. */
  function visibleRows(parsed: ParsedScreen | null, optionCount: number): MenuRow[] | undefined {
    const rows = parsed?.block
      .filter(row => row.index < optionCount)
      .map(row => ({ ...row, label: normalizeLine(row.label) }));
    return rows?.length ? rows : undefined;
  }
  /** Does the screen still show the same clipped asking? A missing or different block means it left. */
  function questionRowsRemain(parsed: ParsedScreen | null, rows: MenuRow[]): boolean {
    if (!parsed) return false;
    return rows.some(row => parsed.block.some(next => {
      const shown = normalizeLine(next.label);
      return next.index === row.index && Boolean(shown) && (shown.startsWith(row.label) || row.label.startsWith(shown));
    }));
  }
  /** The advance/submit row's absolute 0-based row, including a clipped block whose top scrolled away. */
  function submitRowOf(parsed: ParsedScreen | null): number | undefined {
    return parsed && parsed.submit !== undefined ? parsed.base + parsed.submit : undefined;
  }
  const emptySelectionMessage = '请先勾选至少一个选项；若已勾选，请把光标移到已勾选的选项上再提交。';
  /**
   * Would this multi-select commit be empty? Claude lets the cursor walk to a bare `Next`
   * (multi-question tab) or `Submit` even when nothing is ticked, then reports "Some questions
   * are unanswered" and the tool result becomes "not answered". A typed custom row counts as
   * a tick. Unlike the menu parser this does not need an active cursor: a clipped frame's
   * visible rows are still evidence, and an off-screen tick is refused conservatively
   * (moving the cursor back makes it visible; a cancelled answer cannot be undone).
   */
  function emptyMultiSelection(screen: string, pending: PendingInput, answered?: number, questionIndex?: number): boolean {
    const parsed = parseScreen(screen);
    const question = pending.questions?.[answered ?? questionIndex ?? 0];
    if (!parsed || !question?.multiSelect || reviewing(screen)) return false;
    if (parsed.drafted) return false;
    const custom = parsed.custom === undefined ? undefined : parsed.base + parsed.custom;
    const optionCount = question.options?.length ?? 0;
    return !parsed.block.some(row => (row.index < optionCount || row.index === custom) && checkedLabel(row.label));
  }
  /**
   * Claude's selection list clamps at the first row, so enough Up presses always land on option 1.
   * Anchoring there makes the answer independent of where the (possibly invisible) cursor was.
   */
  const anchorToFirst = (count: number) => Array.from({ length: Math.max(4, count + 3) }, () => 'up');
  /**
   * Read the question menu, keeping the last frame that showed numbered rows. A clipped menu
   * (the highlighted row is above the viewport) has no `promptId`, so the answer path needs the
   * rows themselves to prove which question is on screen.
   */
  async function locateMenu(paneId: string): Promise<{ menu: Menu | null; parsed: ParsedScreen | null; screen: string }> {
    let parsed: ParsedScreen | null = null;
    let screen = '';
    for (let attempt = 0; ; attempt++) {
      screen = await readVisibleScreen(paneId);
      const menu = parseQuestionMenu(screen);
      const frame = parseScreen(screen);
      if (frame?.block.length) parsed = frame;
      if (menu) return { menu, parsed: frame, screen };
      if (attempt >= 2) return { menu: null, parsed, screen };
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const moves = (delta: number) => Array.from({ length: Math.abs(delta) }, () => delta > 0 ? 'down' : 'up');
  /**
   * The visible frame lags behind a typed answer by a beat. The menu is only usable once the
   * frame carries an advance/submit row (bare Next or Submit) and the custom row no longer
   * advertises "Type something.": a draft row keeps a `custom` index but is marked `drafted`,
   * so both shapes are recognised.
   */
  async function typedMenu(paneId: string): Promise<Menu | null> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const read = await transport.call<any>('agent.read', { target: paneId, source: 'visible', format: 'text', strip_ansi: true });
      const screen = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
      const menu = parseQuestionMenu(screen);
      if (menu && menu.submit !== undefined && (menu.custom === undefined || menu.drafted === true)) return menu;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  }
  /**
   * Claude's warning page after an empty multi-select commit: it holds a review menu, but
   * confirming it submits the prompt with "not answered" and cannot be undone. Never Enter it.
   */
  const warningReview = (screen: string) => reviewing(screen) && /some questions are unanswered/i.test(screen);
  /**
   * Multi-select submit is two steps in Claude Code: the Submit row opens a "Review your
   * answers" screen, and only a second Enter actually submits. The panel has to walk that
   * screen too, or the Agent stays blocked after the interface already shows it as answered.
   * Only the bottom of the screen counts: the phrase also appears in the transcript above,
   * where an old numbered list must never receive a stray Enter.
   */
  async function reviewMenu(paneId: string): Promise<{ menu: Menu; screen: string } | null> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const read = await transport.call<any>('agent.read', { target: paneId, source: 'visible', format: 'text', strip_ansi: true });
      const screen = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
      if (reviewing(screen)) {
        const menu = parseQuestionMenu(screen);
        if (menu?.submit !== undefined) return { menu, screen };
      }
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    return null;
  }
  /** Answers can end on the review screen; leaving it open keeps the Agent blocked forever. */
  async function confirmReview(paneId: string): Promise<void> {
    const review = await reviewMenu(paneId);
    if (!review) return;
    // The warning page means the commit had no selection; confirming it answers "not answered".
    if (warningReview(review.screen)) fail(emptySelectionMessage, 409, 'empty_selection');
    await transport.call('agent.send_keys', { target: paneId, keys: [...moves((review.menu.submit ?? review.menu.current) - review.menu.current), 'enter'] });
  }
  /** Cancelling sends Esc only while a highlighted native menu is still on screen; blind keys would land in the Agent's composer. */
  async function menuOnScreen(paneId: string, options: { label: string }[] = []): Promise<boolean> {
    const read = await transport.call<any>('agent.read', { target: paneId, source: 'visible', format: 'text', strip_ansi: true });
    const screen = String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
    if (/^\s*[❯›]\s+\S/m.test(screen) || /^\s*[❯›>]\s*\d+\.\s+\S/m.test(screen)) return true;
    // A narrow terminal can hide the highlighted row; matching numbered rows still prove the asking.
    return optionRowsMatch(parseScreen(screen), options);
  }
  /** A fresh visible-screen read; answer checks must never reuse a cached frame. */
  async function readVisibleScreen(agentId: string): Promise<string> {
    const read = await transport.call<any>('agent.read', { target: agentId, source: 'visible', format: 'text', strip_ansi: true });
    return String(read.read?.text ?? read.output?.text ?? read.text ?? read.content ?? '');
  }
  type ParsedAnswer = { keys: string[]; text: string; option?: number; cancel?: boolean; toggle?: boolean; submit?: boolean; answered?: number };
  /**
   * Confirm a new-path answer. `contentKey` is the asking captured before the keys were sent;
   * a different content key (or no prompt) means the question left the screen. A toggle is
   * confirmed by its checkbox flipping instead. The transcript is the second, slower witness.
   */
  async function waitForAnswer(
    agentId: string,
    pending: PendingInput,
    expectedContentKey: string,
    mode: 'completion' | 'toggle',
    optionIndex?: number,
    checkedBefore?: boolean,
    clippedRows?: MenuRow[],
  ): Promise<'delivered' | 'applied' | 'unknown'> {
    const deadline = Date.now() + answerVerifyMs;
    let nextTranscriptCheck = 0;
    while (Date.now() < deadline) {
      let screen: string | null = null;
      try { screen = await readVisibleScreen(agentId); } catch { screen = null; }
      if (screen !== null) {
        if (mode === 'toggle') {
          // Checkboxes are read from the numbered rows themselves: a clipped menu has no
          // prompt shape, but the visible row still flips.
          const parsed = parseScreen(screen);
          const row = optionIndex === undefined ? undefined : parsed?.block.find(item => item.index === optionIndex);
          if (row && checkedBefore !== undefined && checkedLabel(row.label) !== checkedBefore) return 'applied';
        } else if (clippedRows?.length) {
          // A clipped asking captures no content key; its numbered rows are the witness instead.
          if (!questionRowsRemain(parseScreen(screen), clippedRows)) return 'delivered';
        } else {
          const current = source.digestFor(agentId, screen, pending);
          // A review screen is still part of the answer flow; confirmReview runs before this.
          if (current.shape?.kind !== 'review' && expectedContentKey && (!current.promptId || current.contentKey !== expectedContentKey)) return 'delivered';
        }
      }
      if (mode === 'completion' && Date.now() >= nextTranscriptCheck) {
        nextTranscriptCheck = Date.now() + 500;
        await source.refreshFresh();
        const now = snapshot().agents.find(item => item.id === agentId);
        if (!now?.pendingInput) return 'delivered';
        if (now.pendingInput.callId !== pending.callId) return 'delivered';
      }
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    return 'unknown';
  }
  /** The normalized choice the route parsed, or undefined when the adapter cannot express it. */
  function choiceOf(parsed: ParsedAnswer, requestQuestionIndex: number | undefined, resolvedQuestionIndex: number | undefined): AnswerChoice | undefined {
    const question = parsed.answered ?? requestQuestionIndex ?? resolvedQuestionIndex;
    const at = question === undefined ? {} : { question };
    if (parsed.cancel) return { cancel: true };
    if (parsed.keys?.length) return { keys: parsed.keys };
    // A toggle is a checkbox flip, not an answer: the adapter's verify cannot witness it.
    if (parsed.option !== undefined && !parsed.toggle) return { option: parsed.option, ...at };
    if (parsed.submit) return { submit: true, ...at };
    if (parsed.text.trim()) return { text: parsed.text, ...at };
    return undefined;
  }
  /** Keys that end a plain prompt; arrows and tab only move around it and stay on the legacy path. */
  const completingKey = (key: string) => key === 'enter' || key === 'esc' || key === 'y' || key === 'n' || /^[0-9]$/.test(key);
  /**
   * Drive one answer through the Agent's `AnswerExecution`. Only a structured prompt whose
   * identity the request just proved is eligible: the adapter plans one step at a time, the
   * dispatcher re-reads the screen after each send, and an unconfirmed result stays retryable.
   */
  async function adapterAnswer(
    target: { id: string; kind: AgentKind },
    pending: PendingInput,
    parsed: ParsedAnswer,
    opts: { requestId: string; promptId?: string; questionIndex?: number },
    beforeScreen: string,
    expectedContentKey: string,
    resolvedQuestionIndex: number | undefined,
  ): Promise<AnswerResponse | undefined> {
    const prompt = pending.prompt;
    if (!prompt || prompt.kind === 'unknown' || !prompt.questions.length) return undefined;
    const adapter = agentAdapter(target.kind);
    if (!adapter) return undefined;
    const choice = choiceOf(parsed, opts.questionIndex, resolvedQuestionIndex);
    if (!choice) return undefined;
    if ('keys' in choice && !choice.keys.some(completingKey)) return undefined;
    const execution = adapter.answer.begin(prompt, choice);
    const dispatched = await dispatchAnswer({
      execution,
      paneId: target.id,
      before: beforeScreen,
      hooks: {
        read: id => readVisibleScreen(id),
        sendKeys: (id, keys) => transport.call('agent.send_keys', { target: id, keys }),
        sendText: (id, value) => transport.call('pane.send_text', { pane_id: id, text: value }),
      },
      verifyMs: answerVerifyMs,
      ...(opts.promptId ? { promptId: opts.promptId } : {}),
      ...(resolvedQuestionIndex === undefined ? {} : { questionIndex: resolvedQuestionIndex }),
    });
    const marker = parsed.cancel ? 'all' : 'keys' in choice ? parsed.answered : parsed.answered ?? resolvedQuestionIndex;
    const delivered = (): AnswerResponse => {
      source.endAsking(target.id);
      // Drop the blocked-screen cache so the next snapshot cannot revive the answered asking.
      source.forgetTerminal(target.id);
      if (marker !== undefined) source.markInputAnsweredFor(target.id, pending.callId ?? '', marker, expectedContentKey);
      return { ok: true, outcome: 'delivered', requestId: opts.requestId, ...(dispatched.promptId ? { promptId: dispatched.promptId } : {}), ...(resolvedQuestionIndex === undefined ? {} : { questionIndex: resolvedQuestionIndex }) };
    };
    if (dispatched.outcome === 'applied') return delivered();
    if (dispatched.outcome === 'stale' && dispatched.sent.length > 0) {
      // Keys were sent, but the frame changed shape before verification. A draft replacing
      // the custom row looks like that while the same question still waits, so a shape
      // change alone must not hide the card. Only a screen that no longer shows this asking
      // (gone, the next question after a bare Next, or the review page) may count as delivered.
      const beforeShape = source.digestFor(target.id, beforeScreen, pending).shape;
      const currentScreen = await readVisibleScreen(target.id).catch(() => '');
      // A warning review means the commit had no selection; it must never be confirmed.
      if (warningReview(currentScreen)) fail(emptySelectionMessage, 409, 'empty_selection');
      const currentShape = source.digestFor(target.id, currentScreen, pending).shape;
      const sameAsking = Boolean(beforeShape && currentShape && currentShape.kind !== 'review' && currentShape.head === beforeShape.head);
      if (!sameAsking && await waitForAnswer(target.id, pending, expectedContentKey, 'completion') === 'delivered') return delivered();
      await source.refreshFresh();
      fail('无法确认回答是否生效，请检查对话内容后重试。', 502, 'answer_unknown');
    }
    if (dispatched.outcome === 'stale') {
      // The asking was replaced before anything was sent: refuse instead of acting on it.
      await source.refreshFresh();
      fail('问题已经更新，请按最新选项回答。', 409, 'prompt_changed');
    }
    if (dispatched.sent.length > 0) {
      // Claude can end a single-select answer on "Review your answers", which the current
      // plans do not walk. Confirm that page only when a fresh read shows it; the adapter
      // still planned every answering key above and the answer was not left pending.
      const review = await reviewMenu(target.id);
      if (review) {
        if (warningReview(review.screen)) fail(emptySelectionMessage, 409, 'empty_selection');
        await transport.call('agent.send_keys', { target: target.id, keys: [...moves((review.menu.submit ?? review.menu.current) - review.menu.current), 'enter'] });
        source.forgetTerminal(target.id);
        if (await waitForAnswer(target.id, pending, expectedContentKey, 'completion') === 'delivered') return delivered();
      }
    }
    // The keys may have landed. Retire this asking so a retry re-reads the terminal instead
    // of pressing the same key onto a screen that already moved.
    source.endAsking(target.id);
    fail('无法确认回答是否生效，请检查对话内容后重试。', 502, 'answer_unknown');
  }
  /**
   * Answer a pending terminal question. `newPath` (a requestId was supplied) adds identity
   * checks, a receipt, a per-Agent lock and post-send verification; without it every branch
   * keeps the legacy behaviour, including the immediate answered marker.
   */
  async function answerQuestion(agentId: string, parsed: ParsedAnswer, opts: { newPath: boolean; promptId: string; requestId: string; contentKey: string; questionIndex?: number; expectedSession?: string }): Promise<AnswerResponse | { ok: true }> {
    const { keys, text: answer, option, cancel = false, toggle = false, submit = false, answered: answeredIndex } = parsed;
    await ready(); await source.refreshFresh(); const target = agent(agentId);
    verifyExpectedSession(opts.expectedSession ?? '', target.sessionId);
    if (!target.pendingInput) fail('Agent 当前不在等待回答', 409, opts.newPath ? 'not_waiting' : undefined);
    const pending = target.pendingInput;
    // One fresh frame anchors identity, the content key verification compares, and the
    // question index when the terminal shows one question of a multi-question prompt.
    let expectedContentKey = '';
    let currentPromptId = opts.promptId;
    let questionIndex = pending.questionIndex;
    let preShape: PromptShape | null = null;
    let beforeScreen = '';
    if (opts.newPath) {
      const screen = await readVisibleScreen(target.id);
      beforeScreen = screen;
      const identity = source.digestFor(target.id, screen, pending);
      expectedContentKey = identity.contentKey;
      preShape = identity.shape;
      if (identity.questionIndex !== undefined) questionIndex = identity.questionIndex;
      if (opts.promptId && (!identity.promptId || identity.promptId !== opts.promptId)) {
        await source.refreshFresh();
        fail('问题已经更新，请按最新选项回答。', 409, 'prompt_changed');
      }
      if (questionIndex !== undefined && answeredIndex !== undefined && answeredIndex !== questionIndex) {
        await source.refreshFresh();
        fail('问题已经更新，请按最新选项回答。', 409, 'prompt_changed');
      }
      // AnswerRequestV2 carries the asking it was rendered from; a moved screen refuses the
      // answer instead of acting on whatever the terminal shows now.
      if (opts.contentKey && opts.contentKey !== identity.contentKey) {
        await source.refreshFresh();
        fail('问题已经更新，请按最新选项回答。', 409, 'prompt_changed');
      }
      if (opts.questionIndex !== undefined && identity.questionIndex !== undefined && opts.questionIndex !== identity.questionIndex) {
        await source.refreshFresh();
        fail('问题已经更新，请按最新选项回答。', 409, 'prompt_changed');
      }
      currentPromptId = identity.promptId || opts.promptId;
      // A structured prompt skips the legacy branches below, so the warning page and the empty
      // selection check must gate the adapter plan too: a bare Next/Submit accepts Enter with
      // nothing ticked, and confirming the warning page answers "not answered".
      if ((parsed.submit || parsed.option !== undefined) && warningReview(beforeScreen)) fail(emptySelectionMessage, 409, 'empty_selection');
      if (parsed.submit && emptyMultiSelection(beforeScreen, pending, answeredIndex, questionIndex)) fail(emptySelectionMessage, 409, 'empty_selection');
    }
    // A structured prompt whose identity still matches is answered by its adapter plan; the
    // dispatcher re-reads the screen between steps. Raw terminal prompts and choices the
    // adapter cannot confirm (toggle, bare navigation keys) keep the legacy route below.
    if (opts.newPath) {
      const exact = await adapterAnswer(target, pending, parsed, { requestId: opts.requestId, ...(currentPromptId ? { promptId: currentPromptId } : {}), ...(opts.questionIndex === undefined ? {} : { questionIndex: opts.questionIndex }) }, beforeScreen, expectedContentKey, questionIndex);
      if (exact) return exact;
    }

    // A delivered answer is hidden from the snapshot until Claude writes its tool result, so a
    // refresh or Agent switch cannot re-show a question whose terminal menu is already gone.
    let delivered: number | 'all' | undefined;
    let completion = false;
    let toggleOnly = false;
    let navigationOnly = false;
    let checkedBefore: boolean | undefined;
    /** Numbered rows of a clipped menu, used as the post-send witness instead of a content key. */
    let clippedRows: MenuRow[] | undefined;
    let markerIndex: number | 'all' | undefined = answeredIndex;
    try {
      if (cancel) {
        // Esc closes a native menu ("No"/"取消"), but only send it while that menu is really on
        // screen: otherwise the key lands in the Agent's composer and may interrupt real work.
        if (target.pendingInput.callId === 'pi-trust' || await menuOnScreen(target.id, expectedOptions(pending, answeredIndex, questionIndex))) {
          await transport.call('agent.send_keys', { target: target.id, keys: ['esc'] });
          source.forgetTerminal(target.id);
          completion = true; markerIndex = 'all';
          if (!opts.newPath) delivered = 'all';
        } else {
          // The Agent already moved on; refresh so the stale question disappears from the interface.
          await source.refreshFresh();
          if (!snapshot().agents.find(item => item.id === target.id)?.pendingInput) fail('这个问题已经失效，Agent 已继续；界面已更新', 409, opts.newPath ? 'not_waiting' : undefined);
          fail('这个提问已不在终端菜单中，无法代为取消；请在 Herdr 中处理', 409, opts.newPath ? 'answer_not_supported' : undefined);
        }
      } else if (target.pendingInput.callId === 'pi-trust') {
        // Pi's trust menu has no numbered rows and its default selection is "Trust"; confirm only
        // that exact row so a moved cursor is never answered by accident.
        if (option !== 0 || answer.trim() || keys.length) fail('请选择「信任此目录」，或在 Herdr 中处理', 409, opts.newPath ? 'answer_not_supported' : undefined);
        const screen = await readVisibleScreen(target.id);
        if (!/^\s*[→❯›>]\s*Trust\s*$/m.test(screen)) fail('Pi 的信任菜单已变化，请在 Herdr 中处理', 409, opts.newPath ? 'answer_not_supported' : undefined);
        await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
        source.forgetTerminal(target.id);
        completion = true; markerIndex = 'all';
      } else if (option !== undefined) {
        const optionIndex = option as number;
        if (toggle) checkedBefore = preShape?.rows[optionIndex]?.checked;
        const located = await locateMenu(target.id);
        // The warning review means the commit had no selection; it must never receive keys.
        if (warningReview(located.screen)) fail(emptySelectionMessage, 409, 'empty_selection');
        const expected = expectedOptions(pending, answeredIndex, questionIndex);
        // A menu whose highlighted row scrolled above a narrow viewport still lists its options.
        const clipped = !located.menu && optionRowsMatch(located.parsed, expected);
        if (!located.menu && !clipped) {
          // The screen moved on after the snapshot was taken: sync once more so the
          // stale question disappears, then report why the answer was not delivered.
          warnNoMenu(target.id, located.screen);
          await source.refreshFresh();
          if (!snapshot().agents.find(item => item.id === target.id)?.pendingInput) fail('这个问题已经失效，Agent 已继续；界面已更新', 409, opts.newPath ? 'not_waiting' : undefined);
          fail('没有定位到等待回答的选项，请在终端中处理', 409, opts.newPath ? 'prompt_changed' : undefined);
        }
        const count = located.menu?.count ?? expected.length;
        if (optionIndex >= count) fail('选项超出范围');
        if (clipped) {
          const row = located.parsed?.block.find(item => item.index === optionIndex);
          checkedBefore = row ? checkedLabel(row.label) : undefined;
        }
        // Claude 2.1.332 ticks the current multi-select row with Space (Enter does too, but
        // Space cannot advance/commit if the cursor parse is wrong), so every Agent keeps space.
        await transport.call('agent.send_keys', { target: target.id, keys: located.menu
          ? [...moves(optionIndex - located.menu.current), toggle ? 'space' : 'enter']
          : [...anchorToFirst(expected.length), ...moves(optionIndex), toggle ? 'space' : 'enter'] });
        if (clipped) clippedRows = visibleRows(located.parsed, expected.length);
        // Selecting an option can be the last answer of a multi-question flow.
        if (toggle) toggleOnly = true;
        else {
          await confirmReview(target.id);
          completion = true;
          if (answeredIndex !== undefined) delivered = answeredIndex as number;
        }
      } else if (submit) {
        // A multi-select commit needs a proven advance/submit row (bare Next for a
        // multi-question tab, bare Submit for a single question). Claude's cursor can sit on
        // Cancel or a draft row, so Enter on whatever is highlighted commits the wrong thing.
        const located = await locateMenu(target.id);
        const screen = located.screen;
        const menu = located.menu;
        const expected = expectedOptions(pending, answeredIndex, questionIndex);
        const parsed = located.parsed;
        const clippedSubmit = menu ? undefined : submitRowOf(parsed);
        if (!menu && (clippedSubmit === undefined || !optionRowsMatch(parsed, expected))) {
          warnNoMenu(target.id, screen);
          await source.refreshFresh();
          if (!snapshot().agents.find(item => item.id === target.id)?.pendingInput) fail('这个问题已经失效，Agent 已继续；界面已更新', 409, opts.newPath ? 'not_waiting' : undefined);
          fail('没有定位到等待回答的菜单，请在终端中处理', 409, opts.newPath ? 'prompt_changed' : undefined);
        }
        if (menu && menu.submit === undefined) fail('没有定位到推进/提交行，请在 Herdr 终端中确认这次提交', 409, opts.newPath ? 'answer_not_supported' : undefined);
        const wasReview = reviewing(screen);
        // A request that lands on the warning page must not confirm it: that answers "not answered".
        if (warningReview(screen)) fail(emptySelectionMessage, 409, 'empty_selection');
        // An empty multi-select must not reach a bare Next/Submit: Claude advances, warns
        // "Some questions are unanswered", and the tool result becomes "not answered".
        if (emptyMultiSelection(screen, pending, answeredIndex, questionIndex)) fail(emptySelectionMessage, 409, 'empty_selection');
        const targetRow = menu ? menu.submit! : clippedSubmit!;
        await transport.call('agent.send_keys', { target: target.id, keys: menu
          ? [...moves(targetRow - menu.current), 'enter']
          : [...anchorToFirst(expected.length), ...moves(targetRow), 'enter'] });
        if (!menu) clippedRows = visibleRows(parsed, expected.length);
        // On a multi-question tab the bare Next line advances to the next question; on the
        // last question (and a single-question prompt) Submit opens Claude's review screen.
        // An unconfirmed review leaves the Agent blocked even though the panel already
        // marked the question answered.
        if (!wasReview) await confirmReview(target.id);
        completion = true;
        if (answeredIndex !== undefined) delivered = answeredIndex as number;
      } else if (answer.trim()) {
        // The custom row is an inline text field: it takes focus as soon as the cursor lands on
        // it. Enter there does not "open" it — on an empty draft Claude declines the question,
        // and in a multi-select list it toggles the row back off.
        const located = await locateMenu(target.id);
        const expected = expectedOptions(pending, answeredIndex, questionIndex);
        // The custom row follows the question's options, even when the wrapped menu hides its
        // "Type something." label above the viewport.
        const clipped = !located.menu && optionRowsMatch(located.parsed, expected);
        const menu = located.menu;
        const custom = menu?.custom ?? (clipped ? expected.length : undefined);
        if (menu && custom === undefined) {
          // Preview questions have no custom row at all; typing into their menu does nothing and
          // the trailing Enter would answer whichever option is highlighted.
          await source.refreshFresh();
          if (!snapshot().agents.find(item => item.id === target.id)?.pendingInput) fail('这个问题已经失效，Agent 已继续；界面已更新', 409, opts.newPath ? 'not_waiting' : undefined);
          fail('这个提问没有可填写的自定义选项，请在 Herdr 中直接回答', 409, opts.newPath ? 'prompt_changed' : undefined);
        }
        if (custom !== undefined) {
          if (menu) {
            if (custom !== menu.current) await transport.call('agent.send_keys', { target: target.id, keys: moves(custom - menu.current) });
          } else await transport.call('agent.send_keys', { target: target.id, keys: [...anchorToFirst(expected.length), ...moves(custom)] });
          // A retried answer keeps the previous draft in the row.
          await transport.call('agent.send_keys', { target: target.id, keys: ['ctrl+k', 'ctrl+u'] });
        }
        await transport.call('pane.send_text', { pane_id: target.id, text: answer });
        const question = pending.questions?.[answeredIndex ?? questionIndex ?? 0];
        if (!menu && !clipped) {
          // A plain terminal prompt has no numbered menu; the typed text is the answer itself.
          await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
        } else if (question?.multiSelect) {
          if (!menu) {
            // Clipped multi-select: Submit sits directly below the custom row.
            await transport.call('agent.send_keys', { target: target.id, keys: ['down', 'enter'] });
          } else {
            // Typing already checked the custom row; Enter would uncheck it. Commit through
            // the advance/submit row.
            const submitMenu = await typedMenu(target.id);
            if (submitMenu?.submit === undefined) fail('没有定位到多选的推进/提交行，请在 Herdr 中确认这次选择', 409, opts.newPath ? 'prompt_changed' : undefined);
            await transport.call('agent.send_keys', { target: target.id, keys: [...moves(submitMenu.submit - submitMenu.current), 'enter'] });
          }
        } else {
          await transport.call('agent.send_keys', { target: target.id, keys: ['enter'] });
        }
        if (clipped) clippedRows = visibleRows(located.parsed, expected.length);
        // A typed answer to the last question also lands on the review screen.
        await confirmReview(target.id);
        completion = true;
        if (answeredIndex !== undefined) delivered = answeredIndex as number;
      } else {
        await transport.call('agent.send_keys', { target: target.id, keys });
        // Enter/y/n/digits finish a plain prompt; arrows and tab only move around it.
        if (keys.some(key => key === 'enter' || key === 'esc' || key === 'y' || key === 'n' || /^[0-9]$/.test(key))) completion = true;
        else navigationOnly = true;
      }
    } catch (error) {
      if (opts.newPath && uncertainDelivery(error)) {
        // The keys may have landed. Retire this asking so a retry has to read a fresh prompt;
        // otherwise the same option/Enter could be sent a second time onto a new screen.
        source.endAsking(target.id);
        fail('无法确认回答是否生效，请检查对话内容后重试。', 502, 'answer_unknown');
      }
      throw error;
    }
    if (!opts.newPath) {
      if (delivered !== undefined) source.markInputAnswered(target.id, target.pendingInput.callId ?? '', delivered);
      source.forgetTerminal(target.id);
      await source.refreshFresh(); return { ok: true };
    }
    if (navigationOnly) {
      await source.refreshFresh();
      return { ok: true, outcome: 'applied', requestId: opts.requestId, ...(currentPromptId ? { promptId: currentPromptId } : {}), ...(questionIndex === undefined ? {} : { questionIndex }) };
    }
    if (toggleOnly) {
      const outcome = await waitForAnswer(target.id, pending, expectedContentKey, 'toggle', option as number, checkedBefore, clippedRows);
      await source.refreshFresh();
      if (outcome === 'applied') return { ok: true, outcome: 'applied', requestId: opts.requestId, ...(currentPromptId ? { promptId: currentPromptId } : {}), ...(questionIndex === undefined ? {} : { questionIndex }) };
      fail('无法确认勾选是否生效，请重试。', 502, 'answer_unknown');
    }
    if (completion) {
      source.endAsking(target.id);
      // The answer was sent; drop the blocked-screen cache so the next snapshot cannot
      // resurrect the just-answered approval for its 2.5s cache lifetime.
      source.forgetTerminal(target.id);
      const outcome = await waitForAnswer(target.id, pending, expectedContentKey, 'completion', undefined, undefined, clippedRows);
      await source.refreshFresh();
      if (outcome === 'delivered') {
        if (markerIndex !== undefined) source.markInputAnsweredFor(target.id, pending.callId ?? '', markerIndex, expectedContentKey);
        return { ok: true, outcome: 'delivered', requestId: opts.requestId, ...(currentPromptId ? { promptId: currentPromptId } : {}), ...(questionIndex === undefined ? {} : { questionIndex }) };
      }
      fail('无法确认回答是否生效，请检查对话内容后重试。', 502, 'answer_unknown');
    }
    await source.refreshFresh();
    return { ok: true, outcome: 'applied', requestId: opts.requestId, ...(currentPromptId ? { promptId: currentPromptId } : {}), ...(questionIndex === undefined ? {} : { questionIndex }) };
  }
  app.post<{ Params: { id: string } }>('/api/agents/:id/input', async request => {
    const input = object(request.body);
    const expectedSession = optionalText(input.expectedSession, 4096);
    const raw = input.keys === undefined ? [] : Array.isArray(input.keys) ? input.keys : fail('按键格式不正确');
    const keys = raw.filter((key): key is string => typeof key === 'string' && answerKeys.has(key));
    if (keys.length !== raw.length) fail('包含不支持的按键');
    const answer = typeof input.text === 'string' ? input.text : '';
    if (answer.length > 5000) fail('回答内容过长');
    const option = input.option;
    if (option !== undefined && (!Number.isInteger(option) || (option as number) < 0)) fail('选项无效');
    const cancel = input.cancel === true;
    const toggle = input.toggle === true;
    const submit = input.submit === true;
    // The question this answer belongs to; a multi-question prompt keeps the rest visible.
    const answeredIndex = input.answered;
    if (answeredIndex !== undefined && (!Number.isInteger(answeredIndex) || (answeredIndex as number) < 0)) fail('回答序号无效');
    if (toggle && (option === undefined || submit || cancel)) fail('勾选需要指定选项');
    if (submit && (option !== undefined || keys.length || answer.trim() || cancel)) fail('提交不能附带其他回答');
    if (cancel && (keys.length || answer.trim() || option !== undefined)) fail('取消不能附带其他回答');
    if (!keys.length && !answer.trim() && option === undefined && !cancel && !submit) fail('没有可发送的回答');
    // Validation failures never reach the receipt store: the same request may be corrected and retried.
    const requestId = input.requestId === undefined ? '' : text(input.requestId, 128);
    if (requestId && !/^[A-Za-z0-9._-]{8,128}$/.test(requestId)) fail('回答请求标识无效');
    const promptId = input.promptId === undefined ? '' : text(input.promptId, 64);
    if (promptId && !/^[a-f0-9]{16}$/.test(promptId)) fail('回答标识无效');
    // AnswerRequestV2 also echoes the question's content key and the question it answers.
    const contentKey = input.contentKey === undefined ? '' : text(input.contentKey, 64);
    if (contentKey && !/^[a-f0-9]{16}$/.test(contentKey)) fail('回答内容标识无效');
    const requestQuestionIndex = input.questionIndex;
    if (requestQuestionIndex !== undefined && (!Number.isInteger(requestQuestionIndex) || (requestQuestionIndex as number) < 0)) fail('题目序号无效');
    const parsed: ParsedAnswer = {
      keys, text: answer,
      ...(option === undefined ? {} : { option: option as number }),
      ...(cancel ? { cancel: true } : {}),
      ...(toggle ? { toggle: true } : {}),
      ...(submit ? { submit: true } : {}),
      ...(answeredIndex === undefined ? {} : { answered: answeredIndex as number }),
    };
    // A key press can target a screen no question describes (a model-switch dialog, a picker):
    // the failed message carries its frame, and the same card that renders a question shows it.
    verifySessionClaim(request.params.id, expectedSession);
    if (keys.length && !answer.trim() && option === undefined && !cancel && !toggle && !submit) {
      await ready(); await source.refreshFresh();
      const target = agent(request.params.id);
      verifyExpectedSession(expectedSession, target.sessionId);
      if (!snapshot().agents.find(entry => entry.id === target.id)?.pendingInput) {
        const pendingId = input.pendingId === undefined ? '' : text(input.pendingId, 64);
        const item = pendingId ? (pending.get(target.id) ?? []).find(entry => entry.id === pendingId) : undefined;
        if (item?.terminal !== undefined) {
          await withAgentLock(target.id, async () => {
            verifyExpectedSession(expectedSession, agent(target.id).sessionId);
            await transport.call('agent.send_keys', { target: target.id, keys }, 5000);
          });
          await new Promise(resolve => setTimeout(resolve, 180));
          const frame = await readAgentScreen(target.id, 'visible').catch(() => '');
          const screen = frame.replace(/\s+$/, '').split('\n').slice(-40).join('\n');
          // A readable box means the dialog is gone; the failed message keeps its own actions.
          const box = await readClaudeBox(target.id).catch(() => null);
          const resolved = box !== null && (box.state.kind === 'empty' || box.state.kind === 'suggestion' || box.state.kind === 'draft');
          if (resolved) delete item.terminal; else item.terminal = screen;
          publishPending();
          return { ok: true, outcome: 'delivered' as const, requestId: '' };
        }
      }
    }
    if (!requestId) return withAgentLock(request.params.id, () => answerQuestion(request.params.id, parsed, { newPath: false, promptId: '', requestId: '', contentKey: '', expectedSession }));
    // ONE REQUEST ID, ONE PAYLOAD. A different payload under the same id is refused, never sent.
    const digest = createHash('sha256').update(JSON.stringify([request.params.id, expectedSession, promptId, contentKey, answeredIndex ?? null, requestQuestionIndex ?? null, option ?? null, toggle, submit, cancel, keys, answer])).digest('hex');
    for (const [id, value] of answers) if (value.expires <= Date.now()) answers.delete(id);
    const key = answerKey(request.params.id, requestId);
    const previous = answers.get(key);
    if (previous) {
      if (previous.digest !== digest) fail('这次回答与之前的请求冲突，请重试', 409, 'request_id_reused');
      if (previous.settled) {
        if (previous.settled.ok) return { ...previous.settled.response, replayed: true };
        fail(previous.settled.message, previous.settled.status, previous.settled.code || undefined);
      }
      // The first attempt is still in flight; join it instead of sending a second answer.
      return { ...(await previous.result), replayed: true };
    }
    // Write the receipt before anything can reach the terminal.
    const submission: AnswerSubmission = { digest, expires: Date.now() + answerReceiptTtl, result: Promise.resolve({ ok: true } as const) };
    const result = withAgentLock(request.params.id, () => answerQuestion(request.params.id, parsed, { newPath: true, promptId, requestId, contentKey, expectedSession, ...(requestQuestionIndex === undefined ? {} : { questionIndex: requestQuestionIndex as number }) }));
    submission.result = result;
    answers.set(key, submission);
    result.then(
      response => { submission.settled = { ok: true, response: response as AnswerResponse }; },
      error => {
        const failure = error as { statusCode?: number; code?: unknown; message?: string };
        submission.settled = { ok: false, status: failure.statusCode ?? 500, code: typeof failure.code === 'string' ? failure.code : '', message: failure.message ?? '回答失败' };
      },
    );
    return result;
  });
  // Pasted or picked files: store them beside the project and hand back the path the
  // prompt should mention. Herdr's prompt channel is text-only, so the Agent reads the file.
  app.post<{ Params: { id: string } }>('/api/agents/:id/attachments', { bodyLimit: Math.ceil(maxAttachmentBytes / 3) * 4 + 1024 * 1024 }, async request => {
    const input = object(request.body);
    const expectedSession = optionalText(input.expectedSession, 4096);
    verifySessionClaim(request.params.id, expectedSession);
    await ready(); const target = agent(request.params.id);
    verifyExpectedSession(expectedSession, target.sessionId);
    const owner = project(panel(target.panelId).projectId);
    if (!owner.path) fail('项目没有可用目录，无法保存附件', 409);
    const encoded = text(input.data_base64, Math.ceil(maxAttachmentBytes / 3) * 4 + 8);
    const data = Buffer.from(encoded, 'base64');
    if (!data.length) fail('附件内容为空');
    if (data.length > maxAttachmentBytes) fail('单个附件不能超过 20 MB', 413);
    const { base, extension } = attachmentName(input.name);
    // Images are identified by their bytes. A file that claims to be one of the four
    // supported images but does not start like one is refused instead of stored as is.
    const image = imageSignature(data);
    const claimedImage = imageTypes.has(String(input.content_type ?? '')) || imageExtensions.has(extension);
    if (!image && claimedImage) fail('图片内容与格式不匹配，只支持 PNG、JPEG、GIF 或 WebP 图片');
    const directory = join(owner.path, attachmentDirectory);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const path = join(directory, `${stamp}-${randomUUID().slice(0, 8)}-${base}${image ? `.${attachmentExtensions[image]}` : extension}`);
    // The file must not outlive the native session it was uploaded for: hold the TUI
    // lock and re-read the identity immediately before the first filesystem write.
    await withAgentLock(target.id, async () => {
      verifyExpectedSession(expectedSession, agent(target.id).sessionId);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(path, data, { mode: 0o600 });
    });
    // The composer references the file by its project-relative path so a message
    // carries it as a context file instead of pasting it into the prompt text.
    return { ok: true, path, relativePath: normalizeRelativePath(relative(owner.path, path)) };
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/stop', async request => {
    const runId = request.params.id;
    const input = optionalObject(request.body);
    const expectedAgentId = optionalText(input.expectedAgentId, 4096);
    const expectedSession = optionalText(input.expectedSession, 4096);
    // A cached stop must not answer a different member surface: validate the claim
    // before touching the shared in-flight result.
    const claimedRun = snapshot().runs.find(r => r.id === runId);
    if (claimedRun) verifyStopClaim(claimedRun.agentId, expectedAgentId, expectedSession);
    else {
      const owner = runAgentFromId(runId);
      if (owner) verifyStopClaim(owner, expectedAgentId, expectedSession);
    }
    for (const [id, value] of stoppingRuns) if (value.expires <= Date.now()) stoppingRuns.delete(id);
    const pending = stoppingRuns.get(runId); if (pending) return pending.result;
    const result = (async () => {
      await ready(); const run = snapshot().runs.find(r => r.id === runId);
      if (!run) {
        // The run id changed with the native session, but it still names the Agent the
        // caller meant: a stale member surface gets 409 instead of a misleading 404.
        const owner = runAgentFromId(runId);
        if (owner) verifyStopClaim(owner, expectedAgentId, expectedSession);
        fail('运行状态已变化，请刷新后重试', 404);
      }
      // `ready()` refreshed the snapshot; the run's Agent and session must still be
      // the ones the caller saw, even when the run has already settled.
      verifyStopClaim(run.agentId, expectedAgentId, expectedSession);
      if (!['running', 'queued'].includes(run.status)) return { ok: true, alreadySettled: true };
      agent(run.agentId);
      await withAgentLock(run.agentId, async () => {
        verifyStopClaim(run.agentId, expectedAgentId, expectedSession);
        await transport.call('agent.send_keys', { target: run.agentId, keys: ['ctrl+c'] });
      });
      // A native transcript only records that a turn was interrupted, never who interrupted
      // it. This line lets a spontaneous interrupt be checked against a stop request.
      console.warn(`[better-herdr] stop-run run=${runId} agent=${run.agentId} at=${new Date().toISOString()}`);
      await source.refreshFresh(); return { ok: true };
    })();
    stoppingRuns.set(runId, { result, expires: Date.now() + 30000 }); return result;
  });
  app.post('/api/runs/:id/retry', async () => fail('请先在 Herdr 中确认上一条消息是否已发送，再决定是否重试。工作台不会自动重发。', 409));
  // Existing Herdr projects are always readable: only the path is resolved here.
  async function fileRoot(id: string) { return resolveProjectPath(project(id).path); }
  const fileAccess = () => ({ scope: settings.settings.previewScope ?? 'project', allowedRoots: previewRoots });
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/files', async request => listFiles(await fileRoot(request.params.id), request.query.path ?? ''));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/file', async request => readProjectFile(await fileRoot(request.params.id), request.query.path ?? '', fileAccess()));
  app.get<{ Params: { id: string }; Querystring: { path?: string; offset?: string } }>('/api/projects/:id/preview', async request => getFilePreview(await fileRoot(request.params.id), request.query.path ?? '', fileAccess(), request.query.offset === undefined ? undefined : Number(request.query.offset)));
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/api/projects/:id/asset', async (request, reply) => { const asset = await readProjectAsset(await fileRoot(request.params.id), request.query.path ?? '', fileAccess()); reply.header('Content-Security-Policy', "sandbox; default-src 'none'").header('Content-Disposition', 'inline'); return reply.type(asset.mime).send(asset.buffer); });
  // HTML previews run their scripts with the project's relative resources intact. The
  // iframe cannot send the Authorization header, so a short-lived ticket rides in the
  // path (relative resources keep it) and the route authenticates against that instead.
  const sitePolicy = "sandbox allow-scripts allow-forms allow-popups allow-modals; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; media-src 'self' data: blob: https:; connect-src 'none'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'";
  const siteTickets = new Map<string, { projectId: string; expires: number }>();
  app.post<{ Params: { id: string } }>('/api/projects/:id/site-ticket', async request => {
    const id = request.params.id;
    await fileRoot(id);
    for (const [key, entry] of siteTickets) if (entry.expires <= Date.now()) siteTickets.delete(key);
    if (siteTickets.size >= 128) fail('预览请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex');
    siteTickets.set(ticket, { projectId: id, expires: Date.now() + 60 * 60 * 1000 });
    return { ticket };
  });
  app.get<{ Params: { id: string; ticket: string; '*': string } }>('/api/projects/:id/site/:ticket/*', async (request, reply) => {
    const entry = siteTickets.get(request.params.ticket);
    if (!entry || entry.projectId !== request.params.id || entry.expires <= Date.now()) {
      siteTickets.delete(request.params.ticket);
      fail('预览链接已失效，请重新打开文件', 403);
    }
    const site = await readProjectSiteFile(await fileRoot(request.params.id), request.params['*'] ?? '', fileAccess());
    return reply.header('X-Frame-Options', 'SAMEORIGIN').header('Content-Security-Policy', sitePolicy).header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'no-store').type(site.mime).send(site.buffer);
  });
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/projects/:id/search', async request => searchFiles(await fileRoot(request.params.id), request.query.q ?? ''));
  // A browser download cannot send the Authorization header. Mint a short-lived ticket
  // bound to one path so the browser can stream the file or ZIP straight to disk.
  const downloadTickets = new Map<string, { projectId: string; path: string; directory: boolean; expires: number }>();
  app.post<{ Params: { id: string } }>('/api/projects/:id/download-ticket', async request => {
    const id = request.params.id;
    const input = object(request.body);
    const path = input.path === undefined ? '' : text(input.path, 4096);
    const described = await describeProjectDownload(await fileRoot(id), path);
    for (const [key, entry] of downloadTickets) if (entry.expires <= Date.now()) downloadTickets.delete(key);
    if (downloadTickets.size >= 64) fail('下载请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex');
    downloadTickets.set(ticket, { projectId: id, path, directory: described.directory, expires: Date.now() + 5 * 60 * 1000 });
    return { url: `/api/projects/${encodeURIComponent(id)}/download/${ticket}`, name: described.directory ? `${described.name}.zip` : described.name };
  });
  app.get<{ Params: { id: string; ticket: string } }>('/api/projects/:id/download/:ticket', async (request, reply) => {
    const entry = downloadTickets.get(request.params.ticket);
    if (!entry || entry.projectId !== request.params.id || entry.expires <= Date.now()) {
      downloadTickets.delete(request.params.ticket);
      fail('下载链接已失效，请重试', 410);
    }
    const root = await fileRoot(entry.projectId);
    if (entry.directory) {
      const archive = await createProjectArchive(root, entry.path);
      return reply.header('Content-Disposition', attachmentDisposition(archive.name)).type('application/zip').send(archive.stream);
    }
    const file = await openProjectDownload(root, entry.path);
    return reply.header('Content-Disposition', attachmentDisposition(file.name)).header('Content-Length', String(file.size)).type('application/octet-stream').send(file.stream);
  });
  // A mirror ticket is single-use and bound to one discovered pane; the CDP port
  // always comes from discovery, never from the client.
  app.post<{ Params: { paneId: string } }>('/api/browser-panes/:paneId/ticket', async request => {
    const pane = snapshot().browserPanes.find(item => item.id === request.params.paneId);
    if (!pane) fail('浏览器分屏不存在或已关闭', 404);
    for (const [key, entry] of browserPaneTickets) if (entry.expires <= Date.now()) browserPaneTickets.delete(key);
    if (browserPaneTickets.size >= 64) fail('实时连接请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex');
    browserPaneTickets.set(ticket, { expires: Date.now() + 30000, paneId: pane.id });
    return { ticket };
  });
  // A terminal socket may reconnect after a network blip, so unlike the mirror
  // ticket this one is reusable within its short lifetime. It is still bound to
  // one pane and minted only for an authenticated, same-origin client. An Agent
  // pane uses the same stream: its tab's CLI is a real Herdr terminal.
  /** A pane the workbench can show as a terminal: a plain terminal or a top-level Agent. */
  function terminalPaneFor(paneId: string) {
    const current = snapshot();
    return current.terminalPanes.find(item => item.id === paneId)
      ?? current.agents.find(item => item.id === paneId && !item.parentAgentId);
  }
  app.post<{ Params: { paneId: string } }>('/api/panes/:paneId/terminal-ticket', async request => {
    const pane = terminalPaneFor(request.params.paneId);
    if (!pane) fail('终端不存在或已关闭', 404);
    for (const [key, entry] of terminalTickets) if (entry.expires <= Date.now()) terminalTickets.delete(key);
    if (terminalTickets.size >= 64) fail('实时连接请求过多，请稍后重试', 429);
    const ticket = randomBytes(24).toString('hex');
    terminalTickets.set(ticket, { expires: Date.now() + 10 * 60_000, paneId: pane.id });
    return { ticket };
  });
  // Scrolling lives server-side because the browser mirror has no real history
  // and no truthful mouse/alternate-screen mode; Herdr owns the only viewport
  // that can be moved without guessing input for the program.
  app.get<{ Params: { paneId: string } }>('/api/panes/:paneId/terminal-scroll', async request => {
    if (!terminalPaneFor(request.params.paneId)) fail('终端不存在或已关闭', 404);
    return terminalScroll.read(request.params.paneId);
  });
  app.post<{ Params: { paneId: string } }>('/api/panes/:paneId/terminal-scroll', async request => {
    if (!terminalPaneFor(request.params.paneId)) fail('终端不存在或已关闭', 404);
    const scroll = parseTerminalScrollRequest(request.body);
    return terminalScroll.scroll(request.params.paneId, scroll);
  });
  if (options.staticDir) {
    const root = resolve(options.staticDir);
    // A build's assets never change; keeping their compressed form avoids redoing the work per load.
    const compressedAssets = new Map<string, Buffer>();
    // Weak comparison: the request may list several tags and/or use `W/`.
    const weakEtagMatches = (header: string | string[] | undefined, etag: string): boolean => {
      if (!header) return false;
      const tag = etag.replace(/^W\//, '');
      const values = Array.isArray(header) ? header : [header];
      return values.some(value => value.split(',').some(raw => {
        const candidate = raw.trim();
        return candidate === '*' || candidate.replace(/^W\//, '') === tag;
      }));
    };
    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith('/api/')) return reply.code(404).send({ error: '接口不存在' });
      if (!['GET', 'HEAD'].includes(request.method)) return reply.code(405).send({ error: '请求方法不支持' });
      // Fastify rejects malformed percent escapes before routing, but the handler
      // must not depend on that: an unparsable path stays a client error.
      let pathname: string;
      try { pathname = decodeURIComponent(request.url.split('?')[0]); }
      catch { return reply.code(400).type('text/plain').send('请求路径无效'); }
      // A stale build without the dev artwork must not turn icons into the HTML
      // shell, so a missing alias falls back to the production file.
      const alias = options.variant === 'development' ? DEV_STATIC_ALIASES[pathname] : undefined;
      const served = alias && await stat(resolve(root, `.${alias}`)).then(facts => facts.isFile(), () => false) ? alias : pathname;
      const path = resolve(root, `.${served}`); if (path !== root && !path.startsWith(root + sep)) return reply.code(404).send();
      let file = path, facts: Awaited<ReturnType<typeof stat>> | undefined;
      try { facts = await stat(file); if (!facts.isFile()) { file = join(root, 'index.html'); facts = undefined; } }
      catch {
        // A missing service worker must stay missing. Falling back to the HTML shell
        // would make the browser register markup as JavaScript.
        if (pathname === '/sw.js') return reply.code(404).type('text/plain').send('Service worker not found');
        if (request.url.startsWith('/assets/')) return reply.code(404).send({ error: '页面版本已更新，请刷新工作台' });
        file = join(root, 'index.html');
      }
      reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' blob: ws: wss:; font-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
      const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
      // Hashed assets may cache forever. The HTML, manifest and service worker
      // must revalidate: caching either of the last two would pin an old shell.
      // Fonts live under a versioned directory (/fonts/<name>-<version>/), so
      // their immutable cache stays correct across releases.
      // The Ghostty WASM is un-hashed at the app root, so it must revalidate too.
      const revalidate = extname(file) === '.html' || pathname === '/sw.js' || pathname === '/manifest.webmanifest' || pathname === '/ghostty-vt.wasm';
      reply.header('Cache-Control', revalidate ? 'no-cache' : 'public, max-age=31536000, immutable');
      if (pathname === '/sw.js') reply.header('Service-Worker-Allowed', '/');
      try {
        const type = mime[extname(file)] || 'application/octet-stream';
        const compressible = /^(?:text\/|application\/(?:javascript|json|manifest\+json|wasm)|image\/svg)/.test(type);
        const info = facts ?? await stat(file).catch(() => undefined);
        // Responses that may be compressed must advertise it consistently, even
        // when this client received the identity encoding.
        if (info && compressible && info.size >= 1024) reply.header('Vary', 'Accept-Encoding');
        if (revalidate && info) {
          const etag = `W/"${info.size}-${Math.trunc(Number(info.mtimeMs))}"`;
          reply.header('ETag', etag);
          // Validate before reading or compressing the file.
          if (weakEtagMatches(request.headers['if-none-match'], etag)) return reply.code(304).send();
        }
        const body = await readFile(file);
        reply.type(type);
        const encoding = preferredEncoding(request.headers['accept-encoding']);
        // Images and fonts are already compressed; the build's JS, CSS and WASM are what cost the most.
        if (encoding && compressible && body.length >= 1024) {
          const key = `${encoding}:${file}:${info?.mtimeMs ?? 0}:${info?.size ?? body.length}`;
          let packed = compressedAssets.get(key);
          if (!packed) {
            packed = await compress(body, encoding, 5);
            if (compressedAssets.size >= 32) compressedAssets.delete(compressedAssets.keys().next().value!);
            compressedAssets.set(key, packed);
          }
          return reply.header('Vary', 'Accept-Encoding').header('Content-Encoding', encoding).header('Content-Length', packed.length).send(packed);
        }
        return reply.send(body);
      } catch { return reply.code(503).type('text/plain').send('工作台前端尚未构建，请联系管理员。'); }
    });
  }
  // Browsers always offer permessage-deflate; compressing the initial snapshot is most of the win.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 3 } } });
  // maxPayload counts UTF-8 bytes. Input text is capped at 128K UTF-16 characters,
  // which can exceed 256K bytes once CJK characters are encoded (and JSON-escaped).
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  // Terminal input arrives as JSON; a large paste is still bounded well below this.
  const terminalWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  // Mobile browsers often survive a network switch without a close frame; ping like the events channel.
  const browserAlive = new WeakMap<WebSocket, boolean>();
  // The event channel needs the same half-open detection: a frozen PWA can leave a socket that
  // accepts writes and never answers, so every ping has to be proven by a pong.
  const eventAlive = new WeakMap<WebSocket, boolean>();
  app.server.on('upgrade', (request, socket, head) => {
    const reject = () => { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); };
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (!request.headers.origin || !originAllowed(request.headers.origin, request.headers.host ?? '')) { reject(); return; }
    const ticket = url.searchParams.get('ticket') ?? '';
    if (url.pathname === '/api/events') {
      const expires = tickets.get(ticket) ?? 0; tickets.delete(ticket);
      if (expires <= Date.now()) { reject(); return; }
      const since = Number(url.searchParams.get('since') ?? 0);
      wss.handleUpgrade(request, socket, head, peer => {
        peers.add(peer);
        eventAlive.set(peer, true);
        peer.on('pong', () => eventAlive.set(peer, true));
        peer.on('close', () => { peers.delete(peer); eventAlive.delete(peer); });
        // Replay only when every missed frame is still logged; otherwise the snapshot is the only safe base.
        const oldest = eventLog[0]?.seq ?? eventSeq + 1;
        if (Number.isSafeInteger(since) && since > 0 && since <= eventSeq && since >= oldest - 1) {
          for (const entry of eventLog) if (entry.seq > since) peer.send(entry.data);
          return;
        }
        const value = transportSnapshot();
        peer.send(JSON.stringify({ type: 'reset', snapshot: value, seq: value.seq }));
      });
      return;
    }
    const paneLive = /^\/api\/browser-panes\/([^/]+)\/live$/.exec(url.pathname);
    if (paneLive) {
      const entry = browserPaneTickets.get(ticket); browserPaneTickets.delete(ticket);
      let paneId = '';
      try { paneId = decodeURIComponent(paneLive[1]); } catch { reject(); return; }
      const pane = entry && entry.expires > Date.now() && entry.paneId === paneId
        ? source.snapshot().browserPanes.find(item => item.id === paneId)
        : undefined;
      if (!pane) { reject(); return; }
      browserWss.handleUpgrade(request, socket, head, peer => {
        browserAlive.set(peer, true);
        peer.on('pong', () => browserAlive.set(peer, true));
        const mirror = new BrowserPaneMirror(pane, peer);
        paneMirrors.add(mirror);
        peer.on('close', () => paneMirrors.delete(mirror));
        void mirror.start();
      });
      return;
    }
    const terminalLive = /^\/api\/panes\/([^/]+)\/terminal$/.exec(url.pathname);
    if (terminalLive) {
      const entry = terminalTickets.get(ticket);
      let paneId = '';
      try { paneId = decodeURIComponent(terminalLive[1]); } catch { reject(); return; }
      const current = entry && entry.expires > Date.now() && entry.paneId === paneId ? source.snapshot() : undefined;
      const pane = current?.terminalPanes.find(item => item.id === paneId)
        ?? current?.agents.find(item => item.id === paneId && !item.parentAgentId);
      if (!pane) { reject(); return; }
      terminalWss.handleUpgrade(request, socket, head, peer => {
        browserAlive.set(peer, true);
        peer.on('pong', () => browserAlive.set(peer, true));
        let session: TerminalSession | undefined;
        let closed = false;
        let attaching = false;
        const pending: TerminalClientFrame[] = [];
        const send = (frame: TerminalServerFrame) => {
          if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify(frame));
        };
        const sendBinary = (frame: Uint8Array) => {
          if (peer.readyState === WebSocket.OPEN) peer.send(frame, { binary: true });
        };
        const client: TerminalClient = { send, sendBinary };
        const scrollFailure = (error: unknown, id?: number): TerminalServerFrame => ({
          kind: 'scroll_error',
          ...(id === undefined ? {} : { id }),
          message: error instanceof Error ? error.message : '终端滚动失败，请稍后重试。',
          statusCode: error instanceof TerminalScrollError ? error.statusCode : 502,
        });
        const applyScroll = async (frame: Extract<TerminalClientFrame, { kind: 'scroll' | 'scroll_sync' }>): Promise<void> => {
          // A gesture queued before the socket closed must not reach Herdr.
          if (closed) return;
          try {
            if (frame.kind === 'scroll') {
              const state = await terminalScroll.scroll(paneId, frame);
              if (!closed) send({ kind: 'scroll_state', id: frame.id, state });
              return;
            }
            const state = await terminalScroll.read(paneId);
            if (!closed) send({ kind: 'scroll_state', ...(frame.id === undefined ? {} : { id: frame.id }), state });
          } catch (error) {
            if (!closed) send(scrollFailure(error, frame.id));
          }
        };
        // One terminal gesture at a time, in arrival order: two wheels racing
        // through pane.get/pane.scroll would answer out of order and move twice
        // from the same position. The app-level queue is per connection.
        let scrollQueue: Promise<void> = Promise.resolve();
        const enqueueScroll = (frame: Extract<TerminalClientFrame, { kind: 'scroll' | 'scroll_sync' }>) => {
          scrollQueue = scrollQueue.then(() => applyScroll(frame)).catch(() => undefined);
        };
        /** Frames queued before `attached` keep their arrival order once the session exists. */
        const dispatchFrame = (frame: TerminalClientFrame) => {
          if (frame.kind === 'scroll' || frame.kind === 'scroll_sync') enqueueScroll(frame);
          else session?.handle(client, frame);
        };
        let wsScroll = false;
        peer.on('message', raw => {
          let value: unknown;
          try { value = JSON.parse(String(raw)); } catch { return; }
          const frame = parseTerminalClientFrame(value);
          if (!frame) return;
          if (frame.kind === 'scroll' || frame.kind === 'scroll_sync') {
            // A gesture cannot run before the controller exists; it waits in
            // the same bounded queue as input so arrival order is preserved.
            if (session) enqueueScroll(frame);
            else if (pending.length < 64) pending.push(frame);
            return;
          }
          if (frame.kind === 'attach') {
            if (attaching || session || frame.sessionId !== paneId) return;
            attaching = true;
            // The server supports WS scrolling; the client's declaration is the
            // other half of the negotiation, and old clients must not get a
            // frame they never asked for.
            wsScroll = frame.capabilities?.wsScroll === true;
            void terminalSessions.attach(paneId, client, frame.viewport, frame.capabilities).then(attached => {
              attaching = false;
              if (closed) { terminalSessions.detach(paneId, client); return; }
              session = attached;
              // One initial state through the same serial queue, before every
              // gesture queued behind `attached`: no late read can overwrite a
              // newer scroll answer. A failed read is an error frame, never a
              // broken terminal connection.
              if (wsScroll) enqueueScroll({ kind: 'scroll_sync' });
              for (const waiting of pending.splice(0)) dispatchFrame(waiting);
            }).catch(error => {
              attaching = false;
              if (!closed) send({ kind: 'error', message: error instanceof Error ? error.message : '终端连接失败。' });
            });
            return;
          }
          if (session) session.handle(client, frame);
          else if (pending.length < 64) pending.push(frame);
        });
        peer.on('close', () => {
          closed = true;
          pending.length = 0;
          terminalSessions.detach(paneId, client);
        });
      });
      return;
    }
    reject();
  });
  function broadcast(event: Record<string, unknown>) {
    const seq = ++eventSeq;
    emit(JSON.stringify({ ...event, seq }), seq);
  }
  /**
   * Herdr can close tabs/workspaces without a workbench request (native UI, crashed Agent).
   * Every successful snapshot read reconciles the kept state against what still exists;
   * the same sweep also covers workbench-initiated closes, so the two paths cannot drift.
   */
  function sweepExternalChanges(current: Snapshot) {
    let dropped = false;
    const liveAgents = new Set(current.agents.map(item => item.id));
    for (const agent of previousSnapshot.agents) {
      if (liveAgents.has(agent.id)) continue;
      terminalSessions.close(agent.id);
      for (const [key, entry] of terminalTickets) if (entry.paneId === agent.id) terminalTickets.delete(key);
      source.clearAgentConfig(agent.id);
      pendingConfigSessions.delete(agent.id);
      for (const item of pending.get(agent.id) ?? []) { sentAt.delete(item.id); admittedIdentities.delete(item.id); }
      if (pending.delete(agent.id)) dropped = true;
    }
    const livePanes = new Set([...current.browserPanes, ...current.terminalPanes].map(item => item.id));
    // Browser-pane discovery is best effort: a failed discovery removes them from the
    // projection while the native pane is still alive. Only the native pane list may
    // prove a pane is gone; without a successful read, keep the mirrors and tickets.
    const nativePanes = source.raw?.panes;
    for (const pane of [...previousSnapshot.browserPanes, ...previousSnapshot.terminalPanes]) {
      if (livePanes.has(pane.id)) continue;
      if (!nativePanes || nativePanes.some(item => item.pane_id === pane.id)) continue;
      terminalSessions.close(pane.id);
      for (const mirror of [...paneMirrors]) if (mirror.paneId === pane.id) mirror.stop();
      for (const [key, entry] of browserPaneTickets) if (entry.paneId === pane.id) browserPaneTickets.delete(key);
      for (const [key, entry] of terminalTickets) if (entry.paneId === pane.id) terminalTickets.delete(key);
    }
    if (dropped) publishPending();
  }
  const publish = (value: Snapshot) => {
    // One projection per publish: reconciling provisional messages twice would mutate the
    // ledger twice and could make the event diff disagree with `previousSnapshot`.
    const current = visible(value);
    sweepExternalChanges(current);
    // Pane metadata and runtime are not Entities, but they are also far smaller than the
    // snapshot. Ship them as their own lightweight events instead of a multi-megabyte reset.
    const panesChanged = JSON.stringify(current.browserPanes) !== JSON.stringify(previousSnapshot.browserPanes)
      || JSON.stringify(current.terminalPanes) !== JSON.stringify(previousSnapshot.terminalPanes)
      || JSON.stringify(current.paneOrder) !== JSON.stringify(previousSnapshot.paneOrder);
    if (panesChanged) broadcast({ type: 'panes', browserPanes: current.browserPanes, terminalPanes: current.terminalPanes, paneOrder: current.paneOrder });
    const runtimeChanged = JSON.stringify(current.runtime) !== JSON.stringify(previousSnapshot.runtime)
      || JSON.stringify(current.capabilities) !== JSON.stringify(previousSnapshot.capabilities);
    if (runtimeChanged) broadcast({ type: 'runtime', runtime: current.runtime, capabilities: current.capabilities });
    // The entity diff always runs: a metadata change must not suppress messages or runs.
    // Keep `agents` before `messages`: the client drops a switched session's messages on
    // the Agent upsert and relies on the messages that follow to refill the new window.
    for (const entity of ['projects', 'sessions', 'panels', 'agents', 'messages', 'runs', 'backgroundTasks'] as const) {
      const previous = new Map(previousSnapshot[entity].map(record => [record.id, record]));
      const currentRecords = new Set(current[entity].map(record => record.id));
      for (const record of current[entity]) if (JSON.stringify(record) !== JSON.stringify(previous.get(record.id))) broadcast({ type: 'upsert', entity, record });
      for (const id of previous.keys()) if (!currentRecords.has(id)) broadcast({ type: 'remove', entity, id });
    }
    if (JSON.stringify(current.ui) !== JSON.stringify(previousSnapshot.ui)) broadcast({ type: 'ui', ui: current.ui });
    previousSnapshot = current;
    // Fire-and-forget: notifications must never delay or break the live broadcast.
    try { push.observe(current); } catch (error) { console.error('push-observe-failed', error instanceof Error ? error.message : error); }
  };
  source.on('change', publish);
  const keepalive = setInterval(() => {
    for (const peer of peers) {
      if (peer.readyState !== WebSocket.OPEN || eventAlive.get(peer) === false) { peer.terminate(); continue; }
      eventAlive.set(peer, false);
      try { peer.ping(); } catch { peer.terminate(); }
    }
  }, 20000); keepalive.unref();
  // An uncertain prompt can settle between two source changes (a transcript row lands after the
  // status already changed); keep its receipt open and check it without ever resending.
  const reconcileTimer = setInterval(() => reconcileUnconfirmed(), 5000); reconcileTimer.unref();
  const browserKeepalive = setInterval(() => {
    for (const clients of [browserWss.clients, terminalWss.clients]) for (const peer of clients) {
      if (browserAlive.get(peer) === false) { peer.terminate(); continue; }
      browserAlive.set(peer, false);
      try { peer.ping(); } catch { peer.terminate(); }
    }
  }, 20000);
  browserKeepalive.unref();
  app.addHook('preClose', async () => { clearInterval(keepalive); clearInterval(reconcileTimer); clearInterval(browserKeepalive); for (const mirror of paneMirrors) mirror.stop(); paneMirrors.clear(); terminalSessions.closeAll(); source.close(); for (const peer of peers) peer.terminate(); tickets.clear(); browserPaneTickets.clear(); terminalTickets.clear(); await flushOutbox(); });
  app.addHook('onClose', async () => { clearInterval(keepalive); clearInterval(reconcileTimer); clearInterval(browserKeepalive); for (const mirror of paneMirrors) mirror.stop(); paneMirrors.clear(); terminalSessions.closeAll(); source.close(); source.off('change', publish); wss.close(); browserWss.close(); terminalWss.close(); });
  await source.start();
  return { app, source, token, csrf, snapshot };
}
