import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Dialog, type Download, type FileChooser, type Page } from 'playwright';
import { WebSocket } from 'ws';
import { BROWSER_LIMITS, type BrowserCommand, type BrowserDialogType, type BrowserEvent, type BrowserViewport } from '../shared/browser.js';

type Options = {
  allowedOrigins?: string[];
  blockedPorts?: number[];
  /**
   * Temporary mode: Chromium performs its own networking, so its real error
   * pages and certificate interstitials reach the canvas. Origin, private
   * address and blocked-port checks are skipped at navigation time; only
   * http(s) and the credential rule remain. Settings validation stays strict.
   */
  passthrough?: boolean;
  /** Injectable for tests that need to simulate a missing browser. */
  launch?: (options: ChromiumLaunchOptions) => Promise<Browser>;
};
type SessionPage = {
  id: string;
  page: Page;
  cdp: CDPSession;
  lastUrl: string;
  chooser?: FileChooser;
};
type StagedFile = { name: string; mimeType: string; buffer: Buffer; at: number };
type Session = {
  panelId: string;
  context: BrowserContext;
  /** Every page in this panel's context; the canvas follows `activeId`. */
  pages: Map<string, SessionPage>;
  activeId: string;
  /** The active page and its CDP session, mirrored from `pages` for the input path. */
  page: Page;
  cdp: CDPSession;
  viewport: BrowserViewport;
  client?: WebSocket;
  idleTimer?: ReturnType<typeof setTimeout>;
  screencasting: boolean;
  lastUsed: number;
  lastError: boolean;
  lastUrl: string;
  stateSeq: number;
  navSeq: number;
  pageSeq: number;
  dialogSeq: number;
  /** Dialogs block their page; the client answers them in order. */
  dialogs: { id: number; dialog: Dialog; pageId: string }[];
  staged: Map<string, StagedFile>;
  downloads: Map<string, { name: string; path: string; at: number }>;
};

const NAV_TIMEOUT = 30_000;
const DNS_TIMEOUT = 5_000;
const MAX_SESSIONS = 4;
const IDLE_MS = 120_000;
const MAX_FRAME_BUFFERED = 2 * 1024 * 1024;
const MAX_POINTS = 2;
/** Grant what the page asks for; only downloads stay disabled. */
const BROWSER_PERMISSIONS = [
  'accelerometer', 'ambient-light-sensor', 'background-sync', 'camera', 'clipboard-read', 'clipboard-write',
  'geolocation', 'gyroscope', 'local-fonts', 'local-network-access', 'magnetometer', 'microphone', 'midi',
  'midi-sysex', 'notifications', 'payment-handler', 'screen-wake-lock', 'storage-access',
] as const;
const MAX_STAGED_FILES = 8;
const STAGED_FILE_MS = 5 * 60_000;

class BrowserServiceError extends Error {
  readonly expose = true;
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'BrowserServiceError';
  }
}

function hostname(url: URL) { return url.hostname.replace(/^\[|\]$/g, ''); }
function loopback(host: string) {
  return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}
/** A hostname must not resolve into the viewer's own network unless the operator typed an IP. */
function privateAddress(address: string) {
  if (isIP(address) === 4) return /^(10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(address);
  if (isIP(address) === 6) return /^(?:f[cd]|fe[89ab])/i.test(address);
  return false;
}
function forbiddenHost(host: string) {
  host = host.replace(/\.$/, '');
  return host === 'metadata' || host === 'metadata.google.internal' || host.endsWith('.metadata.google.internal')
    || host === 'instance-data.ec2.internal' || host === '100.100.100.200' || host === '192.0.0.192'
    || host === 'fd00:ec2::254'
    || (isIP(host) === 4 && /^(0\.|169\.254\.|22[4-9]\.|2[3-5]\d\.)/.test(host))
    || (isIP(host) === 6 && (host === '::' || /^f[ef]/i.test(host) || host.startsWith('::ffff:')));
}
function publicMessage(error: unknown): string {
  if (error instanceof BrowserServiceError) return error.message;
  console.error(JSON.stringify({ level: 'error', message: 'browser command failed', detail: error instanceof Error ? error.message.split('\n')[0] : String(error) }));
  return '浏览器操作失败，请重试。';
}
function navigationMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED/.test(raw)) return '域名无法解析，请检查地址或网络。';
  if (/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET/.test(raw)) return '目标端口没有服务在监听，请先启动项目。';
  if (/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|Timeout/i.test(raw)) return '连接超时，请检查目标服务是否可达。';
  if (/ERR_UNSAFE_PORT/.test(raw)) return '这个端口不能用于预览。';
  if (/ERR_CERT_/.test(raw)) return '目标站点的 HTTPS 证书无效。可在页面上点「高级 → 继续前往」继续访问。';
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED/.test(raw)) return '目标地址被网络策略拦截，或代理连接失败。';
  if (/ERR_BLOCKED_BY_CLIENT|ERR_FAILED/.test(raw)) return '目标请求被安全策略拦截。';
  return raw.startsWith('HTTP ') ? `目标页面返回 ${raw}。` : '页面无法打开，请检查地址后重试。';
}
/** A navigation cancelled by a newer navigation or reload is not a failure. */
function isAborted(error: unknown): boolean {
  return /ERR_ABORTED|interrupted by another navigation|Navigation interrupted/i.test(error instanceof Error ? error.message : String(error));
}
function finite(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new BrowserServiceError('浏览器输入无效');
  return Math.min(max, Math.max(min, value));
}
function textValue(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new BrowserServiceError('浏览器输入无效');
  return value;
}
function bool(value: unknown): boolean { return value === true; }
function viewportValue(value: unknown): BrowserViewport {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const { width, height } = input;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || (width as number) < BROWSER_LIMITS.minWidth || (width as number) > BROWSER_LIMITS.maxWidth
    || (height as number) < BROWSER_LIMITS.minHeight || (height as number) > BROWSER_LIMITS.maxHeight) {
    throw new BrowserServiceError('预览视口无效，请选择支持的尺寸');
  }
  return { width: width as number, height: height as number };
}
/** WebSocket handshakes arrive as absolute ws:// URLs while the proxy speaks HTTP. */
function httpUrl(value: string): string {
  return value.startsWith('ws://') ? `http://${value.slice(5)}` : value.startsWith('wss://') ? `https://${value.slice(6)}` : value;
}

