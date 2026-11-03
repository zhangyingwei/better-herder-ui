import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../internal/cx';
import './button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'plain';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Default primary. secondary=white with a hairline; ghost=no fill (list/tool rows); plain=text-coloured link. */
  variant?: ButtonVariant;
  /** sm=30/32, md=36 (desktop default), lg=44 (phone touch). Default md. */
  size?: ButtonSize;
  /** Fill the parent width; phone sheet footer actions use this. */
  block?: boolean;
  /** Shows a spinner, sets aria-busy, and blocks clicks. The label is the caller's ("保存中…"). */
  loading?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** React 19 ref-as-prop; AlertDialog uses it to focus the cancel action. */
  ref?: Ref<HTMLButtonElement>;
}

/**
 * `type` defaults to "button" on purpose: the old `.primary-button` call sites
 * sometimes sit inside forms, and none of them meant to submit. A submit button
 * must say `type="submit"` explicitly.
 */
export function Button({
  variant = 'primary',
  size = 'md',
  block = false,
  loading = false,
  leading,
  trailing,
  className,
  type = 'button',
  disabled,
  children,
  ref,
  'aria-busy': ariaBusy,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading ? true : ariaBusy}
      className={cx(
        'ui-button',
        `ui-button--${variant}`,
        `ui-button--${size}`,
        block && 'is-block',
        loading && 'is-loading',
        className,
      )}
    >
      {loading ? <span className="ui-spinner" aria-hidden="true" /> : leading}
      <span className="ui-button-label">{children}</span>
      {trailing}
    </button>
  );
}
