import { useEffect, useRef, useState } from 'react';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { paneTone, type ConversationCard, type PaneTone } from '../conversations';
import type { PaneEntry } from '../panes';
import { AgentMark } from './AgentMark';
import { Icon, ListRow, Popover, Sheet } from '../ui';
import './split-stack.css';

const TONE_TEXT: Record<PaneTone, string> = {
  attention: '等待回答', running: '运行中', unread: '已完成未读', error: '出错', idle: '空闲',
};

/** How many avatars stay legible in the topbar; the rest fold into `+N`. */
const VISIBLE_AVATARS = 3;

function entryTitle(entry: PaneEntry): string {
  if (entry.kind === 'agent') return entry.agent.name;
  return (entry.kind === 'browser' ? entry.browser.title : entry.terminal.title)
    || (entry.kind === 'browser' ? '浏览器分屏' : '终端');
}

function entryMark(entry: PaneEntry, size: number) {
  if (entry.kind === 'agent') return <AgentMark kind={entry.agent.kind} size={size} />;
  return <Icon name={entry.kind === 'browser' ? 'browser' : 'terminal'} size={size - 1} />;
}

function entryDetail(entry: PaneEntry, completionSeen: Record<string, number>, attentionSeen: Record<string, number>): string {
  if (entry.kind === 'browser') return '浏览器 · 只读';
  if (entry.kind === 'terminal') return '终端';
  const tone = paneTone(entry, completionSeen, attentionSeen);
  const kind = KIND_LABELS[entry.agent.kind] ?? entry.agent.kind;
  return tone === 'attention' ? `${kind} · 等待回答`
    : tone === 'unread' ? `${kind} · 已完成未读`
    : `${kind} · ${STATUS_TEXT[entry.agent.status]}`;
}

/**
 * The phone split indicator: one overlapping avatar per pane in the topbar's
 * right cluster (agent mark inside, tone on the corner dot). The whole stack is
 * one target: tapping it opens the pane sheet, where a pane is switched or a
 * new split is started. Keeping this out of the conversation strip gives the
 * conversation tabs their full width.
 */
export function SplitStack({ card, tablet, completionSeen, attentionSeen, onSelectPane, onCreateSplit }: {
  card: ConversationCard;
  /** iPad portrait: anchor the pane sheet instead of presenting a bottom sheet. */
  tablet: boolean;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  onSelectPane: (paneId: string) => void;
  onCreateSplit: (anchor: HTMLElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const [countAtOpen, setCountAtOpen] = useState<number>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const entries = card.entries;
  const activeId = card.activePaneId;
  // Lead with the pane the conversation is showing, then keep the rest in
  // Herdr's pane order. Only the first few avatars stay legible.
  const ordered = card.activeEntry
    ? [card.activeEntry, ...entries.filter(entry => entry.id !== card.activeEntry!.id)]
    : entries;
  const visible = ordered.slice(0, VISIBLE_AVATARS);
  const overflow = Math.max(0, ordered.length - VISIBLE_AVATARS);
  const count = entries.length;

  // Switching conversations invalidates the sheet under the old tab.
  useEffect(() => { setOpen(false); setCountAtOpen(undefined); }, [card.panel.id]);

  // Keep the sheet mounted under SplitMenu; a pane actually landing in the
  // list dismisses it. Closing it before the menu would leave the history
  // engine with two entries to pop for one action.
  useEffect(() => {
    if (!open || countAtOpen === undefined || count === countAtOpen) return;
    setOpen(false);
    setCountAtOpen(undefined);
  }, [count, countAtOpen, open]);

  function openSheet() {
    if (open) {
      setOpen(false);
      setCountAtOpen(undefined);
      return;
    }
    setCountAtOpen(count);
    setOpen(true);
  }

  const sheetBody = <div className="pane-sheet">
    <p className="pane-sheet-sub">{card.panel.title} · 固定左右分屏</p>
    <button type="button" className="pane-sheet-add" onClick={() => {
      const anchor = triggerRef.current;
      if (anchor) onCreateSplit(anchor);
    }}>
      <span className="pane-sheet-plus" aria-hidden="true"><Icon name="plus" size={15} /></span>
      <span className="pane-sheet-add-copy"><b>新建分屏</b><small>Claude Code / Codex / Pi · 选择 Agent</small></span>
      <span className="pane-sheet-chev" aria-hidden="true">›</span>
    </button>
    <div className="pane-sheet-label">当前分屏</div>
    {entries.length === 0
      ? <p className="pane-sheet-empty">这个对话还没有分屏。</p>
      : <div className="pane-list" role="list">
        {entries.map(entry => {
          const tone = paneTone(entry, completionSeen, attentionSeen);
          return <ListRow
            key={entry.id}
            role="menuitem"
            selected={entry.id === activeId}
            className="pane-list-row"
            minHeight={44}
            leading={entryMark(entry, 13)}
            title={entryTitle(entry)}
            detail={entryDetail(entry, completionSeen, attentionSeen)}
            trailing={<span className="pane-list-status">
              <i className={`pane-dot is-${tone}`} aria-hidden="true" />
              {entry.id === activeId && <Icon name="check" size={13} />}
            </span>}
            onClick={() => { setOpen(false); setCountAtOpen(undefined); onSelectPane(entry.id); }}
          />;
        })}
      </div>}
  </div>;

  return <>
    <button ref={triggerRef} type="button" className="split-stack"
      aria-label={count === 0 ? '新建分屏' : `分屏：${count} 个，切换或新建`}
      aria-haspopup="dialog" aria-expanded={open}
      onClick={openSheet}>
      {visible.length === 0
        ? <span className="split-avatar is-add" aria-hidden="true"><Icon name="plus" size={12} /></span>
        : visible.map(entry => {
          const tone = paneTone(entry, completionSeen, attentionSeen);
          return <span key={entry.id}
            className={`split-avatar is-${tone}${entry.id === activeId ? ' is-active' : ''}`}
            title={`${entryTitle(entry)} · ${TONE_TEXT[tone]}`} aria-hidden="true">
            {entryMark(entry, 14)}
            <i className="split-avatar-status" />
          </span>;
        })}
      {overflow > 0 && <span className="split-avatar-more" aria-hidden="true">+{overflow}</span>}
    </button>
    {open && (tablet
      ? <Popover open mobile={false} anchor={triggerRef.current} align="end" onClose={() => { setOpen(false); setCountAtOpen(undefined); }} title="分屏" initialFocus="self">{sheetBody}</Popover>
      : <Sheet open onClose={() => { setOpen(false); setCountAtOpen(undefined); }} title="分屏" navAction="cancel" mobile>{sheetBody}</Sheet>)}
  </>;
}
