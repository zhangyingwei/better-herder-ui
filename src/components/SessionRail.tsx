import { useEffect, useRef, useState } from 'react';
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
 * B: the phone / iPad-portrait conversation strip. Each conversation is a
 * 48px tab; the right end pins the current conversation's split button (the
 * sheet switches panes and starts a new split) and a new-conversation `+`.
 * Closing and renaming live in the topbar ⋯, not here.
 */
export function SessionRail({ cards, activePanelId, closingId, creating, completionSeen, attentionSeen, tablet, onSelectPanel, onSelectPane, onCreateConversation, onCreateSplit }: {
  cards: ConversationCard[];
  activePanelId: string;
  closingId?: string;
  creating?: boolean;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  /** iPad portrait: anchor the pane sheet instead of presenting a bottom sheet. */
  tablet: boolean;
  onSelectPanel: (panelId: string) => void;
  onSelectPane: (panelId: string, paneId: string) => void;
  onCreateConversation: () => void;
  onCreateSplit: (panelId: string, trigger: HTMLElement) => void;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [list, setList] = useState<{ panelId: string; anchor: HTMLElement }>();

  // Switching conversations invalidates the pane sheet under the old tab.
  useEffect(() => { setList(undefined); }, [activePanelId]);

  // Keep the current tab in sight without scrolling the page under the strip.
  useEffect(() => {
    const tab = activeRef.current, strip = tabsRef.current;
    if (!tab || !strip) return;
    const left = tab.offsetLeft, right = left + tab.offsetWidth;
    if (left >= strip.scrollLeft && right <= strip.scrollLeft + strip.clientWidth) return;
    strip.scrollTo({ left: Math.max(0, left - (strip.clientWidth - tab.offsetWidth) / 2), behavior: 'smooth' });
  }, [activePanelId, cards.length]);

  const activeCard = cards.find(card => card.panel.id === activePanelId);
  const listCard = list ? cards.find(card => card.panel.id === list.panelId) : undefined;
  const splitChips = activeCard ? activeCard.facepile.slice(0, 2) : [];

  // The split sheet stays mounted under SplitMenu: closing it in the same tick
  // would pop the conversation page's own history entry (the page fell back to
  // the project list). Only a pane landing in the list dismisses it; cancelling
  // SplitMenu leaves it open for another pick or a cancel.
  const paneCount = listCard?.entries.length;
  const paneCountRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (paneCount === undefined) { paneCountRef.current = undefined; return; }
    if (paneCountRef.current === undefined) { paneCountRef.current = paneCount; return; }
    if (paneCount !== paneCountRef.current) {
      paneCountRef.current = paneCount;
      setList(undefined);
    }
  }, [paneCount]);

  const sheetBody = listCard && <div className="pane-sheet">
    <p className="pane-sheet-sub">{listCard.panel.title} · 固定左右分屏</p>
    <button type="button" className="pane-sheet-add" onClick={() => {
      const anchor = list?.anchor;
      if (!anchor) return;
      // Keep this sheet open under SplitMenu; the paneCount effect closes it
      // once a split actually lands.
      onCreateSplit(listCard.panel.id, anchor);
    }}>
      <span className="pane-sheet-plus" aria-hidden="true"><Icon name="plus" size={15} /></span>
      <span className="pane-sheet-add-copy"><b>新建分屏</b><small>Claude Code / Codex / Pi · 选择 Agent</small></span>
      <span className="pane-sheet-chev" aria-hidden="true">›</span>
    </button>
    <div className="pane-sheet-label">当前分屏</div>
    {listCard.entries.length === 0
      ? <p className="pane-sheet-empty">这个对话还没有分屏。</p>
      : <div className="pane-list" role="list">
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
      </div>}
  </div>;

  return <>
    <div className="conversation-tabs" role="tablist" aria-label="对话" data-edge-swipe="ignore">
      <div ref={tabsRef} className="conv-tabs-scroll">
        {cards.map(card => {
          const current = card.panel.id === activePanelId;
          const closing = card.panel.id === closingId;
          const state = card.attention ? '等待你的回答' : card.activity === 'running' ? '进行中' : card.unread ? '已完成未读' : '空闲';
          return <button key={card.panel.id} ref={current ? activeRef : undefined} type="button" role="tab"
            aria-selected={current}
            className={`conv-tab${current ? ' is-active' : ''}${closing ? ' is-closing' : ''}`}
            aria-busy={closing || undefined}
            aria-label={`${card.panel.title}，${state}${current ? '，当前' : ''}`}
            disabled={closing}
            onClick={() => onSelectPanel(card.panel.id)}>
            <span className="conv-tab-mark" aria-hidden="true">
              {card.primaryAgent ? <AgentMark kind={card.primaryAgent.kind} size={12} /> : <Icon name="terminal" size={12} />}
            </span>
            <span className="conv-tab-name">{card.panel.title}</span>
            {card.attention && <i className="attention-dot" aria-hidden="true" />}
            {card.unread > 1 && <span className="unread-count" role="img" aria-label={`${card.unread} 个已完成未读`}>{card.unread}</span>}
            {!card.attention && card.unread === 1 && <i className="unread-dot" aria-hidden="true" />}
            <i className={`conv-tab-dot is-${card.tone}`} aria-hidden="true" />
          </button>;
        })}
      </div>
      <div className="conversation-tabs-actions">
        <button type="button" className="conv-pane-btn"
          aria-label={`分屏：${activeCard?.entries.length ?? 0} 个，切换或新建`}
          aria-expanded={Boolean(listCard)}
          disabled={!activeCard}
          onClick={event => { if (activeCard) setList({ panelId: activeCard.panel.id, anchor: event.currentTarget }); }}>
          {activeCard && splitChips.length > 0 ? splitChips.map(entry => {
            const tone = paneTone(entry, completionSeen, attentionSeen);
            return <span key={entry.id}
              className={`conv-pane-chip${entry.id === activeCard.activePaneId ? ' is-active' : ''} is-${tone}`}
              title={`${entryTitle(entry)} · ${TONE_TEXT[tone]}`} aria-hidden="true">
              {entryMark(entry)}
            </span>;
          }) : <span className="conv-pane-empty" aria-hidden="true" />}
          <span className="conv-pane-plus" aria-hidden="true"><Icon name="plus" size={8} /></span>
        </button>
        <button type="button" className="conv-new" aria-label="新建对话" title="新建对话"
          aria-busy={creating || undefined} disabled={creating} onClick={onCreateConversation}>
          {creating ? <span className="notice-spinner" role="status" aria-label="正在新建对话" /> : <Icon name="plus" size={19} />}
        </button>
      </div>
    </div>
    {listCard && (tablet
      ? <Popover open mobile={false} anchor={list?.anchor ?? null} align="end" onClose={() => setList(undefined)} title="分屏" initialFocus="self">{sheetBody}</Popover>
      : <Sheet open onClose={() => setList(undefined)} title="分屏" navAction="cancel" mobile>{sheetBody}</Sheet>)}
  </>;
}
