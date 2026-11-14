import type { Agent, AgentKind, Panel, Project, Run, Status } from '../shared/types';
import { primaryAgent } from './conversations';
import { groupProjects } from './worktree';

/** One conversation the composer can reference by its Herdr pane id. */
export interface MentionTarget {
  paneId: string;
  panelId: string;
  title: string;
  kind: AgentKind;
  status: Status;
  /** The most recent activity, used to put the busiest conversations first. */
  activeAt: string;
}

export interface MentionTargetsInput {
  projects: Project[];
  panels: Panel[];
  agents: Agent[];
  runs: Run[];
  currentProjectId: string;
  currentPanelId: string;
}

/** `panel.updatedAt` is the first-seen time, not activity; runs carry the real clock. */
const latestRunAt = (runs: Run[]): Map<string, number> => {
  const latest = new Map<string, number>();
  for (const run of runs) {
    const at = Date.parse(run.startedAt);
    if (!Number.isFinite(at)) continue;
    if (at > (latest.get(run.panelId) ?? -Infinity)) latest.set(run.panelId, at);
  }
  return latest;
};

/** A title keeps its words on one line; a blank one falls back to the Agent name. */
const mentionTitle = (panel: Panel, agent: Agent) => panel.title.replace(/\s+/g, ' ').trim() || agent.name;

export function buildMentionTargets(input: MentionTargetsInput): MentionTarget[] {
  const group = groupProjects(input.projects).find(item =>
    item.main.id === input.currentProjectId || item.worktrees.some(worktree => worktree.id === input.currentProjectId));
  if (!group) return [];
  const projectIds = new Set([group.main.id, ...group.worktrees.map(worktree => worktree.id)]);
  const latest = latestRunAt(input.runs);
  const targets = input.panels.flatMap(panel => {
    if (panel.id === input.currentPanelId || !projectIds.has(panel.projectId)) return [];
    const agent = primaryAgent(input.agents, panel.id);
    if (!agent) return [];
    const created = Date.parse(panel.createdAt);
    const activeAt = latest.get(panel.id) ?? (Number.isFinite(created) ? created : 0);
    return [{
      paneId: agent.id, panelId: panel.id, title: mentionTitle(panel, agent),
      kind: agent.kind, status: agent.status, activeAt: new Date(activeAt).toISOString(),
    }];
  });
  return targets.sort((a, b) => Date.parse(b.activeAt) - Date.parse(a.activeAt) || a.title.localeCompare(b.title));
}

export function matchMentionTargets(targets: MentionTarget[], query: string): MentionTarget[] {
  const needle = query.trim().toLowerCase();
  return needle ? targets.filter(target => target.title.toLowerCase().includes(needle)) : targets;
}

export function mentionText(target: Pick<MentionTarget, 'title' | 'paneId'>): string {
  return `@${target.title}（${target.paneId}）`;
}
