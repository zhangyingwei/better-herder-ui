import { cloneElement, useId } from 'react';
import type { HTMLAttributes, ReactElement, ReactNode } from 'react';
import { cx } from '../internal/cx';
import './field.css';

type ControlProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
};

export interface FieldProps extends Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'children'> {
  label?: ReactNode;
  /** Grey note after the label, e.g. "可修改". */
  optional?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Icon button inside the control's right edge (folder picker, suggest another). */
  action?: ReactNode;
  /** Generated when omitted; written to both label[for] and control.id. */
  id?: string;
  /** A single input/select/textarea element; Field clones it to inject id and aria-*. */
  children: ReactElement<ControlProps>;
}

export function Field({
  label,
  optional,
  hint,
  error,
  action,
  id,
  children,
  className,
  'aria-describedby': externalDescribedBy,
  ...rest
}: FieldProps) {
  const autoId = useId();
  const generated = `ui-field-${autoId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const controlId = children.props.id ?? id ?? generated;
  const hasError = error !== undefined && error !== null && error !== false && error !== '';
  const hintId = hint === undefined ? undefined : `${controlId}-hint`;
  const errorId = hasError ? `${controlId}-error` : undefined;
  // Everything that describes the control is merged onto the control itself;
  // the wrapper does not repeat it, so a reader announces each hint once.
  const describedBy = [
    externalDescribedBy,
    children.props['aria-describedby'],
    hintId,
    errorId,
  ].filter(Boolean).join(' ') || undefined;

  const control = cloneElement(children, {
    id: controlId,
    'aria-describedby': describedBy,
    'aria-invalid': hasError ? true : undefined,
  });

  return (
    <div {...rest} className={cx('ui-field', className)}>
      {label !== undefined && (
        <label className="ui-field-label" htmlFor={controlId}>
          {label}
          {optional !== undefined && <span className="ui-field-optional">{optional}</span>}
        </label>
      )}
      <div className={cx('ui-field-control', action !== undefined && 'has-action')}>
        {control}
        {action !== undefined && <span className="ui-field-action">{action}</span>}
      </div>
      {hint !== undefined && <p className="ui-field-hint" id={hintId}>{hint}</p>}
      {hasError && <p className="ui-field-error" id={errorId} role="alert">{error}</p>}
    </div>
  );
}
