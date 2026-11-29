import { useEffect, type RefObject } from 'react';
import { resolveRowSwipeAxis, type RowSwipeAxis } from './row-swipe';

/**
 * Keep a phone row's left swipe from dragging the project list along with it.
 *
 * The row already says `touch-action: pan-y`, which hands vertical panning to
 * the browser, and the drag gesture only listens to passive pointer moves, so
 * neither stops a scroll. This guard arbitrates the first few pixels itself:
 * a horizontal gesture has every touchmove prevented (the list stays still and
 * the pointer stream the drag reads stays alive), while a vertical gesture is
 * never touched and scrolls exactly as before.
 */
export function useRowSwipeGuard(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const surface = ref.current;
    if (!surface || !enabled) return;
    let startX = 0;
    let startY = 0;
    let axis: RowSwipeAxis = null;
    let tracking = false;

    function start(event: TouchEvent) {
      // A second finger is not a row swipe; stay out of the browser's way.
      if (event.touches.length !== 1) {
        tracking = false;
        axis = 'y';
        return;
      }
      tracking = true;
      axis = null;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
    }
    function move(event: TouchEvent) {
      if (!tracking) return;
      if (event.touches.length !== 1) {
        axis = 'y';
        return;
      }
      if (axis === null) {
        axis = resolveRowSwipeAxis(event.touches[0].clientX - startX, event.touches[0].clientY - startY);
        if (axis === null) return;
      }
      // Claim the gesture before the browser turns it into a list scroll.
      if (axis === 'x' && event.cancelable) event.preventDefault();
    }
    function end() {
      tracking = false;
      axis = null;
    }

    surface.addEventListener('touchstart', start, { passive: true });
    surface.addEventListener('touchmove', move, { passive: false });
    surface.addEventListener('touchend', end, { passive: true });
    surface.addEventListener('touchcancel', end, { passive: true });
    return () => {
      surface.removeEventListener('touchstart', start);
      surface.removeEventListener('touchmove', move);
      surface.removeEventListener('touchend', end);
      surface.removeEventListener('touchcancel', end);
    };
  }, [ref, enabled]);
}
