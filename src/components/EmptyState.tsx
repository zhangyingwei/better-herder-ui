import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from '../ui';
import './empty-state.css';

export type EmptyStateIcon = 'file' | 'folder' | 'search' | 'agents' | 'browser' | 'task' | 'alert';

const ICON_MAP: Record<EmptyStateIcon, IconName> = {
  file: 'file',
  folder: 'folder',
  search: 'search',
  agents: 'agents',
  browser: 'browser',
  task: 'task',
  // The old "alert" plate was a circled exclamation; StateView's error icon.
  alert: 'alert-circle',
};

/**
 * The empty state shared by the tools rail, pickers and panels. One icon plate
 * plus title/detail/action; the inline variant is for narrow lists where a
 * centred plate would be too heavy.
 *
 * Renders the same DOM contract as the shared `StateView` primitive (the
 * `ui-state-*` classes + `Icon`), keeping the `.empty-state` root class for
 * call sites and tests. The role is deliberately emitted only when the caller
 * asks for one or the error tone needs `alert` — the old behaviour — because
 * `StateView` always adds a role and `src/ui/**` is out of this migration's
 * scope.
 */
export function EmptyState({ icon, title, detail, action, loading = false, tone = 'neutral', variant = 'panel', compact = false, className, style, role }: {
  icon: EmptyStateIcon;
  title?: string;
  detail?: ReactNode;
  action?: ReactNode;
  loading?: boolean;
  tone?: 'neutral' | 'error';
  variant?: 'panel' | 'inline';
  compact?: boolean;
  className?: string;
  style?: CSSProperties;
  role?: 'status' | 'alert';
}) {
  const kind = loading ? 'loading' : tone === 'error' ? 'error' : 'empty';
  const stateTone = tone === 'error' ? 'error' : 'neutral';
  const iconName = ICON_MAP[icon];
  const resolvedRole = role ?? (tone === 'error' ? 'alert' : undefined);
  const classes = [
    'ui-state', `is-${variant}`, `is-${stateTone}`, `is-${kind}`,
    compact ? 'is-compact' : '',
    'empty-state',
    tone === 'error' ? 'is-error' : '',
    variant === 'inline' ? 'is-inline' : '',
    compact ? 'is-compact' : '',
    className,
  ].filter(Boolean).join(' ');

  return <div className={classes} style={style} role={resolvedRole}>
    <span className="ui-state-icon" aria-hidden="true">
      {kind === 'loading'
        ? <span className="ui-state-spinner" />
        : <Icon name={iconName} />}
    </span>
    <span className="ui-state-copy">
      {title && <strong>{title}</strong>}
      {detail && <span className="ui-state-detail">{detail}</span>}
    </span>
    {action !== undefined && <span className="ui-state-action">{action}</span>}
  </div>;
}

/** A spinner row for a panel whose own component has not loaded yet. */
export function PanelLoading({ label }: { label: string }) {
  return <div className="panel-loading" role="status"><span className="panel-loading-spinner" aria-hidden="true" />{label}</div>;
}
