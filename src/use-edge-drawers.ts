import { useEffect, useRef, type RefObject } from 'react';
import { useGesture } from '@use-gesture/react';
import { EDGE_GESTURE_WIDTH, edgeSideAt, isInteractiveTarget, type EdgeSide } from './edge-gestures';

type EdgeDrawerOptions = {
  enabled: boolean;
  canOpenSidebar: boolean;
  canOpenTools: boolean;
  onSidebarStart: () => void;
  onSidebarMove: (offset: number) => void;
  onSidebarEnd: (offset: number, velocity: number) => void;
  onSidebarCancel: () => void;
  onToolsStart: () => void;
  onToolsMove: (offset: number) => void;
  onToolsEnd: (offset: number, velocity: number) => void;
  onToolsCancel: () => void;
};

/**
 * Mobile-only edge swipes. The gesture is bound to the window so it can start
 * on the screen edge without covering the UI with a hit-test layer, but only
 * touches that begin inside the edge strips are claimed.
 */
export function useEdgeDrawers(options: EdgeDrawerOptions) {
  const active = useRef<EdgeSide | null>(null);
  const blockingScroll = useRef(false);

  useGesture({ onDrag: state => {
    if (state.first) {
      const side = edgeSideAt(state.initial[0], window.innerWidth, EDGE_GESTURE_WIDTH);
      const allowed = side === 'left' ? options.canOpenSidebar : side === 'right' ? options.canOpenTools : false;
      if (!side || !allowed || isInteractiveTarget(state.target)) {
        state.cancel();
        return;
      }
      active.current = side;
      if (side === 'left') options.onSidebarStart(); else options.onToolsStart();
    }

    const side = active.current;
    if (!side) return;

    if (state.last || state.canceled) {
      active.current = null;
      blockingScroll.current = false;
      if (state.canceled) {
        if (side === 'left') options.onSidebarCancel(); else options.onToolsCancel();
        return;
      }
      const offset = side === 'left' ? state.movement[0] : -state.movement[0];
      const velocity = side === 'left' ? state.velocity[0] : -state.velocity[0];
      if (side === 'left') options.onSidebarEnd(offset, velocity); else options.onToolsEnd(offset, velocity);
      return;
    }

    if (state.event.cancelable) state.event.preventDefault();
    const offset = side === 'left' ? Math.max(0, state.movement[0]) : Math.max(0, -state.movement[0]);
    if (side === 'left') options.onSidebarMove(offset); else options.onToolsMove(offset);
  } }, {
    target: window,
    enabled: options.enabled,
    eventOptions: { passive: false },
    drag: { axis: 'x', threshold: 8, filterTaps: true, preventScroll: false },
  });

  // Block native scrolling only for an accepted edge touch. This keeps
  // horizontal scrollers in the middle of the app working normally.
  useEffect(() => {
    if (!options.enabled) return;
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const side = edgeSideAt(event.touches[0].clientX, window.innerWidth, EDGE_GESTURE_WIDTH);
      const allowed = side === 'left' ? options.canOpenSidebar : side === 'right' ? options.canOpenTools : false;
      if (!side || !allowed || isInteractiveTarget(event.target)) return;
      blockingScroll.current = true;
      if (event.cancelable) event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (blockingScroll.current && event.cancelable) event.preventDefault();
    };
    const end = () => { blockingScroll.current = false; };
    window.addEventListener('touchstart', start, { passive: false });
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);
    return () => {
      blockingScroll.current = false;
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
    };
  }, [options.enabled, options.canOpenSidebar, options.canOpenTools]);

  // If an overlay opens while a finger is down, settle the drawer instead of
  // leaving it half-open.
  useEffect(() => {
    if (options.enabled) return;
    const side = active.current;
    if (!side) return;
    active.current = null;
    blockingScroll.current = false;
    if (side === 'left') options.onSidebarCancel(); else options.onToolsCancel();
  }, [options.enabled, options.onSidebarCancel, options.onToolsCancel]);
}

type SidebarCloseOptions = {
  target: RefObject<HTMLElement | null>;
  enabled: boolean;
  onStart: () => void;
  onMove: (offset: number) => void;
  onEnd: (offset: number, velocity: number) => void;
  onCancel: () => void;
};

/** Leftward drag on the drawer's header. The list and its row swipes stay untouched. */
export function useSidebarCloseDrag(options: SidebarCloseOptions) {
  const active = useRef(false);

  useGesture({ onDrag: state => {
    if (state.first) {
      active.current = true;
      options.onStart();
    }
    if (!active.current) return;
    if (state.last || state.canceled) {
      active.current = false;
      if (state.canceled) {
        options.onCancel();
        return;
      }
      options.onEnd(Math.max(0, -state.movement[0]), state.velocity[0]);
      return;
    }
    if (state.event.cancelable) state.event.preventDefault();
    options.onMove(Math.max(0, -state.movement[0]));
  } }, {
    target: options.target,
    enabled: options.enabled,
    eventOptions: { passive: false },
    drag: { axis: 'x', threshold: 8, filterTaps: true, preventScroll: false },
  });

  useEffect(() => {
    if (options.enabled || !active.current) return;
    active.current = false;
    options.onCancel();
  }, [options.enabled, options.onCancel]);
}
