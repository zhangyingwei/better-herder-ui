import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * Focus rules for overlays, pulled out of the three copies in App.tsx and
 * SubagentSwitcher. The stack decides *who* traps (topTrap); this module only
 * implements the trap for the overlay that was told it owns the keyboard.
 */

export type FocusMode = 'auto' | 'input' | 'first' | 'self' | 'none';

export const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])';

export function focusableElements(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => element.getClientRects().length > 0);
}

export interface InitialFocusOptions {
  mobile: boolean;
  alert: boolean;
  preferred?: HTMLElement | null;
}

/**
 * `auto` on a phone lands on the container itself: focusing a field would
 * raise the keyboard before the user asks for it, and iOS paints a stray
 * focus ring for script focus. A desktop alert prefers the explicit button
 * (the cancel action), then the first focusable element.
 */
export function resolveInitialFocus(
  container: HTMLElement,
  mode: FocusMode,
  options: InitialFocusOptions,
): HTMLElement | null {
  if (options.preferred?.isConnected) return options.preferred;
  if (mode === 'none') return null;
  if (mode === 'self') return container;
  const items = focusableElements(container);
  if (mode === 'input') return items.find(item => item.tagName === 'INPUT' || item.tagName === 'TEXTAREA') ?? items[0] ?? container;
  if (mode === 'first') return items[0] ?? container;
  if (options.alert) return items[0] ?? container;
  if (options.mobile) return container;
  return items.find(item => item.tagName === 'INPUT' || item.tagName === 'TEXTAREA') ?? items[0] ?? container;
}

/**
 * Returns the element to move to, or null when the browser's own Tab order
 * already stays inside the container. An empty container returns the
 * container itself so the caller can hold focus instead of letting Tab
 * escape to the background.
 */
export function nextTabTarget(
  items: HTMLElement[],
  active: Element | null,
  direction: 'forward' | 'backward',
  container: HTMLElement,
): HTMLElement | null {
  if (!items.length) return container;
  const first = items[0];
  const last = items[items.length - 1];
  if (!container.contains(active) || active === container) return direction === 'backward' ? last : first;
  if (direction === 'forward' && active === last) return first;
  if (direction === 'backward' && active === first) return last;
  return null;
}

export interface OverlayFocusOptions {
  active: boolean;
  trap: boolean;
  containerRef: RefObject<HTMLElement | null>;
  mode: FocusMode;
  /** Pass the ref, not `.current`: on the first open the node is not mounted yet. */
  preferredRef?: RefObject<HTMLElement | null>;
  mobile: boolean;
  alert: boolean;
  restoreFocus: boolean;
}

export function useOverlayFocus(options: OverlayFocusOptions): void {
  const { active, trap, containerRef, mode, preferredRef, mobile, alert, restoreFocus } = options;
  const previousRef = useRef<HTMLElement | null>(null);
  // Whether this opening has already taken focus. A lower layer that was
  // covered by a child must not re-run its initial focus when the child
  // closes — the child's cleanup restores focus to its own opener instead.
  const hasFocusedRef = useRef(false);

  useEffect(() => {
    if (!active) {
      hasFocusedRef.current = false;
      return;
    }
    previousRef.current = document.activeElement as HTMLElement | null;
    return () => {
      const previous = previousRef.current;
      previousRef.current = null;
      hasFocusedRef.current = false;
      if (restoreFocus && previous?.isConnected) previous.focus();
    };
    // Only the open/close edge owns focus initialisation and restoration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!active || !trap || hasFocusedRef.current || !containerRef.current) return;
    hasFocusedRef.current = true;
    const container = containerRef.current;
    const target = resolveInitialFocus(container, mode, { mobile, alert, preferred: preferredRef?.current });
    target?.focus({ preventScroll: true });
    // Deferred until this overlay is the top trap: three layers opened in one
    // commit run their effects child-first, so the parent must not steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trap]);

  useEffect(() => {
    if (!active || !trap || !containerRef.current) return;
    const container = containerRef.current;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const next = nextTabTarget(focusableElements(container), document.activeElement, event.shiftKey ? 'backward' : 'forward', container);
      if (next) {
        event.preventDefault();
        next.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, trap, containerRef]);
}
