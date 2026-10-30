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

/**
 * Gives an open overlay one history entry, so the system back gesture closes it
 * instead of leaving the app. Closing it any other way pops that entry again.
 * `cleanupDelayMs` lets a screen finish its own exit transition before the
 * history navigation runs; otherwise Safari can animate the back twice.
 */
export function useHistoryDismiss(active: boolean, onDismiss: () => void, cleanupDelayMs = 0): void {
  const tokenRef = useRef('');
  if (!tokenRef.current) tokenRef.current = createRequestId();
  // The listener is installed once per open; keep it calling the newest callback.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const cleanupTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const token = tokenRef.current;
    // StrictMode runs setup, cleanup, then setup again on mount. The first
    // cleanup's delayed back() must not fire for the second setup.
    clearTimeout(cleanupTimer.current);
    cleanupTimer.current = undefined;

    if (overlayToken(window.history.state) !== token) window.history.pushState(overlayState(window.history.state, token), '');
    overlayStack = pushOverlayToken(overlayStack, token);

    const onPop = (event: PopStateEvent) => {
      if (shouldDismissOnPop({ token, stack: overlayStack, stateToken: overlayToken(event.state) })) dismissRef.current();
    };
    window.addEventListener('popstate', onPop);

    return () => {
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
