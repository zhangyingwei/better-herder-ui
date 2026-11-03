/**
 * PWA shell helpers. The pure predicates are kept free of top-level browser
 * access so tests can exercise them under plain Node; the `*Now` wrappers are
 * the only functions that read `window` / `navigator`.
 */

import { DISPLAY_MODE_QUERY } from './breakpoints';

/** Browsers get one prompt per month after the user closes the install guide. */
export const INSTALL_GUIDE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** localStorage key used by the install guide; exported so tests and the UI agree. */
export const INSTALL_DISMISSED_AT_KEY = 'better-herdr:install-dismissed-at';

/**
 * `display-mode: standalone` covers Chromium and installed iOS web apps;
 * Safari on iOS only exposes its legacy `navigator.standalone` flag.
 */
export function isStandalone(displayModeMatches: boolean, iosStandalone: boolean): boolean {
  return displayModeMatches || iosStandalone;
}

/**
 * iOS Safari is the only engine where the install path is the Share sheet.
 * iPadOS 13+ reports a Macintosh UA, so the touch-point count is the tell for
 * tablets posing as desktops. Other iOS browsers share WebKit but not Safari's
 * UI, so they must not receive Safari-specific instructions.
 */
export function isIosSafari(userAgent: string, maxTouchPoints = 0): boolean {
  const iosDevice = /iPad|iPhone|iPod/.test(userAgent)
    || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  if (!iosDevice) return false;
  // Embedded WebViews and in-app browsers often keep the iOS device token but
  // cannot open Safari's Share sheet. Requiring Safari's own version markers
  // and excluding known app browsers avoids an install step that cannot work.
  if (!/Version\/[\d.]+/.test(userAgent) || !/Safari\/[\d.]+/.test(userAgent)) return false;
  return !/(CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA|MicroMessenger|QQ\/|Weibo|AlipayClient|FBAN|FBAV|Instagram|Line\/|Twitter)/.test(userAgent);
}

export interface InstallGuideState {
  mobile: boolean;
  standalone: boolean;
  /** Timestamp stored when the user dismissed the guide; null/undefined means never. */
  dismissedAt: number | null | undefined;
  now: number;
}

/**
 * The guide is mobile-only and hidden once installed. A missing, non-finite,
 * or future timestamp counts as invalid and shows the guide instead of hiding
 * it forever after clock skew.
 */
export function shouldShowInstallGuide({ mobile, standalone, dismissedAt, now }: InstallGuideState): boolean {
  if (!mobile || standalone) return false;
  if (dismissedAt === null || dismissedAt === undefined) return true;
  if (!Number.isFinite(dismissedAt) || !Number.isFinite(now)) return true;
  const elapsed = now - dismissedAt;
  if (elapsed < 0) return true;
  return elapsed >= INSTALL_GUIDE_COOLDOWN_MS;
}

export interface TextEntryLike {
  tagName?: string;
  isContentEditable?: boolean;
}

/**
 * A fixed bottom prompt must yield to the on-screen keyboard. Treat every
 * editable field (including the rich-text composer) as typing; the prompt
 * returns as soon as focus leaves.
 */
export function isTextEntryElement(element: TextEntryLike | null | undefined): boolean {
  if (!element) return false;
  if (element.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName ?? '');
}

export interface ServiceWorkerConditions {
  hasServiceWorker: boolean;
  isSecureContext: boolean;
  production: boolean;
}

/** Dev builds and plain-HTTP origins must never leave a stale worker behind. */
export function canRegisterServiceWorker({ hasServiceWorker, isSecureContext, production }: ServiceWorkerConditions): boolean {
  return Boolean(hasServiceWorker && isSecureContext && production);
}

export interface RegisterServiceWorkerOptions {
  /** Called once a freshly installed worker is waiting behind the active one. */
  onUpdate: (worker: ServiceWorker) => void;
  production?: boolean;
  secureContext?: boolean;
  /** Injectable for tests; defaults to the page's service worker container. */
  serviceWorker?: ServiceWorkerContainer | null;
  scriptUrl?: string;
  scope?: string;
}

/** Exported so other browser-integration modules apply the same dev-build rule. */
export function isProductionBuild(): boolean {
  try {
    return Boolean(import.meta.env.PROD);
  } catch {
    // Plain Node (tests, tsx scripts) has no Vite env object.
    return false;
  }
}

function currentServiceWorker(): ServiceWorkerContainer | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker ?? null;
}

/**
 * Registers `/sw.js` at the root scope only when the build can support it.
 * The worker is intentionally registered without `updateViaCache` tricks: the
 * server sends no-cache for the script, and the page decides when to reload.
 */
export async function registerServiceWorker(options: RegisterServiceWorkerOptions): Promise<ServiceWorkerRegistration | null> {
  const production = options.production ?? isProductionBuild();
  const secureContext = options.secureContext ?? (typeof window !== 'undefined' && window.isSecureContext);
  const container = options.serviceWorker === undefined ? currentServiceWorker() : options.serviceWorker;
  if (!container || !canRegisterServiceWorker({ hasServiceWorker: true, isSecureContext: secureContext, production })) {
    return null;
  }

  try {
    const registration = await container.register(options.scriptUrl ?? '/sw.js', { scope: options.scope ?? '/' });
    const tracked = new Set<ServiceWorker>();
    const announce = (worker: ServiceWorker | null) => {
      if (!worker || tracked.has(worker)) return;
      tracked.add(worker);
      const notify = () => {
        // Only an installed worker on top of an existing controller is an
        // update; the first install should not show a reload prompt.
        if (worker.state === 'installed' && container.controller) options.onUpdate(worker);
      };
      if (worker.state === 'installed') notify();
      else worker.addEventListener('statechange', notify);
    };
    // `updatefound` can fire before register() resolves, so inspect the
    // installing worker as well; `tracked` keeps the two paths from doubling.
    announce(registration.installing);
    // A waiting worker survives a page reload; `updatefound` will not fire
    // again, so a reopened tab must still offer the pending update.
    announce(registration.waiting);
    registration.addEventListener('updatefound', () => announce(registration.installing));
    cacheLoadedAssets(container, registration);
    return registration;
  } catch {
    // Registration is best effort; the workbench itself never depends on it.
    return null;
  }
}

