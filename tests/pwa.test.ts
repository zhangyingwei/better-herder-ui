import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  INSTALL_GUIDE_COOLDOWN_MS,
  applyUpdate,
  canRegisterServiceWorker,
  isIosSafari,
  isIosSafariNow,
  isStandalone,
  isStandaloneNow,
  isTextEntryElement,
  registerServiceWorker,
  shouldShowInstallGuide,
} from '../src/pwa.js';

const swSource = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8')) as Record<string, any>;
const devManifest = JSON.parse(readFileSync(new URL('../public/dev/manifest-dev.webmanifest', import.meta.url), 'utf8')) as Record<string, any>;

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD_SAFARI = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPADOS_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

test('standalone comes from either the display mode or the iOS flag', () => {
  assert.equal(isStandalone(true, false), true);
  assert.equal(isStandalone(false, true), true);
  assert.equal(isStandalone(true, true), true);
  assert.equal(isStandalone(false, false), false);
  assert.equal(isStandaloneNow({ displayModeMatches: true, iosStandalone: false }), true);
  assert.equal(isStandaloneNow({ displayModeMatches: false, iosStandalone: true }), true);
  assert.equal(isStandaloneNow({ displayModeMatches: false, iosStandalone: false }), false);
});

function withGlobals<T>(
  input: { matchMedia?: (query: string) => { matches: boolean }; standalone?: boolean },
  run: () => T,
): T {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: input.matchMedia ? { matchMedia: input.matchMedia } : undefined,
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { standalone: input.standalone },
    });
    return run();
  } finally {
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else delete (globalThis as { window?: unknown }).window;
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
}

test('standalone detection survives a throwing matchMedia', () => {
  const throwing = () => { throw new Error('matchMedia blocked'); };
  withGlobals({ matchMedia: throwing, standalone: true }, () => {
    assert.equal(isStandaloneNow(), true, 'the iOS standalone flag wins when matchMedia throws');
  });
  withGlobals({ matchMedia: throwing, standalone: false }, () => {
    assert.equal(isStandaloneNow(), false, 'a throwing matchMedia is treated as not standalone');
  });
});

test('standalone detection reads display-mode when matchMedia works', () => {
  withGlobals({ matchMedia: () => ({ matches: true }), standalone: false }, () => {
    assert.equal(isStandaloneNow(), true, 'a matching display-mode is standalone');
  });
  withGlobals({ matchMedia: () => ({ matches: false }), standalone: false }, () => {
    assert.equal(isStandaloneNow(), false, 'a non-matching display-mode is not standalone');
  });
});

test('iOS Safari detection covers iPhone, iPad and iPadOS desktop UAs', () => {
  assert.equal(isIosSafari(IPHONE_SAFARI), true);
  assert.equal(isIosSafari(IPAD_SAFARI), true);
  assert.equal(isIosSafari(IPADOS_DESKTOP, 5), true, 'touch points reveal an iPad pretending to be a Mac');
  assert.equal(isIosSafari(IPADOS_DESKTOP, 0), false, 'a real Mac stays a desktop');
  assert.equal(isIosSafari(MAC_SAFARI, 0), false);
  assert.equal(isIosSafari(ANDROID_CHROME, 5), false);
  assert.equal(isIosSafari(IOS_CHROME), false, 'Chrome on iOS is not Safari');
  assert.equal(isIosSafari('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49'), false, 'WeChat cannot open the Safari Share sheet');
  assert.equal(isIosSafari('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'), false, 'an app WebView is not Safari even without another browser token');
  assert.equal(isIosSafariNow({ userAgent: IPHONE_SAFARI, maxTouchPoints: 5 }), true);
  assert.equal(isIosSafariNow({ userAgent: ANDROID_CHROME, maxTouchPoints: 5 }), false);
});

