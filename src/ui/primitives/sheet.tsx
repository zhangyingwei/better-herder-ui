import { Overlay, type OverlayProps } from './overlay';

/** A thin facade: the sheet presentation of the one overlay engine. */
export type SheetProps = Omit<OverlayProps, 'presentation'> & {
  /** Defaults to true; the drag handle is the only drag origin. */
  draggable?: boolean;
};

export function Sheet(props: SheetProps) {
  return <Overlay {...props} presentation="sheet" />;
}
