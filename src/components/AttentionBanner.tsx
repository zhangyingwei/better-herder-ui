import { useState } from 'react';
import type { Agent, Panel, Project } from '../../shared/types';
import { attentionSummary } from '../unread';

function label(agent: Agent, panels: Panel[], projects: Project[]) {
  const panel = panels.find(item => item.id === agent.panelId);
  const project = projects.find(item => item.id === panel?.projectId);
  const meta = [project?.name, panel?.title, agent.name].filter(Boolean).join(' · ');
  return { meta, summary: attentionSummary(agent) };
}

export function AttentionBanner({ agents, projects, panels, onJump }: {
  agents: Agent[];
  projects: Project[];
  panels: Panel[];
  onJump: (agent: Agent) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!agents.length) return null;
  // One waiting Agent stays a single compact row, as in the spec.
  if (agents.length === 1) {
    const agent = agents[0];
    const text = label(agent, panels, projects);
    return <section className="attention-banner attention-banner-single" role="region" aria-label="需要你处理的 Agent">
      <button type="button" className="attention-item attention-item-single" aria-label={`${text.meta}：${text.summary}`} onClick={() => onJump(agent)}>
        <i className="attention-dot" aria-hidden="true" />
        <span className="attention-item-meta">{text.meta}</span>
        <span className="attention-item-summary">{text.summary}</span>
        <span aria-hidden="true">→</span>
      </button>
      <span className="sr-only" role="status">1 个 Agent 在等你</span>
    </section>;
  }
  const visible = expanded ? agents : agents.slice(0, 1);
  return <section className="attention-banner" role="region" aria-label="需要你处理的 Agent">
    <div className="attention-banner-head">
      <i className="attention-dot" aria-hidden="true" />
      <strong role="status">{agents.length} 个 Agent 在等你</strong>
      <button type="button" className="attention-banner-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : '展开'}</button>
    </div>
    <div className="attention-list">
      {visible.map(agent => {
        const text = label(agent, panels, projects);
        return <button type="button" className="attention-item" key={agent.id} aria-label={`${text.meta}：${text.summary}`} onClick={() => onJump(agent)}>
          <span className="attention-item-meta">{text.meta}</span>
          <span className="attention-item-summary">{text.summary}</span>
          <span aria-hidden="true">→</span>
        </button>;
      })}
    </div>
  </section>;
}