class UrlPolicy {
  private readonly origins = new Set<string>();
  private readonly ports = new Set<number>();
  private readonly fixedPorts = new Set<number>();
  private readonly passthrough: boolean;
  private proxyPort?: number;

  constructor(options: Options) {
    this.passthrough = options.passthrough === true;
    for (const port of options.blockedPorts ?? []) this.blockFixedPort(port);
    // Validate seed origins the same way as the settings page so blocked ports cannot slip in.
    for (const origin of this.validateOrigins(options.allowedOrigins ?? [])) this.origins.add(origin);
  }

  blockPort(port: number) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BrowserServiceError('blockedPorts 端口必须为 1–65535 的整数');
    this.ports.add(port);
  }

  blockFixedPort(port: number) {
    this.blockPort(port);
    this.fixedPorts.add(port);
  }

  /** The proxy's ephemeral port changes when Chromium restarts; do not accumulate old ones. */
  setProxyPort(port: number) {
    this.blockPort(port);
    if (this.proxyPort !== undefined && this.proxyPort !== port && !this.fixedPorts.has(this.proxyPort)) this.ports.delete(this.proxyPort);
    this.proxyPort = port;
  }

  // Settings changes are validated before they are persisted, then this set is
  // swapped atomically. The proxy and every Chromium request use the same policy.
  validateOrigins(values: unknown): string[] {
    if (!Array.isArray(values)) throw new BrowserServiceError('允许地址必须是数组');
    if (values.length > 32) throw new BrowserServiceError('允许地址最多 32 个');
    const next = new Set<string>();
    for (const value of values) {
      if (typeof value !== 'string') throw new BrowserServiceError('允许地址必须是文本');
      if (value.length > 2048) throw new BrowserServiceError('允许地址过长');
      const url = this.parse(value, true);
      if (url.pathname !== '/' || url.search || url.hash) throw new BrowserServiceError('允许地址必须是完整 origin，不能包含路径、查询或片段');
      if (this.ports.has(Number(url.port || (url.protocol === 'https:' ? 443 : 80)))) throw new BrowserServiceError('这个端口不能加入预览白名单');
      next.add(url.origin);
    }
    return [...next];
  }

  setAllowedOrigins(origins: string[]) {
    this.origins.clear();
    for (const origin of origins) this.origins.add(origin);
  }

  get allowedOrigins(): string[] { return [...this.origins]; }

  parse(value: string, configuring = false): URL {
    let url: URL;
    try {
      if (typeof value !== 'string' || !value || value !== value.trim() || /[\\\u0000- \u007f]/.test(value)) throw new Error();
      url = new URL(value);
    } catch { throw new BrowserServiceError('请输入有效的完整地址'); }
    const host = hostname(url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new BrowserServiceError('项目预览只支持 HTTP 或 HTTPS 地址');
    // Passthrough hands network decisions to the real browser so its own error
    // pages and certificate interstitials can be mirrored, and so Basic Auth can
    // be entered as http://user:pass@host. Settings validation (`configuring`)
    // keeps every check.
    if (!configuring && this.passthrough) return url;
    if (url.username || url.password || /^[a-z]+:\/\/[^/?#]*@/i.test(value)) throw new BrowserServiceError('预览地址不能包含用户名或密码');
    if (forbiddenHost(host)) throw new BrowserServiceError('这个地址不允许用于项目预览');
    if (!configuring && !loopback(host) && !this.origins.has(url.origin)) {
      throw new BrowserServiceError('项目预览只支持本机地址或已在设置中允许的网站');
    }
    if (!configuring && this.ports.has(Number(url.port || (url.protocol === 'https:' ? 443 : 80)))) {
      throw new BrowserServiceError('这个端口不能用于项目预览，请换一个地址');
    }
    return url;
  }

  /**
   * CONNECT targets don't carry a scheme. A tunnel is accepted when either the
   * http or https origin is allowlisted; TLS verification still happens in Chromium.
   */
  parseTunnel(target: string): URL {
    let url: URL;
    try {
      if (!target || /[\\\u0000- \u007f]/.test(target)) throw new Error();
      url = new URL(`https://${target}/`);
    } catch { throw new BrowserServiceError('代理目标无效'); }
    const host = hostname(url);
    if (forbiddenHost(host)) throw new BrowserServiceError('这个地址不允许用于项目预览');
    const port = Number(url.port || 443);
    if (this.ports.has(port)) throw new BrowserServiceError('这个端口不能用于项目预览，请换一个地址');
    if (!loopback(host) && !this.origins.has(`https://${url.host}`) && !this.origins.has(`http://${url.host}`)) {
      throw new BrowserServiceError('项目预览只支持本机地址或已在设置中允许的网站');
    }
    return url;
  }

  async destination(url: URL): Promise<string> {
    this.parse(url.href);
    return this.resolve(url);
  }

  async tunnel(url: URL): Promise<string> {
    return this.resolve(url);
  }

  private async resolve(url: URL): Promise<string> {
    const host = hostname(url);
    if (isIP(host)) return host;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const addresses = await Promise.race([
        lookup(host, { all: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('URL DNS 解析超时')), DNS_TIMEOUT); }),
      ]);
      if (!addresses.length || addresses.some(({ address }) => forbiddenHost(address)
        || (host === 'localhost' && !loopback(address))
        || (!isIP(host) && host !== 'localhost' && (loopback(address) || privateAddress(address))))) {
        throw new Error('URL DNS 解析到了不允许的地址');
      }
      return (addresses.find(address => address.family === 4) ?? addresses[0]).address;
    } finally { clearTimeout(timer); }
  }
}

// Every Chromium request goes through this local proxy, including loopback.
// The proxy validates the destination and connects to the resolved IP so a
// hostname cannot be re-resolved to a different target between check and use.
class GuardedProxy {
  private readonly sockets = new Set<Duplex>();
  private readonly server: Server;

