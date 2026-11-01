import type { Agent, Run } from '../shared/types';

/**
 * What a session row should show. Herdr reports an Agent blocked on an approval
 * or a question as `queued`: nothing is loading, the work is waiting for the
 * reader. A spinning ring there looks exactly like a stalled load, so waiting
 * gets its own static mark. A session with one Agent working and another one
 * waiting still reads as running; the attention dot names the waiting one.
 */
export type SessionActivity = 'running' | 'waiting' | 'idle';

export function sessionActivity(runs: Run[], agents: Agent[], panelId: string): SessionActivity {
  const own = runs.filter(run => run.panelId === panelId && agents.some(agent => agent.id === run.agentId && !agent.parentAgentId));
  if (own.some(run => run.status === 'running')) return 'running';
  return own.some(run => run.status === 'queued') ? 'waiting' : 'idle';
}
