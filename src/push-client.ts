import { isProductionBuild } from './pwa';

export type PushPermission = NotificationPermission | 'unsupported';

/** A worker that cannot install would otherwise leave the toggle waiting forever. */
export const SERVICE_WORKER_READY_TIMEOUT_MS = 8000;

export interface PushState {
  supported: boolean;
  reason?: string;
  permission: PushPermission;
  subscribed: boolean;
}

export interface PushKeyResponse {
  available: boolean;
  publicKey?: string;
  reason?: string;
}

export interface PushTestResult {
  ok: boolean;
  devices: number;
  /** Devices the push service could not be reached for; `error` names the host. */
  failed?: number;
  error?: string;
}

type ApiFetch = <T>(path: string, options?: RequestInit) => Promise<T>;

/** Capability detection is pure so the settings UI and tests agree on the wording. */
export function pushAvailability(input: {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  isSecureContext: boolean;
}): { supported: boolean; reason?: string } {
  if (!input.isSecureContext) return { supported: false, reason: '通知需要 HTTPS 连接。' };
  if (!input.hasServiceWorker || !input.hasPushManager) return { supported: false, reason: '当前浏览器不支持后台通知。' };
  if (!input.hasNotification) return { supported: false, reason: '当前浏览器不支持通知。' };
  return { supported: true };
}

/**
 * Web Push wants the URL-safe VAPID key as bytes, not a string. `atob` is
 * available in browsers and Node 24; a malformed key must fail with a readable
 * message instead of reaching `pushManager.subscribe` as a cryptic DOM error.
 */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '');
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) throw new Error('推送密钥格式无效。');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  let decoded: string;
  try { decoded = atob(padded); } catch { throw new Error('推送密钥格式无效。'); }
  const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

/** Attention is more urgent than a completed-but-unread run, so it owns the badge. */
export function badgeCount(attention: number, unread: number): number {
  const pending = Number.isFinite(attention) ? Math.max(0, Math.trunc(attention)) : 0;
  const completed = Number.isFinite(unread) ? Math.max(0, Math.trunc(unread)) : 0;
  return pending || completed;
}

