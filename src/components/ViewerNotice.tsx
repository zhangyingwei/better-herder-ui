import type { ReactNode } from 'react';
import { ToolIcon } from './ToolIcon';

export type ViewerNoticeKind = 'empty' | 'blank' | 'error' | 'unsupported' | 'loading';

const glyphs: Record<Exclude<ViewerNoticeKind, 'loading'>, ReactNode> = {
  empty: <><path d="M3 8h6l2 2h10v10.5A1.5 1.5 0 0 1 19.5 22h-15A1.5 1.5 0 0 1 3 20.5Z" /><path d="M3 8V6a1.5 1.5 0 0 1 1.5-1.5H9L11 6.5" /></>,
  blank: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v5h4" /></>,
  error: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V13" /><path d="M12 16.5h.01" /></>,
  unsupported: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v5h4" /><path d="M9 13h6" /><path d="M9 17h4" /></>,
};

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
      {kind === 'loading' ? <span className="file-viewer-spinner" /> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{glyphs[kind]}</svg>}
    </span>
    {title && <strong>{title}</strong>}
    {detail && <span className="file-viewer-notice-detail">{detail}</span>}
    {action}
  </div>;
}

export function ViewerRetry({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="file-viewer-notice-action" onClick={onClick}>
    <ToolIcon name="refresh" size={14} />
    {label}
  </button>;
}
