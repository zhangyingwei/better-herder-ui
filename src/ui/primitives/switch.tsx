import { useId } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from '../internal/cx';
import './switch.css';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'checked' | 'onChange' | 'role' | 'disabled'> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Row form: the visible title. controlOnly form: the aria-label. Always required. */
  label: string;
  /** Second line; row form only. */
  description?: ReactNode;
  disabled?: boolean;
  /** md=40×24 (desktop settings), lg=48×28 (iOS-style row). Default md. */
  size?: 'md' | 'lg';
  /** danger is for irreversible actions (deleting a worktree directory). */
  tone?: 'accent' | 'danger';
  /** Render only the track; the parent row owns layout and copy (NotificationSettings). */
  controlOnly?: boolean;
  id?: string;
  className?: string;
}

/**
 * The whole row is the switch in the default form, so the copy is a label for
 * the same button rather than a separate text node. controlOnly exists because
 * NotificationSettings puts the track in a ListRow's trailing slot.
 */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  size = 'md',
  tone = 'accent',
  controlOnly = false,
  id,
  className,
  style,
  ...rest
}: SwitchProps) {
  const autoId = useId();
  const labelId = `${id ?? `ui-switch-${autoId}`}-label`;
  const toggle = () => {
    if (!disabled) onCheckedChange(!checked);
  };
  const toneClass = tone === 'danger' ? 'ui-switch--danger' : undefined;

  if (controlOnly) {
    return (
      <button
        {...rest}
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={toggle}
        className={cx('ui-switch', toneClass, checked && 'is-on', className)}
        data-size={size}
        style={style}
      >
        <i aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      {...rest}
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelId}
      disabled={disabled}
      onClick={toggle}
      className={cx('ui-switch-row', toneClass, checked && 'is-on', tone === 'danger' && 'is-danger', className)}
      data-size={size}
      style={style}
    >
      <span className="ui-switch-copy">
        <strong id={labelId}>{label}</strong>
        {description !== undefined && <small>{description}</small>}
      </span>
      <span className="ui-switch" aria-hidden="true" data-size={size}>
        <i />
      </span>
    </button>
  );
}
