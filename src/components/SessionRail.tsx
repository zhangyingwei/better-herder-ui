import { useEffect, useRef, useState } from 'react';
import type { Panel } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { paneTone, type ConversationCard, type PaneTone } from '../conversations';
import type { PaneEntry } from '../panes';
import { AgentMark } from './AgentMark';
import { Icon, ListRow, Popover, Sheet } from '../ui';
import './session-rail.css';

const TONE_TEXT: Record<PaneTone, string> = {
  attention: '等待回答', running: '运行中', unread: '已完成未读', error: '出错', idle: '空闲',
};

function entryTitle(entry: PaneEntry): string {
  if (entry.kind === 'agent') return entry.agent.name;
  return (entry.kind === 'browser' ? entry.browser.title : entry.terminal.title)
    || (entry.kind === 'browser' ? '浏览器分屏' : '终端');
}

function entryMark(entry: PaneEntry) {
  if (entry.kind === 'agent') return <AgentMark kind={entry.agent.kind} size={11} />;
  return <Icon name={entry.kind === 'browser' ? 'browser' : 'terminal'} size={12} />;
}

function entryDetail(entry: PaneEntry, completionSeen: Record<string, number>, attentionSeen: Record<string, number>): string {
  if (entry.kind === 'browser') return '浏览器 · 只读';
  if (entry.kind === 'terminal') return '终端';
  const tone = paneTone(entry, completionSeen, attentionSeen);
  const base = `${KIND_LABELS[entry.agent.kind] ?? entry.agent.kind} · ${STATUS_TEXT[entry.agent.status]}`;
  return tone === 'attention' ? `${KIND_LABELS[entry.agent.kind] ?? entry.agent.kind} · 等待回答`
    : tone === 'unread' ? `${KIND_LABELS[entry.agent.kind] ?? entry.agent.kind} · 已完成未读`
    : base;
}

/**
 * The phone / iPad-portrait conversation rail (N1). Each card is a
 * conversation with its pane facepile; the card container is not a button:
 * the title switches conversations, the stack opens the pane list, and the
 * trailing `+` creates a split without leaving the current page.
 */
