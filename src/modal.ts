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
 * A maximized wide dialog takes the desktop viewport; phones are already there.
 */
export function modalClassNames({ mobile, wide, alert, picker, settings, maximized = false }: { mobile: boolean; wide: boolean; alert: boolean; picker?: boolean; settings?: boolean; maximized?: boolean }): string {
  let base: string;
  if (!mobile) {
    if (settings) base = 'modal modal-settings';
    else if (picker) base = 'modal modal-picker';
    else base = wide ? 'modal modal-wide' : 'modal';
  } else if (alert) base = 'modal modal-alert';
  else if (wide) base = 'modal modal-wide';
  else base = 'modal modal-sheet';
  return maximized && !mobile && wide ? `${base} is-maximized` : base;
}