test('the install guide is mobile-only and waits 30 days after dismissal', () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldShowInstallGuide({ mobile: false, standalone: false, dismissedAt: null, now }), false, 'desktop never shows the guide');
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: true, dismissedAt: null, now }), false, 'installed apps do not advertise installing');
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: null, now }), true);
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: undefined, now }), true);
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now, now }), false, 'closing it hides it immediately');
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now, now: now + INSTALL_GUIDE_COOLDOWN_MS - 1 }), false);
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now, now: now + INSTALL_GUIDE_COOLDOWN_MS }), true, 'the boundary day shows again');
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now, now: now + INSTALL_GUIDE_COOLDOWN_MS + 1 }), true);
});

test('a broken or future dismissal timestamp shows the guide instead of hiding it', () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: Number.NaN, now }), true);
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: Number.POSITIVE_INFINITY, now }), true);
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now + 1, now }), true, 'clock skew must not bury the guide');
  assert.equal(shouldShowInstallGuide({ mobile: true, standalone: false, dismissedAt: now, now: Number.NaN }), true);
});

test('service worker registration needs production, a secure context and browser support', () => {
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, isSecureContext: true, production: true }), true);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: false, isSecureContext: true, production: true }), false);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, isSecureContext: false, production: true }), false);
  assert.equal(canRegisterServiceWorker({ hasServiceWorker: true, isSecureContext: true, production: false }), false);
});

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installed';
  messages: unknown[] = [];
  postMessage(message: unknown): void { this.messages.push(message); }
}

class FakeRegistration extends EventTarget {
  installing: ServiceWorker | null = null;
  waiting: ServiceWorker | null = null;
}

function fakeContainer(
  register: ServiceWorkerContainer['register'],
  controller: ServiceWorker | null,
): ServiceWorkerContainer {
  const container = new EventTarget() as EventTarget & {
    controller: ServiceWorker | null;
    register: ServiceWorkerContainer['register'];
  };
  container.controller = controller;
  container.register = register;
  return container as unknown as ServiceWorkerContainer;
}

test('registration uses the root scope and announces only a waiting replacement', async () => {
  const worker = new FakeWorker();
  const registration = new FakeRegistration();
  const calls: Array<{ url: string | URL; options?: RegistrationOptions }> = [];
  const container = fakeContainer(async (url, options) => {
    calls.push({ url, options });
    return registration as unknown as ServiceWorkerRegistration;
  }, {} as ServiceWorker);
  const updates: ServiceWorker[] = [];

  const result = await registerServiceWorker({
    onUpdate: update => updates.push(update),
    production: true,
    secureContext: true,
    serviceWorker: container,
  });

  assert.ok(result, 'registration should resolve when every condition is met');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/sw.js');
  assert.equal(calls[0].options?.scope, '/');
  assert.deepEqual(updates, [], 'no update before updatefound');

  registration.installing = worker as unknown as ServiceWorker;
  registration.dispatchEvent(new Event('updatefound'));
  assert.deepEqual(updates, [worker as unknown as ServiceWorker], 'an installed worker with a controller is an update');
});

test('a replacement without an existing controller is a first install, not an update', async () => {
  const worker = new FakeWorker();
  const registration = new FakeRegistration();
  registration.installing = worker as unknown as ServiceWorker;
  const container = fakeContainer(async () => registration as unknown as ServiceWorkerRegistration, null);
  const updates: ServiceWorker[] = [];

  await registerServiceWorker({
    onUpdate: update => updates.push(update),
    production: true,
    secureContext: true,
    serviceWorker: container,
  });
  registration.dispatchEvent(new Event('updatefound'));

  assert.deepEqual(updates, [], 'the first install should not ask for a reload');
});

test('a waiting worker from a previous page load is announced', async () => {
  const worker = new FakeWorker();
  const registration = new FakeRegistration();
  registration.waiting = worker as unknown as ServiceWorker;
  const container = fakeContainer(async () => registration as unknown as ServiceWorkerRegistration, {} as ServiceWorker);
  const updates: ServiceWorker[] = [];

  await registerServiceWorker({
    onUpdate: update => updates.push(update),
    production: true,
    secureContext: true,
    serviceWorker: container,
  });

  assert.deepEqual(updates, [worker as unknown as ServiceWorker], 'a reopened tab must still offer the waiting update');
});

