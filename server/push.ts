import { createPublicKey, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { Socket } from 'node:net';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import webpush from 'web-push';
import type { Agent, Message, Snapshot } from '../shared/types.js';

/** The subset of PushSubscription a browser sends through `subscription.toJSON()`. */
export interface PushSubscriptionRecord {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}

/** The notification payload is a contract with public/sw.js; extra fields only add noise. */
export interface PushPayload {
  /** The Agent's name, so a glance already says which conversation spoke. */
  title: string;
  body: string;
  tag: string;
  agentId: string;
  panelId: string;
  url: string;
  /** Local test sends must be visible even while the workbench tab is on screen. */
  force?: boolean;
}

export type PushSend = (subscription: PushSubscriptionRecord, payload: string) => Promise<unknown>;
export type PushLog = (event: string, detail?: string) => void;

/** What the settings page needs to tell "sent" apart from "reached the browser". */
export interface PushTestOutcome {
  devices: number;
  failed: number;
  error: string;
  /** Endpoints the push service disowned (404/410) and this send removed. */
  removed: number;
}

/** An outbound HTTP proxy for push services that a network blocks or throttles. */
export interface PushProxyConfig {
  host: string;
  port: number;
  /** Pre-formatted `Proxy-Authorization` value; never logged. */
  auth?: string;
}

/** The request web-push builds for us; keeping it explicit makes cancellation testable. */
export interface PushRequestDetails {
  endpoint: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Buffer | null;
}

export type PushRequestFactory = (
  options: RequestOptions,
  callback: (response: IncomingMessage) => void,
) => ClientRequest;

export interface PushServiceOptions {
  dataDir: string;
  /** Tests replace the network call; production uses web-push. */
  send?: PushSend;
  subject?: string;
  log?: PushLog;
  /** A stuck push service must not block every later notification. */
  sendTimeoutMs?: number;
  /** Notifications are best-effort; bound the queue instead of retaining snapshots. */
  maxQueue?: number;
  /** Explicit `null` disables the proxy even when the environment defines one. */
  proxy?: PushProxyConfig | null;
}

interface VapidKeys { publicKey: string; privateKey: string }
interface StoredPushSubscription extends PushSubscriptionRecord { updatedAt: number; revision: number }
interface AgentSequences { attention: number; completed: number }
interface PushNotification { agent: Agent; kind: 'attention' | 'done'; preview: string }

/** A phone notification shows a few lines; the rest belongs in the workbench. */
const maxPreviewChars = 120;

const vapidFileName = 'push-vapid.json';
const subscriptionsFileName = 'push-subscriptions.json';
const maxSubscriptions = 20;
/**
 * Apple rejects a `@localhost` VAPID subject with `403 BadJwtToken`, even
 * though the URL is syntactically valid. Use a reserved domain as the fallback
 * and let deployments set a real contact address.
 */
const defaultSubject = 'mailto:better-herdr@example.com';
const defaultSendTimeoutMs = 10_000;
const defaultMaxQueue = 32;

/** Standard browser push services. A browser needs one of these to deliver at all. */
const defaultPushHosts = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'updates.push.services.mozilla.com',
  'push.apple.com',
  'web.push.apple.com',
  'notify.windows.com',
  'push.samsungosp.com',
];

/**
 * Browser push endpoints are fixed provider hosts. Keeping this list explicit
 * stops a bearer-token holder from turning the server into an arbitrary HTTPS
 * request sender. Deployments with another provider can add suffixes here.
 */
export function allowedPushHosts(extra = process.env.BETTER_HERDR_PUSH_HOSTS): string[] {
  const configured = (extra ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...defaultPushHosts, ...configured])];
}

export function pushHostAllowed(hostname: string, extra?: string): boolean {
  const host = hostname.toLowerCase();
  return allowedPushHosts(extra).some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The newest reply's opening text is what makes a notification worth reading.
 * Tool and thinking blocks read as noise, so only assistant text blocks count.
 */
function replyPreview(messages: Message[], agentId: string): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.agentId !== agentId || message.role !== 'assistant') continue;
    const text = message.blocks
      .map(block => block.type === 'text' ? block.text : '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    // Count code points so a surrogate pair is never cut in half.
    const characters = Array.from(text);
    return characters.length > maxPreviewChars ? `${characters.slice(0, maxPreviewChars).join('').trimEnd()}…` : text;
  }
  return '';
}

