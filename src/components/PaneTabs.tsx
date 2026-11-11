import type { Agent } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { isUnread, needsAttention } from '../unread';
import type { PaneEntry, ClosablePaneEntry } from '../panes';
import { Icon } from '../ui';
import { AgentMark } from './AgentMark';
import { StatusMark, type StatusMarkTone } from './StatusMark';
import './pane-tabs.css';

/**
 * The desktop tab row for a conversation with more than one pane: Agents,
 * plain terminals and read-only browser panes in Herdr's pane order.
 * Conversation navigation lives in the sidebar and the topbar `+` adds a
 * split, so this row only switches panes. A browser tab adds the globe and the
 * read-only chip, a terminal tab adds the prompt icon, and every tab can be
 * closed.
 */
export function PaneTabs({ panes, activeId, completionSeen, attentionSeen, closingId, onSelect, onCloseAgent, onClosePane }: {
  panes: PaneEntry[];
  activeId: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  /** The pane whose close is in flight; its tab waits instead of switching. */
  closingId?: string;
  onSelect: (id: string) => void;
  onCloseAgent: (agent: Agent) => void;
  onClosePane: (entry: ClosablePaneEntry) => void;
}) {
  /** The × slot becomes a spinner once the pane is on its way out. */
  function closeControl(entry: PaneEntry, title: string, closing: boolean) {
    if (closing) return <span className="agent-tab-close is-closing" role="status" aria-label="正在关闭"><span className="notice-spinner" /></span>;
    return <button type="button" className="agent-tab-close" aria-label={`关闭 ${title} 标签页`} title="关闭标签页" onClick={() => entry.kind === 'agent' ? onCloseAgent(entry.agent) : onClosePane(entry)}><Icon name="close" size={11} /></button>;
  }
  return <div className="tab-row pane-row">
    <div className="agent-tabs" role="tablist" aria-label="分屏" data-edge-swipe="ignore">
      {panes.map(entry => {
      const current = entry.id === activeId;
      const closing = entry.id === closingId;
      if (entry.kind === 'browser') {
        const title = entry.browser.title || '浏览器分屏';
        return <div key={entry.id} className={`agent-tab${current ? ' active' : ''}${closing ? ' is-closing' : ''}`} role="presentation">
          <button type="button" role="tab" aria-selected={current} aria-busy={closing || undefined} disabled={closing} aria-label={`浏览器：${title}，只读镜像`} title={`浏览器 · ${title}`} className="agent-tab-switch" onClick={() => onSelect(entry.id)}>
            <span className="agent-kind" aria-hidden="true"><Icon name="browser" size={14} /></span>
            <span className="agent-tab-name">{title}</span>
            <span className="readonly-chip">只读</span>
          </button>
          {closeControl(entry, title, closing)}
        </div>;
      }
      if (entry.kind === 'terminal') {
        const title = entry.terminal.title || '终端';
        return <div key={entry.id} className={`agent-tab${current ? ' active' : ''}${closing ? ' is-closing' : ''}`} role="presentation">
          <button type="button" role="tab" aria-selected={current} aria-busy={closing || undefined} disabled={closing} aria-label={`终端：${title}`} title={`终端 · ${title}`} className="agent-tab-switch" onClick={() => onSelect(entry.id)}>
            <span className="agent-kind" aria-hidden="true"><Icon name="terminal" size={14} /></span>
            <span className="agent-tab-name">{title}</span>
          </button>
          {closeControl(entry, title, closing)}
        </div>;
      }
      const agent = entry.agent;
      const unread = isUnread(agent, completionSeen);
      const attention = needsAttention(agent, attentionSeen);
      // Waiting beats working, working beats an older unread completion.
      const markTone: StatusMarkTone = attention ? 'attention'
        : agent.status === 'running' ? 'running'
        : agent.status === 'queued' ? 'attention'
        : agent.status === 'error' ? 'error'
        : unread ? 'unread'
        : agent.status === 'done' ? 'done'
        : 'idle';
      const label = [STATUS_TEXT[agent.status], unread ? '未读' : '', attention ? '等待你的回答' : ''].filter(Boolean).join('，');
      return <div key={agent.id} className={`agent-tab${current ? ' active' : ''}${closing ? ' is-closing' : ''}`} role="presentation">
        <button id={`agent-${agent.id}`} role="tab" aria-selected={current} aria-busy={closing || undefined} disabled={closing} aria-label={`${KIND_LABELS[agent.kind] ?? agent.kind}：${agent.name}，${label}`} title={`${KIND_LABELS[agent.kind] ?? agent.kind} · ${agent.name} · ${label}`} className="agent-tab-switch" onClick={() => onSelect(agent.id)}>
          <span className="agent-kind" aria-hidden="true"><AgentMark kind={agent.kind} size={14} /></span>
          <span className="agent-tab-name">{agent.name}</span>
          <StatusMark tone={markTone} />
          <span className={`agent-status-text is-${markTone}`}>{STATUS_TEXT[agent.status]}</span>
        </button>
        {closeControl(entry, agent.name, closing)}
      </div>;
    })}
    </div>
  </div>;
}
