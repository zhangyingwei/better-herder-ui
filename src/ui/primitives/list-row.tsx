import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { cx } from '../internal/cx';
import './list-row.css';

export type ListRowSize = 'sm' | 'md' | 'lg';

export interface ListRowProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'role' | 'onClick'> {
  title: ReactNode;
  detail?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** sm=32, md=44, lg=52. Default md. */
  size?: ListRowSize;
  /** radio for permission/model options, option for listboxes, menuitem for menus. */
  role?: 'radio' | 'option' | 'menuitem';
  'aria-checked'?: boolean;
  /** Overrides the size's min-height for the 38/48/54 one-offs; avoid keeping these. */
  minHeight?: number;
  /** button (default) or label (put a hidden native radio in children). */
  as?: 'button' | 'label' | 'div';
  onClick?: () => void;
  className?: string;
  /** as="label" only: the hidden input. Ignored otherwise. */
  children?: ReactNode;
}

/**
 * Row layout only. Business containers (.panel-item, cards, section lists)
 * stay outside so they can own dividers and their own trailing buttons.
 */
export function ListRow({
  title,
  detail,
  leading,
  trailing,
  selected = false,
  danger = false,
  disabled = false,
  size = 'md',
  role,
  'aria-checked': ariaChecked,
  minHeight,
  as = 'button',
  onClick,
  className,
  children,
  style,
  ...rest
}: ListRowProps) {
  const content = (
    <>
      {leading !== undefined && <span className="ui-row-leading">{leading}</span>}
      <span className="ui-row-copy">
        <span className="ui-row-title">{title}</span>
        {detail !== undefined && <span className="ui-row-detail">{detail}</span>}
      </span>
      {trailing !== undefined && <span className="ui-row-trailing">{trailing}</span>}
      {children}
    </>
  );
  const classes = cx(
    'ui-row',
    `ui-row--${size}`,
    selected && 'is-selected',
    danger && 'is-danger',
    disabled && 'is-disabled',
    className,
  );
  const rowStyle = (minHeight === undefined
    ? style
    : { ...style, '--ui-row-min': `${minHeight}px` }) as CSSProperties;
  const checked = role === undefined ? undefined : ariaChecked;

  if (as === 'label') {
    return <label {...rest} className={classes} style={rowStyle} role={role} aria-checked={checked}>{content}</label>;
  }
  if (as === 'div') {
    return <div {...rest} className={classes} style={rowStyle} role={role} aria-checked={checked} onClick={onClick}>{content}</div>;
  }
  return (
    <button {...rest} type="button" className={classes} style={rowStyle} role={role} aria-checked={checked} onClick={onClick} disabled={disabled}>
      {content}
    </button>
  );
}
