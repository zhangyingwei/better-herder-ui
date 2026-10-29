import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

/** A scrim only dismisses when the whole tap belongs to it, not to the layer it wraps. */
export function isScrimDismiss(pressedOnScrim: boolean, target: EventTarget | null, scrim: EventTarget | null): boolean {
  return pressedOnScrim && target === scrim;
}

/**
 * Phones deliver a tap as pointerdown, pointerup, then click. Closing on the
 * press removes the scrim before the click is dispatched, so the click lands on
 * the content the scrim was covering — a misclick on whatever sits underneath.
 * Dismissing on the completed click keeps the scrim under the finger for the
 * whole gesture; the press check stops a drag that began inside the layer from
 * closing it when the release happens over the scrim.
 */
export function useScrimDismiss(onClose: () => void) {
  const pressedOnScrim = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      pressedOnScrim.current = event.target === event.currentTarget;
    },
    onClick(event: MouseEvent<HTMLElement>) {
      const dismiss = isScrimDismiss(pressedOnScrim.current, event.target, event.currentTarget);
      pressedOnScrim.current = false;
      if (dismiss) onClose();
    },
  };
}
