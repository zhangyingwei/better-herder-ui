import { Overlay, type OverlayProps } from './overlay';
import type { PopoverAnchor, PopoverPosition } from './overlay-presentation';

/**
 * Anchored layer. Desktop: a floating panel positioned by `placePopover`.
 * Phone: the same component resolves to a bottom sheet, so there is no
 * floating layer to get clipped by a composer's overflow.
 */
export type PopoverProps = Omit<OverlayProps, 'presentation' | 'anchor' | 'align' | 'placement' | 'width' | 'gap' | 'minSpace'> & {
  anchor: HTMLElement | DOMRect | PopoverAnchor | null;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
  /** Default 280, matching PermissionPicker. */
  width?: number;
  /** Default 8. */
  gap?: number;
  /** Default 320: flip above when less room than this remains below. */
  minSpace?: number;
};

export function Popover({ anchor, align, placement, width, gap, minSpace, initialFocus = 'self', ...props }: PopoverProps) {
  return (
    <Overlay
      {...props}
      presentation="popover"
      anchor={anchor}
      align={align}
      placement={placement}
      width={width}
      gap={gap}
      minSpace={minSpace}
      // PermissionPicker-style: opening the list keeps focus on the layer
      // itself instead of sending it into the first row.
      initialFocus={initialFocus}
    />
  );
}

export { placePopover } from './overlay-presentation';
export type { PopoverAnchor, PopoverPosition } from './overlay-presentation';
