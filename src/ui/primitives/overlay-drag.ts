import { useDragControls, type PanInfo } from 'motion/react';

/**
 * Pull-to-dismiss for sheets. The thresholds are the ones the old Modal and
 * SubagentSwitcher already used, so migrating does not change the feel:
 * 90px of travel or 600px/s of downward velocity.
 */

export const SHEET_DISMISS_DISTANCE = 90;
export const SHEET_DISMISS_VELOCITY = 600;

export function shouldDismissSheet(offsetY: number, velocityY: number): boolean {
  return offsetY > SHEET_DISMISS_DISTANCE || velocityY > SHEET_DISMISS_VELOCITY;
}

export interface SheetDragOptions {
  enabled: boolean;
  onDismiss: () => void;
}

export interface SheetDragProps {
  drag?: 'y';
  dragControls?: ReturnType<typeof useDragControls>;
  dragListener?: false;
  dragSnapToOrigin?: true;
  dragConstraints?: { top: number; bottom: number };
  dragElastic?: { top: number; bottom: number };
  onDragEnd?: (event: unknown, info: PanInfo) => void;
}

export function useSheetDrag(options: SheetDragOptions): {
  controls: ReturnType<typeof useDragControls>;
  dragProps: SheetDragProps;
} {
  const controls = useDragControls();
  // Only the grabber starts a drag (dragListener:false), so scrolling the body
  // never dismisses the sheet by accident. The sheet tracks the finger 1:1
  // (bottom elastic 1) so the 90px threshold corresponds to a 90px gesture;
  // the old 0.35 damping turned a 120px pull into ~42px and only a fast flick
  // could dismiss it.
  const dragProps: SheetDragProps = options.enabled
    ? {
        drag: 'y',
        dragControls: controls,
        dragListener: false,
        dragSnapToOrigin: true,
        dragConstraints: { top: 0, bottom: 0 },
        dragElastic: { top: 0, bottom: 1 },
        onDragEnd: (_event: unknown, info: PanInfo) => {
          if (shouldDismissSheet(info.offset.y, info.velocity.y)) options.onDismiss();
        },
      }
    : {};
  return { controls, dragProps };
}
