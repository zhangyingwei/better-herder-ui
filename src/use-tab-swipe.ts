import { useEffect, useRef } from 'react';
import { resolveTabSwipe, type TabSwipeDirection } from './tab-swipe';

export interface TabSwipeOptions {
  enabled: boolean;
  onSwipe: (direction: Exclude<TabSwipeDirection, null>) => void;
  /** The system back gesture owns this left strip; never compete with it. */
  edge?: number;
}

/** Inputs, horizontal scrollers and chrome keep their own gestures. */
const IGNORE = 'textarea,input,select,[contenteditable="true"],pre,table,a,img,.topbar,.cv-composer-area,[data-edge-swipe="ignore"],[data-tab-swipe="ignore"]';
const DECIDE_AT = 12;

/**
 * A horizontal flick over the phone conversation switches to the neighbouring
 * conversation tab.
 *
 * Touch uses Touch Events: Chrome cancels the Pointer Events stream as soon as
 * it suspects a pan, which loses the flick halfway through. Mouse and pen keep
 * the Pointer Events path. Neither path claims a vertical drag, so the
 * transcript scrolls normally.
 */
export function useTabSwipe({ enabled, onSwipe, edge = 24 }: TabSwipeOptions): void {
  const latest = useRef({ enabled, onSwipe, edge });
  latest.current = { enabled, onSwipe, edge };

  useEffect(() => {
    let pointerId: number | null = null;
    let touchId: number | null = null;
    let startX = 0, startY = 0, lastX = 0, lastTime = 0;
    let decided = false, horizontal = false;

    const reset = () => {
      decided = false;
      horizontal = false;
      lastTime = 0;
    };
    const canStart = (x: number, target: EventTarget | null) => {
      const current = latest.current;
      if (!current.enabled) return false;
      if (x <= current.edge) return false;
      if (target instanceof Element && target.closest(IGNORE)) return false;
      if (window.getSelection()?.toString()) return false;
      return true;
    };
    const track = (x: number, y: number, time: number) => {
      startX = lastX = x;
      startY = y;
      lastTime = time;
      reset();
    };
    const decide = (dx: number, dy: number) => {
      if (decided) return horizontal;
      if (Math.abs(dx) < DECIDE_AT && Math.abs(dy) < DECIDE_AT) return false;
      decided = true;
      horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
      return horizontal;
    };
    const swipe = (x: number, y: number, time: number) => {
      const direction = resolveTabSwipe({ dx: x - startX, dy: y - startY, velocity: (x - lastX) / Math.max(1, time - lastTime) });
      return direction;
    };

    // --- Mouse / pen: Pointer Events -------------------------------------
    function finishPointer() {
      window.removeEventListener('pointermove', movePointer);
      window.removeEventListener('pointerup', releasePointer, true);
      window.removeEventListener('pointercancel', cancelPointer, true);
      pointerId = null;
      reset();
    }
    function movePointer(event: PointerEvent) {
      if (pointerId === null || event.pointerId !== pointerId) return;
      if (!decide(event.clientX - startX, event.clientY - startY)) return;
      if (!horizontal) { finishPointer(); return; }
      if (event.cancelable) event.preventDefault();
      lastX = event.clientX;
      lastTime = event.timeStamp;
    }
    function releasePointer(event: PointerEvent) {
      if (pointerId === null || event.pointerId !== pointerId) return;
      const direction = decide(event.clientX - startX, event.clientY - startY) ? swipe(event.clientX, event.clientY, event.timeStamp) : null;
      const active = latest.current.enabled;
      finishPointer();
      if (active && direction) latest.current.onSwipe(direction);
    }
    function cancelPointer(event: PointerEvent) {
      if (pointerId !== null && event.pointerId === pointerId) finishPointer();
    }
    function downPointer(event: PointerEvent) {
      if (pointerId !== null || touchId !== null) return;
      if (event.pointerType === 'touch') return;
      if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
      if (!canStart(event.clientX, event.target)) return;
      pointerId = event.pointerId;
      track(event.clientX, event.clientY, event.timeStamp);
      window.addEventListener('pointermove', movePointer, { passive: false });
      window.addEventListener('pointerup', releasePointer, true);
      window.addEventListener('pointercancel', cancelPointer, true);
    }

    // --- Touch: Touch Events ----------------------------------------------
    function finishTouch() {
      window.removeEventListener('touchmove', moveTouch);
      window.removeEventListener('touchend', releaseTouch, true);
      window.removeEventListener('touchcancel', cancelTouch, true);
      touchId = null;
      reset();
    }
    function moveTouch(event: TouchEvent) {
      if (touchId === null) return;
      const touch = Array.from(event.touches).find(item => item.identifier === touchId);
      if (!touch) return;
      if (!decide(touch.clientX - startX, touch.clientY - startY)) return;
      if (!horizontal) { finishTouch(); return; }
      // Claim the gesture before Chrome turns it into a scroll/back gesture.
      if (event.cancelable) event.preventDefault();
      lastX = touch.clientX;
      lastTime = event.timeStamp;
    }
    function releaseTouch(event: TouchEvent) {
      if (touchId === null) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === touchId);
      if (!touch) { finishTouch(); return; }
      const direction = decide(touch.clientX - startX, touch.clientY - startY) ? swipe(touch.clientX, touch.clientY, event.timeStamp) : null;
      const active = latest.current.enabled;
      finishTouch();
      if (active && direction) latest.current.onSwipe(direction);
    }
    function cancelTouch(event: TouchEvent) {
      if (touchId === null) return;
      if (Array.from(event.changedTouches).some(item => item.identifier === touchId)) finishTouch();
    }
    function downTouch(event: TouchEvent) {
      if (touchId !== null || pointerId !== null) return;
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!canStart(touch.clientX, event.target)) return;
      touchId = touch.identifier;
      track(touch.clientX, touch.clientY, event.timeStamp);
      window.addEventListener('touchmove', moveTouch, { passive: false });
      window.addEventListener('touchend', releaseTouch, true);
      window.addEventListener('touchcancel', cancelTouch, true);
    }

    window.addEventListener('pointerdown', downPointer, true);
    window.addEventListener('touchstart', downTouch, { capture: true, passive: true });
    return () => {
      finishPointer();
      finishTouch();
      window.removeEventListener('pointerdown', downPointer, true);
      window.removeEventListener('touchstart', downTouch, true);
    };
  }, []);
}