  constructor(private readonly policy: UrlPolicy) {
    this.server = createServer((incoming, outgoing) => { void this.request(incoming, outgoing); });
    this.server.on('connection', socket => this.track(socket));
    this.server.on('connect', (incoming, client, head) => { void this.connect(incoming, client, head); });
    this.server.on('upgrade', (incoming, socket, head) => { void this.upgrade(incoming, socket, head); });
    this.server.on('clientError', (_error, socket) => socket.destroy());
  }

  private track(socket: Duplex) {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => this.sockets.delete(socket));
  }

  private headers(incoming: IncomingHttpHeaders, host: string): IncomingHttpHeaders {
    const headers = Object.assign({}, incoming) as IncomingHttpHeaders;
    headers.host = host;
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    return headers;
  }

  private async request(incoming: IncomingMessage, outgoing: ServerResponse) {
    try {
      const url = this.policy.parse(httpUrl(incoming.url ?? ''));
      if (url.protocol !== 'http:') throw new Error('代理 HTTP 地址无效');
      const address = await this.policy.destination(url);
      if (outgoing.destroyed) return;
      const upstream = httpRequest({
        hostname: address, port: url.port || 80, path: url.pathname + url.search,
        method: incoming.method, headers: this.headers(incoming.headers, url.host), agent: false,
      }, response => {
        try {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        } catch {
          response.destroy();
          outgoing.writeHead(502); outgoing.end('Browser proxy could not load this page');
        }
      });
      upstream.on('socket', socket => this.track(socket));
      upstream.on('error', () => {
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end('Browser proxy could not load this page');
      });
      upstream.setTimeout(NAV_TIMEOUT, () => upstream.destroy());
      outgoing.on('close', () => upstream.destroy());
      incoming.pipe(upstream);
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(403);
      outgoing.end('Browser proxy blocked this URL');
    }
  }

  private async connect(incoming: IncomingMessage, client: Duplex, head: Buffer) {
    try {
      const url = this.policy.parseTunnel(incoming.url ?? '');
      const address = await this.policy.tunnel(url);
      if (client.destroyed) return;
      // Connect to the validated IP, never resolve the hostname again.
      const upstream = connect({ host: address, port: Number(url.port || 443) });
      this.track(upstream);
      upstream.setTimeout(NAV_TIMEOUT, () => upstream.destroy());
      client.on('error', () => upstream.destroy());
      client.on('close', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.on('close', () => client.destroy());
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream); upstream.pipe(client);
      });
    } catch { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  }

  private async upgrade(incoming: IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      const url = this.policy.parse(httpUrl(incoming.url ?? ''));
      if (url.protocol !== 'http:') throw new Error('代理 WebSocket 地址无效');
      const address = await this.policy.destination(url);
      if (socket.destroyed) return;
      const upstream = connect({ host: address, port: Number(url.port || 80) });
      this.track(upstream);
      upstream.setTimeout(NAV_TIMEOUT, () => upstream.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      upstream.on('close', () => socket.destroy());
      upstream.once('connect', () => {
        upstream.write(`${incoming.method ?? 'GET'} ${url.pathname}${url.search} HTTP/1.1\r\n`);
        for (const [name, value] of Object.entries(this.headers(incoming.headers, url.host))) {
          if (value === undefined) continue;
          for (const item of Array.isArray(value) ? value : [value]) upstream.write(`${name}: ${item}\r\n`);
        }
        upstream.write('\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream); upstream.pipe(socket);
      });
    } catch { socket.destroy(); }
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => { this.server.off('error', reject); resolve(); });
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('浏览器代理启动失败');
    return `http://127.0.0.1:${address.port}`;
  }

  async close() {
    for (const socket of this.sockets) socket.destroy();
    if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}

type ChromiumLaunchOptions = NonNullable<Parameters<typeof chromium.launch>[0]>;

/**
 * Playwright's bundled Chromium is optional in a self-contained deployment.
 * `chromium` covers both the Playwright cache and a `browsers/` directory next
 * to the executable; `chrome` is the last resort so preview keeps working on a
 * machine that only has Google Chrome installed.
 */
export async function launchChromium(
  launch: (options: ChromiumLaunchOptions) => Promise<Browser>,
  options: ChromiumLaunchOptions,
): Promise<Browser> {
  try {
    return await launch({ ...options, channel: 'chromium' });
  } catch (error) {
    try {
      return await launch({ ...options, channel: 'chrome' });
    } catch {
      throw error;
    }
  }
}

export class BrowserService {
  private readonly policy: UrlPolicy;
  private readonly passthrough: boolean;
  private readonly launchBrowser: (options: ChromiumLaunchOptions) => Promise<Browser>;
  private readonly sessions = new Map<string, Session>();
  private readonly clients = new Map<string, WebSocket>();
  private readonly opening = new Map<string, Promise<{ session: Session; created: boolean }>>();
  /** Input that arrived while Chromium was still starting; replayed after the first navigation. */
  private readonly waiting = new Map<string, { socket: WebSocket; commands: BrowserCommand[] }>();
  /** The connection that owns the startup window; input keeps queuing until replay finishes. */
  private readonly starting = new Map<string, WebSocket>();
  private browser?: Browser;
  private proxy?: GuardedProxy;
  private launching?: Promise<Browser>;
  private closed = false;
  private closing?: Promise<void>;

  constructor(options: Options = {}) {
    this.policy = new UrlPolicy(options);
    this.passthrough = options.passthrough === true;
    this.launchBrowser = options.launch ?? chromium.launch.bind(chromium);
  }

  validateOrigins(values: unknown): string[] { return this.policy.validateOrigins(values); }
  applyOrigins(origins: string[]): void { this.policy.setAllowedOrigins(this.policy.validateOrigins(origins)); }
  blockPort(port: number): void { this.policy.blockFixedPort(port); }
  get allowedOrigins(): string[] { return this.policy.allowedOrigins; }

