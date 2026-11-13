import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, HTMLAttributes, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type MotionProps, useReducedMotion } from 'motion/react';
import { useIsMobile } from '../../modal';
import { useScrimDismiss } from '../../scrim';
import { useHistoryDismiss } from '../../use-history-dismiss';
import { cx } from '../internal/cx';
import {
  OVERLAY_RANK,
  placePopover,
  resolveOverlay,
  type OverlayNavAction,
  type OverlayPresentation,
  type OverlaySize,
  type PopoverAnchor,
} from './overlay-presentation';
import { useOverlayState } from './overlay-stack';
import { useOverlayFocus, type FocusMode } from './overlay-focus';
import { useSheetDrag } from './overlay-drag';
import { motionFor, scrimFor } from './overlay-motion';
import { OverlaySurface } from './overlay-surface';
import './overlay.css';

export type { OverlayPresentation, OverlaySize } from './overlay-presentation';

/**
 * A nested overlay (rendered inside another overlay's children) learns its
 * React-tree parent here. Layout effects run child-first, so without this the
 * stack would put a same-commit child below its parent.
 */
const OverlayParentContext = createContext<string | undefined>(undefined);

export interface OverlayProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children' | 'className' | 'style' | 'aria-modal' | 'aria-labelledby' | 'aria-label'> {
  open: boolean;
  /** Default dialog: a centred card on desktop, a bottom sheet on phones. */
  presentation?: OverlayPresentation;
  /** Dialog size slot; fullscreen defaults to wide. */
  size?: OverlaySize;
  title: string;
  /** Alert body. Other presentations pass content through `children`. */
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;

  onClose: () => void;
  /** false disables scrim/Esc/back/drag; the explicit navigation button still closes. */
  dismissible?: boolean;
  closeOnScrim?: boolean;
  closeOnEscape?: boolean;
  closeOnBack?: boolean;
  /** Sheets default true; everything else defaults false. Reduced motion forces false. */
  draggable?: boolean;
  header?: boolean;
  navAction?: 'auto' | OverlayNavAction;
  navLeading?: ReactNode;
  navTrailing?: ReactNode;
  initialFocus?: FocusMode;
  /** Wins over `initialFocus`; AlertDialog keeps the cancel action focused. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;

  /** Desktop popover only: element, DOMRect, or pre-measured coordinates. */
  anchor?: HTMLElement | DOMRect | PopoverAnchor | null;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
  width?: number;
  gap?: number;
  minSpace?: number;

  className?: string;
  contentClassName?: string;
  scrimClassName?: string;
  /** Extra style for the surface (Popover positioning uses it). */
  style?: CSSProperties;
  /** Portal to document.body by default; false renders in place (SSR/gallery). */
  portal?: boolean;
  mount?: HTMLElement;
  /** Test/gallery override for the 959px breakpoint. */
  mobile?: boolean;
  /** Extreme cases only; otherwise depth + rank decide. */
  zIndex?: number;
  /** Extra data-* attributes are forwarded to the surface root. */
  [key: `data-${string}`]: unknown;
}

const MAX_DEPTH = 4;

function anchorMetrics(anchor: HTMLElement | DOMRect | PopoverAnchor | null): PopoverAnchor | null {
  if (!anchor) return null;
  if (typeof (anchor as Element).getBoundingClientRect === 'function') {
    return (anchor as Element).getBoundingClientRect();
  }
  return anchor as PopoverAnchor;
}

function samePosition(a: CSSProperties, b: CSSProperties): boolean {
  return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right && a.width === b.width && a.maxHeight === b.maxHeight;
}

function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

/**
 * Overlay engine: portal + stack + history + focus + drag, composed from the
 * hooks the app already has. It does not re-implement scrim hit testing,
 * history staleness or mobile detection, and it never listens for Escape
 * itself — `overlay-stack` owns the single listener.
 */
