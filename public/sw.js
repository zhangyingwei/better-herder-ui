/*
 * Better Herdr service worker: offline shell, runtime static caching, and the
 * Web Push receiver.
 *
 * Bump CACHE_VERSION whenever the shell list or a caching rule changes;
 * activate replaces the shell cache and retains the last two asset caches so
 * tabs that have not reloaded can still load their old lazy chunks.
 * There is no build step and no caching library here on purpose: this file is
 * plain JavaScript served from /sw.js with `Cache-Control: no-cache`.
 */
const CACHE_VERSION = 'v6';
const CACHE_PREFIX = 'better-herdr-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${CACHE_VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${CACHE_VERSION}`;
/** Keep two prior asset caches so a tab that has not reloaded can still load old lazy chunks. */
const RETAINED_ASSET_VERSIONS = 2;
const SHELL_URLS = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const OFFLINE_FALLBACK_URLS = ['/', '/index.html'];
const NOTIFICATION_ICON = '/icon-192.png';
/*
 * Notification breadcrumbs are read by the page (see src/notification-resume.ts).
 * The cache name deliberately avoids CACHE_PREFIX: activate drops every cache
 * under that prefix, and these records must survive a worker upgrade.
 */
const NOTIFY_STATE_CACHE = 'herdr-notify-state-v1';
const PENDING_CLICK_KEY = '/__herdr_notify/pending-click';
const SHOWN_NOTIFICATIONS_KEY = '/__herdr_notify/shown';
const SHOWN_NOTIFICATION_LIMIT = 20;
const SHOWN_NOTIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/** The HTML entry references the hashed JS/CSS; cache them before going offline. */
async function cacheEntryAssets(cache) {
  try {
    const response = await fetch('/');
    if (!response.ok) return;
    const html = await response.clone().text();
    await cache.put('/', response.clone());
    const assets = [...html.matchAll(/(?:src|href)="(\/(?:assets|fonts)\/[^"]+)"/g)].map(match => match[1]);
    await Promise.allSettled(assets.map(url => cache.add(url)));
  } catch {
    // The normal shell URLs still make a useful offline fallback.
  }
}

/** Cache resources the page already loaded before this worker took control. */
async function cacheLoadedAssets(urls) {
  const cache = await caches.open(ASSET_CACHE);
  await Promise.allSettled(urls.map(value => {
    let url;
    try { url = new URL(value, self.location.origin); } catch { return Promise.resolve(); }
    if (url.origin !== self.location.origin) return Promise.resolve();
    if (isApiRequest(url.pathname) || url.pathname === '/sw.js') return Promise.resolve();
    return cache.add(url.href);
  }));
}

/* ------------------------------------------------------------------ */
/* Install / activate                                                  */
/* ------------------------------------------------------------------ */

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // One missing icon must not abort the whole install.
    const results = await Promise.allSettled(SHELL_URLS.map(url => cache.add(url)));
    const failed = results.filter(result => result.status === 'rejected').length;
    if (failed > 0) console.warn(`[better-herdr] ${failed} shell asset(s) failed to precache`);
    await cacheEntryAssets(cache);
    // No skipWaiting here. The update banner asks the user first, so a reload
    // never interrupts a conversation that is still streaming.
  })());
});

function assetVersion(name) {
  const match = /^better-herdr-assets-v(\d+)$/.exec(name);
  return match ? Number(match[1]) : null;
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const currentVersion = assetVersion(ASSET_CACHE) ?? 0;
    // Shell caches are replaced immediately, but an old tab may still be running
    // the previous build and request a lazy chunk that only its old cache holds.
    // Keep the last two asset generations, then drop anything older.
    const previousAssets = keys
      .filter(key => {
        const version = assetVersion(key);
        return version !== null && version < currentVersion;
      })
      .sort((a, b) => (assetVersion(a) ?? 0) - (assetVersion(b) ?? 0));
    const retainedAssets = new Set([ASSET_CACHE, ...previousAssets.slice(-RETAINED_ASSET_VERSIONS)]);
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && !retainedAssets.has(key))
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

/* ------------------------------------------------------------------ */
/* Fetch routing                                                       */
/* ------------------------------------------------------------------ */

function isStaticAsset(pathname) {
  return pathname === '/manifest.webmanifest'
    || pathname.startsWith('/assets/')
    || /\.(?:css|js|mjs|wasm|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf)$/i.test(pathname);
}

/**
 * Only content-hashed `/assets/` files and versioned `/fonts/` files are
 * immutable; cacheFirst skips the background refresh those paths never need.
 */
