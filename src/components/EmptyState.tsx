import type { CSSProperties, ReactNode } from 'react';
import './empty-state.css';

export type EmptyStateIcon = 'file' | 'folder' | 'search' | 'agents' | 'browser' | 'task' | 'alert';

const glyphs: Record<EmptyStateIcon, ReactNode> = {
  file: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v5h4" /></>,
  folder: <><path d="M3 8h6l2 2h10v10.5A1.5 1.5 0 0 1 19.5 22h-15A1.5 1.5 0 0 1 3 20.5Z" /><path d="M3 8V6a1.5 1.5 0 0 1 1.5-1.5H9L11 6.5" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
  agents: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 15a5 5 0 0 1 4 5" /></>,
  browser: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.4 4 5.5 4 9s-1.5 6.6-4 9c-2.5-2.4-4-5.5-4-9s1.5-6.6 4-9Z" /></>,
  task: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>,
  alert: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V13M12 16.5h.01" /></>,
};

/**
 * The empty state shared by the tools rail, pickers and panels. One icon plate
 * plus title/detail/action; the inline variant is for narrow lists where a
 * centred plate would be too heavy.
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
  return <div className={`empty-state is-${tone}${variant === 'inline' ? ' is-inline' : ''}${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`} style={style} role={role}>
    <span className="empty-state-icon" aria-hidden="true">
      {loading
        ? <span className="empty-state-spinner" />
        : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{glyphs[icon]}</svg>}
    </span>
    <span className="empty-state-copy">
      {title && <strong>{title}</strong>}
      {detail && <span className="empty-state-detail">{detail}</span>}
    </span>
    {action}
  </div>;
}

/** A spinner row for a panel whose own component has not loaded yet. */
export function PanelLoading({ label }: { label: string }) {
  return <div className="panel-loading" role="status"><span className="panel-loading-spinner" aria-hidden="true" />{label}</div>;
}
