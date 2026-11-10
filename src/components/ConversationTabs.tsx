import type { Agent, Panel, Run } from '../../shared/types';
import { isUnread, needsAttention } from '../unread';
import { sessionActivity } from '../session-activity';
import { primaryAgent } from '../conversations';
import { AgentMark } from './AgentMark';
import { Icon } from '../ui';
import './conversation-tabs.css';

/**
 * The desktop conversation row: every tab of the open session, with its own
 * `+` pinned to the end. Creating a conversation changes the tab level;
 * creating a split changes only the pane level below, so the two actions never
 * share a button or a menu.
 */
export function ConversationTabs({ panels, agents, runs, activeId, completionSeen, attentionSeen, creating, onSelect, onCreate }: {
  panels: Panel[];
  /** Only the session's conversations need their Agents here. */
  agents: Agent[];
  runs: Run[];
  activeId: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  creating?: boolean;
  onSelect: (panelId: string) => void;
  onCreate: () => void;
}) {
  return <div className="tab-row conversation-row">
    <span className="tab-level-label" aria-hidden="true">对话</span>
    <div className="tab-scroll conversation-tab-scroll" role="tablist" aria-label="对话">
      {panels.map(panel => {
        const own = agents.filter(agent => agent.panelId === panel.id && !agent.parentAgentId);
        const attention = own.some(agent => needsAttention(agent, attentionSeen));
        const unread = own.filter(agent => isUnread(agent, completionSeen)).length;
        const activity = sessionActivity(runs, agents, panel.id);
        const main = primaryAgent(agents, panel.id);
        const current = panel.id === activeId;
        const state = attention ? '等待你的回答' : activity === 'running' ? '进行中' : unread ? '已完成未读' : '空闲';
        return <div key={panel.id} className={`conversation-tab${current ? ' is-active' : ''}`} role="presentation">
          <button type="button" role="tab" aria-selected={current}
            className="conversation-tab-switch"
            aria-label={`${panel.title}，${state}${current ? '，当前' : ''}`}
            title={`${panel.title} · ${state}`}
            onClick={() => onSelect(panel.id)}>
            <span className="tab-mark" aria-hidden="true">
              {main ? <AgentMark kind={main.kind} size={13} /> : <Icon name="terminal" size={13} />}
            </span>
            <span className="tab-name">{panel.title}</span>
            {attention && <i className="attention-dot" role="img" aria-label="等待你的回答" />}
            {unread > 1 && <span className="unread-count" role="img" aria-label={`${unread} 个已完成未读`}>{unread}</span>}
            {!attention && unread === 1 && <i className="unread-dot" role="img" aria-label="有已完成未读" />}
            <i className={`tab-dot is-${attention ? 'attention' : activity === 'running' ? 'running' : unread ? 'unread' : 'idle'}`} aria-hidden="true" />
          </button>
        </div>;
      })}
      {creating && <span className="tab-creating" role="status" aria-label="正在新建对话"><span className="notice-spinner" /></span>}
    </div>
    <button type="button" className="tab-add" aria-label="新建对话" title="新建对话" disabled={creating} onClick={onCreate}>
      <Icon name="plus" size={15} />
    </button>
  </div>;
}
