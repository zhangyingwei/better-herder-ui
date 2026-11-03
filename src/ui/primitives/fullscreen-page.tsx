import { Overlay, type OverlayProps } from './overlay';

/**
 * Desktop: the wide (1080×820) or settings (880×660) card.
 * Phone: a full-screen page with safe-area padding and a trailing Done.
 */
export type FullscreenPageProps = Omit<OverlayProps, 'presentation'> & {
  size?: 'wide' | 'settings';
};

export function FullscreenPage({ size = 'wide', ...props }: FullscreenPageProps) {
  return <Overlay {...props} presentation="fullscreen" size={size} />;
}
