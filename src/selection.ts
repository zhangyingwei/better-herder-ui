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

/** The panel this view shows: its own choice, then the shared default, then the first panel. */
export function resolvePanelId(panels: Identified[], localId: string, sharedId?: string): string {
  if (localId && panels.some(panel => panel.id === localId)) return localId;
  if (sharedId && panels.some(panel => panel.id === sharedId)) return sharedId;
  return panels[0]?.id ?? '';
}

/** The Agent tab this view shows, with the same precedence as the panel itself. */
export function resolveAgentId(agents: Identified[], localId: string | undefined, sharedId?: string): string {
  if (localId && agents.some(agent => agent.id === localId)) return localId;
  if (sharedId && agents.some(agent => agent.id === sharedId)) return sharedId;
  return agents[0]?.id ?? '';
}
