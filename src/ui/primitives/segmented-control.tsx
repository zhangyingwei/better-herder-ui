import { useId } from 'react';
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { cx } from '../internal/cx';
import './segmented-control.css';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'role' | 'aria-label'> {
  value: T | null;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  /** Accessible name for the radiogroup, e.g. "思考强度". */
  label: string;
  /** Form name; a useId-based value is used when omitted so two groups never collide. */
  name?: string;
  /** sm=26 (composer effort scale), md=28 (settings text size). Default md. */
  size?: 'sm' | 'md';
  disabled?: boolean;
}

/** Pure helper: a value that is not in `options` yields -1 and hides the thumb. */
export function segmentIndex<T>(options: readonly { value: T }[], value: T | null): number {
  if (value === null) return -1;
  return options.findIndex(option => option.value === value);
}

/**
 * Native radios with one sliding thumb. Letting the browser own radio
 * semantics gives arrow/Home/End navigation for free; the thumb is the only
 * painted selection surface, matching the effort scale in the composer.
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  label,
  name,
  size = 'md',
  disabled = false,
  className,
  style,
  ...rest
}: SegmentedControlProps<T>) {
  const autoName = useId();
  const radioName = name ?? `ui-seg-${autoName}`;
  const index = segmentIndex(options, value);
  const variables = {
    ...style,
    '--ui-seg-count': String(options.length),
    '--ui-seg-index': String(Math.max(index, 0)),
  } as CSSProperties;

  return (
    <div
      {...rest}
      className={cx('ui-segmented', className)}
      role="radiogroup"
      aria-label={label}
      data-size={size}
      style={variables}
    >
      <span className={cx('ui-segmented-thumb', index < 0 && 'is-hidden')} aria-hidden="true" />
      {options.map(option => (
        <label key={option.value} className={cx('ui-segment', option.value === value && 'is-selected')}>
          <input
            type="radio"
            name={radioName}
            value={option.value}
            checked={option.value === value}
            disabled={disabled || option.disabled}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