/** Base64url, uncompressed P-256 point and a real curve check before a slot is used. */
function validPushKey(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 65 || bytes[0] !== 4) return false;
  try {
    // A 65-byte string with the right prefix can still be an off-curve point;
    // web-push would only discover that while encrypting every future send.
    createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: bytes.subarray(1, 33).toString('base64url'),
        y: bytes.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    });
    return true;
  } catch {
    return false;
  }
}

function validAuthKey(value: string): boolean {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return false;
  return Buffer.from(value, 'base64url').length === 16;
}

function defaultLog(event: string, detail?: string): void {
  if (detail === undefined) console.error(event);
  else console.error(event, detail);
}

/**
 * Accept only the shape the browser actually produces. Anything else is ignored
 * rather than trusted: the same parser guards route input and the on-disk file.
 */
export function parsePushSubscription(value: unknown): PushSubscriptionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const endpoint = record.endpoint;
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 4096) return null;
  let url: URL;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  if (!pushHostAllowed(url.hostname)) return null;
  const expirationTime = record.expirationTime ?? null;
  if (expirationTime !== null && (typeof expirationTime !== 'number' || !Number.isFinite(expirationTime))) return null;
  const keys = record.keys;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== 'string' || p256dh.trim().length === 0 || p256dh.length > 4096) return null;
  if (typeof auth !== 'string' || auth.trim().length === 0 || auth.length > 4096) return null;
  if (!validPushKey(p256dh) || !validAuthKey(auth)) return null;
  return { endpoint, expirationTime, keys: { p256dh, auth } };
}

function isVapidKeys(value: unknown): value is VapidKeys {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { publicKey, privateKey } = value as Record<string, unknown>;
  return typeof publicKey === 'string' && publicKey.length > 0 && typeof privateKey === 'string' && privateKey.length > 0;
}

/** Write in the same directory and rename, so a crash never leaves a half-written secret. */
async function atomicWrite(path: string, data: string, mode: number): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data, { encoding: 'utf8', mode });
    await rename(temp, path);
    await chmod(path, mode);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function loadVapidKeys(dataDir: string): Promise<VapidKeys> {
  const path = join(dataDir, vapidFileName);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`无法读取推送密钥文件：${errorDetail(error)}`, { cause: error });
    let generated: VapidKeys;
    try { generated = webpush.generateVAPIDKeys(); }
    catch (error) { throw new Error(`推送密钥生成失败：${errorDetail(error)}`, { cause: error }); }
    // A malformed shape is not a caught error; there is nothing safe to attach
    // (and the generated keys themselves must never reach an error cause).
    // eslint-disable-next-line preserve-caught-error
    if (!isVapidKeys(generated)) throw new Error('推送密钥生成失败');
    try { await atomicWrite(path, `${JSON.stringify(generated, null, 2)}\n`, 0o600); }
    catch (error) { throw new Error(`无法写入推送密钥文件：${errorDetail(error)}`, { cause: error }); }
    return generated;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('推送密钥文件格式无效，请删除 push-vapid.json 后重启服务'); }
  if (!isVapidKeys(parsed)) throw new Error('推送密钥文件格式无效，请删除 push-vapid.json 后重启服务');
  await chmod(path, 0o600);
  return parsed;
}

async function loadSubscriptions(path: string, log: PushLog): Promise<StoredPushSubscription[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log('push-subscriptions-unreadable', errorDetail(error));
    return [];
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { log('push-subscriptions-invalid'); return []; }
  if (!Array.isArray(parsed)) { log('push-subscriptions-invalid'); return []; }
  const records: StoredPushSubscription[] = [];
  let ignored = 0;
  for (const entry of parsed) {
    const record = parsePushSubscription(entry);
    if (!record) { ignored += 1; continue; }
    const stored = entry as Record<string, unknown>;
    const updatedAt = typeof stored.updatedAt === 'number' && Number.isFinite(stored.updatedAt) ? stored.updatedAt : 0;
    const revision = typeof stored.revision === 'number' && Number.isFinite(stored.revision) ? stored.revision : 0;
    records.push({ ...record, updatedAt, revision });
  }
  if (ignored) log('push-subscriptions-ignored', String(ignored));
  // Oldest first, so dropping the head keeps the most recently updated subscriptions.
  records.sort((a, b) => a.updatedAt - b.updatedAt);
  return records.slice(-maxSubscriptions);
}