function isImmutableAsset(pathname) {
  return pathname.startsWith('/assets/') || pathname.startsWith('/fonts/');
}

function isApiRequest(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;
  // The worker script is managed by the browser's update algorithm.
  if (url.pathname === '/sw.js') return;
  // API responses are live state; caching them would resurrect stale agents.
  if (isApiRequest(url.pathname)) return;
  // Authenticated responses are user-specific and must never enter a shared cache.
  if (request.headers.has('Authorization')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (isImmutableAsset(url.pathname)) event.respondWith(cacheFirstAsset(request));
  else if (isStaticAsset(url.pathname)) event.respondWith(staleWhileRevalidate(request, event));
});

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    // Only an HTML document may become the offline shell; navigating to a PDF
    // or download must not overwrite `/`.
    const contentType = response.headers.get('Content-Type') ?? '';
    if (response.ok && response.type === 'basic' && contentType.includes('text/html')) {
      const shellCopy = response.clone();
      await Promise.allSettled([
        cache.put(request, response.clone()),
        cache.put('/', shellCopy),
      ]);
    }
    return response;
  } catch {
    for (const url of OFFLINE_FALLBACK_URLS) {
      const cached = await cache.match(url);
      if (cached) return cached;
    }
    return offlineResponse();
  }
}

/** A tab from the previous build can still ask for a chunk only its old cache knows. */
async function matchPreviousAsset(request) {
  const keys = await caches.keys();
  for (const key of keys) {
    if (key === ASSET_CACHE || !key.startsWith(`${CACHE_PREFIX}assets-`)) continue;
    const cache = await caches.open(key);
    const cached = await cache.match(request);
    if (cached) return cached;
  }
  return null;
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request)
    ?? await matchPreviousAsset(request)
    ?? await (await caches.open(SHELL_CACHE)).match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response('资源暂时不可用', {
      status: 504,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

function staleWhileRevalidate(request, event) {
  const update = (async () => {
    const cache = await caches.open(ASSET_CACHE);
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  })().catch(() => undefined);
  // respondWith keeps the worker alive only until the visible response is
  // served; a cache refresh that starts after that needs its own lifetime.
  event.waitUntil(update);

  return (async () => {
    const cache = await caches.open(ASSET_CACHE);
    // Install precaches the manifest and icons into the shell cache; fall back to
    // it so those responses are still usable offline before their first re-fetch.
    const cached = await cache.match(request)
      ?? await matchPreviousAsset(request)
      ?? await (await caches.open(SHELL_CACHE)).match(request);

    if (cached) return cached;
    const response = await update;
    return response ?? new Response('资源暂时不可用', {
      status: 504,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  })();
}

const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>工作台暂时离线</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(120% 85% at 50% 35%, #fbfbf7 0%, #f3f4ee 60%, #eceee6 100%);
    color: #262622; text-align: center;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 320px; }
  h1 { margin: 0 0 10px; font-size: 20px; font-weight: 600; }
  p { margin: 0 0 20px; font-size: 13px; line-height: 1.7; color: #8c8c83; }
  button { min-height: 44px; padding: 0 20px; border: 0; border-radius: 10px;
    background: #3f7254; color: #fff; font: inherit; font-weight: 600; }
</style>
</head>
<body><main>
  <h1>工作台暂时无法连接</h1>
  <p>请检查网络后重试。已经打开过的页面和资源仍然可以离线使用。</p>
  <button onclick="location.reload()">重新加载</button>
</main></body>
</html>`;

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/* ------------------------------------------------------------------ */
/* Page messages                                                       */
/* ------------------------------------------------------------------ */

self.addEventListener('message', event => {
  const data = event.data;
  if (data && typeof data === 'object' && data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data && typeof data === 'object' && data.type === 'CACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(cacheLoadedAssets(data.urls));
  }
});

/* ------------------------------------------------------------------ */
/* Web Push                                                            */
/* ------------------------------------------------------------------ */

function readPushPayload(raw) {
  if (!raw) return {};
  try {
    const payload = raw.json();
    return payload && typeof payload === 'object' ? payload : {};
  } catch {
    return {};
  }
}

async function readNotificationState(key) {
  try {
    const cache = await caches.open(NOTIFY_STATE_CACHE);
    const response = await cache.match(key);
    return response ? await response.json() : null;
  } catch {
    return null;
  }
}

async function writeNotificationState(key, value) {
  try {
    const cache = await caches.open(NOTIFY_STATE_CACHE);
    await cache.put(key, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // A failed breadcrumb only costs the next tap its shortcut.
  }
}

/**
 * iOS gives the page no usable click event while the app is running, so the
 * page compares what the worker showed with what Notification Center still
 * lists. Record every real notification (test notifications have no Agent).
 */
async function rememberShownNotification(record) {
  const stored = await readNotificationState(SHOWN_NOTIFICATIONS_KEY);
  const now = Date.now();
  const previous = Array.isArray(stored)
    ? stored.filter(item => item && typeof item.tag === 'string' && typeof item.at === 'number'
      && item.at <= now && now - item.at <= SHOWN_NOTIFICATION_TTL_MS)
    : [];
  const next = previous.filter(item => item.tag !== record.tag).concat(record).slice(-SHOWN_NOTIFICATION_LIMIT);
  await writeNotificationState(SHOWN_NOTIFICATIONS_KEY, next);
}

/** Written on click and consumed by the page, which may still be booting. */
async function rememberPendingClick(record) {
  await writeNotificationState(PENDING_CLICK_KEY, record);
}

/**
 * A cold start may drop `notification.data`; the tag is the second copy of the
 * Agent id (`attention:<id>` / `done:<id>`).
 */
function clickedAgentId(data, tag) {
  const fromData = data && typeof data.agentId === 'string' ? data.agentId : '';
  if (fromData) return fromData;
  const match = typeof tag === 'string' ? /^(?:attention|done):(.+)$/.exec(tag) : null;
  return match ? match[1] : '';
}

/** `navigate` is the Safari 18.4+ way to carry the deep link through a tap. */
function isIosDevice() {
  const ua = self.navigator && typeof self.navigator.userAgent === 'string' ? self.navigator.userAgent : '';
  const touch = self.navigator && typeof self.navigator.maxTouchPoints === 'number' ? self.navigator.maxTouchPoints : 0;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const payload = readPushPayload(event.data);

    // A visible tab already shows the live workbench; a system notification
    // would duplicate the same news while the user is looking at it. The local
    // test button sends `force` because the person is looking for the result.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!payload.force && windows.some(client => client.visibilityState === 'visible')) return;

    const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Better Herdr';
    const body = typeof payload.body === 'string' ? payload.body : '';
    const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : 'better-herdr';
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    const panelId = typeof payload.panelId === 'string' ? payload.panelId : '';
    const url = sameOriginUrl(payload.url);
    const options = {
      body,
      tag,
      icon: NOTIFICATION_ICON,
      badge: NOTIFICATION_ICON,
      data: { agentId, panelId, url, tag },
    };
    // iOS neither dispatches notificationclick for a running app nor honours
    // the URL passed to openWindow on a cold start. `navigate` lets the system
    // carry the destination itself; other engines ignore the unknown member.
    if (isIosDevice()) options.navigate = url;
    await self.registration.showNotification(title, options);
    if (agentId) await rememberShownNotification({ tag, agentId, panelId, url, at: Date.now() });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data && typeof event.notification.data === 'object'
    ? event.notification.data
    : {};
  const tag = typeof event.notification.tag === 'string' ? event.notification.tag : '';
  const agentId = clickedAgentId(data, tag);

  event.waitUntil((async () => {
    // The page may still be booting (iOS launches it at start_url), so the
    // message can be lost. The breadcrumb is read on the next page start.
    if (agentId) {
      await rememberPendingClick({
        agentId,
        panelId: typeof data.panelId === 'string' ? data.panelId : '',
        url: typeof data.url === 'string' ? data.url : '',
        tag,
        at: Date.now(),
      });
    }
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Prefer a focused tab, then any visible tab, then the first one.
    const client = windows.find(item => item.focused)
      || windows.find(item => item.visibilityState === 'visible')
      || windows[0];

    if (client) {
      try { await client.focus(); } catch { /* The tab may be closing. */ }
      client.postMessage({
        type: 'better-herdr:open-agent',
        agentId,
        panelId: data.panelId ?? '',
      });
      return;
    }
    await self.clients.openWindow(sameOriginUrl(data.url));
  })());
});

function sameOriginUrl(value) {
  const fallback = new URL('/', self.location.origin).href;
  try {
    const url = new URL(typeof value === 'string' && value ? value : '/', self.location.origin);
    return url.origin === self.location.origin ? url.href : fallback;
  } catch {
    return fallback;
  }
}

/*
 * Fired when the browser rotates a push subscription. The worker cannot mint a
 * new one without an application server key, so it asks an open window (the
 * push client) to re-subscribe and upload the endpoint.
 */
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) client.postMessage({ type: 'better-herdr:push-resubscribe' });
  })());
});
