import type { Agent } from '../shared/types';

/**
 * A panel shows its active Agent's children. A panel with one Agent and a panel
 * with several tabs follow the same rule, because both resolve the active Agent first.
 */
export function childrenOf(agents: Agent[], parentId: string | undefined): Agent[] {
  if (!parentId) return [];
  return agents.filter(agent => agent.parentAgentId === parentId);
}

/** The first grapheme of a subagent name, safe for emoji and surrogate pairs. */
export function subagentMark(agent: Agent): string {
  return Array.from(agent.name.trim())[0] ?? '·';
}

/**
 * The header can show at most three slots: up to three subagents show in full.
 * Beyond that, the first two show and the rest collapse into a count.
 */
export function subagentStack(agents: Agent[]): { visible: Agent[]; overflow: number } {
  if (agents.length <= 3) return { visible: agents, overflow: 0 };
  return { visible: agents.slice(0, 2), overflow: agents.length - 2 };
}