test('registration is skipped in dev, on insecure origins, and without a service worker', async () => {
  let registrations = 0;
  const container = fakeContainer(async () => {
    registrations += 1;
    return new FakeRegistration() as unknown as ServiceWorkerRegistration;
  }, null);

  const skipped = await Promise.all([
    registerServiceWorker({ onUpdate: () => {}, production: false, secureContext: true, serviceWorker: container }),
    registerServiceWorker({ onUpdate: () => {}, production: true, secureContext: false, serviceWorker: container }),
    registerServiceWorker({ onUpdate: () => {}, production: true, secureContext: true, serviceWorker: null }),
  ]);

  assert.deepEqual(skipped, [null, null, null]);
  assert.equal(registrations, 0, 'no registration call may leak through');
});

test('applying an update posts SKIP_WAITING and reloads exactly once', () => {
  const container = new EventTarget() as unknown as ServiceWorkerContainer;
  const worker = new FakeWorker();
  let reloads = 0;

  applyUpdate(worker as unknown as ServiceWorker, {
    serviceWorker: container,
    reload: () => { reloads += 1; },
  });
  applyUpdate(worker as unknown as ServiceWorker, {
    serviceWorker: container,
    reload: () => { reloads += 1; },
  });
  assert.deepEqual(worker.messages, [{ type: 'SKIP_WAITING' }], 'a second click must not post twice');

  container.dispatchEvent(new Event('controllerchange'));
  assert.equal(reloads, 1);
  container.dispatchEvent(new Event('controllerchange'));
  assert.equal(reloads, 1, 'controllerchange must never trigger a second reload');
});

test('a click after another tab activated the worker still reloads once', () => {
  const container = new EventTarget() as unknown as ServiceWorkerContainer;
  const worker = new FakeWorker();
  worker.state = 'activated';
  let reloads = 0;

  applyUpdate(worker as unknown as ServiceWorker, {
    serviceWorker: container,
    reload: () => { reloads += 1; },
  });

  assert.equal(reloads, 1, 'an already-active worker has no controllerchange left to wait for');
  assert.deepEqual(worker.messages, [], 'an active worker must not receive SKIP_WAITING');
});

