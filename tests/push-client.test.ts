import test from 'node:test';
import assert from 'node:assert/strict';
import {
  badgeCount, enablePush, isIosDevice, pushAvailability, pushNeedsHomeScreenInstall, pushTestSummary, registerOnDemand,
  registrationFailureMessage, sameApplicationServerKey, sendTestNotification, urlBase64ToUint8Array,
  waitForActiveRegistration,
} from '../src/push-client.js';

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

test('enabling registers the worker when the page has none yet', async () => {
  const registration = { active: {} } as unknown as ServiceWorkerRegistration;
  const calls: string[] = [];
  const container = {
    getRegistration: async () => null,
    register: async (url: string, options: RegistrationOptions) => { calls.push(`${url}@${options.scope}`); return registration; },
  } as unknown as ServiceWorkerContainer;

  const result = await registerOnDemand({ production: true, container });

  assert.equal(result, registration, '按需注册返回新的注册对象');
  assert.deepEqual(calls, ['/sw.js@/'], '在根作用域注册工作台 worker');
});

test('a certificate failure is reported as a certificate problem, not "not ready"', async () => {
  const container = {
    getRegistration: async () => null,
    register: async () => { throw new Error('Failed to register a ServiceWorker for scope: An SSL certificate error occurred when fetching the script.'); },
  } as unknown as ServiceWorkerContainer;

  await assert.rejects(registerOnDemand({ production: true, container }), /HTTPS 证书/, '证书错误要指向根证书而不是让用户反复刷新');
  assert.match(registrationFailureMessage(new Error('SecurityError: certificate error')), /HTTPS 证书/, '证书类错误被识别');
  assert.match(registrationFailureMessage(new Error('其他失败')), /尚未就绪/, '其他失败保持原有提示');
});

test('dev builds never leave a worker behind', async () => {
  let registered = false;
  const container = {
    getRegistration: async () => null,
    register: async () => { registered = true; throw new Error('should not register'); },
  } as unknown as ServiceWorkerContainer;

  await assert.rejects(registerOnDemand({ production: false, container }), /尚未就绪/, '开发构建保持原有提示');
  assert.equal(registered, false, '开发构建不注册 worker，避免缓存壳与 HMR 冲突');
});

test('waiting for an active worker gives up instead of hanging', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const target = { active: null } as unknown as ServiceWorkerRegistration;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: { ready: new Promise<ServiceWorkerRegistration>(() => {}) } },
  });
  try {
    const started = Date.now();
    const result = await waitForActiveRegistration(target, 10);
    assert.equal(result, target, '超时后用手上的注册对象继续');
    assert.equal(Date.now() - started < 1000, true, '必须在超时后立即返回');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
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

test('sendTestNotification copy separates stale subscriptions from network failures', () => {
  assert.deepEqual(
    pushTestSummary({ ok: true, devices: 2, failed: 0, error: '', removed: 0 }),
    { tone: 'success', text: '已向 2 台设备发送测试通知', reregister: false },
  );

  const partlyStale = pushTestSummary({ ok: true, devices: 2, failed: 0, error: '', removed: 1 });
  assert.equal(partlyStale.tone, 'warning');
  assert.match(partlyStale.text, /已向 1 台设备发送测试通知/);
  assert.match(partlyStale.text, /关闭再重新开启通知/);
  assert.equal(partlyStale.reregister, true, '清理失效订阅后要提供重新注册入口');

  const allStale = pushTestSummary({ ok: true, devices: 3, failed: 0, error: '', removed: 3 });
  assert.equal(allStale.tone, 'warning');
  assert.match(allStale.text, /已没有可送达的设备/);
  assert.equal(allStale.reregister, true);

  const offline = pushTestSummary({ ok: true, devices: 1, failed: 1, error: 'fcm.googleapis.com 连接超时' });
  assert.equal(offline.tone, 'error');
  assert.match(offline.text, /推送代理/);
  assert.match(offline.text, /立即生效/, '设置页代理不需要重启，文案不能只说环境变量');
  assert.match(offline.text, /BETTER_HERDR_PUSH_PROXY/);
  assert.equal(offline.reregister, false, '网络失败不应该把用户引向重新注册');

  const staleError = pushTestSummary({ ok: true, devices: 1, failed: 1, error: 'web.push.apple.com 返回 410' });
  assert.equal(staleError.reregister, true);
  assert.match(staleError.text, /订阅失效/);
  assert.doesNotMatch(staleError.text, /推送代理/, '订阅失效不是代理问题');

  assert.deepEqual(
    pushTestSummary({ ok: true, devices: 0 }),
    { tone: 'warning', text: '没有已开启通知的设备', reregister: false },
  );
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
