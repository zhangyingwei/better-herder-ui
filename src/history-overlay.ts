/** Pure helpers for the back-gesture overlay stack. No React and no window, so Node tests can import them. */

export type OverlayHistoryState = Record<string, unknown> & { bhOverlay?: string };

/** Append a token, moving it to the top when it is already on the stack. */
export function pushOverlayToken(stack: string[], token: string): string[] {
  return [...stack.filter(item => item !== token), token];
}

export function removeOverlayToken(stack: string[], token: string): string[] {
  return stack.filter(item => item !== token);
}

/** Only the topmost overlay may answer a back gesture. */
export function isTopOverlay(stack: string[], token: string): boolean {
  return stack.length > 0 && stack[stack.length - 1] === token;
}

/**
 * A pop dismisses its overlay only when that overlay is on top and the entry we
 * landed on belongs to something live. In a stack A→B→C one back lands on B:
 * C closes, while A and B see someone else's state and stay put.
 *
 * A token that is no longer on the stack is a stale entry from an overlay that
 * already closed: the module pops it without side effects, so it is not a
 * navigation away from any layer. Closing on it would close one layer too many
 * — the phone conversation page fell back to the project list when a split
 * closed two stacked sheets in one commit.
 */
export function shouldDismissOnPop(input: { token: string; stack: string[]; stateToken?: string }): boolean {
  if (isStaleOverlayState(input.stack, input.stateToken)) return false;
  return isTopOverlay(input.stack, input.token) && input.stateToken !== input.token;
}

/** A history entry whose overlay was closed earlier and must be popped without side effects. */
export function isStaleOverlayState(stack: string[], stateToken?: string): boolean {
  return Boolean(stateToken && !stack.includes(stateToken));
}

/** Keep foreign history.state fields (routers, other tools) when stamping our token. */
export function overlayState(previous: unknown, token: string): OverlayHistoryState {
  const base = previous !== null && typeof previous === 'object' ? previous as Record<string, unknown> : {};
  return { ...base, bhOverlay: token };
}
