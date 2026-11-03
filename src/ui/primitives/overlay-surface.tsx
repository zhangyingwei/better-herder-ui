import type { AriaRole, CSSProperties, HTMLAttributes, PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react';
import { motion, type HTMLMotionProps, type MotionProps } from 'motion/react';
import { cx } from '../internal/cx';
import type { ResolvedOverlay } from './overlay-presentation';

/**
 * The pure presentation layer of an overlay: role, ARIA wiring, header,
 * body and footer. It owns no stack, history, focus or scrim behaviour, so it
 * renders under `renderToStaticMarkup` and can be tested without a DOM.
 *
 * Without `motionProps` the root is a plain div (SSR tests). With them it is a
 * `motion.div`, which is how the engine attaches entry/exit and drag.
 */

export interface OverlaySurfaceProps {
  resolved: ResolvedOverlay;
  title: string;
  titleId: string;
  /** Set for alerts; `aria-describedby` points at the body. */
  descriptionId?: string;
  /** Defaults to dialog/alertdialog in the engine; callers may override it. */
  role: AriaRole;
  modal: boolean;
  header: boolean;
  draggable: boolean;
  navLeading?: ReactNode;
  navTrailing?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  contentClassName?: string;
  surfaceRef?: Ref<HTMLDivElement>;
  dragHandleProps?: { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void };
  /** Real renders pass initial/animate/exit/transition/drag here. */
  motionProps?: MotionProps;
  /**
   * Caller passthrough (data-*, aria-*, id, …). Internal role/aria-modal/
   * aria-labelledby/aria-label always win so the surface keeps its semantics.
   */
  surfaceProps?: HTMLAttributes<HTMLDivElement>;
  style?: CSSProperties;
}

export function OverlaySurface({
  resolved,
  title,
  titleId,
  descriptionId,
  role,
  modal,
  header,
  draggable,
  navLeading,
  navTrailing,
  children,
  footer,
  className,
  contentClassName,
  surfaceRef,
  dragHandleProps,
  motionProps,
  surfaceProps,
  style,
}: OverlaySurfaceProps) {
  const rootClassName = cx('ui-overlay', `ui-overlay--${resolved.kind}`, resolved.size !== 'default' && `ui-overlay--${resolved.size}`, className);
  const external = surfaceProps ?? {};
  // The message id and a caller-supplied description must both be announced.
  const describedBy = [descriptionId, external['aria-describedby']].filter(Boolean).join(' ') || undefined;
  const attributes = {
    ...external,
    className: rootClassName,
    role,
    // `aria-modal` means "the background is inert" and nothing else. Esc and
    // the Tab trap are decided by the stack's topTrap, not by this attribute.
    'aria-modal': modal || undefined,
    // Without a rendered title element, the title becomes the accessible name
    // instead of pointing aria-labelledby at a missing id.
    'aria-labelledby': header ? titleId : undefined,
    'aria-label': header ? undefined : title,
    'aria-describedby': describedBy,
    tabIndex: external.tabIndex ?? -1,
    'data-kind': resolved.kind,
    'data-size': resolved.size,
    'data-nav': resolved.navAction,
    'data-presentation': resolved.requested,
    'data-draggable': draggable || undefined,
    style,
  } as unknown as HTMLAttributes<HTMLDivElement>;

  const content = (
    <>
      {header && (
        <header className="ui-overlay-head" data-nav={resolved.navAction}>
          {draggable && (
            <span
              className="ui-overlay-grabber"
              aria-hidden="true"
              data-drag-handle=""
              onPointerDown={dragHandleProps?.onPointerDown}
            />
          )}
          <h2 className="ui-overlay-title" id={titleId}>{title}</h2>
          {navLeading ? <div className="ui-overlay-nav is-leading">{navLeading}</div> : null}
          {navTrailing ? <div className="ui-overlay-nav is-trailing">{navTrailing}</div> : null}
        </header>
      )}
      <div className={cx('ui-overlay-body', contentClassName)} id={descriptionId}>{children}</div>
      {footer ? <footer className="ui-overlay-foot">{footer}</footer> : null}
    </>
  );

  if (motionProps) {
    // Passthrough attributes come first so motion's own props (drag, exit)
    // keep ownership; the cast only works around the HTML `onDrag` signature
    // differing from motion's PanInfo callback.
    return <motion.div ref={surfaceRef} {...(attributes as unknown as HTMLMotionProps<'div'>)} {...motionProps}>{content}</motion.div>;
  }
  return <div ref={surfaceRef} {...attributes}>{content}</div>;
}
