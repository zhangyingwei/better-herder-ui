import { useEffect, useRef, type RefObject } from 'react';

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

/** A drag only begins once the finger has clearly chosen an axis. */
const THRESHOLD = 8;

/**
 * Rightward drag from the left edge of the conversation page. On iOS home-screen
 * PWAs the system back gesture does not own that edge, so this mirrors the
 * native interactive pop without fighting Safari's back gesture.
 *
 * Pointer events are tracked on the window rather than through a gesture
 * library: a swipe must still settle when iOS hands the touch to the system or
 * React rebinds a handler mid-gesture. A release that never reaches the page
 * leaves the two screens between positions while the list stays inert, which
 * reads as a mask that swallows every tap. A new touch therefore settles the
 * abandoned swipe before it starts its own.
 */
export function usePaneBackDrag(options: PaneBackOptions) {
  const latest = useRef(options);
  latest.current = options;
  const active = useRef(false);

  useEffect(() => {
    let pointerId: number | null = null;
    let startX = 0, startY = 0, lastX = 0, lastTime = 0;
    let decided = false;

    const stopTracking = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', abort, true);
      pointerId = null;
    };
    const finish = (settle: 'end' | 'cancel', x = lastX, velocity = 0) => {
      if (pointerId === null) return;
      stopTracking();
      decided = false;
      if (!active.current) return;
      active.current = false;
      if (settle === 'cancel') latest.current.onCancel();
      else latest.current.onEnd(Math.max(0, x - startX), velocity);
    };
    const move = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!decided) {
        if (Math.abs(dx) < THRESHOLD && Math.abs(dy) < THRESHOLD) return;
        decided = true;
        // A vertical drag belongs to the page, not to the pop gesture.
        if (Math.abs(dy) > Math.abs(dx)) { finish('cancel'); return; }
        active.current = true;
        latest.current.onStart();
      }
      if (!active.current || event.pointerId !== pointerId) return;
      if (event.cancelable) event.preventDefault();
      lastX = event.clientX;
      lastTime = event.timeStamp;
      latest.current.onMove(Math.max(0, dx));
    };
    const release = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      // px/ms over the last move, matching how the pane decides a flick.
      const elapsed = Math.max(1, event.timeStamp - lastTime);
      finish('end', event.clientX, (event.clientX - lastX) / elapsed);
    };
    const abort = (event: PointerEvent) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      finish('cancel');
    };
    const down = (event: PointerEvent) => {
      const current = latest.current;
      if (!current.enabled) return;
      // A second touch means the first one ended without a deliverable release.
      if (pointerId !== null) finish('end', lastX, 0);
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const target = current.target.current;
      const rect = target?.getBoundingClientRect();
      if (!target || !rect) return;
      if (!(event.composedPath?.() ?? []).includes(target)) return;
      if (event.target instanceof Element && event.target.closest('[data-edge-swipe="ignore"]')) return;
      if (event.clientX - rect.left > current.edge) return;
      pointerId = event.pointerId;
      startX = event.clientX; startY = event.clientY;
      lastX = event.clientX; lastTime = event.timeStamp;
      decided = false;
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', abort, true);
    };
    window.addEventListener('pointerdown', down, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      const wasActive = active.current;
      active.current = false;
      stopTracking();
      if (wasActive) latest.current.onCancel();
    };
  }, []);

  useEffect(() => {
    if (latest.current.enabled || !active.current) return;
    active.current = false;
    latest.current.onCancel();
  }, [options.enabled]);
}
