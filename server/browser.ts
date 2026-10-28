import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { BrowserPreview } from '../shared/types.js';

type Options = { allowedOrigins?: string[]; blockedPorts?: number[] };
type PreviewInput = { url: string; viewport: { width: number; height: number }; scrollY?: number };
type Session = { context: BrowserContext; page: Page; blockedReason?: string };
const TIMEOUT = 15_000;
const MAX_SESSIONS = 4;
const BLOCKED_PORTS = [4310, 5173];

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
function forbiddenHost(host: string) {
  host = host.replace(/\.$/, '');
  return host === 'metadata' || host === 'metadata.google.internal' || host.endsWith('.metadata.google.internal')
    || host === 'instance-data.ec2.internal' || host === '100.100.100.200' || host === '192.0.0.192'
    || host === 'fd00:ec2::254'
    || (isIP(host) === 4 && /^(0\.|169\.254\.|22[4-9]\.|2[3-5]\d\.)/.test(host))
    || (isIP(host) === 6 && (host === '::' || /^f[ef]/i.test(host) || host.startsWith('::ffff:')));
}

class UrlPolicy {
  private readonly origins = new Set<string>();
  private readonly ports = new Set<number>();

  constructor(options: Options) {
    for (const port of [...BLOCKED_PORTS, ...(options.blockedPorts ?? [])]) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BrowserServiceError('blockedPorts 端口必须为 1–65535 的整数');
      this.ports.add(port);
    }
    for (const origin of options.allowedOrigins ?? []) {
      const url = this.parse(origin, true);
      if (url.pathname !== '/' || url.search || url.hash) throw new BrowserServiceError('allowedOrigins 必须是完整 origin，不能包含路径、查询或片段');
      this.origins.add(url.origin);
    }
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
      if (typeof value !== 'string' || !value || value !== value.trim() || /[\\\u0000-\u0020\u007f]/.test(value)) throw new Error();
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

  async destination(url: URL): Promise<string> {
    this.parse(url.href);
    const host = hostname(url);
    if (isIP(host)) return host;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const addresses = await Promise.race([
        lookup(host, { all: true }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('URL DNS 解析超时')), 5_000); }),
      ]);
      if (!addresses.length || addresses.some(({ address }) => forbiddenHost(address) || (host === 'localhost' && !loopback(address)))) {
        throw new Error('URL DNS 解析到了不允许的地址');
      }
      return (addresses.find(address => address.family === 4) ?? addresses[0]).address;
    } finally { clearTimeout(timer); }
  }
}

