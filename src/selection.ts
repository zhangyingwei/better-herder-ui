/**
 * "What am I looking at" belongs to the view, not to the workbench.
 *
 * The server keeps one `activePanelId` and one `activeAgentId` per panel so a
 * freshly opened window has a sensible starting point, but that value is shared
 * by every connected client: a phone selecting a conversation, or a notification
 * tap on another device, rewrites it. Rendering straight from it would yank the
 * window the user is actually reading. Each view therefore keeps its own choice
 * and only falls back to the shared value when its own choice no longer exists.
 */
interface Identified { id: string }

interface ProjectPanel extends Identified { projectId: string; sessionId?: string }

/** The panel this view shows: its own choice, then the shared default, then the first panel. */
export function resolvePanelId(panels: Identified[], localId: string, sharedId?: string): string {
  if (localId && panels.some(panel => panel.id === localId)) return localId;
  if (sharedId && panels.some(panel => panel.id === sharedId)) return sharedId;
  return panels[0]?.id ?? '';
}

/**
 * The session this view shows. An explicit session choice wins, then the
 * session of the conversation being read, then the shared default. Deriving
 * from the active Panel keeps the two levels from drifting apart after a
 * notification or another client moves the shared selection.
 */
export function resolveSessionId(sessions: Identified[], localId: string, panelSessionId: string | undefined, sharedId?: string): string {
  if (localId && sessions.some(session => session.id === localId)) return localId;
  if (panelSessionId && sessions.some(session => session.id === panelSessionId)) return panelSessionId;
  if (sharedId && sessions.some(session => session.id === sharedId)) return sharedId;
  return sessions[0]?.id ?? '';
}

/**
 * Closing the panel this view shows must not move it to another project: the
 * phone list keeps its project card open because the active panel still lives
 * there. A conversation's own session is the closest neighbourhood; only when
 * it has no other conversation do we fall back to the containing project.
 * Prefer the previous panel in list order, then the next one.
 */
export function siblingPanelId(panels: ProjectPanel[], closingId: string): string {
  const closing = panels.find(panel => panel.id === closingId);
  if (!closing) return '';
  const sessionPanels = closing.sessionId ? panels.filter(panel => panel.sessionId === closing.sessionId) : [];
  const candidates = sessionPanels.length > 1 ? sessionPanels : panels.filter(panel => panel.projectId === closing.projectId);
  const at = candidates.findIndex(panel => panel.id === closingId);
  return (candidates[at - 1] ?? candidates[at + 1])?.id ?? '';
}

/**
 * Closing a session stays inside its project when possible; a project whose
 * only session is gone otherwise hands the view to the neighbouring project.
 */
export function siblingSessionId(sessions: ProjectPanel[], closingId: string): string {
  const closing = sessions.find(session => session.id === closingId);
  if (!closing) return '';
  const projectSessions = sessions.filter(session => session.projectId === closing.projectId);
  const at = projectSessions.findIndex(session => session.id === closingId);
  const sameProject = projectSessions[at - 1] ?? projectSessions[at + 1];
  if (sameProject) return sameProject.id;
  const index = sessions.findIndex(session => session.id === closingId);
  return (sessions[index - 1] ?? sessions[index + 1])?.id ?? '';
}

/** The Agent tab this view shows, with the same precedence as the panel itself. */
export function resolveAgentId(agents: Identified[], localId: string | undefined, sharedId?: string): string {
  if (localId && agents.some(agent => agent.id === localId)) return localId;
  if (sharedId && agents.some(agent => agent.id === sharedId)) return sharedId;
  return agents[0]?.id ?? '';
}