function sequence(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function sendStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}

/**
 * Both senders must produce the same error shape. The 404/410 pruning in
 * `deliver` reads `statusCode`, so a response that only survives as message
 * text would leave an expired subscription stored and failing forever.
 */
function pushResponseError(statusCode: number | undefined, detail = ''): Error {
  const status = statusCode ?? '未知状态';
  return Object.assign(
    new Error(detail ? `推送服务返回 ${status}：${detail}` : `推送服务返回 ${status}`),
    typeof statusCode === 'number' ? { statusCode } : {},
  );
}

/** Only the host reaches a log line or the UI; the endpoint itself is a credential. */
function endpointHost(endpoint: string): string {
  try { return new URL(endpoint).hostname; } catch { return '推送服务'; }
}

function failureText(host: string, error: unknown): string {
  const status = sendStatus(error);
  if (status !== undefined) return `${host} 返回 ${status}`;
  const message = errorDetail(error);
  if (/timeout|timed out/i.test(message)) return `${host} 连接超时`;
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|socket hang up/i.test(message)) return `${host} 无法连接`;
  return `${host} 发送失败`;
}

/**
 * `http.request`'s timeout is an inactivity timeout: a push service that keeps
 * dribbling bytes can hold a request open forever. This wrapper owns the
 * request and destroys it at an absolute deadline, so the queue's upper bound
 * really bounds live network work instead of only the promise that waits on it.
 */
