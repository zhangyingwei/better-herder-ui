/**
 * A phone conversation row swipes left to reveal "关闭", and that same finger
 * almost always drifts a few pixels up or down. The project list underneath is
 * a native scroller, so without arbitration the list scrolls while the row is
 * being dragged.
 *
 * Browsers have no "horizontal first" touch-action, so the row decides the
 * axis itself from the first few pixels: only an unmistakably horizontal
 * gesture is claimed, everything else is left to the list.
 */
export type RowSwipeAxis = 'x' | 'y' | null;

/** Travel needed before committing to an axis; below this the browser is still deciding. */
const DECIDE_AT = 6;
/** A horizontal gesture must beat the vertical one by this factor. */
const HORIZONTAL_RATIO = 1.2;

export function resolveRowSwipeAxis(dx: number, dy: number): RowSwipeAxis {
  // A broken measurement must never trap the list: let it scroll.
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 'y';
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < DECIDE_AT && ay < DECIDE_AT) return null;
  return ax > ay * HORIZONTAL_RATIO ? 'x' : 'y';
}