export function SessionRail({ cards, activePanelId, closingId, creating, canClose, completionSeen, attentionSeen, tablet, onSelectPanel, onSelectPane, onCreateConversation, onCreateSplit, onRequestClosePanel }: {
  cards: ConversationCard[];
  activePanelId: string;
  closingId?: string;
  creating?: boolean;
  /** A session keeps at least one conversation; the last one is closed with the session. */
  canClose: boolean;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  /** iPad portrait: anchor the pane list instead of presenting a bottom sheet. */
  tablet: boolean;
  onSelectPanel: (panelId: string) => void;
  onSelectPane: (panelId: string, paneId: string) => void;
  onCreateConversation: () => void;
  onCreateSplit: (panelId: string, trigger: HTMLElement) => void;
  onRequestClosePanel: (panel: Panel) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const press = useRef<{ timer?: number; x: number; y: number; fired: boolean }>({ x: 0, y: 0, fired: false });
  const [list, setList] = useState<{ panelId: string; anchor: HTMLElement }>();

  // Keep the current card in sight without scrolling the page under it.
  useEffect(() => {
    const card = activeRef.current, rail = railRef.current;
    if (!card || !rail) return;
    const left = card.offsetLeft, right = left + card.offsetWidth;
    if (left >= rail.scrollLeft && right <= rail.scrollLeft + rail.clientWidth) return;
    rail.scrollTo({ left: Math.max(0, left - (rail.clientWidth - card.offsetWidth) / 2), behavior: 'smooth' });
  }, [activePanelId, cards.length]);

  function startPress(event: React.PointerEvent, panel: Panel) {
    if (!canClose) return;
    press.current.x = event.clientX;
    press.current.y = event.clientY;
    press.current.fired = false;
    window.clearTimeout(press.current.timer);
    press.current.timer = window.setTimeout(() => {
      press.current.timer = undefined;
      press.current.fired = true;
      window.getSelection()?.removeAllRanges();
      onRequestClosePanel(panel);
    }, 520);
  }
  function movePress(event: React.PointerEvent) {
    if (!press.current.timer) return;
    if (Math.abs(event.clientX - press.current.x) > 8 || Math.abs(event.clientY - press.current.y) > 8) cancelPress();
  }
  function cancelPress() { window.clearTimeout(press.current.timer); press.current.timer = undefined; }
  function finishPress(): boolean {
    const fired = press.current.fired;
    cancelPress();
    press.current.fired = false;
    return fired;
  }
  function selectFromTitle(panelId: string) {
    if (!finishPress()) onSelectPanel(panelId);
  }
  function openPaneList(card: ConversationCard, anchor: HTMLElement) {
    if (!finishPress()) setList({ panelId: card.panel.id, anchor });
  }

  const listCard = list ? cards.find(card => card.panel.id === list.panelId) : undefined;
  const listBody = listCard && <div className="pane-list" role="list">
    {listCard.entries.map(entry => {
      const tone = paneTone(entry, completionSeen, attentionSeen);
      return <ListRow
        key={entry.id}
        role="menuitem"
        selected={entry.id === listCard.activePaneId}
        className="pane-list-row"
        minHeight={44}
        leading={entryMark(entry)}
        title={entryTitle(entry)}
        detail={entryDetail(entry, completionSeen, attentionSeen)}
        trailing={<span className="pane-list-status">
          <i className={`pane-dot is-${tone}`} aria-hidden="true" />
          {entry.id === listCard.activePaneId && <Icon name="check" size={13} />}
        </span>}
        onClick={() => { setList(undefined); onSelectPane(listCard.panel.id, entry.id); }}
      />;
    })}
  </div>;

  return <>
    <div ref={railRef} className="conversation-rail" role="tablist" aria-label="对话" data-edge-swipe="ignore">
      {cards.map(card => {
        const current = card.panel.id === activePanelId;
        const closing = card.panel.id === closingId;
        const state = card.attention ? '等待你的回答' : card.activity === 'running' ? '进行中' : card.unread ? '已完成未读' : '空闲';
        return <div key={card.panel.id} className={`rail-card${current ? ' is-active' : ''}${closing ? ' is-closing' : ''}`}>
          <button ref={current ? activeRef : undefined} type="button" role="tab" aria-selected={current}
            className="rail-card-title"
            aria-busy={closing || undefined}
            aria-label={`${card.panel.title}，${state}${current ? '，当前' : ''}${canClose ? '。长按可关闭' : ''}`}
            disabled={closing}
            onPointerDown={event => startPress(event, card.panel)}
            onPointerUp={cancelPress} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
            onPointerMove={movePress}
            onContextMenu={event => { if (!canClose) return; event.preventDefault(); onRequestClosePanel(card.panel); }}
            onClick={() => selectFromTitle(card.panel.id)}>
            <span className="rail-card-mark" aria-hidden="true">
              {card.primaryAgent ? <AgentMark kind={card.primaryAgent.kind} size={12} /> : <Icon name="terminal" size={12} />}
            </span>
            <span className="rail-card-name">{card.panel.title}</span>
            {card.attention && <i className="attention-dot" aria-hidden="true" />}
            {card.unread > 1 && <span className="unread-count" role="img" aria-label={`${card.unread} 个已完成未读`}>{card.unread}</span>}
            {!card.attention && card.unread === 1 && <i className="unread-dot" aria-hidden="true" />}
            <i className={`rail-card-dot is-${card.tone}`} aria-hidden="true" />
          </button>
          <div className="rail-card-panes">
            {card.entries.length > 0 ? <button type="button" className="pane-stack"
              aria-label={`查看 ${card.panel.title} 的 ${card.entries.length} 个分屏`}
              title={`查看 ${card.entries.length} 个分屏`}
              onPointerDown={event => startPress(event, card.panel)}
              onPointerUp={cancelPress} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
              onPointerMove={movePress}
              onContextMenu={event => { if (!canClose) return; event.preventDefault(); onRequestClosePanel(card.panel); }}
              onClick={event => openPaneList(card, event.currentTarget)}>
              {card.facepile.map(entry => {
                const tone = paneTone(entry, completionSeen, attentionSeen);
                return <span key={entry.id}
                  className={`pane-chip${entry.id === card.activePaneId ? ' is-active' : ''} is-${tone}`}
                  title={`${entryTitle(entry)} · ${TONE_TEXT[tone]}`}>
                  {entryMark(entry)}
                  <i className={`pane-dot is-${tone}`} aria-hidden="true" />
                </span>;
              })}
              {card.overflow > 0 && <span className="pane-more" aria-hidden="true">+{card.overflow}</span>}
            </button> : <span className="pane-stack is-empty" aria-hidden="true" />}
            <button type="button" className="pane-add" aria-label={`给 ${card.panel.title} 新建分屏`} title="新建分屏"
              onClick={event => onCreateSplit(card.panel.id, event.currentTarget)}>
              <Icon name="plus" size={13} />
            </button>
          </div>
        </div>;
      })}
      <button type="button" className="rail-new-card" aria-label="新建对话" title="新建对话" disabled={creating} onClick={onCreateConversation}>
        {creating ? <span className="notice-spinner" role="status" aria-label="正在新建对话" /> : <><Icon name="plus" size={18} /><span>新建对话</span></>}
      </button>
    </div>
    {listCard && (tablet
      ? <Popover open mobile={false} anchor={list?.anchor ?? null} onClose={() => setList(undefined)} title="分屏" initialFocus="self">{listBody}</Popover>
      : <Sheet open onClose={() => setList(undefined)} title="分屏" navAction="cancel" mobile>{listBody}</Sheet>)}
  </>;
}
