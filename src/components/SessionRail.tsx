import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type ConversationCard } from '../conversations';
import { AgentMark } from './AgentMark';
import { Icon } from '../ui';
import { RAIL_TAB_PADDING, railTabsCompact } from '../session-rail-layout';
import './session-rail.css';

/**
 * B: the phone / iPad-portrait conversation strip. The current conversation is
 * wider and shows its title. If every tab fits, the rest show their titles
 * too; only when the row overflows do they fold into overlapping mark + tone
 * dot cards. The right end pins the always-visible new-conversation button;
 * the split indicator lives in the topbar's avatar stack instead of competing
 * with the tabs for width.
 */
export function SessionRail({ cards, activePanelId, closingId, creating, tablet, onSelectPanel, onCreateConversation }: {
  cards: ConversationCard[];
  activePanelId: string;
  closingId?: string;
  creating?: boolean;
  /** iPad portrait: wider tabs before the row has to collapse. */
  tablet: boolean;
  onSelectPanel: (panelId: string) => void;
  onCreateConversation: () => void;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  // Start from the viewport so a narrow row does not paint full-width tabs for
  // one frame before the measurement lands. The Scroll row is the page width
  // minus the fixed new-conversation action; the row's own padding is
  // subtracted below.
  const [underline, setUnderline] = useState<{ left: number; width: number }>();
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && railTabsCompact({
    count: cards.length,
    available: window.innerWidth - 44 - RAIL_TAB_PADDING,
    tablet,
  }));

  // Collapse only when the row cannot hold the normal widths; a resize (or a
  // rotation) brings the plain tabs back as soon as they fit again.
  useLayoutEffect(() => {
    const node = tabsRef.current;
    if (!node) return;
    const sync = () => setCompact(railTabsCompact({ count: cards.length, available: node.clientWidth - RAIL_TAB_PADDING, tablet }));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, [cards.length, tablet]);

  // Measure the current tab after every layout change; the indicator itself is
  // transformed, never resized, so the switch stays on the compositor.
  useLayoutEffect(() => {
    const measure = () => {
      const tab = activeRef.current;
      if (tab) setUnderline({ left: tab.offsetLeft, width: tab.offsetWidth });
    };
    measure();
    const observer = tabsRef.current ? new ResizeObserver(measure) : undefined;
    if (observer && tabsRef.current) observer.observe(tabsRef.current);
    return () => observer?.disconnect();
  }, [activePanelId, compact, cards.length]);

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
    const timer = window.setTimeout(scroll, 240);
    return () => window.clearTimeout(timer);
  }, [activePanelId, cards.length, compact]);

  return <>
    <div className={`conversation-tabs${compact ? ' is-compact' : ''}`} role="tablist" aria-label="对话" data-edge-swipe="ignore">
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
        {underline && <span className="conv-tab-underline" aria-hidden="true"
          style={{ transform: `translateX(${underline.left}px) scaleX(${underline.width})` }} />}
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
