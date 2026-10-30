import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Agent } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { isUnread, needsAttention } from '../unread';
import { useHistoryDismiss } from '../use-history-dismiss';
import { AgentMark } from './AgentMark';
import './agent-switcher.css';

/** The line under each name: what this Agent is doing right now, in words. */
function cardState(agent: Agent, attention: boolean, unread: boolean): { text: string; tone: string } {
  if (attention) return { text: '等待你的回答', tone: 'attention' };
  if (unread) return { text: '已完成 · 未读', tone: 'unread' };
  return { text: STATUS_TEXT[agent.status], tone: agent.status };
}

/**
 * Phones see the panel's Agents as a rail of cards under the navigation bar: name
 * on two lines, one line of state beneath, one tap to switch. A row of equal-width
 * tabs squeezed every name to four characters and put the close button next to the
 * switch target; the rail keeps the full name and moves closing to a long press.
 */
export function AgentSwitcher({ agents, activeId, completionSeen, attentionSeen, onSelect, onCloseAgent }: {
  agents: Agent[];
  activeId: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  onSelect: (id: string) => void;
  onCloseAgent: (agent: Agent) => void;
}) {
  const [menu, setMenu] = useState<Agent>();
  const railRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const press = useRef<{ timer?: number; x: number; y: number; fired: boolean; moved: boolean }>({ x: 0, y: 0, fired: false, moved: false });
  // The sheet is a top-level overlay; system back must close it, not the app.
  useHistoryDismiss(!!menu, () => setMenu(undefined));
  // Keep the current card in sight without scrolling the page under it. A rail
  // that already shows it stays put, so opening a panel never starts mid-way.
  useEffect(() => {
    const card = activeRef.current, rail = railRef.current;
    if (!card || !rail) return;
    const left = card.offsetLeft, right = left + card.offsetWidth;
    if (left >= rail.scrollLeft && right <= rail.scrollLeft + rail.clientWidth) return;
    rail.scrollTo({ left: Math.max(0, left - (rail.clientWidth - card.offsetWidth) / 2), behavior: 'smooth' });
  }, [activeId]);
  // One Agent needs no rail: the navigation title already names the conversation.
  if (agents.length < 2) return null;
  const active = agents.find(agent => agent.id === activeId) ?? agents[0];

  function startPress(event: React.PointerEvent, agent: Agent) {
    // Take the gesture before the browser does: a long press must open the menu
    // instead of starting a text selection or the iOS callout, and it starts
    // sooner than the 520ms timer. The card decides on release whether this was
    // a tap or a long press, so no click is needed.
    event.preventDefault();
    press.current.x = event.clientX;
    press.current.y = event.clientY;
    press.current.fired = false;
    press.current.moved = false;
    window.clearTimeout(press.current.timer);
    press.current.timer = window.setTimeout(() => {
      press.current.timer = undefined;
      press.current.fired = true;
      // Anything the browser had already selected under the finger is dropped.
      window.getSelection()?.removeAllRanges();
      setMenu(agent);
    }, 520);
  }
  function movePress(event: React.PointerEvent) {
    if (!press.current.timer) return;
    if (Math.abs(event.clientX - press.current.x) > 8 || Math.abs(event.clientY - press.current.y) > 8) {
      // The rail pans instead of selecting.
      press.current.moved = true;
      cancelPress();
    }
  }
  function endPress(agent: Agent) {
    const fired = press.current.fired, moved = press.current.moved;
    cancelPress();
    press.current.fired = false;
    if (fired || moved) return;
    onSelect(agent.id);
  }
  function cancelPress() { window.clearTimeout(press.current.timer); press.current.timer = undefined; }

  return <>
    <div className="agent-rail" role="tablist" aria-label="Agent" ref={railRef}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = agents.findIndex(agent => agent.id === active.id);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? agents.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + agents.length) % agents.length;
        onSelect(agents[next].id);
      }}>
      {agents.map(agent => {
        const attention = needsAttention(agent, attentionSeen);
        const unread = isUnread(agent, completionSeen);
        const state = cardState(agent, attention, unread);
        const current = agent.id === active.id;
        return <button key={agent.id} ref={current ? activeRef : undefined} type="button" role="tab" aria-selected={current}
          className={`agent-card${current ? ' is-active' : ''}`} title={`${KIND_LABELS[agent.kind] ?? agent.kind} · ${agent.name} · ${state.text}`}
          aria-label={`${KIND_LABELS[agent.kind] ?? agent.kind}，${agent.name}，${state.text}${current ? '，当前' : ''}。长按可关闭`}
          onPointerDown={event => startPress(event, agent)}
          onPointerUp={() => endPress(agent)} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
          onPointerMove={movePress}
          onContextMenu={event => { event.preventDefault(); setMenu(agent); }}
          onClick={event => { if (event.detail === 0) onSelect(agent.id); }}>
          <span className="agent-card-top">
            <span className="agent-card-kind" aria-hidden="true"><AgentMark kind={agent.kind} size={13} /></span>
            <span className="agent-card-name">{agent.name}</span>
          </span>
          <span className={`agent-card-state is-${state.tone}`}>
            <i className={`agent-card-dot is-${state.tone}`} aria-hidden="true" />
            <span className="agent-card-state-text">{state.text}</span>
          </span>
        </button>;
      })}
    </div>
    {menu && createPortal(<>
      <button className="menu-scrim" aria-label="关闭 Agent 菜单" onClick={() => setMenu(undefined)} />
      <div className="project-menu agent-menu" role="menu" aria-label={`${menu.name} 操作`}>
        <div className="action-sheet-group">
          <span className="action-sheet-title">{menu.name}</span>
          <button role="menuitem" className="danger-text" onClick={() => { setMenu(undefined); onCloseAgent(menu); }}>关闭 Agent</button>
        </div>
        <button className="action-sheet-cancel" role="menuitem" onClick={() => setMenu(undefined)}>取消</button>
      </div>
    </>, document.body)}
  </>;
}
