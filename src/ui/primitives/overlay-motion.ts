import type { TargetAndTransition, Transition } from 'motion/react';
import { MOTION_EASE, MOTION_DURATION } from '../motion';
import type { OverlayKind } from './overlay-presentation';

/**
 * Entry/exit presets for the five surfaces.
 *
 * The curves and all durations come from `../motion`, the phase 1 author
 * module. `--dur-base/slow/fast` mirror the same three values in tokens.css.
 */

export const IOS_EASE = MOTION_EASE.pane;
export const SCRIM: Transition = { duration: MOTION_DURATION.base };
export const SHEET_TWEEN: Transition = { duration: MOTION_DURATION.sheet, ease: MOTION_EASE.pane };
export const SHEET_SPRING: Transition = { type: 'spring', stiffness: 330, damping: 36 };
export const DIALOG_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 };
export const PAGE_PUSH: Transition = { duration: MOTION_DURATION.pane, ease: MOTION_EASE.pane };
export const POPOVER_TWEEN: Transition = { duration: MOTION_DURATION.slow, ease: MOTION_EASE.pop };
export const ALERT_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 };
export const REDUCED: Transition = { duration: MOTION_DURATION.fast };

export const ENTER: Record<OverlayKind, TargetAndTransition> = {
  sheet: { opacity: 0, y: '100%' },
  dialog: { opacity: 0, scale: 0.97, y: 10 },
  // The phone full-screen page reads as a navigation push, matching the old Modal wide.
  fullscreen: { opacity: 0, y: '100%' },
  alert: { opacity: 0, scale: 0.94 },
  popover: { opacity: 0, scale: 0.97, y: -4 },
};

export const EXIT: Record<OverlayKind, TargetAndTransition> = {
  sheet: { opacity: 0, y: '100%' },
  dialog: { opacity: 0, scale: 0.98, y: 6 },
  fullscreen: { opacity: 0, y: '100%' },
  alert: { opacity: 0, scale: 0.98 },
  popover: { opacity: 0, scale: 0.98, y: -4 },
};

const TRANSITION: Record<OverlayKind, Transition> = {
  sheet: SHEET_TWEEN,
  dialog: DIALOG_SPRING,
  fullscreen: PAGE_PUSH,
  alert: ALERT_SPRING,
  popover: POPOVER_TWEEN,
};

export interface OverlayMotionPreset {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
  transition: Transition;
  /** Whether the motion preset itself allows dragging. Reduced motion never does. */
  drag: boolean;
}

/**
 * Reduced motion keeps the fade only. Motion's `reducedMotion="user"` rewrites
 * transforms but cannot switch off drag, so the primitive asks explicitly and
 * also disables the drag handle.
 */
export function motionFor(kind: OverlayKind, reduced: boolean): OverlayMotionPreset {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: REDUCED,
      drag: false,
    };
  }
  return {
    initial: ENTER[kind],
    animate: { opacity: 1, x: 0, y: 0, scale: 1 },
    exit: EXIT[kind],
    transition: TRANSITION[kind],
    drag: kind === 'sheet',
  };
}

export function scrimFor(reduced: boolean): Pick<OverlayMotionPreset, 'initial' | 'animate' | 'exit' | 'transition'> {
  if (reduced) return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: REDUCED };
  return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: SCRIM };
}
