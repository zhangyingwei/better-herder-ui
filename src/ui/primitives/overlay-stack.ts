import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

/**
 * The single overlay stack.
 *
 * Every open primitive registers here, so the stack knows stacking depth and,
 * more importantly, owns the one Escape listener for the whole app. The old
 * code had Esc listeners on the same `document` node in Modal, PermissionPicker
 * and ConfigPicker; `stopPropagation` cannot stop a sibling listener on the
 * same node, so one Esc could close two layers. A window-level capture
 * listener that only ever talks to the top entry fixes that.
 */

export interface OverlayEntry {
  id: string;
  close: () => void;
  dismissible: boolean;
  /** Whether this entry takes over Tab. Modal overlays and popovers both do. */
  trap: boolean;
  /** Whether this layer wants a system-back entry (dismissible && closeOnBack). */
  history?: boolean;
  /**
   * React-tree parent, when the overlay is rendered inside another overlay.
   * Layout effects run child-first, so a same-commit open would otherwise
   * register the child below the parent.
   */
  parentId?: string;
}

/**
 * Whether this layer may own a history entry.
 *
 * The top always may (its own `closeOnBack`/`dismissible` decide whether it
 * asks for one). A covered layer keeps its entry only if it has already been
 * top at some point AND every layer above it also owns history. Releasing the
 * entry is safe then (the browser state is still ours); keeping it under a
 * layer that refuses Back would make the same Back close the background layer.
 */
export function entryHoldsHistory(stack: OverlayEntry[], id: string, heldTop: boolean): boolean {
  const index = stack.findIndex(item => item.id === id);
  if (index < 0) return false;
  if (index === stack.length - 1) return true;
  if (!heldTop) return false;
  for (let above = index + 1; above < stack.length; above += 1) {
    if (stack[above].history === false) return false;
  }
  return true;
}

/**
 * Parents must sit below their children. Sibling order is otherwise kept, so
 * overlays opened in separate commits keep the order they were opened in.
 */
export function orderOverlayEntries(entries: OverlayEntry[]): OverlayEntry[] {
  const known = new Set(entries.map(entry => entry.id));
  const emitted = new Set<string>();
  const ordered: OverlayEntry[] = [];
  let pending = entries;
  while (pending.length) {
    const next: OverlayEntry[] = [];
    for (const entry of pending) {
      const parent = entry.parentId && known.has(entry.parentId) ? entry.parentId : undefined;
      if (!parent || emitted.has(parent)) {
        ordered.push(entry);
        emitted.add(entry.id);
      } else {
        next.push(entry);
      }
    }
    // A cyclic parent link cannot be satisfied; keep the remaining order.
    if (next.length === pending.length) {
      ordered.push(...next);
      break;
    }
    pending = next;
  }
  return ordered;
}

/**
 * Registering an existing id updates it in place: re-registering must not
 * move a formerly-open layer above its children (the old code appended).
 */
export function pushOverlayEntry(stack: OverlayEntry[], entry: OverlayEntry): OverlayEntry[] {
  const index = stack.findIndex(item => item.id === entry.id);
  if (index < 0) return orderOverlayEntries([...stack, entry]);
  const next = stack.slice();
  next[index] = entry;
  return orderOverlayEntries(next);
}

export function popOverlayEntry(stack: OverlayEntry[], id: string): OverlayEntry[] {
  return stack.filter(item => item.id !== id);
}

/**
 * Remove only this exact registration. An id may have been re-registered (a
 * props change, or StrictMode's setup/cleanup/setup); the old cleanup must
 * not delete the newer instance that replaced it.
 */
export function removeOverlayEntry(stack: OverlayEntry[], entry: OverlayEntry): OverlayEntry[] {
  return stack.filter(item => item.id !== entry.id || item !== entry);
}

/** The entry's own index. An unregistered entry reports the length, i.e. "on top". */
export function overlayIndex(stack: OverlayEntry[], id: string): number {
  const index = stack.findIndex(item => item.id === id);
  return index < 0 ? stack.length : index;
}

export function topOverlayEntry(stack: OverlayEntry[]): OverlayEntry | undefined {
  return stack[stack.length - 1];
}

/** The top-most entry that wants the keyboard, skipping non-trapping layers above it. */
export function topTrapEntry(stack: OverlayEntry[]): OverlayEntry | undefined {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index].trap) return stack[index];
  }
  return undefined;
}

export function escapeTarget(stack: OverlayEntry[]): OverlayEntry | undefined {
  return topOverlayEntry(stack);
}

