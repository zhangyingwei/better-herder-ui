import type { Agent, Message, Panel, Project, Run, Session } from '../shared/types';
import { isUnread, needsAttention } from './unread';
import { groupProjects } from './worktree';

export type AgentInboxKey = 'waiting' | 'running' | 'unread' | 'idle';

export interface AgentInboxRow {
  agent: Agent;
  panel: Panel;
  /** Herdr's own blocked state, or a wait this device has not read yet. */
  waiting: boolean;
  unread: boolean;
  /** Project tint, the same tone-N classes the project cards use. */
  tone: number;
  projectName: string;
  workspaceName: string;
  /** Top-level Agents sharing this conversation; the row adds kind + position when > 1. */
  panelAgentCount: number;
  panelAgentIndex: number;
  lastActivity: number;
}

export interface AgentInboxSection { key: AgentInboxKey; label: string; rows: AgentInboxRow[] }

export interface AgentInboxInput {
  agents: Agent[];
  panels: Panel[];
  sessions: Session[];
  projects: Project[];
  messages: Message[];
  runs: Run[];
  completionSeen: Record<string, number>;
  attentionSeen: Record<string, number>;
  /** Clock for the day cutoff; tests pin it. */
  now?: number;
}

const DAY_MS = 86_400_000;

const SECTIONS: { key: AgentInboxKey; label: string }[] = [
  { key: 'waiting', label: '等待你处理' },
  { key: 'running', label: '进行中' },
  // Only unread completions earn their own group; read ones settle into idle.
  { key: 'unread', label: '已完成' },
  { key: 'idle', label: '空闲' },
];

/** A project's tint follows its sidebar group, so a Worktree wears the repo's colour. */
function projectTones(projects: Project[]) {
  const tones = new Map<string, number>();
  groupProjects(projects).forEach((group, index) => {
    const tone = (index % 3) + 1;
    tones.set(group.main.id, tone);
    group.worktrees.forEach(worktree => tones.set(worktree.id, tone));
  });
  return tones;
}

/** Latest timestamp per conversation; a row falls back to its workspace when nothing ran. */
function latestActivity(messages: Message[], runs: Run[], panels: Panel[]) {
  const latest = new Map<string, number>();
  const bump = (panelId: string, value: string | undefined) => {
    const at = value ? Date.parse(value) : NaN;
    if (Number.isFinite(at)) latest.set(panelId, Math.max(latest.get(panelId) ?? 0, at));
  };
  messages.forEach(message => bump(message.panelId, message.createdAt));
  runs.forEach(run => { bump(run.panelId, run.startedAt); bump(run.panelId, run.endedAt); });
  panels.forEach(panel => bump(panel.id, panel.updatedAt));
  return latest;
}

/**
 * The Agents view: every top-level Agent in the snapshot, grouped by what it is
 * doing right now. Subagents stay inside their parent's transcript, and archived
 * projects never reach this list because their callers pass the visible set.
 */
export function buildAgentInbox(input: AgentInboxInput): AgentInboxSection[] {
  const panels = new Map(input.panels.map(panel => [panel.id, panel]));
  const sessions = new Map(input.sessions.map(session => [session.id, session]));
  const projects = new Map(input.projects.map(project => [project.id, project]));
  const tones = projectTones(input.projects);
  const activity = latestActivity(input.messages, input.runs, input.panels);
  const sections = new Map<AgentInboxKey, AgentInboxRow[]>(SECTIONS.map(section => [section.key, []]));
  const now = input.now ?? Date.now();
  const agentsPerPanel = new Map<string, number>();
  const agentPosition = new Map<string, number>();
  input.agents.forEach(agent => {
    if (agent.parentAgentId) return;
    const next = (agentsPerPanel.get(agent.panelId) ?? 0) + 1;
    agentsPerPanel.set(agent.panelId, next);
    agentPosition.set(agent.id, next);
  });

  for (const agent of input.agents) {
    if (agent.parentAgentId) continue;
    const panel = panels.get(agent.panelId);
    if (!panel) continue;
    const project = projects.get(panel.projectId);
    if (!project) continue;
    const session = sessions.get(panel.sessionId);
    const waiting = agent.status === 'queued' || needsAttention(agent, input.attentionSeen);
    const unread = isUnread(agent, input.completionSeen);
    const key: AgentInboxKey = waiting ? 'waiting'
      : agent.status === 'running' ? 'running'
        : agent.status === 'done' && unread ? 'unread'
          : 'idle';
    const lastActivity = activity.get(panel.id) || Date.parse(session?.updatedAt ?? panel.updatedAt) || 0;
    // A conversation untouched for a day is archive noise, not a current Agent;
    // waiting and running ones stay visible because hiding an actionable Agent
    // would be worse than showing an old timestamp.
    const stale = !lastActivity || now - lastActivity > DAY_MS;
    if (stale && key !== 'waiting' && key !== 'running') continue;
    sections.get(key)!.push({
      agent,
      panel,
      waiting,
      unread,
      tone: tones.get(project.id) ?? 1,
      projectName: project.name,
      workspaceName: session?.title ?? '',
      panelAgentCount: agentsPerPanel.get(panel.id) ?? 1,
      panelAgentIndex: agentPosition.get(agent.id) ?? 1,
      lastActivity,
    });
  }

  for (const rows of sections.values()) {
    rows.sort((a, b) => b.lastActivity - a.lastActivity
      || a.projectName.localeCompare(b.projectName, 'zh-CN')
      || (a.panel.title || '').localeCompare(b.panel.title || '', 'zh-CN'));
  }
  return SECTIONS
    .map(section => ({ ...section, rows: sections.get(section.key)! }))
    .filter(section => section.rows.length > 0);
}
