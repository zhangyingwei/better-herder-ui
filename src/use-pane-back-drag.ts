import { useEffect, useRef, type RefObject } from 'react';
import { useGesture } from '@use-gesture/react';

type PaneBackOptions = {
  target: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** Start only this many pixels from the target's left edge. */
  edge: number;
  onStart: () => void;
  onMove: (offset: number) => void;
  onEnd: (offset: number, velocity: number) => void;
  onCancel: () => void;
};

/**
 * Rightward drag from the left edge of the conversation page. On iOS home-screen
 * PWAs the system back gesture does not own that edge, so this can mirror the
 * native interactive pop without fighting Safari's back gesture.
 */
export function usePaneBackDrag(options: PaneBackOptions) {
  const active = useRef(false);

  useGesture({ onDrag: state => {
    if (state.first) {
      const rect = options.target.current?.getBoundingClientRect();
      const origin = state.initial[0];
      const eventTarget = state.event.target as HTMLElement | null;
      if (!rect || origin - rect.left > options.edge || eventTarget?.closest('[data-edge-swipe="ignore"]')) return;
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
      options.onEnd(Math.max(0, state.movement[0]), state.velocity[0]);
      return;
    }
    if (state.event.cancelable) state.event.preventDefault();
    options.onMove(Math.max(0, state.movement[0]));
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