let stack: OverlayEntry[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface OverlayRegistration {
  /** Remove exactly this registration (identity, not id). */
  off: () => void;
  /** Patch live fields in place; the stack position never changes. */
  update: (patch: { trap?: boolean; dismissible?: boolean; history?: boolean }) => void;
}

/**
 * Register an entry and keep a handle for in-place updates. A prop change must
 * not clean up and re-append: that would move a formerly-open layer above its
 * siblings and make Esc/topTrap target the wrong layer.
 */
export function createOverlayRegistration(entry: OverlayEntry): OverlayRegistration {
  stack = pushOverlayEntry(stack, entry);
  emit();
  return {
    off: () => {
      stack = removeOverlayEntry(stack, entry);
      emit();
    },
    update: patch => {
      let changed = false;
      if (patch.trap !== undefined && entry.trap !== patch.trap) {
        entry.trap = patch.trap;
        changed = true;
      }
      if (patch.dismissible !== undefined && entry.dismissible !== patch.dismissible) {
        entry.dismissible = patch.dismissible;
        changed = true;
      }
      if (patch.history !== undefined && entry.history !== patch.history) {
        entry.history = patch.history;
        changed = true;
      }
      // dismissible only matters to the Esc listener (which reads the entry),
      // but trap changes what owns Tab, so subscribers must hear about both.
      if (changed) emit();
    },
  };
}

export function registerOverlay(entry: OverlayEntry): () => void {
  return createOverlayRegistration(entry).off;
}

/** Read-only view for tests and debugging; the engine never mutates through it. */
export function currentOverlayStack(): readonly OverlayEntry[] {
  return stack;
}

const ESCAPE_KEY = Symbol.for('better-herdr.overlay-escape');

type HotContext = { dispose(callback: () => void): void };
const hot = (import.meta as ImportMeta & { hot?: HotContext }).hot;

function onEscapeKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
  const top = escapeTarget(stack);
  // No overlay: leave Esc to the page's older handlers (project menu, rows).
  if (!top) return;
  event.preventDefault();
  event.stopPropagation();
  // A non-dismissible top layer still swallows Esc so it cannot close the layer below.
  if (top.dismissible) top.close();
}

if (typeof window !== 'undefined' && !(window as unknown as Record<symbol, unknown>)[ESCAPE_KEY]) {
  (window as unknown as Record<symbol, unknown>)[ESCAPE_KEY] = true;
  window.addEventListener('keydown', onEscapeKey, true);
}

// Vite HMR swaps the module while the DOM keeps the old window listener. Drop
// it (and the guard flag) so the replacement module installs its own listener
// instead of Esc quietly reading a dead stack.
hot?.dispose(() => {
  if (typeof window === 'undefined') return;
  window.removeEventListener('keydown', onEscapeKey, true);
  delete (window as unknown as Record<symbol, unknown>)[ESCAPE_KEY];
});

export interface OverlayStateInput {
  id: string;
  active: boolean;
  trap: boolean;
  dismissible: boolean;
  close: () => void;
  /** Whether this layer wants a system-back entry. */
  history: boolean;
  /** Set when this overlay is rendered inside another overlay's React tree. */
  parentId?: string;
}

export function useOverlayState(input: OverlayStateInput): { depth: number; isTop: boolean; isTopTrap: boolean; holdsHistory: boolean } {
  const { id, active, trap, dismissible, close, history, parentId } = input;
  const closeRef = useRef(close);
  closeRef.current = close;
  const registrationRef = useRef<OverlayRegistration | null>(null);
  // True once this layer has been visually top during the current opening.
  // A layer that was top keeps its history entry while covered: releasing it
  // would remove the token from use-history-dismiss's stack while the browser
  // entry remains, and the module would then treat that entry as stale and
  // pop it — closing the lower layer on the same Back that closed the top.
  const heldTopRef = useRef(false);

  useLayoutEffect(() => {
    if (!active) return;
    const registration = createOverlayRegistration({ id, trap, dismissible, history, parentId, close: () => closeRef.current() });
    registrationRef.current = registration;
    return () => {
      registration.off();
      if (registrationRef.current === registration) registrationRef.current = null;
    };
    // Only identity/parent changes may re-register. trap/dismissible/history
    // are patched in place below; depending on them here would tear the entry
    // down and re-append it, reordering the stack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id, parentId]);

  useLayoutEffect(() => {
    registrationRef.current?.update({ trap, dismissible, history });
  }, [active, trap, dismissible, history]);

  // Depth is this entry's index, not the stack length: registering must not
  // push the entry one step above itself.
  const depth = useSyncExternalStore(subscribe, () => overlayIndex(stack, id), () => 0);
  const isTop = useSyncExternalStore(subscribe, () => topOverlayEntry(stack)?.id === id, () => false);
  const isTopTrap = useSyncExternalStore(subscribe, () => topTrapEntry(stack)?.id === id, () => false);

  useLayoutEffect(() => {
    if (!active) {
      heldTopRef.current = false;
      return;
    }
    if (isTop) heldTopRef.current = true;
  }, [active, isTop]);

  const holdsHistory = useSyncExternalStore(
    subscribe,
    () => entryHoldsHistory(stack, id, heldTopRef.current),
    () => false,
  );

  return { depth, isTop, isTopTrap, holdsHistory };
}

/** Phase 3 replaces App.tsx's hand-written `overlayOpen` boolean with this. */
export function useOverlayOpen(): boolean {
  return useSyncExternalStore(subscribe, () => stack.length > 0, () => false);
}
