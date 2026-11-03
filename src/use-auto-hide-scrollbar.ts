import { useEffect, type RefObject } from 'react';

/** The class the list carries while it is scrolling; the stylesheet reveals the thumb on it. */
export const SCROLLBAR_CLASS = 'is-scrolling';

const SCROLLBAR_IDLE_MS = 800;

/** The slice of an element the watcher needs, so tests can pass a stand-in. */
export interface ScrollbarHost {
  classList: { add(token: string): void; remove(token: string): void };
  addEventListener(type: 'scroll', listener: () => void): void;
  removeEventListener(type: 'scroll', listener: () => void): void;
}

/**
 * Reveals an element's scrollbar only while it scrolls, then hides it again.
 * The gutter stays reserved in CSS, so showing the thumb never shifts content.
 * Returns the cleanup that removes the listener and the class.
 */
export function watchScrollbarVisibility(element: ScrollbarHost, idleMs = SCROLLBAR_IDLE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = () => {
    timer = undefined;
    element.classList.remove(SCROLLBAR_CLASS);
  };
  const show = () => {
    element.classList.add(SCROLLBAR_CLASS);
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(hide, idleMs);
  };
  element.addEventListener('scroll', show);
  return () => {
    element.removeEventListener('scroll', show);
    if (timer !== undefined) clearTimeout(timer);
    element.classList.remove(SCROLLBAR_CLASS);
  };
}

/** Applies the scroll-only scrollbar behavior to a ref'd scroll container. */
export function useAutoHideScrollbar(ref: RefObject<HTMLElement | null>, idleMs = SCROLLBAR_IDLE_MS): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return watchScrollbarVisibility(element, idleMs);
  }, [ref, idleMs]);
}
