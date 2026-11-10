import type { RestoreOutcomeNotice } from '../archive';
import { Icon } from '../ui';
import { InlineNotice } from './Notices';

/**
 * The result of a restore sits in the sidebar instead of the error-only top
 * banner: it can carry a caveat ("empty sessions, not the old conversations")
 * that the user should be able to read and dismiss at their own pace.
 */
export function RestoreNotice({ notice, onDismiss }: { notice: RestoreOutcomeNotice; onDismiss: () => void }) {
  return <div className="restore-outcome">
    <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice>
    <button type="button" className="restore-outcome-close" aria-label="关闭恢复提示" title="关闭恢复提示" onClick={onDismiss}><Icon name="close" size={12} /></button>
  </div>;
}