  /** Stage uploads for the next `files` command; the browser only reads them from memory. */
  stageFiles(panelId: string, files: { name: string; mimeType: string; buffer: Buffer }[]): { id: string; name: string }[] {
    const session = this.sessions.get(panelId);
    if (!session) throw new BrowserServiceError('预览会话尚未建立，请先打开页面', 409);
    if (files.length > MAX_STAGED_FILES) throw new BrowserServiceError(`一次最多选择 ${MAX_STAGED_FILES} 个文件`);
    const now = Date.now();
    for (const [id, file] of session.staged) if (now - file.at > STAGED_FILE_MS) session.staged.delete(id);
    return files.map(file => {
      const id = randomUUID();
      session.staged.set(id, { ...file, at: now });
      return { id, name: file.name };
    });
  }

  /** A finished download stays in Chromium's temp directory until the context closes. */
  download(panelId: string, id: string): { name: string; path: string } {
    const entry = this.sessions.get(panelId)?.downloads.get(id);
    if (!entry) throw new BrowserServiceError('下载文件已过期，请重新下载', 404);
    return { name: entry.name, path: entry.path };
  }

  private async stageDownload(session: Session, download: Download) {
    try {
      const path = await download.path();
      if (!path) return;
      const now = Date.now();
      for (const [id, entry] of session.downloads) if (now - entry.at > 30 * 60_000) session.downloads.delete(id);
      const id = randomUUID();
      const name = download.suggestedFilename() || 'download';
      session.downloads.set(id, { name, path, at: now });
      this.publish(session, { type: 'download', id, name });
    } catch { /* cancelled, or the page/context closed before the file was ready */ }
  }

