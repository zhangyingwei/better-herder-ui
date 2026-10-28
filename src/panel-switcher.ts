import type { Agent, Panel } from '../shared/types';

export type PanelState = 'blocked' | 'error' | 'running' | 'done' | 'idle';

export const PANEL_STATUS_TEXT: Record<PanelState, string> = {
  blocked: '等待回答',
  error: '失败',
  running: '进行中',
  done: '已完成',
  idle: '就绪',
};

/** A panel's state is its busiest Agent: waiting for the user first, then failures and work. */
export function panelState(agents: Agent[], panelId: string): PanelState {
  const statuses = agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId).map(agent => agent.status);
  if (statuses.includes('queued')) return 'blocked';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('running')) return 'running';
  if (statuses.includes('done')) return 'done';
  return 'idle';
}

function byUpdatedAt(a: Panel, b: Panel): number {
  const at = Date.parse(a.updatedAt) || 0;
  const bt = Date.parse(b.updatedAt) || 0;
  return bt - at;
}

/** Active panel first, then the most recently updated ones. Sort is stable on ties. */
export function panelOrder(panels: Panel[], activeId: string | undefined): Panel[] {
  const active = panels.find(item => item.id === activeId) ?? panels[0];
  if (!active) return [];
  return [active, ...panels.filter(item => item.id !== active.id).sort(byUpdatedAt)];
}

/**
 * What the header can show: at most three slots. Up to three panels show in full;
 * beyond that, the active panel plus the most recent one plus an overflow count.
 * A single panel returns an empty stack so callers can use `visible.length` as the render guard.
 */
export function panelStack(panels: Panel[], activeId: string | undefined): { visible: Panel[]; overflow: number } {
  const ordered = panelOrder(panels, activeId);
  if (ordered.length < 2) return { visible: [], overflow: 0 };
  if (ordered.length <= 3) return { visible: ordered, overflow: 0 };
  return { visible: ordered.slice(0, 2), overflow: ordered.length - 2 };
}

/** The first grapheme of a panel title, safe for emoji and surrogate pairs. */
export function panelMark(panel: Panel): string {
  const first = Array.from(panel.title.trim())[0];
  return first ?? '·';
}
