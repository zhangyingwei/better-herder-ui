import { useEffect, useState } from 'react';

export const MOBILE_QUERY = '(max-width: 959px)';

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
 */
export function modalClassNames({ mobile, wide, alert, picker }: { mobile: boolean; wide: boolean; alert: boolean; picker?: boolean }): string {
  if (!mobile) {
    if (picker) return 'modal modal-picker';
    return wide ? 'modal modal-wide' : 'modal';
  }
  if (alert) return 'modal modal-alert';
  if (wide) return 'modal modal-wide';
  return 'modal modal-sheet';
}
