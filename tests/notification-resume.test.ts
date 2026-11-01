import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PENDING_CLICK_TTL_MS,
  SHOWN_NOTIFICATION_TTL_MS,
  canInferNotificationTap,
  disappearedSinceHidden,
  keptShownNotifications,
  parsePendingClick,
  parseShownNotifications,
  singleTapTarget,
  type ShownNotification,
} from '../src/notification-resume.js';

const NOW = 1_800_000_000_000;

function shown(overrides: Partial<ShownNotification> = {}): ShownNotification {
  return { tag: 'done:a1', agentId: 'a1', panelId: 'p1', url: '/?agent=a1', at: NOW, ...overrides };
}

test('a pending click is only usable while the app is still starting', () => {
  const click = { agentId: 'a1', panelId: 'p1', url: '/?agent=a1', tag: 'done:a1', at: NOW };
  assert.deepEqual(parsePendingClick(click, NOW), click);
  assert.equal(parsePendingClick({ ...click, at: NOW - PENDING_CLICK_TTL_MS }, NOW)?.agentId, 'a1', 'the boundary is still fresh');
  assert.equal(parsePendingClick({ ...click, at: NOW - PENDING_CLICK_TTL_MS - 1 }, NOW), null, 'an old click must not navigate');
  assert.equal(parsePendingClick({ ...click, at: NOW + 1 }, NOW), null, 'clock skew must not make a click look fresh');
  assert.equal(parsePendingClick({ ...click, agentId: '' }, NOW), null);
  assert.equal(parsePendingClick({ ...click, at: Number.NaN }, NOW), null);
  assert.equal(parsePendingClick('done:a1', NOW), null);
  assert.equal(parsePendingClick(null, NOW), null);
});

test('shown notifications drop malformed and stale records and keep the newest tag', () => {
  const records = parseShownNotifications([
    shown({ at: NOW - 1000 }),
    shown({ at: NOW - SHOWN_NOTIFICATION_TTL_MS - 1, tag: 'done:old' }),
    shown({ agentId: '' }),
    shown({ tag: '' }),
    shown({ at: 'yesterday' as unknown as number }),
    shown({ at: NOW + 1 }),
    null,
    // The OS replaced the earlier notification with the same tag.
    shown({ at: NOW - 5000 }),
    shown({ at: NOW - 10, panelId: 'p2' }),
  ], NOW);
  assert.equal(records.length, 1);
  assert.equal(records[0].tag, 'done:a1');
  assert.equal(records[0].panelId, 'p2', 'the newest record for a tag wins');
});

test('only a disappearance that happened while the page was away counts', () => {
  const hiddenAt = NOW - 1000;
  const records = [
    shown({ tag: 'done:a1', agentId: 'a1', at: NOW - 2000 }),      // present when hidden, then tapped
    shown({ tag: 'done:a2', agentId: 'a2', at: NOW - 500 }),       // arrived while hidden, then tapped
    shown({ tag: 'done:a3', agentId: 'a3', at: NOW - 3000 }),      // already gone while the page was visible
  ];
  const hiddenTags = new Set(['done:a1']);
  const missing = disappearedSinceHidden(records, new Set(), hiddenTags, hiddenAt);
  assert.deepEqual(missing.map(item => item.agentId), ['a1', 'a2'], 'records cleared before hiding must not replay');
  assert.equal(singleTapTarget(missing), null, 'two disappearances are not a tap');
  assert.equal(singleTapTarget(missing.slice(0, 1))?.agentId, 'a1');
  assert.equal(singleTapTarget([]), null);
  const unknownSnapshot = disappearedSinceHidden(records, new Set(), null, hiddenAt);
  assert.deepEqual(unknownSnapshot.map(item => item.agentId), ['a2'], 'without a snapshot only later arrivals are usable');
});

test('records still on screen are kept, cleared ones are dropped', () => {
  const records = [shown({ tag: 'done:a1', agentId: 'a1' }), shown({ tag: 'attention:a2', agentId: 'a2' })];
  assert.deepEqual(keptShownNotifications(records, new Set(['attention:a2'])).map(item => item.tag), ['attention:a2']);
});

test('the disappearance heuristic only runs on the iOS Home Screen app', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1';
  const ipadDesktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Safari/605.1.15';
  assert.equal(canInferNotificationTap(iphone, 5, true), true);
  assert.equal(canInferNotificationTap(iphone, 5, false), false, 'a Safari tab gets notificationclick instead');
  assert.equal(canInferNotificationTap(ipadDesktop, 5, true), true, 'an iPad reporting a Mac UA is still iOS');
  assert.equal(canInferNotificationTap('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5, true), false);
  assert.equal(canInferNotificationTap('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, true), false);
});
