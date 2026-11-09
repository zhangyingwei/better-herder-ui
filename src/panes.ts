import type { Agent, BrowserPane } from '../shared/types';

/**
 * The tabs above a conversation are its Herdr panes, not just its Agents.
 * A tab can hold several Agent panes and terminal-browser panes; the workbench
 * shows the ones it can display in Herdr's own left-to-right pane order.
 *
 * The inputs are already scoped to one tab: `agents` are the tab's top-level
 * Agents and `browsers` are the browser panes whose `panelId` matches it.
 */
export type PaneEntry =
  | { kind: 'agent'; id: string; agent: Agent }
  | { kind: 'browser'; id: string; browser: BrowserPane };

/**
 * Interleave Agents and browsers by `paneOrder`. A pane Herdr has not reported
 * yet (or a stale id) sorts after every known pane; `Array#sort` is stable, so
 * those keep the Agents-first listing order instead of jumping around.
 */
export function mergePaneEntries(agents: Agent[], browsers: BrowserPane[], paneOrder: readonly string[]): PaneEntry[] {
  const rank = (id: string) => {
    const at = paneOrder.indexOf(id);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const entries: PaneEntry[] = [
    ...agents.map(agent => ({ kind: 'agent' as const, id: agent.id, agent })),
    ...browsers.map(browser => ({ kind: 'browser' as const, id: browser.id, browser })),
  ];
  return entries.sort((left, right) => rank(left.id) - rank(right.id));
}

/**
 * The pane this view shows: the remembered pane when it still exists, then the
 * Agent that was showing before a browser was selected, then the first Agent.
 * With browser panes and no Agent, the first browser becomes the view — a tab
 * that only has a browser should still show its mirror.
 */
export function resolvePaneSelection(entries: PaneEntry[], paneId: string | undefined, agentId?: string): PaneEntry | undefined {
  const chosen = paneId ? entries.find(entry => entry.id === paneId) : undefined;
  if (chosen) return chosen;
  const fallback = agentId ? entries.find(entry => entry.kind === 'agent' && entry.id === agentId) : undefined;
  if (fallback) return fallback;
  return entries.find(entry => entry.kind === 'agent') ?? entries[0];
}

/** A remembered pane can disappear with its terminal; that selection must fall back, not render nothing. */
export function isStalePaneId(entries: PaneEntry[], paneId: string | undefined): boolean {
  return Boolean(paneId) && !entries.some(entry => entry.id === paneId);
}

/** One pane needs no tab bar; the conversation already says what it is. */
export function paneTabsVisible(entries: PaneEntry[]): boolean {
  return entries.length > 1;
}

/**
 * The mirror bar names the page, not a scheme: a terminal-browser pane is
 * always local. The full URL still lives in the title attribute.
 */
export function displayPaneUrl(url: string): string {
  return (url || '').replace(/^https?:\/\//i, '');
}
