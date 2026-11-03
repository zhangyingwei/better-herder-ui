import { useEffect, useRef } from 'react';
import { createRequestId } from './id';
import { isStaleOverlayState, overlayState, pushOverlayToken, removeOverlayToken, shouldDismissOnPop } from './history-overlay';

/** Every mounted overlay, oldest first. Only the last entry answers a back gesture. */
let overlayStack: string[] = [];

function overlayToken(state: unknown): string | undefined {
  if (state === null || typeof state !== 'object') return undefined;
  const token = (state as { bhOverlay?: unknown }).bhOverlay;
  return typeof token === 'string' ? token : undefined;
}

/**
 * Closing two overlays in one commit (menu → confirmation dialog) can leave the
 * menu's entry below the new dialog. Once the dialog closes, that entry is no
 * longer owned by anything; pop it before the user has to press back twice.
 */
let staleBackTimer: ReturnType<typeof setTimeout> | undefined;
function skipStaleEntry(token: string): void {
  if (staleBackTimer) return;
  staleBackTimer = setTimeout(() => {
    staleBackTimer = undefined;
    if (typeof window === 'undefined') return;
    if (overlayToken(window.history.state) === token) window.history.back();
  }, 0);
}

if (typeof window !== 'undefined') {
  // A reload loses the React overlay state but keeps history.state. Strip the
  // stale owner before the first render so the first back is not a no-op.
  if (overlayToken(window.history.state)) {
    const fresh = { ...(window.history.state as Record<string, unknown>) };
    delete fresh.bhOverlay;
    window.history.replaceState(fresh, '');
  }
  window.addEventListener('popstate', event => {
    const stateToken = overlayToken(event.state);
    if (isStaleOverlayState(overlayStack, stateToken)) skipStaleEntry(stateToken!);
  });
}

/** A history entry that is waiting for the ordered flush. */
interface PendingActivation {
  order: number;
  run: () => void;
}

let pendingActivations: PendingActivation[] = [];
let flushScheduled = false;

/**
 * Ascending by `order`; Array#sort is stable, so equal orders keep enqueue
 * order. Exported for the unit test (the queue below is its only caller).
 */
export function sortOrderedActivations<T extends { order: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.order - b.order);
}

function scheduleOrderedFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(() => {
    flushScheduled = false;
    const batch = pendingActivations;
    pendingActivations = [];
    for (const item of sortOrderedActivations(batch)) item.run();
  });
}

function enqueueActivation(item: PendingActivation): void {
  pendingActivations.push(item);
  scheduleOrderedFlush();
}

function cancelActivation(item: PendingActivation): void {
  pendingActivations = pendingActivations.filter(pending => pending !== item);
}

/**
 * Gives an open overlay one history entry, so the system back gesture closes it
 * instead of leaving the app. Closing it any other way pops that entry again.
 * `cleanupDelayMs` lets a screen finish its own exit transition before the
 * history navigation runs; otherwise Safari can animate the back twice.
 *
 * `order` is optional and opt-in. Without it the entry is pushed immediately,
 * exactly as before. With it the push is deferred to a microtask and the batch
 * is applied in ascending order — overlays pass their stack depth so a blocked
 * top layer releasing its neighbours restores the parent's entry first.
 */
export function useHistoryDismiss(active: boolean, onDismiss: () => void, cleanupDelayMs = 0, order?: number): void {
  const tokenRef = useRef('');
  if (!tokenRef.current) tokenRef.current = createRequestId();
  // The listener is installed once per open; keep it calling the newest callback.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const cleanupTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Read the latest order at activation time without re-running the effect
  // when a lower layer changes depth.
  const orderRef = useRef(order);
  orderRef.current = order;

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const token = tokenRef.current;
    // StrictMode runs setup, cleanup, then setup again on mount. The first
    // cleanup's delayed back() must not fire for the second setup.
    clearTimeout(cleanupTimer.current);
    cleanupTimer.current = undefined;

    let activated = false;
    const onPop = (event: PopStateEvent) => {
      if (shouldDismissOnPop({ token, stack: overlayStack, stateToken: overlayToken(event.state) })) dismissRef.current();
    };
    const activate = () => {
      if (typeof window === 'undefined') return;
      activated = true;
      if (overlayToken(window.history.state) !== token) window.history.pushState(overlayState(window.history.state, token), '');
      overlayStack = pushOverlayToken(overlayStack, token);
      window.addEventListener('popstate', onPop);
    };

    let pending: PendingActivation | null = null;
    const requestedOrder = orderRef.current;
    if (requestedOrder === undefined) activate();
    else {
      pending = { order: requestedOrder, run: activate };
      enqueueActivation(pending);
    }

    return () => {
      if (!activated) {
        // Cleaned up before the microtask flush: this activation never pushed
        // an entry or installed a listener.
        if (pending) cancelActivation(pending);
        return;
      }
      overlayStack = removeOverlayToken(overlayStack, token);
      if (typeof window === 'undefined') return;
      window.removeEventListener('popstate', onPop);
      // Deferred so an overlay opened in the same commit can claim its entry
      // first. Only an entry that is still ours may be popped.
      cleanupTimer.current = setTimeout(() => {
        cleanupTimer.current = undefined;
        if (typeof window === 'undefined') return;
        if (overlayToken(window.history.state) === token) window.history.back();
      }, cleanupDelayMs);
    };
  }, [active]);
}
