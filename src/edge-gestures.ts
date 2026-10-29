const CLOSE_RATIO = 0.32;
const CLOSE_VELOCITY = 0.45;

/**
 * Closing is the mirror image of opening: leftward distance, or a leftward
 * flick. Phone edges are reserved for the system back gesture, so the app only
 * uses this for an explicit drag on the drawer's own header.
 */
export function shouldCloseDrawer(offset: number, width: number, velocity: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(width) || width <= 0) return false;
  return offset >= width * CLOSE_RATIO || velocity <= -CLOSE_VELOCITY;
}
