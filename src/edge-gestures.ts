export const EDGE_GESTURE_WIDTH = 24;
const OPEN_RATIO = 0.32;
const OPEN_VELOCITY = 0.45;

export type EdgeSide = 'left' | 'right';

/** Which screen edge the touch started on, if any. */
export function edgeSideAt(x: number, viewportWidth: number, edge = EDGE_GESTURE_WIDTH): EdgeSide | null {
  if (!Number.isFinite(x) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  if (x <= edge) return 'left';
  if (x >= viewportWidth - edge) return 'right';
  return null;
}

/** A drawer opens when it is dragged far enough, or flicked in the opening direction. */
export function shouldOpenDrawer(offset: number, width: number, velocity: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(width) || width <= 0) return false;
  return offset >= width * OPEN_RATIO || velocity >= OPEN_VELOCITY;
}

/** Closing is the mirror image: leftward distance, or a leftward flick. */
export function shouldCloseDrawer(offset: number, width: number, velocity: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(width) || width <= 0) return false;
  return offset >= width * OPEN_RATIO || velocity <= -OPEN_VELOCITY;
}

/** Leave controls and horizontal tab strips alone so an edge swipe never turns a tap into a gesture. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button, a, input, textarea, select, option, [contenteditable="true"], [role="textbox"], [role="button"], [role="slider"], [role="tab"], [role="switch"], [data-edge-swipe="ignore"]'));
}
