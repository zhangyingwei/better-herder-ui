/**
 * The phone conversation page can be flipped like a tab pager: a horizontal
 * flick over the transcript moves to the previous or next conversation. The
 * gesture must not steal the system edge-back, text fields, horizontally
 * scrolling content (code blocks, tables) or the tab strip itself.
 */
export type TabSwipeDirection = 'next' | 'prev' | null;

export interface TabSwipeInput {
  dx: number;
  dy: number;
  /** px/ms over the last move; signed like dx. */
  velocity: number;
}

const DISTANCE = 56;
const FLICK = 0.35;
const MIN_FLICK_DISTANCE = 12;
/** A horizontal gesture must beat the vertical one by this factor. */
const HORIZONTAL_RATIO = 1.2;

export function resolveTabSwipe({ dx, dy, velocity }: TabSwipeInput): TabSwipeDirection {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const horizontal = Math.abs(dx) > Math.abs(dy) * HORIZONTAL_RATIO;
  if (!horizontal) return null;
  const far = Math.abs(dx) >= DISTANCE;
  const flick = Math.abs(dx) > MIN_FLICK_DISTANCE && Number.isFinite(velocity) && Math.abs(velocity) >= FLICK;
  if (!far && !flick) return null;
  return dx < 0 ? 'next' : 'prev';
}
