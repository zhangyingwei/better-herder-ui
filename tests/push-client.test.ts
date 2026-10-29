import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeCount, enablePush, isIosDevice, pushAvailability, pushNeedsHomeScreenInstall, sameApplicationServerKey, sendTestNotification, urlBase64ToUint8Array } from '../src/push-client.js';

test('urlBase64ToUint8Array accepts URL-safe base64 with or without padding', () => {
  assert.deepEqual([...urlBase64ToUint8Array('AQIDBA')], [1, 2, 3, 4]);
  assert.deepEqual([...urlBase64ToUint8Array('AQIDBA==')], [1, 2, 3, 4]);
  assert.deepEqual([...urlBase64ToUint8Array('-_-_')], [251, 255, 191]);
});

test('urlBase64ToUint8Array rejects empty or malformed keys with a readable error', () => {
  assert.throws(() => urlBase64ToUint8Array(''), /推送密钥格式无效/);
  assert.throws(() => urlBase64ToUint8Array('not a key!'), /推送密钥格式无效/);
});

test('VAPID rotation is detected by comparing the live subscription key', () => {
  assert.equal(sameApplicationServerKey(new Uint8Array([1, 2, 3, 4]), 'AQIDBA'), true);
  assert.equal(sameApplicationServerKey(new Uint8Array([1, 2, 3, 4]).buffer, 'AQIDBA'), true);
  assert.equal(sameApplicationServerKey(new Uint8Array([1, 2, 3]), 'AQIDBA'), false);
  assert.equal(sameApplicationServerKey(new Uint8Array([1, 2, 3, 5]), 'AQIDBA'), false);
  assert.equal(sameApplicationServerKey(null, 'AQIDBA'), false);
  assert.equal(sameApplicationServerKey(undefined, 'AQIDBA'), false);
  assert.equal(sameApplicationServerKey(new Uint8Array([1, 2, 3, 4]), 'not a key!'), false);
});

test('enabling after a VAPID rotation retires the old subscription before subscribing', async t => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { Notification?: unknown }).Notification;
  });

  const calls: string[] = [];
  const oldSubscription = {
    endpoint: 'https://fcm.googleapis.com/old',
    options: { applicationServerKey: new Uint8Array([9, 9, 9, 9]).buffer },
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/old', expirationTime: null, keys: { p256dh: 'old', auth: 'old' } }),
    unsubscribe: async () => { calls.push('local-unsubscribe'); return true; },
  };
  const freshSubscription = {
    endpoint: 'https://fcm.googleapis.com/new',
    options: { applicationServerKey: new Uint8Array([1, 2, 3, 4]).buffer },
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/new', expirationTime: null, keys: { p256dh: 'new', auth: 'new' } }),
    unsubscribe: async () => true,
  };
  let current: typeof oldSubscription = oldSubscription;
  const registration = {
    pushManager: {
      getSubscription: async () => current,
      subscribe: async (options: PushSubscriptionOptionsInit) => {
        calls.push(`subscribe:${[...new Uint8Array(options.applicationServerKey as ArrayBufferLike)].join(',')}`);
        current = freshSubscription as unknown as typeof oldSubscription;
        return freshSubscription;
      },
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: { getRegistration: async () => registration, ready: Promise.resolve(registration) } },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { PushManager: class {}, Notification: {}, isSecureContext: true },
  });
  Object.defineProperty(globalThis, 'Notification', {
    configurable: true,
    value: { permission: 'granted', requestPermission: async () => 'granted' },
  });

  const fetchApi = (async (path: string) => {
    if (path === '/api/push/key') return { available: true, publicKey: 'AQIDBA' };
    if (path === '/api/push/unsubscribe') { calls.push('server-unsubscribe'); return { ok: true }; }
    if (path === '/api/push/subscribe') { calls.push('server-subscribe'); return { ok: true }; }
    throw new Error(`unexpected ${path}`);
  }) as Parameters<typeof enablePush>[0];

  const state = await enablePush(fetchApi);

  assert.deepEqual(calls, [
    'local-unsubscribe',
    'server-unsubscribe',
    'subscribe:1,2,3,4',
    'server-subscribe',
  ]);
  assert.equal(state.subscribed, true);
});

test('the settings test notification uses the authenticated POST route', async () => {
  const calls: { path: string; options?: RequestInit }[] = [];
  const fetchApi = (async (path: string, options?: RequestInit) => {
    calls.push({ path, options });
    return { ok: true, devices: 2 };
  }) as Parameters<typeof sendTestNotification>[0];
  assert.deepEqual(await sendTestNotification(fetchApi), { ok: true, devices: 2 });
  assert.equal(calls[0].path, '/api/push/test');
  assert.equal(calls[0].options?.method, 'POST');
  assert.equal(calls[0].options?.body, '{}');
});

test('pushAvailability explains exactly which prerequisite is missing', () => {
  const base = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, isSecureContext: true };
  assert.deepEqual(pushAvailability(base), { supported: true });
  assert.match(pushAvailability({ ...base, isSecureContext: false }).reason ?? '', /HTTPS/);
  assert.match(pushAvailability({ ...base, hasServiceWorker: false }).reason ?? '', /后台通知/);
  assert.match(pushAvailability({ ...base, hasNotification: false }).reason ?? '', /通知/);
});

test('the badge prefers a pending question over unread completions', () => {
  assert.equal(badgeCount(2, 7), 2);
  assert.equal(badgeCount(0, 7), 7);
  assert.equal(badgeCount(-3, 7), 7);
  assert.equal(badgeCount(Number.NaN, 4), 4);
  assert.equal(badgeCount(0, 0), 0);
});

test('iOS push requires the Home Screen app, including iPadOS desktop UAs', () => {
  assert.equal(isIosDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), true);
  assert.equal(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
  assert.equal(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.equal(pushNeedsHomeScreenInstall({ userAgent: 'iPhone', standalone: false }), true);
  assert.equal(pushNeedsHomeScreenInstall({ userAgent: 'iPhone', standalone: true }), false);
  assert.equal(pushNeedsHomeScreenInstall({ userAgent: 'Android', standalone: false }), false);
});
