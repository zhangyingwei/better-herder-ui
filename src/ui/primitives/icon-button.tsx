import type { ButtonHTMLAttributes } from 'react';
import { cx } from '../internal/cx';
import { Icon, type IconName } from './icon';
import './icon-button.css';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  icon: IconName;
  /** Required: an icon-only button has no visible text to name it. */
  label: string;
  /** sm=28 (settings header), md=32 (desktop top bar), lg=40 (phone navigation). Default md. */
  size?: 'sm' | 'md' | 'lg';
  tone?: 'default' | 'muted' | 'accent' | 'danger';
  /** Toggle buttons (tool panel, favourites) use aria-pressed. */
  active?: boolean;
  /** The visual stays small, but the hit area is at least 44px. Default true. */
  expandedHitArea?: boolean;
}

const ICON_SIZE = { sm: 15, md: 16, lg: 18 } as const;

export function IconButton({
  icon,
  label,
  size = 'md',
  tone = 'default',
  active,
  expandedHitArea = true,
  className,
  type = 'button',
  title,
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={title ?? label}
      className={cx(
        'ui-icon-button',
        `ui-icon-button--${size}`,
        `ui-icon-button--${tone}`,
        active && 'is-active',
        expandedHitArea && 'is-expanded-hit',
        className,
      )}
    >
      <Icon name={icon} size={ICON_SIZE[size]} />
    </button>
  );
}
