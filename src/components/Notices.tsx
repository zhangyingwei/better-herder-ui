import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import { addNotice, dismissNotice, visibleNotices, type Notice, type NoticeTone } from '../notifications';
import './notices.css';

/**
 * Only failures raise a banner. Confirmations and progress belong to the control
 * that caused them, so this store deliberately has no success/info entry point.
 */
export function useNotices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const reportError = useCallback((message: string, key?: string) => {
    setNotices(list => addNotice(list, { message, key }, Date.now()));
  }, []);
  const dismiss = useCallback((key: string) => setNotices(list => dismissNotice(list, key)), []);
  return useMemo(() => ({ notices, reportError, dismiss }), [notices, reportError, dismiss]);
}

function Glyph({ tone, size = 14 }: { tone: NoticeTone; size?: number }) {
  if (tone === 'progress') return <span className="notice-spinner" aria-hidden="true" />;
  const path = tone === 'success'
    ? <path d="m5 12.5 4.5 4.5L19 7.5" />
    : tone === 'error'
      ? <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5.6M12 16.4v.2" /></>
      : <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.2M12 7.4v.2" /></>;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>;
}

function CloseGlyph() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>;
}

/**
 * iOS banners come and go along the same path, so a swipe up hands its velocity
 * to the spring and the card leaves where the finger was heading.
 */
function projectedDismiss(distance: number, velocity: number): boolean {
  return distance + (velocity / 1000) * 0.998 / (1 - 0.998) < -48 || velocity < -400;
}

function NoticeCard({ notice, mobile, onDismiss }: { notice: Notice; mobile: boolean; onDismiss: (key: string) => void }) {
  const drag = mobile ? {
    drag: 'y' as const,
    dragSnapToOrigin: true,
    dragConstraints: { top: -160, bottom: 0 },
    dragElastic: { top: 0.35, bottom: 0 },
    onDragEnd: (_: unknown, info: PanInfo) => {
      if (projectedDismiss(info.offset.y, info.velocity.y)) onDismiss(notice.key);
    },
  } : {};

  const enter = mobile ? { opacity: 0, y: -64, scale: 0.96 } : { opacity: 0, y: 6 };
  const exit = mobile ? { opacity: 0, y: -64, scale: 0.96 } : { opacity: 0, y: 6 };

  return <motion.div
    className="notice-card"
    role="alert"
    aria-atomic="true"
    initial={enter}
    animate={{ opacity: 1, y: 0, scale: 1 }}
    exit={exit}
    transition={{ type: 'spring', stiffness: mobile ? 380 : 420, damping: mobile ? 38 : 34 }}
    {...drag}
  >
    <span className="notice-icon"><Glyph tone="error" /></span>
    <p className="notice-message" title={notice.message}>{notice.message}</p>
    <button type="button" className="notice-close" aria-label="关闭提示" onClick={() => onDismiss(notice.key)}><CloseGlyph /></button>
  </motion.div>;
}

/** Desktop stacks in the top-right corner; phones float an iOS-style banner under the status bar. */
export function NoticeStack({ notices, mobile, inset = 0, onDismiss }: {
  notices: Notice[]; mobile: boolean; inset?: number; onDismiss: (key: string) => void;
}) {
  const visible = visibleNotices(notices, mobile);
  return <div
    className={`notice-stack${mobile ? ' is-mobile' : ''}`}
    role="region"
    aria-label="错误提示"
    style={mobile ? undefined : { right: `calc(16px + ${inset}px)` }}
  >
    <AnimatePresence initial={false}>
      {visible.map(notice => <NoticeCard key={`${notice.key}:${notice.revision}`} notice={notice} mobile={mobile} onDismiss={onDismiss} />)}
    </AnimatePresence>
  </div>;
}

/** Notices that belong beside the thing that failed, in the same visual language as the stack. */
export function InlineNotice({ tone = 'info', loading = false, retry, children }: {
  tone?: NoticeTone; loading?: boolean; retry?: () => void; children: ReactNode;
}) {
  const shown = loading ? 'progress' : tone;
  return <div className={`tools-notice notice-inline is-${shown}`} role={shown === 'error' ? 'alert' : 'status'}>
    <span className="notice-inline-icon"><Glyph tone={shown} size={13} /></span>
    <span>{children}</span>
    {retry && <button type="button" className="tools-text-button" onClick={retry}>重试</button>}
  </div>;
}
