import { useEffect, useRef, useState } from 'react';
import type { Agent } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { paneTone, type ConversationCard, type PaneTone } from '../conversations';
import type { ClosablePaneEntry, PaneEntry } from '../panes';
import { AgentMark } from './AgentMark';
import { StatusMark } from './StatusMark';
import { Icon, ListRow, Popover, Sheet } from '../ui';
import './split-stack.css';

const TONE_TEXT: Record<PaneTone, string> = {
  attention: '等待回答', running: '运行中', unread: '已完成未读', error: '出错', idle: '空闲',
};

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
export function SplitStack({ card, tablet, completionSeen, attentionSeen, onSelectPane, onCreateSplit, onCloseAgent, onClosePane }: {
  card: ConversationCard;
  /** iPad portrait: anchor the pane sheet instead of presenting a bottom sheet. */
  tablet: boolean;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  onSelectPane: (paneId: string) => void;
  onCreateSplit: (anchor: HTMLElement) => void;
  onCloseAgent: (agent: Agent) => void;
  onClosePane: (entry: ClosablePaneEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const [countAtOpen, setCountAtOpen] = useState<number>();
  const addRef = useRef<HTMLButtonElement>(null);
  const entries = card.entries;
  const activeId = card.activePaneId;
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

  /** The sheet gets out of the way first; the app's existing confirmation takes over. */
  function closeEntry(entry: PaneEntry) {
    setOpen(false);
    setCountAtOpen(undefined);
    if (entry.kind === 'agent') onCloseAgent(entry.agent);
    else onClosePane(entry);
  }

  const sheetBody = <div className="pane-sheet">
    <p className="pane-sheet-sub">{card.panel.title} · 固定左右分屏</p>
    <button type="button" className="pane-sheet-add" onClick={() => {
      const anchor = addRef.current;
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
          return <div key={entry.id} className="pane-list-row-shell" role="listitem">
            <ListRow
              role="menuitem"
              selected={entry.id === activeId}
              aria-current={entry.id === activeId ? 'true' : undefined}
              className="pane-list-row"
              minHeight={44}
              leading={entryMark(entry, 13)}
              title={entryTitle(entry)}
              detail={entryDetail(entry, completionSeen, attentionSeen)}
              trailing={<span className="pane-list-status">
                <StatusMark tone={tone} size="sm" />
              </span>}
              onClick={() => { setOpen(false); setCountAtOpen(undefined); onSelectPane(entry.id); }}
            />
            <button type="button" className="pane-row-close" aria-label={`关闭「${entryTitle(entry)}」分屏`} title="关闭分屏" onClick={() => closeEntry(entry)}>
              <Icon name="close" size={13} />
            </button>
          </div>;
        })}
      </div>}
  </div>;

  return <>
    <div className="split-stack" role="toolbar" aria-label="分屏" data-tab-swipe="ignore">
      {entries.map(entry => {
        const tone = paneTone(entry, completionSeen, attentionSeen);
        const active = entry.id === activeId;
        return <button key={entry.id} type="button"
          className={`split-avatar is-${tone}${active ? ' is-active' : ''}`}
          title={`${entryTitle(entry)} · ${TONE_TEXT[tone]}`}
          aria-label={`${entryTitle(entry)}，${TONE_TEXT[tone]}${active ? '，当前分屏' : ''}`}
          aria-current={active || undefined}
          onClick={() => onSelectPane(entry.id)}>
          <span className="split-avatar-face" aria-hidden="true">
            {entryMark(entry, 14)}
            <i className="split-avatar-status" />
          </span>
        </button>;
      })}
      <button ref={addRef} type="button" className="split-add" title="新建或管理分屏" aria-label="新建或管理分屏" aria-haspopup="dialog" aria-expanded={open} onClick={openSheet}>
        <span className="split-add-face" aria-hidden="true"><Icon name="plus" size={12} /></span>
      </button>
    </div>
    {open && (tablet
      ? <Popover open mobile={false} anchor={addRef.current} align="end" onClose={() => { setOpen(false); setCountAtOpen(undefined); }} title="分屏" initialFocus="self">{sheetBody}</Popover>
      : <Sheet open onClose={() => { setOpen(false); setCountAtOpen(undefined); }} title="分屏" navAction="cancel" mobile>{sheetBody}</Sheet>)}
  </>;
}
