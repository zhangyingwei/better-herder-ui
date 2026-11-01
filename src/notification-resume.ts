import { isIosDevice } from './push-client';

/**
 * iOS drops the link between a notification tap and the page in two cases:
 * the app is already running (no `notificationclick`), or it was killed (the
 * URL passed to `openWindow` is replaced by `start_url`). The service worker
 * leaves breadcrumbs under these keys, and the page turns them into a jump.
 */
export const NOTIFICATION_STATE_CACHE = 'herdr-notify-state-v1';
export const PENDING_CLICK_KEY = '/__herdr_notify/pending-click';
export const SHOWN_NOTIFICATIONS_KEY = '/__herdr_notify/shown';

/** A click breadcrumb is only meaningful while the app is still starting. */
export const PENDING_CLICK_TTL_MS = 2 * 60 * 1000;
/** Notifications older than this cannot plausibly belong to the current resume. */
export const SHOWN_NOTIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const SHOWN_NOTIFICATION_LIMIT = 20;

export interface ShownNotification {
  tag: string;
  agentId: string;
  panelId: string;
  url: string;
  /** When the OS was asked to show it. */
  at: number;
}

export interface PendingClick {
  agentId: string;
  panelId: string;
  url: string;
  /** The tapped notification's tag, so its shown record can be dropped too. */
  tag: string;
  at: number;
}

function finiteTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The click breadcrumb is consumed once, so a stale one must not navigate. */
export function parsePendingClick(value: unknown, now = Date.now()): PendingClick | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const agentId = text(record.agentId);
  const at = finiteTimestamp(record.at);
  if (!agentId || at === null) return null;
  const age = now - at;
  if (age < 0 || age > PENDING_CLICK_TTL_MS) return null;
  return { agentId, at, panelId: text(record.panelId), url: text(record.url), tag: text(record.tag) };
}

/**
 * Read back what the worker says it showed. Malformed and old entries are
 * dropped here rather than in every caller; a later record for the same tag
 * replaces the earlier one, because the OS replaces that notification too.
 */
export function parseShownNotifications(value: unknown, now = Date.now()): ShownNotification[] {
  if (!Array.isArray(value)) return [];
  const byTag = new Map<string, ShownNotification>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const tag = text(record.tag);
    const agentId = text(record.agentId);
    const at = finiteTimestamp(record.at);
    if (!tag || !agentId || at === null) continue;
    const age = now - at;
    if (age < 0 || age > SHOWN_NOTIFICATION_TTL_MS) continue;
    const entry: ShownNotification = { tag, agentId, at, panelId: text(record.panelId), url: text(record.url) };
    const previous = byTag.get(tag);
    if (!previous || entry.at > previous.at) byTag.set(tag, entry);
  }
  return [...byTag.values()].sort((a, b) => a.at - b.at).slice(-SHOWN_NOTIFICATION_LIMIT);
}

/** Notifications the worker showed that Notification Center no longer lists. */
export function disappearedNotifications(records: ShownNotification[], currentTags: Set<string>): ShownNotification[] {
  return records.filter(record => !currentTags.has(record.tag));
}

/**
 * Only count a disappearance that happened while the page was away. A
 * notification tapped or swiped while the app was visible was already absent
 * from the snapshot taken when it went hidden, and replaying it on the next
 * resume would navigate to a screen the user has long left.
 */
export function disappearedSinceHidden(
  records: ShownNotification[],
  currentTags: Set<string>,
  hiddenTags: Set<string> | null,
  hiddenAt: number,
): ShownNotification[] {
  return disappearedNotifications(records, currentTags).filter(record => {
    if (record.at >= hiddenAt) return true;
    return hiddenTags === null ? false : hiddenTags.has(record.tag);
  });
}

/**
 * A tap and a swipe both remove one notification, and iOS gives the page no
 * signal to tell them apart. Only a single disappearance is treated as a tap;
 * clearing several at once is far more likely to mean "clear all", so it
 * navigates nowhere.
 */
export function singleTapTarget(missing: ShownNotification[]): ShownNotification | null {
  return missing.length === 1 ? missing[0] : null;
}

/** Keep what is still on screen; every missing record was consumed or cleared. */
export function keptShownNotifications(records: ShownNotification[], currentTags: Set<string>): ShownNotification[] {
  return records.filter(record => currentTags.has(record.tag));
}

/**
 * Only the iOS Home Screen app needs the disappearance heuristic. Android and
 * desktop browsers deliver `notificationclick`, and running the inference there
 * would turn a dismissed notification into an unwanted jump.
 */
export function canInferNotificationTap(userAgent: string, maxTouchPoints: number, standalone: boolean): boolean {
  return standalone && isIosDevice(userAgent, maxTouchPoints);
}

/* Cache Storage is shared with the service worker; each entry is one JSON value. */
export async function readNotificationState(key: string): Promise<unknown> {
  try {
    if (typeof caches === 'undefined') return null;
    const store = await caches.open(NOTIFICATION_STATE_CACHE);
    const response = await store.match(key);
    return response ? await response.json() : null;
  } catch {
    return null;
  }
}

export async function writeNotificationState(key: string, value: unknown): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const store = await caches.open(NOTIFICATION_STATE_CACHE);
    await store.put(key, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // Best effort: a failed breadcrumb only costs the next tap its shortcut.
  }
}

export async function deleteNotificationState(key: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const store = await caches.open(NOTIFICATION_STATE_CACHE);
    await store.delete(key);
  } catch {
    // Best effort, as above.
  }
}
