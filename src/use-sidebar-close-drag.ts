import { useEffect, useRef, type RefObject } from 'react';
import { useGesture } from '@use-gesture/react';

type SidebarCloseOptions = {
  target: RefObject<HTMLElement | null>;
  enabled: boolean;
  onStart: () => void;
  onMove: (offset: number) => void;
  onEnd: (offset: number, velocity: number) => void;
  onCancel: () => void;
};

/**
 * Leftward drag on the drawer's header. Edge swipes are deliberately not used
 * on phones: iOS and Android own the screen edges for the system back gesture,
 * so an app-level edge drawer would fight the OS. Opening stays on the buttons.
 */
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
