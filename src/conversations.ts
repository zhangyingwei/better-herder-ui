import type { Agent, BrowserPane, Panel, Run, Session, TerminalPane, UiState } from '../shared/types';
import { mergePaneEntries, resolvePaneSelection, type PaneEntry } from './panes';
import { isUnread, needsAttention } from './unread';
import { sessionActivity, type SessionActivity } from './session-activity';

/** The status a pane chip (and the card that aggregates it) paints. */
export type PaneTone = 'running' | 'attention' | 'unread' | 'error' | 'idle';

/** The signal a conversation card carries: waiting beats running beats unread. */
const TONE_RANK: Record<PaneTone, number> = { attention: 4, running: 3, unread: 2, error: 1, idle: 0 };

export function paneTone(entry: PaneEntry, completionSeen: Record<string, number>, attentionSeen: Record<string, number>): PaneTone {
  if (entry.kind !== 'agent') return 'idle';
  const agent = entry.agent;
  // `queued` is Herdr's "blocked on the reader", even after the wait was seen.
  if (needsAttention(agent, attentionSeen) || agent.status === 'queued') return 'attention';
  if (agent.status === 'running') return 'running';
  if (agent.status === 'error' || agent.status === 'cancelled') return 'error';
  if (isUnread(agent, completionSeen)) return 'unread';
  return 'idle';
}

export interface ConversationCard {
  panel: Panel;
  /** The conversation's panes in Herdr order. */
  entries: PaneEntry[];
  activePaneId: string;
  activeEntry?: PaneEntry;
  /** The first four entries in facepile order: the current pane, then pane order. */
  facepile: PaneEntry[];
  /** How many panes the facepile hides behind `+N`. */
  overflow: number;
  activity: SessionActivity;
  tone: PaneTone;
  unread: number;
  attention: boolean;
  /** The Agent whose kind names the conversation; absent for terminal-only tabs. */
  primaryAgent?: Agent;
}

export interface ConversationCardsInput {
  panels: Panel[];
  agents: Agent[];
  browsers: BrowserPane[];
  terminals: TerminalPane[];
  paneOrder: string[];
  runs: Run[];
  ui: UiState;
  /** This view's open conversation and its own pane choice, which beats the shared ones. */
  activePanelId?: string;
  activePaneOverride?: string;
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
}

/**
 * One card per conversation for the phone rail. Each card carries the
 * conversation's whole pane set, so the facepile can say what every split is
 * doing without opening anything.
 */
export function conversationCards(input: ConversationCardsInput): ConversationCard[] {
  return input.panels.map(panel => {
    const ownAgents = input.agents.filter(agent => agent.panelId === panel.id && !agent.parentAgentId);
    const entries = mergePaneEntries(
      ownAgents,
      input.browsers.filter(pane => pane.panelId === panel.id),
      input.terminals.filter(pane => pane.panelId === panel.id),
      input.paneOrder,
    );
    const shared = input.ui.panels[panel.id];
    const preferred = panel.id === input.activePanelId && input.activePaneOverride
      ? input.activePaneOverride
      : shared?.activePaneId;
    const selected = resolvePaneSelection(entries, preferred, shared?.activeAgentId);
    const facepile = selected ? [selected, ...entries.filter(entry => entry.id !== selected.id)] : entries;
    const tones = entries.map(entry => paneTone(entry, input.completionSeen, input.attentionSeen));
    const tone = tones.reduce<PaneTone>((worst, next) => TONE_RANK[next] > TONE_RANK[worst] ? next : worst, 'idle');
    return {
      panel,
      entries,
      activePaneId: selected?.id ?? '',
      activeEntry: selected,
      facepile: facepile.slice(0, 4),
      overflow: Math.max(0, facepile.length - 4),
      activity: sessionActivity(input.runs, input.agents, panel.id),
      tone,
      unread: ownAgents.filter(agent => isUnread(agent, input.completionSeen)).length,
      attention: ownAgents.some(agent => needsAttention(agent, input.attentionSeen)),
      primaryAgent: ownAgents[0],
    };
  });
}

export interface SessionStats {
  conversations: number;
  panes: number;
  waiting: number;
  running: number;
  unread: number;
}

/** The phone navigation subtitle and the sidebar row share one count. */
export function sessionStats(
  panels: Panel[],
  agents: Agent[],
  browsers: BrowserPane[],
  terminals: TerminalPane[],
  runs: Run[],
  completionSeen: Record<string, number>,
  attentionSeen: Record<string, number>,
): SessionStats {
  const ids = new Set(panels.map(panel => panel.id));
  const ownAgents = agents.filter(agent => ids.has(agent.panelId) && !agent.parentAgentId);
  return {
    conversations: panels.length,
    panes: ownAgents.length
      + browsers.filter(pane => ids.has(pane.panelId)).length
      + terminals.filter(pane => ids.has(pane.panelId)).length,
    waiting: ownAgents.filter(agent => needsAttention(agent, attentionSeen)).length,
    running: runs.filter(run => ids.has(run.panelId) && run.status === 'running').length,
    unread: ownAgents.filter(agent => isUnread(agent, completionSeen)).length,
  };
}

export function panelsOfSession(panels: Panel[], sessionId: string): Panel[] {
  return panels.filter(panel => panel.sessionId === sessionId);
}

export function sessionsOfProject(sessions: Session[], projectId: string): Session[] {
  return sessions.filter(session => session.projectId === projectId);
}

/** The conversation's main Agent: the tab's first top-level Agent. */
export function primaryAgent(agents: Agent[], panelId: string): Agent | undefined {
  return agents.find(agent => agent.panelId === panelId && !agent.parentAgentId);
}
