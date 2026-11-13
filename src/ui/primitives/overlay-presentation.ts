/**
 * Which shape an overlay takes on this viewport.
 *
 * This module is the only place that turns the caller's `presentation` into
 * the things the engine and CSS need: the surface kind, the sizing class, the
 * modality, the scrim tone, the default navigation action, whether the sheet
 * can be dragged, and the stacking rank. Keeping it pure makes the whole
 * matrix testable without a DOM.
 */

export type OverlayPresentation = 'dialog' | 'sheet' | 'fullscreen' | 'alert' | 'popover';
export type OverlaySize = 'default' | 'wide' | 'picker' | 'settings';
export type OverlayNavAction = 'none' | 'close' | 'cancel' | 'done';
export type OverlayKind = OverlayPresentation;

/**
 * Same-depth ordering. Lower ranks sit below higher ones, so a dialog always
 * covers a sheet and an alert always wins among overlays of the same depth.
 * The resulting ladder (depth 0) is 100..104, still under --z-notice (200).
 */
export const OVERLAY_RANK: Record<OverlayKind, number> = {
  fullscreen: 0,
  sheet: 1,
  popover: 2,
  dialog: 3,
  alert: 4,
};

export interface ResolvedOverlay {
  requested: OverlayPresentation;
  kind: OverlayKind;
  size: OverlaySize;
  /** Only a modal overlay gets `aria-modal` and the strong scrim. */
  modal: boolean;
  scrim: 'dim' | 'clear';
  navAction: OverlayNavAction;
  draggable: boolean;
  className: string;
}

export interface ResolveOverlayInput {
  presentation?: OverlayPresentation;
  mobile?: boolean;
  size?: OverlaySize;
  /** Explicit prop wins over the presentation default. */
  draggable?: boolean;
}

/** A dialog on a phone is presented as a bottom sheet, exactly like the old Modal. */
export function resolveOverlay(input: ResolveOverlayInput = {}): ResolvedOverlay {
  const presentation = input.presentation ?? 'dialog';
  const mobile = input.mobile ?? false;
  // A dialog or a popover on a phone is presented as a bottom sheet, exactly
  // like the old Modal / pickers.
  const kind: OverlayKind = mobile && (presentation === 'dialog' || presentation === 'popover') ? 'sheet' : presentation;
  const size = input.size ?? (presentation === 'fullscreen' ? 'wide' : 'default');
  // A desktop popover is the only non-modal presentation: it still traps Tab,
  // but it must not claim the background is inert.
  const modal = !(presentation === 'popover' && !mobile);
  const scrim: ResolvedOverlay['scrim'] = presentation === 'popover' && !mobile ? 'clear' : 'dim';
  const navAction: OverlayNavAction = presentation === 'alert'
    ? 'none'
    : mobile
      ? (presentation === 'dialog' ? 'cancel' : 'done')
      : 'close';
  const draggableDefault = presentation === 'sheet' ? true : presentation === 'dialog' ? mobile : false;
  const className = [
    'ui-overlay',
    `ui-overlay--${kind}`,
    size === 'default' ? '' : `ui-overlay--${size}`,
  ].filter(Boolean).join(' ');
  return {
    requested: presentation,
    kind,
    size,
    modal,
    scrim,
    navAction,
    draggable: input.draggable ?? draggableDefault,
    className,
  };
}

/* ── Popover placement (pure) ──────────────────────────────────────────────── */

export interface PopoverAnchor {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  width?: number;
  height?: number;
}

export interface PopoverPosition {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  width: number;
  side: 'below' | 'above';
  /** Set when the layer is taller than the chosen side; the surface scrolls inside it. */
  maxHeight?: number;
}

export interface PlacePopoverInput {
  trigger: PopoverAnchor;
  viewport: { width: number; height: number };
  width: number;
  gap?: number;
  edge?: number;
  minSpace?: number;
  /** Measured content height. When present it decides the side more accurately than minSpace. */
  height?: number;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/**
 * Anchored layer geometry, lifted from PermissionPicker: the picker keeps a
 * 12px gutter, never grows wider than the viewport minus gutters, and flips
 * above the trigger when less than `minSpace` — or than the measured layer
 * itself — remains below. The measured height is what stops a tall menu from
 * hanging past the window edge on a short screen.
 */
export function placePopover(input: PlacePopoverInput): PopoverPosition {
  const edge = input.edge ?? 12;
  const gap = input.gap ?? 8;
  const minSpace = input.minSpace ?? 320;
  const height = Math.max(0, input.height ?? 0);
  const align = input.align ?? 'start';
  const requested = input.placement ?? 'auto';
  const width = Math.max(0, Math.min(input.width, input.viewport.width - edge * 2));
  const top = input.trigger.top ?? 0;
  const bottom = input.trigger.bottom ?? top + (input.trigger.height ?? 0);
  const left = input.trigger.left ?? 0;
  const right = input.trigger.right ?? left + (input.trigger.width ?? 0);
  const aside = align === 'end'
    ? { right: clamp(input.viewport.width - right, edge, input.viewport.width - width - edge) }
    : { left: clamp(left, edge, input.viewport.width - width - edge) };
  const belowRoom = Math.max(0, input.viewport.height - bottom - gap - edge);
  const aboveRoom = Math.max(0, top - gap - edge);
  const side = requested === 'above'
    ? 'above'
    : requested === 'below'
      ? 'below'
      : (belowRoom >= Math.max(minSpace, height) ? 'below' : 'above');
  const room = side === 'above' ? aboveRoom : belowRoom;
  // A side can still be short when the layer is taller than the whole viewport;
  // cap it so the surface scrolls instead of losing its last items off-screen.
  const maxHeight = height > room ? room : undefined;
  if (side === 'above') {
    // Anchor the layer by its bottom edge so it grows upward and stays in view.
    return { ...aside, bottom: input.viewport.height - top + gap, width, side, ...(maxHeight === undefined ? {} : { maxHeight }) };
  }
  return { ...aside, top: bottom + gap, width, side, ...(maxHeight === undefined ? {} : { maxHeight }) };
}
