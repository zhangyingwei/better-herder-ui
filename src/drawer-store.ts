import { useSyncExternalStore } from 'react';

/**
 * Drawer visibility lives outside React state on purpose. Opening the phone
 * drawer used to re-render the whole workbench (conversation, markdown, tabs)
 * and blocked the main thread long enough to stall the slide. With an external
 * store only the drawer subscribes, so a toggle costs one tiny render.
 */
let open = false;
const listeners = new Set<() => void>();

export function getDrawerOpen() {
  return open;
}

export function setDrawerOpen(next: boolean) {
  if (next === open) return;
  open = next;
  for (const listener of [...listeners]) listener();
}

export function openDrawer() {
  setDrawerOpen(true);
}

export function closeDrawer() {
  setDrawerOpen(false);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useDrawerOpen() {
  return useSyncExternalStore(subscribe, getDrawerOpen, getDrawerOpen);
}
