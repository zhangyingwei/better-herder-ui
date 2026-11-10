import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Agent, BrowserPane, TerminalPane } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { isUnread, needsAttention } from '../unread';
import { mergePaneEntries, type ClosablePaneEntry, type PaneEntry } from '../panes';
import { Icon } from '../ui';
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
 * Phones see the panel's panes as a rail of cards under the navigation bar:
 * name on two lines, one line of state beneath, one tap to switch. A row of
 * equal-width tabs squeezed every name to four characters and put the close
 * button next to the switch target; the rail keeps the full name and moves
 * closing to a long press. Browser panes are read-only pages, and plain
 * terminal panes are interactive shells; both still close from that menu.
 */
export function AgentSwitcher({ agents, browsers = [], terminals = [], paneOrder = [], activeId, completionSeen, attentionSeen, closingId, onSelect, onCloseAgent, onClosePane }: {
  agents: Agent[];
  /** Already scoped to this panel; merged with the Agents in Herdr's pane order. */
  browsers?: BrowserPane[];
  terminals?: TerminalPane[];
  paneOrder?: string[];
  activeId: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  /** The pane whose close is in flight; its card waits instead of switching. */
  closingId?: string;
  onSelect: (id: string) => void;
  onCloseAgent: (agent: Agent) => void;
  onClosePane: (entry: ClosablePaneEntry) => void;
}) {
  const [menu, setMenu] = useState<PaneEntry>();
  const railRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const press = useRef<{ timer?: number; x: number; y: number; fired: boolean; moved: boolean }>({ x: 0, y: 0, fired: false, moved: false });
  // The sheet is a top-level overlay; system back must close it, not the app.
  useHistoryDismiss(!!menu, () => setMenu(undefined));
  const entries = mergePaneEntries(agents, browsers, terminals, paneOrder);
  // Keep the current card in sight without scrolling the page under it. A rail
  // that already shows it stays put, so opening a panel never starts mid-way.
  useEffect(() => {
    const card = activeRef.current, rail = railRef.current;
    if (!card || !rail) return;
    const left = card.offsetLeft, right = left + card.offsetWidth;
    if (left >= rail.scrollLeft && right <= rail.scrollLeft + rail.clientWidth) return;
    rail.scrollTo({ left: Math.max(0, left - (rail.clientWidth - card.offsetWidth) / 2), behavior: 'smooth' });
  }, [activeId]);
  // One pane needs no rail: the navigation title already names the conversation.
  if (entries.length < 2) return null;
  const active = entries.find(entry => entry.id === activeId) ?? entries[0];

  function startPress(event: React.PointerEvent, entry: PaneEntry) {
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
      setMenu(entry);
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
  function endPress(entry: PaneEntry) {
    const fired = press.current.fired, moved = press.current.moved;
    cancelPress();
    press.current.fired = false;
    if (fired || moved) return;
    onSelect(entry.id);
  }
  function cancelPress() { window.clearTimeout(press.current.timer); press.current.timer = undefined; }

  function renderAgent(entry: Extract<PaneEntry, { kind: 'agent' }>, current: boolean) {
    const agent = entry.agent;
    const attention = needsAttention(agent, attentionSeen);
    const unread = isUnread(agent, completionSeen);
    const state = cardState(agent, attention, unread);
    return <button key={agent.id} ref={current ? activeRef : undefined} type="button" role="tab" aria-selected={current}
      className={`agent-card${current ? ' is-active' : ''}`} title={`${KIND_LABELS[agent.kind] ?? agent.kind} · ${agent.name} · ${state.text}`}
      aria-label={`${KIND_LABELS[agent.kind] ?? agent.kind}，${agent.name}，${state.text}${current ? '，当前' : ''}。长按可关闭`}
      onPointerDown={event => startPress(event, entry)}
      onPointerUp={() => endPress(entry)} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
      onPointerMove={movePress}
      onContextMenu={event => { event.preventDefault(); setMenu(entry); }}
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
  }

  function closingState() {
    return <span className="agent-card-state is-closing">
      <span className="notice-spinner" role="status" aria-label="正在关闭" />
      <span className="agent-card-state-text">正在关闭…</span>
    </span>;
  }

  function renderBrowser(entry: Extract<PaneEntry, { kind: 'browser' }>, current: boolean) {
    const title = entry.browser.title || '浏览器分屏';
    const closing = entry.id === closingId;
    return <button key={entry.id} ref={current ? activeRef : undefined} type="button" role="tab" aria-selected={current}
      className={`agent-card${current ? ' is-active' : ''}${closing ? ' is-closing' : ''}`} title={`浏览器 · ${title}`}
      aria-busy={closing || undefined} disabled={closing}
      aria-label={closing ? `浏览器，${title}，正在关闭` : `浏览器，${title}，只读${current ? '，当前' : ''}。长按可关闭`}
      onPointerDown={event => startPress(event, entry)}
      onPointerUp={() => endPress(entry)} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
      onPointerMove={movePress}
      onContextMenu={event => { event.preventDefault(); setMenu(entry); }}
      onClick={event => { if (event.detail === 0) onSelect(entry.id); }}>
      <span className="agent-card-top">
        <span className="agent-card-kind" aria-hidden="true"><Icon name="browser" size={13} /></span>
        <span className="agent-card-name">{title}</span>
      </span>
      {closing ? closingState() : <span className="agent-card-state is-browser">
        <i className="agent-card-dot is-browser" aria-hidden="true" />
        <span className="agent-card-state-text">浏览器</span>
      </span>}
    </button>;
  }

  function renderTerminal(entry: Extract<PaneEntry, { kind: 'terminal' }>, current: boolean) {
    const title = entry.terminal.title || '终端';
    const closing = entry.id === closingId;
    return <button key={entry.id} ref={current ? activeRef : undefined} type="button" role="tab" aria-selected={current}
      className={`agent-card${current ? ' is-active' : ''}${closing ? ' is-closing' : ''}`} title={`终端 · ${title}`}
      aria-busy={closing || undefined} disabled={closing}
      aria-label={closing ? `终端，${title}，正在关闭` : `终端，${title}${current ? '，当前' : ''}。长按可关闭`}
      onPointerDown={event => startPress(event, entry)}
      onPointerUp={() => endPress(entry)} onPointerLeave={cancelPress} onPointerCancel={cancelPress}
      onPointerMove={movePress}
      onContextMenu={event => { event.preventDefault(); setMenu(entry); }}
      onClick={event => { if (event.detail === 0) onSelect(entry.id); }}>
      <span className="agent-card-top">
        <span className="agent-card-kind" aria-hidden="true"><Icon name="terminal" size={13} /></span>
        <span className="agent-card-name">{title}</span>
      </span>
      {closing ? closingState() : <span className="agent-card-state is-terminal">
        <i className="agent-card-dot is-terminal" aria-hidden="true" />
        <span className="agent-card-state-text">终端</span>
      </span>}
    </button>;
  }

  function entryTitle(entry: PaneEntry): string {
    if (entry.kind === 'agent') return entry.agent.name;
    return (entry.kind === 'browser' ? entry.browser.title : entry.terminal.title)
      || (entry.kind === 'browser' ? '浏览器分屏' : '终端');
  }

  return <>
    <div className="agent-rail" role="tablist" aria-label="分屏" ref={railRef}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = entries.findIndex(entry => entry.id === active.id);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + entries.length) % entries.length;
        onSelect(entries[next].id);
      }}>
      {entries.map(entry => entry.kind === 'agent'
        ? renderAgent(entry, entry.id === active.id)
        : entry.kind === 'browser'
          ? renderBrowser(entry, entry.id === active.id)
          : renderTerminal(entry, entry.id === active.id))}
    </div>
    {menu && createPortal(<>
      <button className="menu-scrim" aria-label="关闭分屏菜单" onClick={() => setMenu(undefined)} />
      <div className="project-menu agent-menu" role="menu" aria-label={`${entryTitle(menu)} 操作`}>
        <div className="action-sheet-group">
          <span className="action-sheet-title">{entryTitle(menu)}</span>
          {menu.kind === 'agent'
            ? <button role="menuitem" className="danger-text" onClick={() => { setMenu(undefined); onCloseAgent(menu.agent); }}>关闭 Agent</button>
            : <button role="menuitem" className="danger-text" onClick={() => { setMenu(undefined); onClosePane(menu); }}>{menu.kind === 'browser' ? '关闭浏览器分屏' : '关闭终端'}</button>}
        </div>
        <button className="action-sheet-cancel" role="menuitem" onClick={() => setMenu(undefined)}>取消</button>
      </div>
    </>, document.body)}
  </>;
}
