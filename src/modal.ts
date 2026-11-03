import { useEffect, useState } from 'react';
import { MOBILE_QUERY } from './breakpoints';

export { MOBILE_QUERY } from './breakpoints';

/** Subscribe to a media query; dialogs switch presentation on rotation and resize. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}

/**
 * Phones get one of two native-feeling presentations instead of the desktop card:
 * a bottom sheet for forms and pickers, a centered alert for destructive choices.
 * Wide dialogs already have their own full-screen phone layout. The project
 * picker gets a Finder-sized desktop card but stays a bottom sheet on phones.
 * Settings keeps the desktop card, just wider than a one-field form.
 */
export function modalClassNames({ mobile, wide, alert, picker, settings }: { mobile: boolean; wide: boolean; alert: boolean; picker?: boolean; settings?: boolean }): string {
  if (!mobile) {
    if (settings) return 'modal modal-settings';
    if (picker) return 'modal modal-picker';
    return wide ? 'modal modal-wide' : 'modal';
  }
  if (alert) return 'modal modal-alert';
  if (wide) return 'modal modal-wide';
  return 'modal modal-sheet';
}
