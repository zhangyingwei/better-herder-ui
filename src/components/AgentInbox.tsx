import type { AgentInboxRow, AgentInboxSection } from '../agent-inbox';
import { KIND_LABELS } from '../agent-kind';
import { timeAgo } from '../time-ago';
import { Icon } from '../ui';
import { StatusMark, type StatusMarkTone } from './StatusMark';
import './agent-inbox.css';

function statusTone(row: AgentInboxRow): StatusMarkTone {
  if (row.waiting) return 'attention';
  if (row.agent.status === 'running') return 'running';
  if (row.agent.status === 'done') return row.unread ? 'unread' : 'done';
  return 'idle';
}

/**
 * The Agents view: one row per top-level Agent, in four fixed status groups.
 * Project tint and the status mark reuse the workbench vocabulary; clicking a
 * row opens that conversation on the Agent, so the view stays a launcher and
 * never becomes a second place to read transcripts.
 */
export function AgentInbox({ sections, mobile, activePanelId, activeAgentId, onOpen }: {
  sections: AgentInboxSection[];
  mobile: boolean;
  activePanelId?: string;
  activeAgentId?: string;
  onOpen: (row: AgentInboxRow) => void;
}) {
  if (!sections.length) return <div className="agent-inbox-empty" role="status">
    <Icon name="agents" size={mobile ? 34 : 26} />
    <strong>现在没有 Agent</strong>
    <p>任意对话里启动 Agent 后，这里会按状态列出来。</p>
  </div>;
  return <div className="agent-inbox">
    {sections.map(section => <section className={`agent-inbox-group is-${section.key}`} key={section.key} aria-labelledby={`inbox-${section.key}`}>
      <h2 className="agent-inbox-heading" id={`inbox-${section.key}`}><span>{section.label}</span><span className="agent-inbox-count">{section.rows.length}</span></h2>
      <div className="agent-inbox-rows">
        {section.rows.map(row => {
          const subtitle = [
            row.projectName,
            row.workspaceName && row.workspaceName !== row.projectName ? row.workspaceName : '',
            // Split conversations hold several Agents under one title; name the kind and position so the rows differ.
            row.panelAgentCount > 1 ? `${KIND_LABELS[row.agent.kind]} ${row.panelAgentIndex}` : '',
          ].filter(Boolean).join(' · ');
          const current = activePanelId === row.panel.id && activeAgentId === row.agent.id;
          const time = timeAgo(row.lastActivity);
          return <button type="button" key={row.agent.id} className={`agent-inbox-row${current ? ' is-current' : ''}${row.unread ? ' is-unread' : ''}`} onClick={() => onOpen(row)} aria-label={`${row.panel.title}，${subtitle}，${section.label}${time ? `，${time}` : ''}`}>
            <span className={`project-tile tone-${row.tone} agent-inbox-tile`} aria-hidden="true"><Icon name="folder" size={mobile ? 18 : 12} /></span>
            <span className="agent-inbox-main">
              <span className="agent-inbox-title">{row.panel.title}</span>
              <span className="agent-inbox-sub">{subtitle}</span>
            </span>
            <span className="agent-inbox-end">
              {time && <span className="agent-inbox-time">{time}</span>}
              <StatusMark tone={statusTone(row)} size={mobile ? 'md' : 'sm'} />
              <Icon name="chevron" size={12} className="agent-inbox-chevron" />
            </span>
          </button>;
        })}
      </div>
    </section>)}
  </div>;
}