/** iPadOS reports a desktop UA; the touch point count is the reliable tell. */
export function isIosDevice(userAgent: string, maxTouchPoints = 0): boolean {
  return /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/**
 * On iOS, Web Push only exists for a web app launched from the Home Screen.
 * A Safari tab can expose the APIs and still reject the subscription, so the
 * UI must teach the install step before asking for permission.
 */
export function pushNeedsHomeScreenInstall(input: {
  userAgent: string;
  maxTouchPoints?: number;
  standalone: boolean;
}): boolean {
  return isIosDevice(input.userAgent, input.maxTouchPoints ?? 0) && !input.standalone;
}

export function appBadgeSupported(navigatorLike: Partial<Navigator> = navigator): boolean {
  return typeof (navigatorLike as Navigator & { setAppBadge?: unknown }).setAppBadge === 'function';
}

export async function setAppBadge(count: number, navigatorLike: Partial<Navigator> = navigator): Promise<void> {
  const target = navigatorLike as Navigator & {
    setAppBadge?: (value: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (count > 0) await target.setAppBadge?.(count);
    else await target.clearAppBadge?.();
  } catch { /* Badging is a progressive enhancement; a denial must not break the app. */ }
}

function runtimeAvailability(): { supported: boolean; reason?: string } {
  return pushAvailability({
    hasServiceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    hasPushManager: typeof window !== 'undefined' && 'PushManager' in window,
    hasNotification: typeof window !== 'undefined' && 'Notification' in window,
    isSecureContext: typeof window !== 'undefined' && window.isSecureContext,
  });
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/**
 * Chrome loads a page whose TLS certificate was bypassed, but refuses to
 * register a worker for it. The generic "not ready" wording would hide the one
 * thing the user can fix, so name the certificate instead.
 */
export function registrationFailureMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (/certificate|SSL|cert_/i.test(text)) {
    return '浏览器没有信任工作台的 HTTPS 证书，通知服务无法注册。请在这台设备安装工作台根证书，并确认访问地址与证书一致后重试。';
  }
  return '通知服务尚未就绪，请刷新页面后重试。';
}

/**
 * The shell registers the worker on load, but an explicit "enable notifications"
 * can arrive before that effect runs, or after the browser dropped the
 * registration with the site data. Registering on demand keeps the action the
 * user asked for from failing for a reason the browser can still fix.
 * Dev builds stay unregistered on purpose: a cached shell would fight HMR.
 */
export async function registerOnDemand(options: {
  production?: boolean;
  container?: ServiceWorkerContainer;
} = {}): Promise<ServiceWorkerRegistration> {
  const production = options.production ?? isProductionBuild();
  const container = options.container ?? navigator.serviceWorker;
  const existing = await container.getRegistration();
  if (existing) return existing;
  if (!production) throw new Error('通知服务尚未就绪，请刷新页面后重试。');
  try {
    const created = await container.register('/sw.js', { scope: '/' });
    if (created) return created;
  } catch (error) {
    throw new Error(registrationFailureMessage(error));
  }
  throw new Error('通知服务尚未就绪，请刷新页面后重试。');
}

/**
 * `pushManager.subscribe` needs an active worker. `ready` resolves for the
 * controlling registration and never rejects, so race it against a deadline
 * instead of letting a broken install freeze the settings toggle.
 */
export async function waitForActiveRegistration(
  target: ServiceWorkerRegistration,
  timeoutMs = SERVICE_WORKER_READY_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration> {
  if (target.active) return target;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration>(resolve => { timer = setTimeout(() => resolve(target), timeoutMs); }),
    ]);
  } catch {
    return target;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readPushState(existing?: ServiceWorkerRegistration | null): Promise<PushState> {
  const availability = runtimeAvailability();
  if (!availability.supported) {
    return { supported: false, reason: availability.reason, permission: 'unsupported', subscribed: false };
  }
  const permission = Notification.permission;
  const reg = existing === undefined ? await registration() : existing;
  let subscribed = false;
  if (reg && permission === 'granted') {
    try { subscribed = Boolean(await reg.pushManager.getSubscription()); } catch { /* Treat a failed lookup as unsubscribed. */ }
  }
  return {
    supported: true,
    permission,
    subscribed,
    ...(permission === 'denied' ? { reason: '通知已被系统关闭，请在系统设置中允许通知。' } : {}),
  };
}

/**
 * After the server loses or rotates its VAPID key, the browser still holds a
 * subscription bound to the old key. Sending that record cannot work, and
 * subscribing again without removing it is rejected by browsers, so compare
 * the live key before deciding whether the subscription is reusable.
 */
export function sameApplicationServerKey(
  current: ArrayBuffer | ArrayBufferView | null | undefined,
  expectedKey: string,
): boolean {
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = urlBase64ToUint8Array(expectedKey); } catch { return false; }
  if (!current) return false;
  const actual = current instanceof ArrayBuffer
    ? new Uint8Array(current)
    : new Uint8Array(current.buffer, current.byteOffset, current.byteLength);
  if (actual.length !== bytes.length) return false;
  return actual.every((value, index) => value === bytes[index]);
}

export async function pushSubscriptionMatchesKey(publicKey: string): Promise<boolean> {
  const reg = await registration();
  const subscription = await reg?.pushManager.getSubscription();
  if (!subscription) return false;
  return sameApplicationServerKey(subscription.options.applicationServerKey, publicKey);
}

export async function sendTestNotification(fetchApi: ApiFetch): Promise<PushTestResult> {
  return fetchApi('/api/push/test', { method: 'POST', body: '{}' });
}

export async function enablePush(fetchApi: ApiFetch): Promise<PushState> {
  const availability = runtimeAvailability();
  if (!availability.supported) throw new Error(availability.reason ?? '当前浏览器不支持后台通知。');
  if (Notification.permission === 'denied') throw new Error('通知已被系统关闭，请在系统设置中允许通知。');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('没有获得通知权限。');
  // A development server or a first visit may not have a worker yet. `ready`
  // would wait forever, so register on demand and fail with an actionable message.
  const reg = await waitForActiveRegistration(await registerOnDemand());
  const key = await fetchApi<PushKeyResponse>('/api/push/key');
  if (!key.available || !key.publicKey) throw new Error(key.reason || '推送暂不可用，请稍后重试。');
  const applicationServerKey = urlBase64ToUint8Array(key.publicKey);

  let subscription = await reg.pushManager.getSubscription();
  if (subscription && !sameApplicationServerKey(subscription.options.applicationServerKey, key.publicKey)) {
    // Remove locally first: if this fails, the server record is still the old
    // one and the next attempt can retry instead of losing the endpoint.
    const oldEndpoint = subscription.endpoint;
    await subscription.unsubscribe();
    await fetchApi('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: oldEndpoint }) }).catch(() => undefined);
    subscription = null;
  }
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  }
  const payload = subscription.toJSON();
  await fetchApi('/api/push/subscribe', { method: 'POST', body: JSON.stringify(payload) });
  return readPushState(reg);
}

export async function disablePush(fetchApi: ApiFetch): Promise<PushState> {
  const reg = await registration();
  const subscription = await reg?.pushManager.getSubscription();
  if (subscription) {
    // A disabled or unreachable push service must not trap the user in an
    // "enabled" state. Remove the local subscription regardless; the server
    // prunes the endpoint on the next 404/410.
    await fetchApi('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: subscription.endpoint }) }).catch(() => undefined);
    await subscription.unsubscribe();
  }
  return readPushState(reg);
}

/**
 * Re-register an existing browser subscription after a server data reset. This
 * is idempotent on the server and deliberately silent: a failure only means the
 * next explicit enable will repair it.
 */
export async function syncPushSubscription(fetchApi: ApiFetch): Promise<boolean> {
  try {
    const availability = runtimeAvailability();
    if (!availability.supported || Notification.permission !== 'granted') return false;
    const reg = await registration();
    const subscription = await reg?.pushManager.getSubscription();
    if (!subscription) return false;
    // Uploading a subscription bound to an obsolete VAPID key only makes the
    // server hold a record that can never be delivered. The settings page
    // offers an explicit re-enable, which performs the key rotation.
    const key = await fetchApi<PushKeyResponse>('/api/push/key');
    if (!key.available || !key.publicKey) return false;
    if (!sameApplicationServerKey(subscription.options.applicationServerKey, key.publicKey)) return false;
    await fetchApi('/api/push/subscribe', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
    return true;
  } catch { return false; }
}