// Chromium's route callback skips redirect hops. The proxy checks and pins every
// actual destination, while CDP below validates each request and redirect URL.
class GuardedProxy {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  constructor(private readonly policy: UrlPolicy) {
    this.server = createServer((incoming, outgoing) => {
      void (async () => {
        if (!['GET', 'HEAD'].includes(incoming.method ?? '')) throw new Error('只读浏览器仅允许 GET/HEAD');
        const url = policy.parse(incoming.url ?? '');
        if (url.protocol !== 'http:') throw new Error('代理 HTTP 地址无效');
        const address = await policy.destination(url);
        if (outgoing.destroyed) return;
        const headers: IncomingHttpHeaders = { ...incoming.headers, host: url.host };
        delete headers['proxy-authorization'];
        delete headers['proxy-connection'];
        const upstream = httpRequest({
          hostname: address, port: url.port || 80, path: url.pathname + url.search,
          method: incoming.method, headers, agent: false,
        }, response => {
          try {
            if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
              policy.parse(new URL(response.headers.location, url).href);
            }
            const csp = response.headers['content-security-policy'];
            outgoing.writeHead(response.statusCode ?? 502, {
              ...response.headers,
              'content-security-policy': [...(Array.isArray(csp) ? csp : csp ? [csp] : []), "worker-src 'none'"].join(', '),
            });
            response.pipe(outgoing);
          } catch {
            response.destroy();
            outgoing.writeHead(403); outgoing.end('Browser proxy blocked redirect');
          }
        });
        upstream.on('socket', socket => this.track(socket));
        upstream.on('error', () => {
          if (!outgoing.headersSent) outgoing.writeHead(502);
          outgoing.end('Browser proxy could not load this page');
        });
        upstream.setTimeout(TIMEOUT, () => upstream.destroy());
        outgoing.on('close', () => upstream.destroy());
        incoming.pipe(upstream);
      })().catch(() => {
        if (!outgoing.headersSent) outgoing.writeHead(403);
        outgoing.end('Browser proxy blocked this URL');
      });
    });
    this.server.on('connection', socket => this.track(socket));
    this.server.on('connect', (incoming, client, head) => {
      void (async () => {
        const url = policy.parse(`https://${incoming.url ?? ''}/`);
        const address = await policy.destination(url);
        if (client.destroyed) return;
        // Connect to the validated IP, never resolve the hostname again.
        const upstream = connect({ host: address, port: Number(url.port || 443) });
        this.track(upstream);
        upstream.setTimeout(TIMEOUT, () => upstream.destroy());
        client.on('error', () => upstream.destroy());
        client.on('close', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        upstream.on('close', () => client.destroy());
        upstream.once('connect', () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) upstream.write(head);
          client.pipe(upstream); upstream.pipe(client);
        });
      })().catch(() => client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
    });
    this.server.on('upgrade', (_request, socket) => socket.destroy());
    this.server.on('clientError', (_error, socket) => socket.destroy());
  }

  private track(socket: Socket) {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => this.sockets.delete(socket));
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
  private browser?: Browser;
  private proxy?: GuardedProxy;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closing?: Promise<void>;

  constructor(options: Options = {}) { this.policy = new UrlPolicy(options); }

  validateOrigins(values: unknown): string[] { return this.policy.validateOrigins(values); }

  applyOrigins(origins: string[]): void { this.policy.setAllowedOrigins(origins); }

  get allowedOrigins(): string[] { return this.policy.allowedOrigins; }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async launch(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    this.sessions.clear();
    await this.proxy?.close();
    const proxy = new GuardedProxy(this.policy);
    this.proxy = proxy;
    try {
      const server = await proxy.start();
      this.browser = await chromium.launch({
        headless: true, timeout: TIMEOUT,
        proxy: { server, bypass: '<-loopback>' },
        args: ['--disable-quic', '--disable-http2', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
      });
      return this.browser;
    } catch {
      console.error('Chromium is unavailable for project preview. Run `npx playwright install chromium` in the project directory.');
      await proxy.close();
      this.proxy = undefined;
      throw new BrowserServiceError('页面预览组件不可用，请联系管理员。', 503);
    }
  }

  private async session(id: string, viewport: PreviewInput['viewport']): Promise<Session> {
    const browser = await this.launch();
    const existing = this.sessions.get(id);
    if (existing && !existing.page.isClosed()) {
      this.sessions.delete(id); this.sessions.set(id, existing);
      return existing;
    }
    if (existing) { this.sessions.delete(id); await existing.context.close().catch(() => undefined); }
    if (this.sessions.size >= MAX_SESSIONS) {
      const [oldId, oldest] = this.sessions.entries().next().value!;
      this.sessions.delete(oldId);
      await oldest.context.close().catch(() => undefined);
    }
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false,
      permissions: [], reducedMotion: 'reduce',
    });
    try {
      const page = await context.newPage();
      const session: Session = { context, page };
      page.setDefaultTimeout(TIMEOUT);
      page.setDefaultNavigationTimeout(TIMEOUT);
      page.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
      context.on('page', popup => { if (popup !== page) void popup.close().catch(() => undefined); });
      await context.routeWebSocket('**/*', socket => socket.close());
      await context.route('**/*', async route => {
        try {
          this.policy.parse(route.request().url());
          if (!['GET', 'HEAD'].includes(route.request().method())) throw new Error('只读浏览器仅允许 GET/HEAD');
          if (['worker', 'sharedworker', 'serviceworker'].includes(route.request().headers()['sec-fetch-dest'])) {
            throw new Error('只读浏览器禁止 Worker');
          }
          if (route.request().isNavigationRequest() && route.request().frame().page() !== page) throw new Error('只读浏览器禁止弹窗');
          await route.continue();
        } catch { await route.abort('blockedbyclient').catch(() => undefined); }
      });
      const cdp = await context.newCDPSession(page);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      cdp.on('Fetch.requestPaused', event => {
        void (async () => {
          try {
            this.policy.parse(event.request.url);
            if (!['GET', 'HEAD'].includes(event.request.method)) throw new Error('只读浏览器仅允许 GET/HEAD');
            const headers = event.responseHeaders;
            const location = headers?.find(header => header.name.toLowerCase() === 'location')?.value;
            if (event.responseStatusCode && event.responseStatusCode >= 300 && event.responseStatusCode < 400 && location) {
              this.policy.parse(new URL(location, event.request.url).href);
            }
            if (headers && event.resourceType === 'Document' && event.responseStatusCode! >= 200 && event.responseStatusCode! < 300
              && ![204, 205].includes(event.responseStatusCode!)) {
              // Workers have independent CDP targets; prevent creating them in
              // every document. continueResponse silently ignores CSP changes in
              // some Chromium versions, so fulfill the received document body.
              const body = await cdp.send('Fetch.getResponseBody', { requestId: event.requestId });
              await cdp.send('Fetch.fulfillRequest', {
                requestId: event.requestId, responseCode: event.responseStatusCode!,
                responseHeaders: [
                  ...headers.filter(header => !['content-length', 'content-encoding', 'transfer-encoding'].includes(header.name.toLowerCase())),
                  { name: 'Content-Security-Policy', value: "worker-src 'none'" },
                ],
                body: body.base64Encoded ? body.body : Buffer.from(body.body).toString('base64'),
              });
            } else if (headers) await cdp.send('Fetch.continueResponse', { requestId: event.requestId });
            else await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
          } catch (error) {
            if (event.resourceType === 'Document' && event.frameId === frameTree.frame.id) {
              session.blockedReason = error instanceof Error ? error.message : 'URL 被浏览器策略禁止';
            }
            await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => undefined);
          }
        })().catch(() => undefined);
      });
      await cdp.send('Fetch.enable', { patterns: [
        { urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' },
      ] });
      this.sessions.set(id, session);
      return session;
    } catch (error) { await context.close().catch(() => undefined); throw error; }
  }

  async preview(sessionId: string, input: PreviewInput): Promise<BrowserPreview> {
    if (this.closed) throw new BrowserServiceError('浏览器服务已关闭', 503);
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256) throw new BrowserServiceError('预览会话无效，请刷新后重试');
    const url = this.policy.parse(input?.url);
    const { width, height } = input.viewport ?? {};
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 240 || width > 2560 || height < 240 || height > 2160) {
      throw new BrowserServiceError('预览视口无效，请选择支持的尺寸');
    }
    const scrollY = input.scrollY ?? 0;
    if (!Number.isFinite(scrollY) || scrollY < 0 || scrollY > 10_000_000) throw new BrowserServiceError('预览滚动位置无效，请刷新后重试');
    // Copy caller-owned input before it enters the asynchronous queue.
    const viewport = { width, height };
    return this.serialize(async () => {
      let session: Session | undefined;
      try {
        session = await this.session(sessionId, viewport);
        const { page } = session;
        session.blockedReason = undefined;
        await page.setViewportSize(viewport);
        const response = await page.goto(url.href, { waitUntil: 'load' });
        if (response && response.status() >= 400) throw new Error(`HTTP ${response.status()}`);
        this.policy.parse(page.url());
        await page.evaluate(y => {
          document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
          document.body?.style.setProperty('scroll-behavior', 'auto', 'important');
          window.scrollTo({ top: y, left: 0, behavior: 'instant' });
        }, scrollY);
        const image = await page.screenshot({ type: 'png', fullPage: false, animations: 'disabled', timeout: TIMEOUT });
        this.policy.parse(page.url());
        const position = await page.evaluate(() => ({
          scrollY: window.scrollY,
          scrollHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
        }));
        return { image: `data:image/png;base64,${image.toString('base64')}`, url: page.url(), title: await page.title(), viewport, ...position };
      } catch (error) {
        this.sessions.delete(sessionId);
        await session?.context.close().catch(() => undefined);
        if (error instanceof BrowserServiceError) throw error;
        console.error(JSON.stringify({ level: 'error', message: 'browser preview failed', detail: session?.blockedReason || (error instanceof Error ? error.message.split('\n')[0] : 'unknown') }));
        throw new BrowserServiceError('页面无法打开，请检查地址后重试。', 502);
      }
    });
  }

  async closeSession(id: string): Promise<void> {
    return this.serialize(async () => {
      const session = this.sessions.get(id);
      this.sessions.delete(id);
      await session?.context.close().catch(() => undefined);
    });
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = this.serialize(async () => {
      for (const session of this.sessions.values()) await session.context.close().catch(() => undefined);
      this.sessions.clear();
      try { await this.browser?.close(); }
      finally { this.browser = undefined; await this.proxy?.close(); this.proxy = undefined; }
    });
    return this.closing;
  }
}
