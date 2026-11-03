import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../internal/cx';
import { Icon, type IconName } from './icon';
import './state-view.css';

export type StateKind = 'empty' | 'loading' | 'error' | 'blank' | 'unsupported';

export interface StateViewProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'role'> {
  kind?: StateKind;
  /** Defaults per kind: empty→folder, error→alert-circle, blank/unsupported→file. */
  icon?: IconName;
  title?: ReactNode;
  detail?: ReactNode;
  /** One action, usually Button/ViewerRetry. */
  action?: ReactNode;
  /** panel=centred block; inline=narrow list/settings row. */
  variant?: 'panel' | 'inline';
  compact?: boolean;
  /** Defaults: error/unsupported → alert, everything else → status. */
  role?: 'status' | 'alert';
  className?: string;
}

const DEFAULT_ICON: Record<StateKind, IconName | null> = {
  empty: 'folder',
  loading: null,
  error: 'alert-circle',
  blank: 'file',
  unsupported: 'file',
};

const ERROR_KINDS = new Set<StateKind>(['error', 'unsupported']);

/**
 * The shared empty/loading/error surface behind EmptyState, PanelLoading and
 * ViewerNotice. Call sites migrate in a later phase; this round only provides
 * an equivalent primitive.
 */
export function StateView({
  kind = 'empty',
  icon,
  title,
  detail,
  action,
  variant = 'panel',
  compact = false,
  role,
  className,
  ...rest
}: StateViewProps) {
  const tone = ERROR_KINDS.has(kind) ? 'error' : 'neutral';
  const resolvedRole = role ?? (tone === 'error' ? 'alert' : 'status');
  const iconName = icon ?? DEFAULT_ICON[kind];

  return (
    <div
      {...rest}
      className={cx('ui-state', `is-${variant}`, `is-${tone}`, `is-${kind}`, compact && 'is-compact', className)}
      role={resolvedRole}
    >
      <span className="ui-state-icon" aria-hidden="true">
        {kind === 'loading' || iconName === null
          ? <span className="ui-state-spinner" />
          : <Icon name={iconName} />}
      </span>
      <span className="ui-state-copy">
        {title !== undefined && <strong>{title}</strong>}
        {detail !== undefined && <span className="ui-state-detail">{detail}</span>}
      </span>
      {action !== undefined && <span className="ui-state-action">{action}</span>}
    </div>
  );
}
