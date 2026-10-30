import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { closeDrawer, setDrawerOpen, useDrawerOpen } from '../drawer-store';
import { shouldCloseDrawer } from '../edge-gestures';
import { useSidebarCloseDrag } from '../use-sidebar-close-drag';
import { useHistoryDismiss } from '../use-history-dismiss';

/** Keep in sync with the CSS fallback in styles.css. */
const DRAWER_DURATION = .42;

type MobileDrawerProps = {
  mobile: boolean;
  /** The tools rail owns the screen while it is open; the drawer yields to it. */
  toolOpen: boolean;
  /** Sheets, menus and previews take precedence over the drawer's drag. */
  overlayOpen: boolean;
  /** Dialogs that already own focus and the tab loop. */
  modalOpen: boolean;
  headerRef: RefObject<HTMLDivElement | null>;
  onClosed?: () => void;
  children: ReactNode;
};

/**
 * The phone drawer slides on the compositor. A CSS transform transition runs on
 * the render thread, so Agent streaming or a conversation re-render can never
 * stall it — unlike a Motion spring, which ticks from the main thread.
 *
 * Dragging is the one moment the main thread owns the value: the finger is the
 * clock, so tracking is 1:1. On release the element falls back to the CSS
 * transition from wherever the finger left it, with the duration picked from
 * the remaining distance and the release velocity so a flick still carries.
 */
export function MobileDrawer({ mobile, toolOpen, overlayOpen, modalOpen, headerRef, onClosed, children }: MobileDrawerProps) {
  const open = useDrawerOpen();
  const ref = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  const durationTimer = useRef<number | undefined>(undefined);

  // System back closes the drawer before it can leave the app.
  useHistoryDismiss(mobile && open, closeDrawer);

  // The workbench behind an open drawer must be unreachable by Tab and for screen
  // readers. The drawer's own inert/aria are rendered below; these two siblings
  // belong to App, so they are marked here instead of lifting drawer state back
  // into App and re-rendering the conversation on every toggle.
  useEffect(() => {
    const blocked = mobile && (open || toolOpen);
    for (const selector of ['.topbar', '.conversation-column']) {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) continue;
      element.inert = blocked;
      if (blocked) element.setAttribute('aria-hidden', 'true');
      else element.removeAttribute('aria-hidden');
    }
  }, [mobile, open, toolOpen]);

  useEffect(() => {
    if (!mobile || !open || toolOpen || modalOpen) return;
    const sidebar = ref.current;
    if (!sidebar) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => sidebar.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
    return () => { cancelAnimationFrame(frame); if (previous?.isConnected) previous.focus(); };
  }, [mobile, open, toolOpen, modalOpen]);

  useEffect(() => {
    if (!mobile || !open || toolOpen || modalOpen) return;
    const trap = (event: KeyboardEvent) => {
      const sidebar = ref.current;
      if (!sidebar || event.key !== 'Tab') return;
      const items = [...sidebar.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]')];
      const first = items[0], last = items.at(-1);
      if (!first || !last) return;
      if (!sidebar.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [mobile, open, toolOpen, modalOpen]);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (!open) onClosed?.();
  }, [open, onClosed]);

  // Hand the transform back to CSS from the finger's current position. Everything
  // happens in one task so the browser only sees the final state and starts the
  // transition from the dragged value (no jump, no flash).
  function settle(nextOpen: boolean, remaining: number, speed: number) {
    const sidebar = ref.current;
    if (!sidebar) return;
    // The scrim shares the timing, so the variable lives on the common parent.
    const timing = sidebar.parentElement ?? sidebar;
    const duration = Math.min(DRAWER_DURATION, Math.max(.18, remaining / Math.max(speed, 240)));
    timing.style.setProperty('--drawer-duration', `${Math.round(duration * 1000) / 1000}s`);
    sidebar.style.transition = '';
    sidebar.classList.toggle('is-open', nextOpen);
    sidebar.style.transform = '';
    setDrawerOpen(nextOpen);
    // A timer rather than transitionend: an interrupted transition never fires one,
    // and a stale short duration must not leak into the next open.
    window.clearTimeout(durationTimer.current);
    durationTimer.current = window.setTimeout(() => timing.style.removeProperty('--drawer-duration'), duration * 1000 + 80);
  }

  useSidebarCloseDrag({
    target: headerRef,
    enabled: mobile && open && !toolOpen && !overlayOpen,
    onStart: () => {
      const sidebar = ref.current;
      if (!sidebar) return;
      window.clearTimeout(durationTimer.current);
      (sidebar.parentElement ?? sidebar).style.removeProperty('--drawer-duration');
      sidebar.style.transition = 'none';
    },
    onMove: offset => {
      const sidebar = ref.current;
      if (!sidebar) return;
      const percent = Math.min(100, Math.max(0, (offset / (sidebar.offsetWidth || 1)) * 100));
      sidebar.style.transform = `translate3d(${-percent}%, 0, 0)`;
    },
    onEnd: (offset, velocity) => {
      const sidebar = ref.current;
      if (!sidebar) return;
      const width = sidebar.offsetWidth || 1;
      const closes = shouldCloseDrawer(offset, width, velocity);
      settle(!closes, closes ? width - offset : offset, Math.abs(velocity) * 1000);
    },
    onCancel: () => settle(true, 0, 0),
  });

  return <>
    {mobile && !toolOpen && <button type="button" className={`drawer-scrim ${open ? 'is-open' : ''}`} aria-label="关闭项目导航" aria-hidden={open ? undefined : true} tabIndex={open ? 0 : -1} onClick={closeDrawer} />}
    <aside ref={ref} className={`sidebar ${open ? 'is-open' : ''}`} aria-label="项目与会话" inert={mobile && (!open || toolOpen)} aria-hidden={mobile && (!open || toolOpen) || undefined} role={mobile && open ? 'dialog' : undefined} aria-modal={mobile && open || undefined}>
      {children}
    </aside>
  </>;
}
