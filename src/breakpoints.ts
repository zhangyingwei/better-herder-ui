/**
 * The single source of truth for the phone/desktop breakpoint and the
 * standalone display mode. CSS media queries mirror these numbers; every
 * runtime check imports from here instead of spelling the query again.
 */

export const MOBILE_MAX_WIDTH = 959;
export const DESKTOP_MIN_WIDTH = 960;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;
export const DESKTOP_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
export const DISPLAY_MODE_QUERY = '(display-mode: standalone)';

/** One-shot read of the phone layout; components that need to react use `useIsMobile`. */
export function isMobileNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches;
}