test('fixed prompts yield while a native or rich-text field has focus', () => {
  assert.equal(isTextEntryElement({ tagName: 'INPUT' }), true);
  assert.equal(isTextEntryElement({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextEntryElement({ tagName: 'SELECT' }), true);
  assert.equal(isTextEntryElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextEntryElement({ tagName: 'DIV' }), false);
  assert.equal(isTextEntryElement({ tagName: 'BUTTON' }), false);
  assert.equal(isTextEntryElement(null), false);
  assert.equal(isTextEntryElement(undefined), false);
});

test('the service worker owns push, click routing and update messages', () => {
  assert.match(swSource, /addEventListener\('install'/, 'install handler');
  assert.match(swSource, /Promise\.allSettled/, 'one failed precache must not abort install');
  assert.match(swSource, /addEventListener\('push'/, 'push handler');
  assert.match(swSource, /showNotification/, 'push handler must display a notification');
  assert.match(swSource, /addEventListener\('notificationclick'/, 'click handler');
  assert.match(swSource, /includeUncontrolled: true/, 'click handler must find uncontrolled windows');
  assert.match(swSource, /better-herdr:open-agent/, 'click handler must ask the page to open the agent');
  assert.match(swSource, /herdr-notify-state-v1/, 'notification breadcrumbs survive worker upgrades');
  assert.match(swSource, /__herdr_notify\/pending-click/, 'a click is remembered while the page boots');
  assert.match(swSource, /__herdr_notify\/shown/, 'shown notifications are remembered for the iOS resume check');
  assert.match(swSource, /rememberShownNotification/, 'every real notification leaves a record');
  assert.match(swSource, /\.navigate = url/, 'iOS taps carry the deep link through the system');
  assert.match(swSource, /clickedAgentId/, 'the tag is a fallback when notification.data is lost');
  assert.match(swSource, /addEventListener\('pushsubscriptionchange'/, 'resubscribe handler');
  assert.match(swSource, /better-herdr:push-resubscribe/, 'resubscribe handler must delegate to a window');
  assert.match(swSource, /SKIP_WAITING/, 'update message contract');
  assert.match(swSource, /self\.skipWaiting\(\)/, 'SKIP_WAITING must activate the new worker');
  assert.match(swSource, /'\/icon-192\.png'/, 'notifications use the small icon');
  assert.match(swSource, /CACHE_URLS/, 'the page hands already-loaded assets to the worker');
  assert.match(swSource, /cacheEntryAssets/, 'install must parse the HTML entry for hashed assets');
  assert.match(swSource, /matchPreviousAsset/, 'old tabs can still read chunks from a retained asset cache');
  assert.match(swSource, /RETAINED_ASSET_VERSIONS/, 'activation keeps a bounded number of prior asset caches');
  assert.match(swSource, /event\.waitUntil\(update\)/, 'background asset refreshes outlive the response');
});

test('the service worker never caches API responses and has no library dependency', () => {
  assert.match(swSource, /pathname === '\/api'/, 'the /api root is bypassed');
  assert.match(swSource, /pathname\.startsWith\('\/api\/'\)/, 'API children are bypassed');
  assert.match(swSource, /url\.pathname === '\/sw\.js'/, 'the worker script itself is bypassed');
  assert.match(swSource, /request\.headers\.has\('Authorization'\)/, 'authorized requests must not enter shared caches');
  assert.match(swSource, /response\.ok && response\.type === 'basic'/, 'only basic successful responses are cached');
  assert.match(swSource, /request\.method !== 'GET'/, 'only GET is handled');
  assert.match(swSource, /url\.origin !== self\.location\.origin/, 'cross-origin traffic is left to the browser');
  assert.match(swSource, /startsWith\('\/assets\/'\)/, 'built assets use stale-while-revalidate');
  assert.match(swSource, /OFFLINE_FALLBACK_URLS/, 'navigation falls back to the cached shell');
  assert.match(swSource, /工作台暂时无法连接/, 'an offline page exists when the shell is missing');
  assert.doesNotMatch(swSource, /workbox/i, 'no caching library may be introduced');
  assert.doesNotMatch(swSource, /pushManager\.subscribe/, 'the worker must not mint subscriptions itself');
});

test('the manifest carries the install and shelf metadata', () => {
  assert.equal(manifest.id, '/');
  assert.equal(manifest.lang, 'zh-CN');
  assert.equal(manifest.dir, 'ltr');
  assert.equal(manifest.orientation, 'any');
  assert.equal(manifest.prefer_related_applications, false);
  assert.deepEqual(manifest.display_override, ['standalone', 'minimal-ui']);
  assert.deepEqual(manifest.categories, ['productivity', 'developer']);
  assert.ok(typeof manifest.description === 'string' && manifest.description.length > 0, 'the manifest needs a description');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3, 'all three icons must stay');
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === '/icon-192.png'), 'the 192 icon is required');
});

test('the development manifest points at the marked icon set', () => {
  assert.match(String(devManifest.name), /研发/, 'the dev install needs its own name');
  const sources = devManifest.icons.map((icon: { src: string }) => icon.src);
  assert.deepEqual(sources, ['/dev/icon-192.png?v=2', '/dev/icon-512.png?v=2', '/dev/icon-maskable-512.png?v=2']);
  // The server only rewrites paths that exist; a missing file would silently
  // leave the production goat on the home screen.
  for (const source of [...sources.map((src: string) => src.split('?')[0]), '/dev/apple-touch-icon.png', '/dev/favicon.png', '/dev/favicon.ico']) {
    assert.ok(existsSync(new URL(`../public${source}`, import.meta.url)), `${source} must exist`);
  }
});
