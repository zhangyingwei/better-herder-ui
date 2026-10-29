import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { WebSocket } from 'ws';
import { BROWSER_LIMITS, type BrowserCommand, type BrowserEvent, type BrowserViewport } from '../shared/browser.js';

type Options = { allowedOrigins?: string[]; blockedPorts?: number[] };
type Session = {
  panelId: string;
  context: BrowserContext;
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
};

const NAV_TIMEOUT = 30_000;
const DNS_TIMEOUT = 5_000;
const MAX_SESSIONS = 4;
const IDLE_MS = 120_000;
const MAX_FRAME_BUFFERED = 2 * 1024 * 1024;
const MAX_POINTS = 2;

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
  if (/ERR_CERT_/.test(raw)) return '目标站点的 HTTPS 证书无效。';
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
  private proxyPort?: number;

  constructor(options: Options) {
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

export class BrowserService {
  private readonly policy: UrlPolicy;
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

  constructor(options: Options = {}) { this.policy = new UrlPolicy(options); }

  validateOrigins(values: unknown): string[] { return this.policy.validateOrigins(values); }
  applyOrigins(origins: string[]): void { this.policy.setAllowedOrigins(this.policy.validateOrigins(origins)); }
  blockPort(port: number): void { this.policy.blockFixedPort(port); }
  get allowedOrigins(): string[] { return this.policy.allowedOrigins; }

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
      acceptDownloads: false, permissions: [], reducedMotion: 'no-preference',
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(NAV_TIMEOUT);
      page.setDefaultNavigationTimeout(NAV_TIMEOUT);
      page.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
      // The viewer has a single canvas. A target=_blank link (common on search results)
      // opens a hidden page; adopt its URL in the main page instead of closing it,
      // otherwise the click looks like it did nothing.
      context.on('page', popup => {
        if (popup === page) return;
        void (async () => {
          try {
            if (popup.url() === 'about:blank') await popup.waitForURL(url => url.toString() !== 'about:blank', { timeout: 3000 });
            const target = popup.url();
            if (target && target !== 'about:blank' && !page.isClosed()) await page.goto(target, { waitUntil: 'commit' });
          } catch { /* the popup stayed blank or was closed */ }
          finally { if (!popup.isClosed()) await popup.close().catch(() => undefined); }
        })();
      });
      const cdp = await context.newCDPSession(page);
      const session: Session = {
        panelId, context, page, cdp, viewport, screencasting: false,
        lastUsed: Date.now(), lastError: false, lastUrl: '', stateSeq: 0, navSeq: 0,
      };
      this.bind(session);
      this.sessions.set(panelId, session);
      return { session, created: true };
    } catch (error) { await context.close().catch(() => undefined); throw error; }
  }

  private bind(session: Session) {
    this.bindPage(session);
    this.bindFrames(session);
  }

  private bindFrames(session: Session) {
    session.cdp.on('Page.screencastFrame', event => {
      if (!session.screencasting) return;
      void session.cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
      const client = session.client;
      if (!client || client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MAX_FRAME_BUFFERED) return;
      client.send(Buffer.from(event.data, 'base64'));
    });
  }

  private bindPage(session: Session) {
    session.page.on('request', request => {
      // A link click or a new navigation clears a previous error overlay.
      if (request.isNavigationRequest() && request.frame() === session.page.mainFrame()) session.lastError = false;
    });
    session.page.on('load', () => { if (!session.lastError) void this.publishState(session, 'idle'); });
    session.page.on('framenavigated', frame => {
      if (frame !== session.page.mainFrame()) return;
      const next = frame.url();
      const previous = session.lastUrl;
      session.lastUrl = next;
      const sameDocument = !!previous && previous.split('#')[0] === next.split('#')[0];
      if (!session.lastError) void this.publishState(session, sameDocument ? 'idle' : 'loading', next);
    });
    session.page.on('crash', () => {
      this.publish(session, { type: 'error', message: '页面已崩溃，请重新打开。' });
      void this.closeSession(session.panelId);
    });
    session.page.on('close', () => { void this.closeSession(session.panelId); });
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
    const proxy = new GuardedProxy(this.policy);
    this.proxy = proxy;
    try {
      const server = await proxy.start();
      this.policy.setProxyPort(Number(new URL(server).port));
      const browser = await chromium.launch({
        headless: true, timeout: NAV_TIMEOUT,
        proxy: { server, bypass: '<-loopback>' },
        args: ['--disable-quic', '--disable-http2', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
      });
      if (this.closed) { await browser.close().catch(() => undefined); await proxy.close().catch(() => undefined); throw new BrowserServiceError('浏览器服务已关闭', 503); }
      this.browser = browser;
      return browser;
    } catch (error) {
      console.error('Chromium is unavailable for project preview. Run `npx playwright install chromium` in the project directory.');
      await proxy.close().catch(() => undefined);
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
      this.bindFrames(session);
      await start();
    }
    this.publish(session, { type: 'meta', viewport: session.viewport });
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
      } else {
        await this.publishState(session, 'idle');
      }
    } catch (error) {
      // A newer navigate/reload superseded this one; its ERR_ABORTED is not a page failure.
      if (seq !== session.navSeq || isAborted(error)) return;
      session.lastError = true;
      const message = error instanceof BrowserServiceError ? error.message : navigationMessage(error);
      await this.publishState(session, 'error', href, message);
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
