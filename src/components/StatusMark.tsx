import './status-mark.css';

export type StatusMarkTone = 'running' | 'unread' | 'done' | 'attention' | 'error' | 'idle';

const CHECK = <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.2 6.3 4.6 8.7 9.8 3.5" /></svg>;

/**
 * One silhouette per state. iOS freezes animations, so shape has to carry the
 * state on its own: moving bars while working, a filled check for a completion
 * that is still unread, a quiet check for one already read. Motion is a second
 * cue, never the only one.
 */
export function StatusMark({ tone, size = 'md' }: { tone: StatusMarkTone; size?: 'md' | 'sm' }) {
  const className = `status-mark status-mark--${size}`;
  if (tone === 'running') return <span className={`${className} is-running`} aria-hidden="true"><i /><i /><i /></span>;
  if (tone === 'unread') return <span className={`${className} is-unread`} aria-hidden="true">{CHECK}</span>;
  if (tone === 'done') return <span className={`${className} is-done`} aria-hidden="true">{CHECK}</span>;
  if (tone === 'attention') return <span className={`${className} is-attention`} aria-hidden="true"><i /></span>;
  if (tone === 'error') return <span className={`${className} is-error`} aria-hidden="true"><i /></span>;
  return <span className={`${className} is-idle`} aria-hidden="true"><i /></span>;
}
