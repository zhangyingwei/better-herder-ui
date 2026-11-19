import type { Agent, AgentCapability } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { AgentMark } from './AgentMark';
import { Icon, ListRow, Overlay, Popover, Sheet } from '../ui';
import './split-menu.css';

const KINDS: Agent['kind'][] = ['claude', 'codex', 'pi', 'omp'];

/**
 * The one split menu for every layout: the topbar `+` opens the old centred
 * dialog on desktop/iPad landscape, the rail's split `+` anchors a popover on
 * iPad portrait, and phones use the bottom sheet. Splits are always
 * left/right (Herdr's `pane.split` right), so there is no direction choice;
 * the browser is not created here.
 */
export function SplitMenu({ dialog = false, popover, anchor, title, paneCount, capabilities, busyKind, error, onChoose, onClose }: {
  /** Topbar entry: the previous centred dialog instead of an anchored popover. */
  dialog?: boolean;
  /** Desktop and iPad portrait anchor a popover; phones use the bottom sheet. */
  popover: boolean;
  anchor?: HTMLElement | null;
  title: string;
  paneCount: number;
  capabilities: AgentCapability[];
  busyKind?: Agent['kind'] | null;
  error?: string;
  onChoose: (kind: Agent['kind']) => void;
  onClose: () => void;
}) {
  const body = <div className="split-menu" role="list">
    <p className="split-menu-sub">{title} · 固定左右分屏</p>
    {KINDS.map(kind => {
      const cap = capabilities.find(item => item.kind === kind);
      const launching = busyKind === kind;
      const disabled = Boolean(busyKind) || !cap?.available;
      return <ListRow
        key={kind}
        role="menuitem"
        disabled={disabled}
        className="split-menu-row"
        minHeight={44}
        leading={<span className={`agent-choice-mark ${kind}`}><AgentMark kind={kind} size={20} /></span>}
        title={<strong>{KIND_LABELS[kind] ?? kind}</strong>}
        detail={<small>{launching ? '正在启动…' : !cap ? '检测中…' : !cap.available ? cap.reason || '当前不可用' : 'Agent'}</small>}
        trailing={<span>{launching ? <span className="notice-spinner" role="status" aria-label={`正在启动 ${KIND_LABELS[kind] ?? kind}`} /> : '→'}</span>}
        onClick={() => onChoose(kind)}
      />;
    })}
    <div className="split-menu-sep" role="presentation" />
    <ListRow
      role="menuitem"
      disabled
      className="split-menu-row"
      minHeight={44}
      leading={<span className="agent-choice-mark"><Icon name="terminal" size={20} /></span>}
      title={<strong>新建终端</strong>}
      detail={<small>Shell · 暂不可用</small>}
    />
    <ListRow
      role="menuitem"
      disabled
      className="split-menu-row"
      minHeight={44}
      leading={<span className="agent-choice-mark"><Icon name="browser" size={20} /></span>}
      title={<strong>浏览器</strong>}
      detail={<small>由 Agent 打开 terminal-browser</small>}
    />
    {paneCount >= 3 && <p className="split-menu-note">当前对话已有 {paneCount} 个分屏；新增后每个 pane 会更窄，屏幕解析可能降级。</p>}
    {error && <p className="inline-error split-menu-error" role="alert">{error}</p>}
  </div>;

  if (dialog) return <Overlay open title="新建分屏" onClose={onClose} initialFocus="self">{body}</Overlay>;
  return popover
    ? <Popover open mobile={false} anchor={anchor ?? null} onClose={onClose} title="新建分屏" width={280} initialFocus="self">{body}</Popover>
    : <Sheet open onClose={onClose} title="新建分屏" navAction="cancel" mobile>{body}</Sheet>;
}
