import type { Agent } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { isUnread, needsAttention } from '../unread';
import type { PaneEntry } from '../panes';
import { Icon } from '../ui';
import { AgentMark } from './AgentMark';
import './pane-tabs.css';

/**
 * The desktop tab bar for a tab's panes: Agents, plain terminals and read-only
 * browser panes in Herdr's pane order. It keeps the existing `agent-tabs`
 * geometry; a browser tab adds the globe and the read-only chip, a terminal
 * tab adds the prompt icon, and neither gets a close button.
 */
export function PaneTabs({ panes, activeId, completionSeen, attentionSeen, onSelect, onCloseAgent }: {
  panes: PaneEntry[];
  activeId: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  onSelect: (id: string) => void;
  onCloseAgent: (agent: Agent) => void;
}) {
  return <div className="agent-tabs" role="tablist" aria-label="分屏" data-edge-swipe="ignore">
    {panes.map(entry => {
      const current = entry.id === activeId;
      if (entry.kind === 'browser') {
        const title = entry.browser.title || '浏览器分屏';
        return <div key={entry.id} className={`agent-tab${current ? ' active' : ''}`} role="presentation">
          <button type="button" role="tab" aria-selected={current} aria-label={`浏览器：${title}，只读镜像`} title={`浏览器 · ${title}`} className="agent-tab-switch" onClick={() => onSelect(entry.id)}>
            <span className="agent-kind" aria-hidden="true"><Icon name="browser" size={14} /></span>
            <span className="agent-tab-name">{title}</span>
            <span className="readonly-chip">只读</span>
          </button>
        </div>;
      }
      if (entry.kind === 'terminal') {
        const title = entry.terminal.title || '终端';
        return <div key={entry.id} className={`agent-tab${current ? ' active' : ''}`} role="presentation">
          <button type="button" role="tab" aria-selected={current} aria-label={`终端：${title}`} title={`终端 · ${title}`} className="agent-tab-switch" onClick={() => onSelect(entry.id)}>
            <span className="agent-kind" aria-hidden="true"><Icon name="terminal" size={14} /></span>
            <span className="agent-tab-name">{title}</span>
          </button>
        </div>;
      }
      const agent = entry.agent;
      const unread = isUnread(agent, completionSeen);
      const attention = needsAttention(agent, attentionSeen);
      const label = [STATUS_TEXT[agent.status], unread ? '未读' : '', attention ? '等待你的回答' : ''].filter(Boolean).join('，');
      return <div key={agent.id} className={`agent-tab${current ? ' active' : ''}`} role="presentation">
        <button id={`agent-${agent.id}`} role="tab" aria-selected={current} aria-label={`${KIND_LABELS[agent.kind] ?? agent.kind}：${agent.name}，${label}`} title={`${KIND_LABELS[agent.kind] ?? agent.kind} · ${agent.name} · ${label}`} className="agent-tab-switch" onClick={() => onSelect(agent.id)}>
          <span className="agent-kind" aria-hidden="true"><AgentMark kind={agent.kind} size={14} /></span>
          <span className="agent-tab-name">{agent.name}</span>
          {attention && <i className="attention-dot" aria-hidden="true" />}
          {unread && <i className="unread-dot" aria-hidden="true" />}
          <span className={`agent-dot ${agent.status}`} aria-hidden="true" />
          <span className="agent-status-text">{STATUS_TEXT[agent.status]}</span>
        </button>
        <button type="button" className="agent-tab-close" aria-label={`关闭 ${agent.name} 标签页`} title="关闭标签页" onClick={() => onCloseAgent(agent)}><Icon name="close" size={11} /></button>
      </div>;
    })}
  </div>;
}