/**
 * First-load assets were fetched before the worker controlled the page, so the
 * worker's own install cache cannot see them. Hand it the current resource list;
 * the worker filters API, cross-origin and its own script.
 */
function cacheLoadedAssets(container: ServiceWorkerContainer, registration: ServiceWorkerRegistration): void {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return;
  const send = () => {
    const urls = performance.getEntriesByType('resource')
      .map(entry => entry.name)
      .filter(url => url.startsWith(location.origin));
    if (!urls.length || !registration.active) return;
    registration.active.postMessage({ type: 'CACHE_URLS', urls });
  };
  if (registration.active) { send(); return; }
  if (container.ready) void container.ready.then(send).catch(() => undefined);
}

export interface ApplyUpdateOptions {
  serviceWorker?: ServiceWorkerContainer | null;
  reload?: () => void;
}

/**
 * Tells the waiting worker to take over and reloads exactly once when the new
 * worker controls the page. Never called automatically: a reload could cut
 * off a conversation the user is watching. A second click on the update banner
 * must not install a second controllerchange listener.
 */
const applyingUpdates = new WeakSet<ServiceWorker>();

export function applyUpdate(worker: ServiceWorker, options: ApplyUpdateOptions = {}): void {
  if (applyingUpdates.has(worker)) return;
  applyingUpdates.add(worker);
  const container = options.serviceWorker === undefined ? currentServiceWorker() : options.serviceWorker;
  const reload = options.reload ?? (() => {
    if (typeof window !== 'undefined') window.location.reload();
  });

  // Another tab may have activated this worker after this page showed its
  // banner. SKIP_WAITING on an active worker produces no controllerchange, so
  // a click would otherwise do nothing; a deliberate reload is the only step
  // left and it still only happens when the user asks for it.
  if (worker.state === 'activated') { reload(); return; }

  if (container) {
    let reloaded = false;
    const onControllerChange = () => {
      if (reloaded) return;
      reloaded = true;
      container.removeEventListener('controllerchange', onControllerChange);
      reload();
    };
    container.addEventListener('controllerchange', onControllerChange);
  }
  worker.postMessage({ type: 'SKIP_WAITING' });
}

export type UpdateCheckResult = 'update' | 'current' | 'unsupported' | 'error';

/**
 * Settings calls this when the user explicitly asks. `registration.update()`
 * only resolves when the check finishes; a new worker then becomes `installing`
 * before it reaches `waiting`, so wait for that transition before reporting.
 */
export async function checkServiceWorkerUpdate(timeoutMs = 5000): Promise<UpdateCheckResult> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  let registration: ServiceWorkerRegistration | undefined;
  try { registration = await navigator.serviceWorker.getRegistration(); }
  catch { return 'error'; }
  if (!registration) return 'unsupported';
  if (registration.waiting) return 'update';
  try { await registration.update(); }
  catch { return 'error'; }
  if (registration.waiting) return 'update';
  const candidate = registration.installing;
  if (!candidate) return 'current';
  return new Promise<UpdateCheckResult>(resolve => {
    const timer = setTimeout(() => {
      candidate.removeEventListener('statechange', check);
      resolve(registration!.waiting ? 'update' : 'current');
    }, timeoutMs);
    const check = () => {
      if (candidate.state === 'redundant') {
        clearTimeout(timer);
        candidate.removeEventListener('statechange', check);
        resolve('current');
      } else if (candidate.state === 'installed' || candidate.state === 'activated') {
        clearTimeout(timer);
        candidate.removeEventListener('statechange', check);
        resolve('update');
      }
    };
    candidate.addEventListener('statechange', check);
    check();
  });
}

export interface StandaloneSnapshot {  displayModeMatches?: boolean;
  iosStandalone?: boolean;
}

/** Browser-side read of the standalone state, injectable for tests. */
export function isStandaloneNow(snapshot: StandaloneSnapshot = {}): boolean {
  const displayModeMatches = snapshot.displayModeMatches ?? (() => {
    try {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
      return window.matchMedia(DISPLAY_MODE_QUERY).matches;
    } catch {
      return false;
    }
  })();
  const iosStandalone = snapshot.iosStandalone ?? (
    typeof navigator !== 'undefined'
      && Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
  return isStandalone(displayModeMatches, iosStandalone);
}

export interface IosSafariSnapshot {
  userAgent?: string;
  maxTouchPoints?: number;
}

/** Browser-side read of the iOS Safari state, injectable for tests. */
export function isIosSafariNow(snapshot: IosSafariSnapshot = {}): boolean {
  const userAgent = snapshot.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const maxTouchPoints = snapshot.maxTouchPoints
    ?? (typeof navigator !== 'undefined' && Number.isFinite(navigator.maxTouchPoints) ? navigator.maxTouchPoints : 0);
  return isIosSafari(userAgent, maxTouchPoints);
}