export function sendPushRequest(
  details: PushRequestDetails,
  timeoutMs: number,
  request: PushRequestFactory = httpsRequest,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // finish() reads the timer before it is armed; a const would be a TDZ trap.
    // eslint-disable-next-line prefer-const
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };

    let url: URL;
    try { url = new URL(details.endpoint); }
    catch { finish(new Error('推送订阅地址无效')); return; }

    let req: ClientRequest;
    try {
      req = request({
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: details.method,
        headers: details.headers,
      }, response => {
        let responseBody = '';
        response.on('data', chunk => {
          if (responseBody.length >= 512) return;
          responseBody += String(chunk).slice(0, 512 - responseBody.length);
        });
        response.on('end', () => {
          if (typeof response.statusCode === 'number' && response.statusCode >= 200 && response.statusCode <= 299) {
            finish();
          } else {
            finish(pushResponseError(response.statusCode, responseBody.trim().slice(0, 200)));
          }
        });
        response.on('error', finish);
        response.on('aborted', () => finish(new Error('push response aborted')));
        response.on('close', () => {
          if (!response.complete) finish(new Error('push response closed before completion'));
        });
      });
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    timer = setTimeout(() => {
      const error = new Error('push send timeout');
      req.destroy(error);
      finish(error);
    }, timeoutMs);
    req.on('error', finish);
    try {
      if (details.body) req.write(details.body);
      req.end();
    } catch (error) {
      req.destroy();
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Chrome's push service (fcm.googleapis.com) is unreachable on some networks,
 * while Apple's endpoint is not. Accept one explicit proxy for push delivery
 * instead of an implicit global one, so no other outbound call changes.
 */
export function parsePushProxy(value: string | undefined): PushProxyConfig | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'http:') return null;
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const auth = url.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`
    : undefined;
  return { host: url.hostname, port, ...(auth ? { auth } : {}) };
}

/** `BETTER_HERDR_PUSH_PROXY` wins; the conventional variables are a fallback. */
export function defaultPushProxy(env: NodeJS.ProcessEnv = process.env): PushProxyConfig | null {
  return parsePushProxy(env.BETTER_HERDR_PUSH_PROXY ?? env.HTTPS_PROXY ?? env.https_proxy);
}

/**
 * Deliver one push through an HTTP CONNECT tunnel. `https.request` cannot use a
 * forward proxy on its own, and a SOCKS proxy would need a dependency, so this
 * writes the request onto the tunneled TLS socket directly.
 */
export interface PushProxyTransport {
  /** CONNECT is started here; the tunnel arrives through the `connect` event. */
  request: (options: RequestOptions) => ClientRequest;
  tls: (options: { socket: Socket; servername: string }) => TLSSocket;
}

const defaultProxyTransport: PushProxyTransport = {
  request: options => httpRequest(options),
  tls: options => tlsConnect(options),
};

export function sendPushRequestThroughProxy(
  details: PushRequestDetails,
  timeoutMs: number,
  proxy: PushProxyConfig,
  transport: PushProxyTransport = defaultProxyTransport,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // finish() reads the timer before it is armed; a const would be a TDZ trap.
    // eslint-disable-next-line prefer-const
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tunnel: Socket | undefined;
    let secure: TLSSocket | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      secure?.destroy();
      tunnel?.destroy();
      if (error) reject(error);
      else resolve();
    };

    let target: URL;
    try { target = new URL(details.endpoint); }
    catch { finish(new Error('推送订阅地址无效')); return; }
    const targetPort = target.port || '443';
    const authority = `${target.hostname}:${targetPort}`;

    const connectHeaders: Record<string, string> = { host: authority };
    if (proxy.auth) connectHeaders['proxy-authorization'] = proxy.auth;
    const connect = transport.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      agent: false,
    });
    timer = setTimeout(() => {
      connect.destroy();
      finish(new Error('push send timeout'));
    }, timeoutMs);
    connect.on('error', finish);
    connect.on('connect', (response, socket) => {
      tunnel = socket;
      if (response.statusCode !== 200) {
        finish(new Error(`推送代理返回 ${response.statusCode ?? '未知状态'}`));
        return;
      }
      socket.on('error', finish);
      secure = transport.tls({ socket, servername: target.hostname });
      secure.on('error', finish);
      secure.on('end', () => finish(new Error('push response closed before completion')));

      let head = '';
      let status = 0;
      secure.on('data', chunk => {
        if (head.length < 1024) head += String(chunk).slice(0, 1024 - head.length);
        if (!status) {
          const line = /^HTTP\/1\.[01] (\d{3})/.exec(head);
          if (line) status = Number(line[1]);
        }
        if (!status) return;
        // Push services keep the connection open after answering, so waiting for
        // a close would burn the whole timeout. The status line and the end of
        // the headers are everything this request needs.
        const headersEnd = head.indexOf('\r\n\r\n');
        if (status >= 200 && status <= 299) { finish(); return; }
        if (headersEnd >= 0) {
          const body = head.slice(headersEnd + 4).trim().slice(0, 200);
          finish(pushResponseError(status, body));
        }
      });

      let raw = `${details.method} ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\n`;
      for (const [name, value] of Object.entries(details.headers)) {
        if (/^(?:host|connection|content-length)$/i.test(name)) continue;
        raw += `${name}: ${value}\r\n`;
      }
      raw += `Content-Length: ${details.body ? details.body.length : 0}\r\nConnection: close\r\n\r\n`;
      secure.write(raw);
      if (details.body) secure.write(details.body);

      secure.on('close', () => {
        if (!status) finish(new Error('推送服务提前关闭连接'));
      });
    });
    connect.end();
  });
}

/**
 * Check what the settings page is about to save. A probe proves the tunnel is
 * reachable instead of leaving the first real notification to discover it.
 */
export function probePushService(
  target: string,
  proxy: PushProxyConfig | null,
  timeoutMs = 6000,
): Promise<void> {
  const cut = target.lastIndexOf(':');
  const hostname = cut === -1 ? target : target.slice(0, cut);
  const port = cut === -1 ? 443 : Number(target.slice(cut + 1));
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return Promise.reject(new Error('推送地址无效'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    // finish() reads the timer before it is armed; a const would be a TDZ trap.
    // eslint-disable-next-line prefer-const
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tunnel: Socket | undefined;
    let secure: TLSSocket | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      secure?.destroy();
      tunnel?.destroy();
      if (error) reject(error);
      else resolve();
    };
    const handshake = () => {
      secure = tlsConnect({ host: hostname, port, servername: hostname, ...(tunnel ? { socket: tunnel } : {}) });
      secure.on('secureConnect', () => finish());
      secure.on('error', finish);
    };
    timer = setTimeout(() => finish(new Error('连接超时')), timeoutMs);

    if (!proxy) { handshake(); return; }

    const authority = `${hostname}:${port}`;
    const connect = httpRequest({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: { host: authority, ...(proxy.auth ? { 'proxy-authorization': proxy.auth } : {}) },
      agent: false,
    });
    connect.on('error', finish);
    connect.on('connect', (response, socket) => {
      tunnel = socket;
      if (response.statusCode !== 200) {
        finish(new Error(`代理拒绝连接：${response.statusCode ?? '未知状态'}`));
        return;
      }
      handshake();
    });
    connect.end();
  });
}

export class PushService {
  private subscriptions: StoredPushSubscription[];
  private baseline: Map<string, AgentSequences> | null = null;
  /** Serializes snapshots so two quick publishes cannot send the same sequence twice. */
  private observeChain: Promise<void> = Promise.resolve();
  /** Serializes file writes; each write snapshots the list when it runs, not when queued. */
  private writeChain: Promise<void> = Promise.resolve();
  private queued = 0;
  private nextRevision: number;

  private constructor(
    private readonly dataDir: string,
    private readonly sendOverride: PushSend | undefined,
    private proxy: PushProxyConfig | null,
    private readonly log: PushLog,
    private readonly vapid: VapidKeys | null,
    private readonly disabledReason: string,
    private readonly sendTimeoutMs: number,
    private readonly maxQueue: number,
    subscriptions: StoredPushSubscription[],
  ) {
    this.subscriptions = subscriptions;
    this.nextRevision = Math.max(0, ...subscriptions.map(item => item.revision)) + 1;
  }

  /**
   * Never throws: a broken key file must not stop the workbench from starting.
   * The reason is deliberately readable in Chinese because it reaches the UI.
   */
  static async create(options: PushServiceOptions): Promise<PushService> {
    const log = options.log ?? defaultLog;
    const sendTimeoutMs = Number.isFinite(options.sendTimeoutMs) && options.sendTimeoutMs! > 0 ? options.sendTimeoutMs! : defaultSendTimeoutMs;
    const maxQueue = Number.isFinite(options.maxQueue) && options.maxQueue! > 0 ? Math.trunc(options.maxQueue!) : defaultMaxQueue;
    const proxy = options.proxy === undefined ? defaultPushProxy() : options.proxy;
    if (proxy && !options.send) log('push-proxy', `${proxy.host}:${proxy.port}`);
    let vapid: VapidKeys | null = null;
    let reason = '';
    let subscriptions: StoredPushSubscription[] = [];
    try {
      await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
      await chmod(options.dataDir, 0o700);
      vapid = await loadVapidKeys(options.dataDir);
      const subject = options.subject ?? process.env.BETTER_HERDR_VAPID_SUBJECT ?? defaultSubject;
      webpush.setVapidDetails(subject, vapid.publicKey, vapid.privateKey);
      const subscriptionPath = join(options.dataDir, subscriptionsFileName);
      subscriptions = await loadSubscriptions(subscriptionPath, log);
      // A restored 0644 file must not stay world-readable just because it was read.
      try { await chmod(subscriptionPath, 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`无法收紧推送订阅文件权限：${errorDetail(error)}`, { cause: error });
      }
    } catch (error) {
      vapid = null;
      subscriptions = [];
      reason = errorDetail(error) || '推送密钥不可用';
      // The private key must never reach the log; errors only carry the reason.
      log('push-disabled', reason);
    }
    return new PushService(options.dataDir, options.send, proxy, log, vapid, reason, sendTimeoutMs, maxQueue, subscriptions);
  }

  get available(): boolean { return this.vapid !== null; }
  get publicKey(): string { return this.vapid?.publicKey ?? ''; }
  get proxyConfig(): PushProxyConfig | null { return this.proxy; }

  /**
   * Settings saves the proxy while the process runs; the next send must use it
   * without a restart. The value is not part of the build or the env.
   */
  setProxy(next: PushProxyConfig | null): void {
    const before = this.proxy;
    this.proxy = next;
    if (before?.host === next?.host && before?.port === next?.port) return;
    this.log('push-proxy', next ? `${next.host}:${next.port}` : 'off');
  }
  get reason(): string { return this.disabledReason; }

  private assertAvailable(): void {
    if (!this.available) throw Object.assign(new Error(`推送暂不可用：${this.reason}`), { statusCode: 503, expose: true });
  }

  private async persist(): Promise<void> {
    const task = this.writeChain.then(async () => {
      try { await atomicWrite(join(this.dataDir, subscriptionsFileName), `${JSON.stringify(this.subscriptions, null, 2)}\n`, 0o600); }
      catch (error) { throw new Error(`无法保存推送订阅：${errorDetail(error)}`, { cause: error }); }
    });
    this.writeChain = task.catch(() => undefined);
    await task;
  }

  /** Upsert by endpoint; the newest 20 subscriptions win. */
  async add(value: PushSubscriptionRecord): Promise<void> {
    this.assertAvailable();
    const record = parsePushSubscription(value);
    if (!record) throw new Error('推送订阅无效');
    this.subscriptions = this.subscriptions.filter(item => item.endpoint !== record.endpoint);
    this.subscriptions.push({ ...record, updatedAt: Date.now(), revision: this.nextRevision++ });
    if (this.subscriptions.length > maxSubscriptions) this.subscriptions.splice(0, this.subscriptions.length - maxSubscriptions);
    await this.persist();
  }

  async remove(endpoint: string): Promise<void> {
    this.assertAvailable();
    const before = this.subscriptions.length;
    this.subscriptions = this.subscriptions.filter(item => item.endpoint !== endpoint);
    if (this.subscriptions.length !== before) await this.persist();
  }

  /**
   * Called from publish() on every snapshot. The first snapshot only establishes
   * the baseline. Collecting is synchronous and only notification descriptors
   * enter the queue, so a slow push service cannot retain whole snapshots.
   */
  observe(value: Snapshot): void {
    if (!this.available) return;
    let notifications: PushNotification[];
    try { notifications = this.collect(value); }
    catch (error) { this.log('push-observe-failed', errorDetail(error)); return; }
    if (!notifications.length) return;
    if (this.queued >= this.maxQueue) { this.log('push-queue-full', String(this.queued)); return; }
    this.queued += 1;
    const run = this.observeChain.then(() => this.deliverNotifications(notifications));
    this.observeChain = run.catch(error => this.log('push-observe-failed', errorDetail(error))).finally(() => { this.queued -= 1; });
  }

  /** Test hook: wait until queued snapshots have finished sending. */
  async flush(): Promise<void> {
    await this.observeChain;
    await this.writeChain;
  }

  /**
   * Settings uses this to verify the delivery path without inventing an Agent
   * transition. The outcome names failed devices: a time-out toward a blocked
   * push service must not read as "sent" in the UI.
   */
  async sendTest(): Promise<PushTestOutcome> {
    this.assertAvailable();
    const devices = this.subscriptions.length;
    if (devices === 0) return { devices: 0, failed: 0, error: '', removed: 0 };
    const { failed, error, removed } = await this.deliver({
      // The OS shows the app name as the source; repeating "Better Herdr" in
      // the title would read as the same line twice.
      title: '推送测试',
      body: '推送链路正常，点开回到工作台',
      tag: `test:${Date.now()}`,
      agentId: '',
      panelId: '',
      url: '/',
      // The person pressing the button is looking at the workbench; suppressing
      // the test because a tab is visible would look exactly like a failure.
      force: true,
    });
    return { devices, failed, error, removed };
  }

  private collect(value: Snapshot): PushNotification[] {
    const agents = value.agents.filter(agent => agent.parentAgentId === null);
    const next = new Map<string, AgentSequences>();
    for (const agent of agents) next.set(agent.id, { attention: sequence(agent.attentionSeq), completed: sequence(agent.completedSeq) });
    if (this.baseline === null) { this.baseline = next; return []; }

    const previous = this.baseline;
    const notifications: PushNotification[] = [];
    for (const agent of agents) {
      const current = next.get(agent.id)!;
      const before = previous.get(agent.id);
      // A newly discovered Agent starts at baseline: its existing counters are
      // history, not something that happened while this process was watching.
      if (!before) continue;
      // Attention wins when both counters advanced in the same snapshot, and the
      // else-if makes sure one snapshot produces at most one notification.
      if (current.attention > before.attention) notifications.push({ agent, kind: 'attention', preview: replyPreview(value.messages, agent.id) });
      else if (current.completed > before.completed) notifications.push({ agent, kind: 'done', preview: replyPreview(value.messages, agent.id) });
    }
    // Update before sending: a snapshot arriving during delivery must not see the
    // old counters and send the same notification twice.
    this.baseline = next;
    return notifications;
  }

  private async deliverNotifications(notifications: PushNotification[]): Promise<void> {
    for (const { agent, kind, preview } of notifications) {
      const attention = kind === 'attention';
      const status = attention ? '等待你的处理' : '已完成';
      await this.deliver({
        title: `${agent.name} · ${status}`,
        // A reply without text still deserves a usable body; the status alone
        // keeps the notification from looking like a broken push.
        body: preview || (attention ? '需要你的确认或回答' : '回复已完成，点开查看'),
        tag: `${attention ? 'attention' : 'done'}:${agent.id}`,
        agentId: agent.id,
        panelId: agent.panelId,
        url: `/?agent=${encodeURIComponent(agent.id)}`,
      });
    }
  }

  /** The proxy is read per send so a settings save takes effect immediately. */
  private dispatch(subscription: PushSubscriptionRecord, message: string): Promise<unknown> {
    if (this.sendOverride) return this.sendOverride(subscription, message);
    const details = webpush.generateRequestDetails(subscription, message);
    return this.proxy
      ? sendPushRequestThroughProxy(details, this.sendTimeoutMs, this.proxy)
      : sendPushRequest(details, this.sendTimeoutMs);
  }

  private async sendWithTimeout(subscription: PushSubscriptionRecord, message: string): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.dispatch(subscription, message),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('push send timeout')), this.sendTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async deliver(payload: PushPayload): Promise<{ failed: number; error: string; removed: number }> {
    const targets = this.subscriptions.map(subscription => ({ ...subscription }));
    if (targets.length === 0) return { failed: 0, error: '', removed: 0 };
    const message = JSON.stringify(payload);
    const results = await Promise.allSettled(targets.map(target => {
      const { endpoint, expirationTime, keys } = target;
      return this.sendWithTimeout({ endpoint, expirationTime, keys: { ...keys } }, message);
    }));
    const expired = new Set<string>();
    let failed = 0;
    let error = '';
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') return;
      const status = sendStatus(result.reason);
      if (status === 404 || status === 410) {
        // Revision identifies the exact record that was sent. A re-subscribe
        // during delivery gets a new revision and must survive this cleanup.
        expired.add(`${targets[index].endpoint}\u0000${targets[index].revision}`);
        this.log('push-subscription-expired', String(status));
        return;
      }
      // One failing endpoint must not affect the others, and it stays stored so
      // a transient push-service outage can recover.
      const host = endpointHost(targets[index].endpoint);
      this.log('push-send-failed', status === undefined ? `${host} ${errorDetail(result.reason)}` : `${host} ${status} ${errorDetail(result.reason)}`);
      failed += 1;
      if (!error) error = failureText(host, result.reason);
    });
    let removed = 0;
    if (expired.size > 0) {
      const kept = this.subscriptions.filter(item => !expired.has(`${item.endpoint}\u0000${item.revision}`));
      removed = this.subscriptions.length - kept.length;
      this.subscriptions = kept;
      if (removed > 0) await this.persist();
    }
    return { failed, error, removed };
  }
}
