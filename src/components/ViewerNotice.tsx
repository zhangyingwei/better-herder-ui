import type { ReactNode } from 'react';
import { Icon } from '../ui';

export type ViewerNoticeKind = 'empty' | 'blank' | 'error' | 'unsupported' | 'loading';

const KIND_ICON = {
  empty: 'folder',
  blank: 'file',
  error: 'alert-circle',
  unsupported: 'file',
} as const;

/** The centred state used by the file preview and its PDF reader: icon plate, title, detail, one action. */
export function ViewerNotice({ kind, title, detail, action, role }: {
  kind: ViewerNoticeKind;
  title?: string;
  detail?: ReactNode;
  action?: ReactNode;
  role?: 'alert' | 'status';
}) {
  return <div className={`file-viewer-notice is-${kind}`} role={role}>
    <span className="file-viewer-notice-icon" aria-hidden="true">
      {kind === 'loading'
        ? <span className="file-viewer-spinner" />
        : <Icon name={KIND_ICON[kind]} size={24} strokeWidth={1.5} />}
    </span>
    {title && <strong>{title}</strong>}
    {detail && <span className="file-viewer-notice-detail">{detail}</span>}
    {action}
  </div>;
}

export function ViewerRetry({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="file-viewer-notice-action" onClick={onClick}>
    <Icon name="reload" size={14} />
    {label}
  </button>;
}
