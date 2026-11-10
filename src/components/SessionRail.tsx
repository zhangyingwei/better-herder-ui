import { useEffect, useRef } from 'react';
import { type ConversationCard } from '../conversations';
import { AgentMark } from './AgentMark';
import { Icon } from '../ui';
import './session-rail.css';

/**
 * B: the phone / iPad-portrait conversation strip. Each conversation is an
 * overlapping tab: only the current one is expanded with its title, the rest
 * show their Agent mark and tone dot. The right end pins the always-visible
 * new-conversation button; the split indicator lives in the topbar's avatar
 * stack instead of competing with the tabs for width.
 */
export function SessionRail({ cards, activePanelId, closingId, creating, onSelectPanel, onCreateConversation }: {
  cards: ConversationCard[];
  activePanelId: string;
  closingId?: string;
  creating?: boolean;
  onSelectPanel: (panelId: string) => void;
  onCreateConversation: () => void;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  // Keep the current tab in sight without scrolling the page under the strip.
  // A width transition is still running when this effect fires, so measure
  // after it settles.
  useEffect(() => {
    const tab = activeRef.current, strip = tabsRef.current;
    if (!tab || !strip) return;
    const scroll = () => {
      const left = tab.offsetLeft, right = left + tab.offsetWidth;
      if (left >= strip.scrollLeft && right <= strip.scrollLeft + strip.clientWidth) return;
      strip.scrollTo({ left: Math.max(0, left - (strip.clientWidth - tab.offsetWidth) / 2), behavior: 'smooth' });
    };
    const timer = window.setTimeout(scroll, 220);
    return () => window.clearTimeout(timer);
  }, [activePanelId, cards.length]);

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
        <button type="button" className="conv-new" aria-label="新建对话" title="新建对话"
          aria-busy={creating || undefined} disabled={creating} onClick={onCreateConversation}>
          {creating ? <span className="notice-spinner" role="status" aria-label="正在新建对话" /> : <Icon name="plus" size={19} />}
        </button>
      </div>
    </div>
  </>;
}
