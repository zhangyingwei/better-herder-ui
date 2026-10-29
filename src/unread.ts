import type { Agent, Panel } from '../shared/types';

/** A completion is unread while the seen watermark is behind the Agent's completion sequence. */
export function isUnread(agent: Agent, seen: Record<string, number>): boolean {
  return agent.completedSeq !== undefined && (seen[agent.id] ?? -1) < agent.completedSeq;
}

/** A blocked Agent needs attention until this particular wait has been viewed. */
export function needsAttention(agent: Agent, seen: Record<string, number>): boolean {
  return agent.attentionSeq !== undefined && (seen[agent.id] ?? -1) < agent.attentionSeq;
}

export function countUnread(agents: Agent[], panelId: string, seen: Record<string, number>): number {
  return agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId && isUnread(agent, seen)).length;
}

export function countProjectUnread(agents: Agent[], panels: Panel[], projectId: string, seen: Record<string, number>): number {
  const ids = new Set(panels.filter(panel => panel.projectId === projectId).map(panel => panel.id));
  return agents.filter(agent => !agent.parentAgentId && ids.has(agent.panelId) && isUnread(agent, seen)).length;
}

/** Waiting Agents across every project, oldest wait first. */
export function attentionAgents(agents: Agent[], seen: Record<string, number>): Agent[] {
  return agents
    .filter(agent => !agent.parentAgentId && needsAttention(agent, seen))
    .sort((a, b) => (a.attentionSeq ?? 0) - (b.attentionSeq ?? 0));
}

/** A one-line description of what the Agent is waiting for. */
export function attentionSummary(agent: Agent): string {
  const question = agent.pendingInput?.questions?.[0]?.question;
  const line = agent.pendingInput?.text?.split('\n').find(value => value.trim());
  const value = (question || line || '等待你的确认').replace(/\s+/g, ' ').trim();
  return value.length > 60 ? `${value.slice(0, 59)}…` : value;
}