export function Overlay({
  open,
  presentation = 'dialog',
  size,
  title,
  description,
  children,
  footer,
  onClose,
  dismissible = true,
  closeOnScrim = true,
  closeOnEscape = true,
  closeOnBack = true,
  draggable,
  header = true,
  navAction = 'auto',
  navLeading,
  navTrailing,
  initialFocus = 'auto',
  initialFocusRef,
  restoreFocus = true,
  anchor = null,
  align = 'start',
  placement = 'auto',
  width = 280,
  gap = 8,
  minSpace = 320,
  className,
  contentClassName,
  scrimClassName,
  style,
  portal = true,
  mount,
  mobile,
  zIndex,
  role,
  ...rest
}: OverlayProps) {
  const instanceId = useId();
  const parentId = useContext(OverlayParentContext);
  const titleId = `ui-overlay-title-${instanceId}`;
  const descriptionId = presentation === 'alert' ? `ui-overlay-description-${instanceId}` : undefined;
  const isMobile = useIsMobile();
  const mobileResolved = mobile ?? isMobile;
  const reduced = Boolean(useReducedMotion());
  const resolved = resolveOverlay({ presentation, mobile: mobileResolved, size, draggable });
  const preset = motionFor(resolved.kind, reduced);
  // A non-dismissible overlay must not offer a drag handle that would bounce back.
  const draggableResolved = open && resolved.draggable && preset.drag && dismissible;
  const surfaceRef = useRef<HTMLDivElement>(null);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const requestClose = useCallback(() => {
    if (dismissible) closeRef.current();
  }, [dismissible]);

  const { depth, holdsHistory, isTopTrap } = useOverlayState({
    id: instanceId,
    active: open,
    parentId,
    // Popovers take Tab too, even though they do not claim aria-modal.
    trap: true,
    dismissible: dismissible && closeOnEscape,
    // A blocked layer intentionally builds no back entry.
    history: open && closeOnBack && dismissible,
    close: requestClose,
  });
  const { controls, dragProps } = useSheetDrag({ enabled: draggableResolved, onDismiss: requestClose });
  const scrimDismiss = useScrimDismiss(() => {
    if (dismissible && closeOnScrim) closeRef.current();
  });
  // History entry ownership follows the visual stack: only a layer that is
  // (or has been) top owns an entry, so a lower layer can never answer Back.
  // A layer that was top keeps its entry while covered — releasing it early
  // would leave a browser entry that use-history-dismiss then pops as stale,
  // closing the lower layer on the same Back that closed the top.
  useHistoryDismiss(
    open && holdsHistory && closeOnBack && dismissible,
    () => closeRef.current(),
    0,
    // Restore entries parent-first when a blocked top layer releases the
    // layers under it; passive effects alone run child-first.
    depth,
  );
  useOverlayFocus({
    active: open,
    trap: open && isTopTrap,
    containerRef: surfaceRef,
    mode: initialFocus,
    preferredRef: initialFocusRef,
    mobile: mobileResolved,
    alert: presentation === 'alert',
    restoreFocus,
  });

  const isDesktopPopover = presentation === 'popover' && !mobileResolved;
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>();
  useLayoutEffect(() => {
    // Keep the last measurement while closing: AnimatePresence still renders
    // the exiting child for its exit animation.
    if (!open || !isDesktopPopover) return;
    const measure = () => {
      const trigger = anchorMetrics(anchor);
      if (!trigger) return;
      // scrollHeight is the content height even when a previous pass capped the
      // box, so a resize re-decides the side from the real menu size.
      const height = surfaceRef.current?.scrollHeight || undefined;
      const next = placePopover({
        trigger,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        width,
        gap,
        edge: 12,
        minSpace,
        height,
        align,
        placement,
      });
      const computed: CSSProperties = {
        position: 'fixed',
        top: next.top,
        bottom: next.bottom,
        left: next.left,
        right: next.right,
        width: next.width,
        ...(next.maxHeight === undefined ? {} : { maxHeight: next.maxHeight, overflowY: 'auto' as const }),
      };
      // Bail out when nothing moved: a parent may hand us a fresh DOMRect-like
      // object every render, and re-setting the same object avoids a loop.
      setPopoverStyle(previous => (previous && samePosition(previous, computed) ? previous : computed));
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, isDesktopPopover, anchor, align, placement, width, gap, minSpace]);
  const surfaceStyle: CSSProperties | undefined = isDesktopPopover
    // Positioning wins over caller style; before the first measurement the
    // layer stays hidden so it cannot flash in the top-left corner.
    ? { ...style, ...(popoverStyle ?? { visibility: 'hidden' as const }) }
    : style;

  // Alert ignores navigation entirely: no X, no Cancel/Done in the header.
  const nav: OverlayNavAction = presentation === 'alert' ? 'none' : navAction === 'auto' ? resolved.navAction : navAction;
  const closeButton = (
    <button type="button" className="ui-overlay-close" aria-label="关闭对话框" onClick={() => closeRef.current()}>
      <CloseGlyph />
    </button>
  );
  const leading = navLeading ?? (nav === 'cancel'
    ? <button type="button" className="ui-overlay-nav-action is-leading" onClick={() => closeRef.current()}>取消</button>
    : undefined);
  const trailing = navTrailing ?? (nav === 'done'
    ? <button type="button" className="ui-overlay-nav-action is-trailing" onClick={() => closeRef.current()}>完成</button>
    : nav === 'close' ? closeButton : undefined);

  const cappedDepth = Math.min(depth, MAX_DEPTH);
  const rank = OVERLAY_RANK[resolved.kind];
  const scrimMotion = scrimFor(reduced);
  const baseMotionProps: MotionProps = {
    initial: preset.initial,
    animate: preset.animate,
    exit: preset.exit,
    transition: preset.transition,
  };
  const motionProps = (draggableResolved ? { ...baseMotionProps, ...dragProps } : baseMotionProps) as MotionProps;

  const node = (
    <AnimatePresence>
      {open ? (
        <motion.div
          className={cx('ui-overlay-scrim', `is-${resolved.scrim}`, scrimClassName)}
          data-kind={resolved.kind}
          data-presentation={presentation}
          data-size={resolved.size}
          data-scrim={resolved.scrim}
          style={{
            zIndex: zIndex ?? `calc(var(--z-overlay-base, 100) + ${cappedDepth} * var(--z-overlay-step, 20) + ${rank})`,
            '--ui-overlay-depth': cappedDepth,
            '--ui-overlay-rank': rank,
          } as CSSProperties}
          initial={scrimMotion.initial}
          animate={scrimMotion.animate}
          exit={scrimMotion.exit}
          transition={scrimMotion.transition}
          {...(dismissible && closeOnScrim ? scrimDismiss : {})}
        >
          <OverlayParentContext.Provider value={instanceId}>
            <OverlaySurface
              resolved={resolved}
              title={title}
              titleId={titleId}
              descriptionId={descriptionId}
              role={role ?? (presentation === 'alert' ? 'alertdialog' : 'dialog')}
              modal={resolved.modal}
              header={header}
              draggable={draggableResolved}
              navLeading={leading}
              navTrailing={trailing}
              className={className}
              contentClassName={contentClassName}
              footer={footer}
              surfaceRef={surfaceRef}
              dragHandleProps={draggableResolved ? { onPointerDown: event => controls.start(event) } : undefined}
              motionProps={motionProps}
              surfaceProps={rest as HTMLAttributes<HTMLDivElement>}
              style={surfaceStyle}
            >
              {presentation === 'alert' ? description : children}
            </OverlaySurface>
          </OverlayParentContext.Provider>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );

  if (!portal || typeof document === 'undefined') return node;
  return createPortal(node, mount ?? document.body);
}