  attach(panelId: string, socket: WebSocket): void {
    if (this.closed) { socket.close(1013, '浏览器服务已关闭'); return; }
    // A new connection supersedes anything queued by the previous one.
    this.waiting.delete(panelId);
    const previous = this.clients.get(panelId);
    if (previous && previous !== socket) { try { previous.close(4001, '新的连接已接管'); } catch { /* already closed */ } }
    this.clients.set(panelId, socket);
    const session = this.sessions.get(panelId);
    if (session) { session.client = socket; clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      let command: BrowserCommand;
      try { command = JSON.parse(String(data)) as BrowserCommand; } catch { return; }
      void this.handle(panelId, socket, command).catch(error => this.send(socket, { type: 'error', message: publicMessage(error) }));
    });
    socket.on('close', () => {
      if (this.clients.get(panelId) === socket) this.clients.delete(panelId);
      const current = this.sessions.get(panelId);
      if (current && current.client === socket) {
        current.client = undefined;
        void this.stopScreencast(current);
        this.scheduleIdle(current);
      }
    });
    socket.on('error', () => { try { socket.close(); } catch { /* already closed */ } });
  }

  async closeSession(panelId: string): Promise<void> {
    const session = this.sessions.get(panelId);
    if (!session) return;
    this.sessions.delete(panelId);
    clearTimeout(session.idleTimer);
    session.screencasting = false;
    // A held dialog blocks its page; release it before the context goes away.
    for (const { dialog } of session.dialogs) await dialog.dismiss().catch(() => undefined);
    session.dialogs = [];
    try { await session.cdp.send('Page.stopScreencast'); } catch { /* not running */ }
    if (session.client) {
      // Only unregister the socket this session owns; a newer connection may have replaced it.
      if (this.clients.get(panelId) === session.client) this.clients.delete(panelId);
      try { session.client.close(4000, '预览已关闭'); } catch { /* already closed */ }
    }
    await session.context.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      for (const client of this.clients.values()) { try { client.close(1001, '服务正在关闭'); } catch { /* already closed */ } }
      this.clients.clear();
      for (const session of this.sessions.values()) {
        clearTimeout(session.idleTimer);
        session.screencasting = false;
        await session.context.close().catch(() => undefined);
      }
      this.sessions.clear();
      // A launch may still be in flight; let it observe `closed` and clean itself up.
      if (this.launching) await this.launching.catch(() => undefined);
      try { await this.browser?.close(); }
      finally { this.browser = undefined; await this.proxy?.close(); this.proxy = undefined; }
    })();
    return this.closing;
  }

  private send(socket: WebSocket, event: BrowserEvent) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  }

  private publish(session: Session, event: BrowserEvent) {
    if (session.client) this.send(session.client, event);
  }

  private async handle(panelId: string, socket: WebSocket, command: BrowserCommand, replaying = false) {
    if (!command || typeof command !== 'object' || typeof command.type !== 'string') return;
    if (command.type === 'open') { await this.open(panelId, socket, command); return; }
    const session = this.sessions.get(panelId);
    // Replayed commands are already past the queue; without this bypass they would
    // re-enter `waiting` forever while the startup window is still open.
    const starting = !replaying && this.starting.get(panelId) === socket;
    if (starting || !session || session.client !== socket) {
      // Chromium can take seconds to start, and the first navigation can be slow.
      // Keep input ordered until the startup replay drains instead of letting new
      // input overtake commands that were typed first.
      if (starting || (this.opening.has(panelId) && this.clients.get(panelId) === socket)) {
        const entry = this.waiting.get(panelId);
        if (entry && entry.socket === socket) {
          entry.commands.push(command);
          if (entry.commands.length > 32) entry.commands.shift();
        } else this.waiting.set(panelId, { socket, commands: [command] });
        return;
      }
      // The first open failed before a session existed; close so the client reconnects
      // instead of waiting forever for a navigate that will never be handled.
      if (!session) { try { socket.close(1011, '预览会话尚未建立'); } catch { /* already closed */ } }
      return;
    }
    session.lastUsed = Date.now();
    switch (command.type) {
      case 'navigate': {
        const url = this.policy.parse(textValue(command.url, BROWSER_LIMITS.maxUrl));
        await this.navigate(session, url.href);
        return;
      }
      case 'history': {
        await this.history(session, command.action);
        return;
      }
      case 'resize': {
        const viewport = viewportValue(command.viewport);
        await this.resize(session, viewport);
        return;
      }
      case 'pointer': {
        const x = finite(command.x, 0, session.viewport.width);
        const y = finite(command.y, 0, session.viewport.height);
        const action = command.action;
        if (!['move', 'down', 'up'].includes(action)) throw new BrowserServiceError('浏览器输入无效');
        const button = ['left', 'middle', 'right'].includes(command.button) ? command.button : 'left';
        const buttons = Math.round(finite(command.buttons ?? 0, 0, 31));
        const modifiers = Math.round(finite(command.modifiers ?? 0, 0, 15));
        await session.cdp.send('Input.dispatchMouseEvent', {
          type: action === 'move' ? 'mouseMoved' : action === 'down' ? 'mousePressed' : 'mouseReleased',
          // Blink decides whether a move is a drag from the button, not the buttons mask.
          x, y, button: action === 'move' ? (buttons ? button : 'none') : button,
          clickCount: action === 'move' ? 0 : Math.round(finite(command.clickCount, 0, 3)),
          buttons, modifiers,
        });
        return;
      }
      case 'wheel': {
        await session.cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: finite(command.x, 0, session.viewport.width),
          y: finite(command.y, 0, session.viewport.height),
          deltaX: finite(command.deltaX, -10000, 10000),
          deltaY: finite(command.deltaY, -10000, 10000),
          modifiers: Math.round(finite(command.modifiers ?? 0, 0, 15)),
        });
        return;
      }
      case 'key': {
        await this.key(session, command);
        return;
      }
      case 'text': {
        const text = textValue(command.text, BROWSER_LIMITS.maxText);
        if (text) await session.cdp.send('Input.insertText', { text });
        return;
      }
      case 'touch': {
        await this.touch(session, command);
        return;
      }
      case 'dialog': {
        const pending = session.dialogs[0];
        const id = Math.round(finite(command.id, 0, Number.MAX_SAFE_INTEGER));
        if (!pending || pending.id !== id) throw new BrowserServiceError('这个弹窗已经关闭');
        session.dialogs.shift();
        if (!command.accept) await pending.dialog.dismiss();
        else if (pending.dialog.type() === 'prompt') await pending.dialog.accept(textValue(command.text ?? '', BROWSER_LIMITS.maxText));
        else await pending.dialog.accept();
        this.emitDialog(session);
        return;
      }
      case 'page': {
        const id = textValue(command.id, 64);
        if (!session.pages.has(id)) throw new BrowserServiceError('这个窗口已经关闭');
        if (command.action === 'switch') { await this.activatePage(session, id); return; }
        if (command.action !== 'close') throw new BrowserServiceError('浏览器输入无效');
        if (id === 'main') throw new BrowserServiceError('主窗口不能关闭');
        await session.pages.get(id)!.page.close().catch(() => undefined);
        return;
      }
      case 'files': {
        const now = Date.now();
        for (const [id, file] of session.staged) if (now - file.at > STAGED_FILE_MS) session.staged.delete(id);
        const target = [...session.pages.values()].find(entry => entry.chooser);
        if (!target?.chooser) throw new BrowserServiceError('页面没有请求选择文件');
        const ids = Array.isArray(command.ids)
          ? command.ids.filter((id): id is string => typeof id === 'string').slice(0, MAX_STAGED_FILES)
          : [];
        const files = ids.map(id => session.staged.get(id)).filter((file): file is StagedFile => Boolean(file));
        if (ids.length && !files.length) throw new BrowserServiceError('文件已过期，请重新选择');
        await target.chooser.setFiles(files.map(file => ({ name: file.name, mimeType: file.mimeType, buffer: file.buffer })));
        target.chooser = undefined;
        for (const id of ids) session.staged.delete(id);
        return;
      }
      default: return;
    }
  }

  /** The socket that started an open may have closed or been replaced while Chromium booted. */
  private owned(panelId: string, socket: WebSocket) {
    return socket.readyState === WebSocket.OPEN && this.clients.get(panelId) === socket;
  }

  private releaseClient(session: Session, socket: WebSocket) {
    if (session.client !== socket) return;
    session.client = undefined;
    // Nobody is watching; stop encoding frames until the idle timer expires.
    void this.stopScreencast(session);
    this.scheduleIdle(session);
  }

  private async open(panelId: string, socket: WebSocket, command: Extract<BrowserCommand, { type: 'open' }>) {
    this.starting.set(panelId, socket);
    try {
      await this.openSession(panelId, socket, command);
      // Keep the startup window open until every queued command has run, so input
      // that arrives during replay cannot overtake what the user typed first.
      await this.flushWaiting(panelId, socket);
    } finally {
      if (this.starting.get(panelId) === socket) this.starting.delete(panelId);
      // If the open never reached its initial navigation, queued input can never run.
      const entry = this.waiting.get(panelId);
      if (entry?.socket === socket) this.waiting.delete(panelId);
    }
  }

  private async openSession(panelId: string, socket: WebSocket, command: Extract<BrowserCommand, { type: 'open' }>) {
    const url = this.policy.parse(textValue(command.url, BROWSER_LIMITS.maxUrl));
    const viewport = viewportValue(command.viewport);
    const { session, created } = await this.ensureSession(panelId, viewport);
    if (this.sessions.get(panelId) !== session) {
      try { socket.close(1011, '预览会话已更换'); } catch { /* already closed */ }
      return;
    }
    if (!this.owned(panelId, socket)) {
      // No close event scheduled this session because it did not exist when the socket closed.
      if (created) this.scheduleIdle(session);
      return;
    }
    session.client = socket;
    this.clients.set(panelId, socket);
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
    await this.applyViewport(session, viewport);
    if (!this.owned(panelId, socket)) { this.releaseClient(session, socket); return; }
    // A previous client may have disconnected mid-gesture; clear any stuck touch state.
    await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(() => undefined);
    await this.startScreencast(session);
    if (!this.owned(panelId, socket)) { this.releaseClient(session, socket); return; }
    const current = session.page.url();
    const fresh = created || !current || current === 'about:blank';
    // Report the target rather than about:blank so the client does not flash the wrong URL.
    await this.ready(session, fresh ? url.href : undefined);
    await this.publishPages(session);
    // A dialog opened before a reconnect is still blocking the page; show it again.
    this.emitDialog(session);
    if (!this.owned(panelId, socket)) { this.releaseClient(session, socket); return; }
    if (fresh) await this.navigate(session, url.href);
  }

  /** Replay input queued during startup, including input that arrived while replaying. */
  private async flushWaiting(panelId: string, socket: WebSocket) {
    while (true) {
      const entry = this.waiting.get(panelId);
      if (!entry || entry.socket !== socket) return;
      this.waiting.delete(panelId);
      const session = this.sessions.get(panelId);
      if (!session || !this.owned(panelId, socket)) return;
      for (const command of entry.commands) {
        await this.handle(panelId, socket, command, true).catch(error => this.send(socket, { type: 'error', message: publicMessage(error) }));
        if (!this.owned(panelId, socket)) return;
      }
    }
  }

  private ensureSession(panelId: string, viewport: BrowserViewport): Promise<{ session: Session; created: boolean }> {
    const pending = this.opening.get(panelId);
    if (pending) return pending;
    const promise = this.createOrReuseSession(panelId, viewport).finally(() => this.opening.delete(panelId));
    this.opening.set(panelId, promise);
    return promise;
  }

  private async createOrReuseSession(panelId: string, viewport: BrowserViewport): Promise<{ session: Session; created: boolean }> {
    const existing = this.sessions.get(panelId);
    if (existing && !existing.page.isClosed()) {
      this.sessions.delete(panelId); this.sessions.set(panelId, existing);
      existing.lastUsed = Date.now();
      return { session: existing, created: false };
    }
    if (existing) { this.sessions.delete(panelId); await existing.context.close().catch(() => undefined); }
    if (this.sessions.size >= MAX_SESSIONS) {
      const [oldId, oldest] = [...this.sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      this.sessions.delete(oldId);
      this.publish(oldest, { type: 'error', message: '同时打开的预览过多，已关闭最久未用的一个。' });
      try { oldest.client?.close(4002, '预览会话过多'); } catch { /* already closed */ }
      await oldest.context.close().catch(() => undefined);
    }
    const browser = await this.launch();
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 1, hasTouch: true, serviceWorkers: 'block',
      acceptDownloads: true, permissions: [...BROWSER_PERMISSIONS], reducedMotion: 'no-preference',
    });
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      const entry: SessionPage = { id: 'main', page, cdp, lastUrl: '' };
      const session: Session = {
        panelId, context, pages: new Map([['main', entry]]), activeId: 'main',
        page, cdp, viewport, screencasting: false,
        lastUsed: Date.now(), lastError: false, lastUrl: '', stateSeq: 0, navSeq: 0,
        pageSeq: 0, dialogSeq: 0, dialogs: [], staged: new Map(), downloads: new Map(),
      };
      this.bindPage(session, entry);
      this.bindFrames(session, cdp);
      // window.open / target=_blank pages stay open and become switchable windows.
      context.on('page', popup => { if (popup !== page) void this.adoptPopup(session, popup); });
      this.sessions.set(panelId, session);
      return { session, created: true };
    } catch (error) { await context.close().catch(() => undefined); throw error; }
  }

  private bindFrames(session: Session, cdp: CDPSession) {
    cdp.on('Page.screencastFrame', event => {
      // Frames from a page that is no longer active belong to a hidden window.
      if (!session.screencasting || session.cdp !== cdp) return;
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
      const client = session.client;
      if (!client || client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MAX_FRAME_BUFFERED) return;
      client.send(Buffer.from(event.data, 'base64'));
    });
  }

  private bindPage(session: Session, entry: SessionPage) {
    const { page } = entry;
    page.setDefaultTimeout(NAV_TIMEOUT);
    page.setDefaultNavigationTimeout(NAV_TIMEOUT);
    page.on('request', request => {
      // A link click or a new navigation clears a previous error overlay.
      if (session.activeId !== entry.id) return;
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) session.lastError = false;
    });
    page.on('load', () => {
      if (session.activeId === entry.id && !session.lastError) void this.publishState(session, 'idle');
    });
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      const next = frame.url();
      const previous = entry.lastUrl;
      entry.lastUrl = next;
      if (session.activeId !== entry.id) { void this.publishPages(session); return; }
      const sameDocument = !!previous && previous.split('#')[0] === next.split('#')[0];
      session.lastUrl = next;
      if (!session.lastError) void this.publishState(session, sameDocument ? 'idle' : 'loading', next);
      void this.publishPages(session);
    });
    page.on('dialog', dialog => {
      // Hold the dialog open instead of dismissing it: headless Chromium does not
      // paint these into the page, so the client renders them and replies.
      const id = ++session.dialogSeq;
      session.dialogs.push({ id, dialog, pageId: entry.id });
      if (session.dialogs.length === 1) this.emitDialog(session);
    });
    page.on('filechooser', chooser => {
      entry.chooser = chooser;
      this.publish(session, { type: 'filechooser', multiple: chooser.isMultiple() });
    });
    page.on('download', download => { void this.stageDownload(session, download); });
    page.on('crash', () => {
      void (async () => {
        await page.close().catch(() => undefined);
        await this.dropPage(session, entry, '页面已崩溃，请重新打开。');
      })();
    });
    page.on('close', () => { void this.dropPage(session, entry); });
  }

  private emitDialog(session: Session) {
    const pending = session.dialogs[0];
    if (!pending) return;
    const type = pending.dialog.type() as BrowserDialogType;
    this.publish(session, {
      type: 'dialog', id: pending.id, dialogType: type, message: pending.dialog.message(), pageId: pending.pageId,
      ...(type === 'prompt' ? { defaultValue: pending.dialog.defaultValue() } : {}),
    });
  }

  private async adoptPopup(session: Session, popup: Page) {
    if (this.sessions.get(session.panelId) !== session || popup.isClosed()) return;
    const id = `w${++session.pageSeq}`;
    try {
      const cdp = await session.context.newCDPSession(popup);
      const entry: SessionPage = { id, page: popup, cdp, lastUrl: popup.url() === 'about:blank' ? '' : popup.url() };
      session.pages.set(id, entry);
      this.bindPage(session, entry);
      this.bindFrames(session, cdp);
      await this.activatePage(session, id);
    } catch {
      if (!popup.isClosed()) await popup.close().catch(() => undefined);
    }
  }

  private async activatePage(session: Session, id: string) {
    const entry = session.pages.get(id);
    if (!entry || entry.page.isClosed()) return;
    if (session.activeId !== id) {
      // Stop the old stream before swapping the CDP session it is bound to.
      await this.stopScreencast(session);
      session.activeId = id;
      session.page = entry.page;
      session.cdp = entry.cdp;
      session.lastUrl = entry.lastUrl;
      session.lastError = false;
    }
    await entry.page.setViewportSize(session.viewport).catch(() => undefined);
    await this.startScreencast(session);
    await this.ready(session);
    await this.publishPages(session);
  }

  private async dropPage(session: Session, entry: SessionPage, message?: string) {
    if (!session.pages.delete(entry.id)) return;
    // A dialog on a closed page can never be answered; release it and its client copy.
    const orphans = session.dialogs.filter(item => item.pageId === entry.id);
    if (orphans.length) {
      session.dialogs = session.dialogs.filter(item => item.pageId !== entry.id);
      for (const item of orphans) await item.dialog.dismiss().catch(() => undefined);
    }
    if (session.activeId !== entry.id) { await this.publishPages(session); return; }
    const fallback = session.pages.has('main') ? 'main' : session.pages.keys().next().value;
    if (fallback) {
      await this.activatePage(session, fallback).catch(() => undefined);
      if (message) this.publish(session, { type: 'error', message });
    } else {
      if (message) this.publish(session, { type: 'error', message });
      await this.closeSession(session.panelId);
    }
  }

  private async publishPages(session: Session) {
    if (this.sessions.get(session.panelId) !== session) return;
    const pages = await Promise.all([...session.pages.entries()].map(async ([id, entry]) => {
      let title = '';
      let url = '';
      try { title = await entry.page.title(); } catch { /* the page may be closing */ }
      try { url = entry.page.url(); } catch { /* the page may be closing */ }
      return { id, title, url };
    }));
    this.publish(session, { type: 'pages', pages, activeId: session.activeId });
  }

  private launch(): Promise<Browser> {
    if (this.browser?.isConnected()) return Promise.resolve(this.browser);
    if (this.launching) return this.launching;
    // Two panels opening at once must share one Chromium and one proxy; otherwise
    // the loser's browser/proxy is orphaned and the winner's proxy may be closed.
    const task = this.startBrowser().finally(() => { if (this.launching === task) this.launching = undefined; });
    this.launching = task;
    return task;
  }

  private async startBrowser(): Promise<Browser> {
    for (const id of [...this.sessions.keys()]) await this.closeSession(id);
    await this.proxy?.close();
    this.proxy = undefined;
    // Passthrough skips the guarded proxy: Chromium connects directly, so its own
    // connection-error pages and TLS interstitials are what the canvas renders.
    // The proxy stays in the codebase for restricted mode.
    const proxy = this.passthrough ? undefined : new GuardedProxy(this.policy);
    if (proxy) this.proxy = proxy;
    try {
      const server = proxy ? await proxy.start() : undefined;
      if (server) this.policy.setProxyPort(Number(new URL(server).port));
      const browser = await launchChromium(this.launchBrowser, {
        // The headless shell omits Chromium's own error pages and certificate
        // interstitials. The full browser in new headless mode renders both, so
        // the canvas can show exactly what a real browser would show.
        headless: true,
        timeout: NAV_TIMEOUT,
        ...(server ? {
          proxy: { server, bypass: '<-loopback>' },
          args: ['--disable-quic', '--disable-http2', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
        } : {}),
      });
      if (this.closed) { await browser.close().catch(() => undefined); await proxy?.close().catch(() => undefined); throw new BrowserServiceError('浏览器服务已关闭', 503); }
      this.browser = browser;
      return browser;
    } catch (error) {
      console.error('Chromium 不可用：未找到 Playwright 缓存或系统 Chrome。可在二进制旁放置 browsers/ 目录，或运行 `npx playwright install chromium`。');
      await proxy?.close().catch(() => undefined);
      if (this.proxy === proxy) this.proxy = undefined;
      if (error instanceof BrowserServiceError) throw error;
      throw new BrowserServiceError('页面预览组件不可用，请联系管理员。', 503);
    }
  }

  private async applyViewport(session: Session, viewport: BrowserViewport) {
    if (session.viewport.width === viewport.width && session.viewport.height === viewport.height) return;
    await session.page.setViewportSize(viewport);
    session.viewport = viewport;
  }

  private async resize(session: Session, viewport: BrowserViewport) {
    if (session.viewport.width === viewport.width && session.viewport.height === viewport.height) return;
    await this.applyViewport(session, viewport);
    await this.startScreencast(session);
  }

  private async stopScreencast(session: Session) {
    session.screencasting = false;
    try { await session.cdp.send('Page.stopScreencast'); } catch { /* already stopped or detached */ }
  }

  private async startScreencast(session: Session) {
    if (session.screencasting) await this.stopScreencast(session);
    const start = () => session.cdp.send('Page.startScreencast', {
      format: 'jpeg', quality: 72,
      maxWidth: session.viewport.width, maxHeight: session.viewport.height,
      everyNthFrame: 1,
    });
    session.screencasting = true;
    try {
      await start();
    } catch (error) {
      // Chromium can replace the page target during a process swap; reattach before giving up.
      if (!/Not attached to an active page/.test(String(error))) { session.screencasting = false; throw error; }
      session.cdp = await session.context.newCDPSession(session.page);
      const active = session.pages.get(session.activeId);
      if (active) active.cdp = session.cdp;
      this.bindFrames(session, session.cdp);
      await start();
    }
    this.publish(session, { type: 'meta', viewport: session.viewport });
  }

  /**
   * Chromium's own error page (ERR_CONNECTION_REFUSED, certificate interstitials)
   * can swap renderers and silently leave the CDP screencast detached, so no
   * frame is pushed for the page the user is looking at. Restart the stream and
   * push one explicit screenshot as a guaranteed last frame.
   */
  private async showCurrentPage(session: Session) {
    await this.startScreencast(session).catch(() => undefined);
    try {
      const client = session.client;
      if (!client || client.readyState !== WebSocket.OPEN) return;
      const image = await session.page.screenshot({ type: 'jpeg', quality: 72, timeout: 5_000 });
      if (client.readyState === WebSocket.OPEN) client.send(image);
    } catch { /* the page may be switching or already closed */ }
  }

  private async ready(session: Session, url = session.page.url()) {
    let title = '';
    try { title = await session.page.title(); } catch { /* page may be switching */ }
    const history = await this.historyState(session);
    this.publish(session, {
      type: 'ready', url, title,
      viewport: session.viewport, canGoBack: history.canGoBack, canGoForward: history.canGoForward,
    });
  }

  private async historyState(session: Session): Promise<{ canGoBack: boolean; canGoForward: boolean }> {
    try {
      const history = await session.cdp.send('Page.getNavigationHistory');
      const previous = history.entries[history.currentIndex - 1];
      const next = history.entries[history.currentIndex + 1];
      return {
        canGoBack: history.currentIndex > 0 && !!previous && !previous.url.startsWith('about:'),
        canGoForward: history.currentIndex < history.entries.length - 1 && !!next && !next.url.startsWith('about:'),
      };
    } catch { return { canGoBack: false, canGoForward: false }; }
  }

  private async publishState(session: Session, status: 'loading' | 'idle' | 'error', url?: string, message?: string) {
    const seq = ++session.stateSeq;
    let title = '';
    try { title = await session.page.title(); } catch { /* page may be switching */ }
    const history = await this.historyState(session);
    if (seq !== session.stateSeq || this.sessions.get(session.panelId) !== session) return;
    this.publish(session, {
      type: 'state', status, url: url ?? session.page.url(), title,
      canGoBack: history.canGoBack, canGoForward: history.canGoForward,
      ...(message ? { message } : {}),
    });
  }

  private async navigate(session: Session, href: string) {
    const seq = ++session.navSeq;
    session.lastError = false;
    await this.publishState(session, 'loading', href);
    if (seq !== session.navSeq) return;
    try {
      const response = await session.page.goto(href, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      if (seq !== session.navSeq) return;
      const status = response?.status() ?? 0;
      if (status >= 400) {
        session.lastError = true;
        await this.publishState(session, 'error', session.page.url(), `目标页面返回 HTTP ${status}。`);
        await this.showCurrentPage(session);
      } else {
        await this.publishState(session, 'idle');
      }
    } catch (error) {
      // A newer navigate/reload superseded this one; its ERR_ABORTED is not a page failure.
      if (seq !== session.navSeq || isAborted(error)) return;
      session.lastError = true;
      const message = error instanceof BrowserServiceError ? error.message : navigationMessage(error);
      await this.publishState(session, 'error', href, message);
      // Keep the browser's own error/interstitial page visible and interactive.
      await this.showCurrentPage(session);
    }
  }

  private async history(session: Session, action: 'back' | 'forward' | 'reload' | 'stop') {
    const seq = ++session.navSeq;
    session.lastError = false;
    try {
      if (action === 'stop') { await session.cdp.send('Page.stopLoading'); await this.publishState(session, 'idle'); return; }
      await this.publishState(session, 'loading');
      if (action === 'back') await session.page.goBack({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      else if (action === 'forward') await session.page.goForward({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      else await session.page.reload({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
      if (seq === session.navSeq) await this.publishState(session, 'idle');
    } catch (error) {
      if (seq !== session.navSeq || isAborted(error)) return;
      session.lastError = true;
      await this.publishState(session, 'error', session.page.url(), navigationMessage(error));
      await this.showCurrentPage(session);
    }
  }

  private async key(session: Session, command: Extract<BrowserCommand, { type: 'key' }>) {
    const key = textValue(command.key, 64);
    const code = textValue(command.code, 64);
    const keyCode = Math.round(finite(command.keyCode, 0, 255));
    const location = Math.round(finite(command.location, 0, 3));
    const modifiers = (bool(command.altKey) ? 1 : 0) | (bool(command.ctrlKey) ? 2 : 0) | (bool(command.metaKey) ? 4 : 0) | (bool(command.shiftKey) ? 8 : 0);
    const base = { key, code, location, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    if (command.action === 'down') {
      let text = typeof command.text === 'string' && command.text.length <= 16 ? command.text : undefined;
      if (!text && key === 'Enter' && !(modifiers & (1 | 2 | 4))) text = '\r';
      await session.cdp.send('Input.dispatchKeyEvent', {
        type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text, autoRepeat: bool(command.repeat),
      });
    } else {
      await session.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }
  }

  private async touch(session: Session, command: Extract<BrowserCommand, { type: 'touch' }>) {
    if (!['start', 'move', 'end', 'cancel'].includes(command.action)) throw new BrowserServiceError('浏览器输入无效');
    if (!Array.isArray(command.points) || command.points.length > MAX_POINTS) throw new BrowserServiceError('浏览器输入无效');
    const points = command.points.map((point, index) => ({
      id: index,
      x: finite(point?.x, 0, session.viewport.width),
      y: finite(point?.y, 0, session.viewport.height),
      radiusX: 1, radiusY: 1, force: 1,
    }));
    const type = command.action === 'start' ? 'touchStart' : command.action === 'move' ? 'touchMove' : command.action === 'end' ? 'touchEnd' : 'touchCancel';
    await session.cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: command.action === 'end' || command.action === 'cancel' ? [] : points,
    });
  }

  private scheduleIdle(session: Session) {
    clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => { void this.closeSession(session.panelId); }, IDLE_MS);
    session.idleTimer.unref?.();
  }
}
