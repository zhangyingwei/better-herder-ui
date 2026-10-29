import type { Agent, Panel, Snapshot } from '../shared/types';

/** Notification clicks land on `/?agent=<id>`; keep the parser strict and bounded. */
export function parseAgentDeepLink(search: string): string | null {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('agent');
  const id = value?.trim() ?? '';
  return id && id.length <= 200 ? id : null;
}

export function deepLinkUrl(agentId: string): string {
  return `/?agent=${encodeURIComponent(agentId)}`;
}

/**
 * A deep link may point at a subagent or a panel that closed while the
 * notification sat on the lock screen. Only a live top-level Agent is a
 * useful target; everything else falls back to the normal workspace.
 */
export function agentDeepLinkTarget(
  snapshot: Pick<Snapshot, 'agents' | 'panels'>,
  agentId: string,
): { agent: Agent; panel: Panel } | null {
  const agent = snapshot.agents.find(item => item.id === agentId && item.parentAgentId === null);
  if (!agent) return null;
  const panel = snapshot.panels.find(item => item.id === agent.panelId);
  return panel ? { agent, panel } : null;
}
