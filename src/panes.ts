import type { Agent, BrowserPane, TerminalPane } from '../shared/types';

/**
 * The tabs above a conversation are its Herdr panes, not just its Agents.
 * A tab can hold several Agent panes, terminal-browser panes and plain
 * terminals; the workbench shows them in Herdr's own left-to-right pane order.
 *
 * The inputs are already scoped to one tab: `agents` are the tab's top-level
 * Agents, `browsers` are its terminal-browser panes, and `terminals` are the
 * plain panes with no Agent in front.
 */
export type PaneEntry =
  | { kind: 'agent'; id: string; agent: Agent }
  | { kind: 'browser'; id: string; browser: BrowserPane }
  | { kind: 'terminal'; id: string; terminal: TerminalPane };

/** Non-Agent panes close through the pane route; Agents keep their own close flow. */
export type ClosablePaneEntry = Extract<PaneEntry, { kind: 'terminal' | 'browser' }>;

/**
 * Interleave Agents, browsers and terminals by `paneOrder`. A pane Herdr has
 * not reported yet (or a stale id) sorts after every known pane; `Array#sort`
 * is stable, so those keep the input listing order instead of jumping around.
 */
export function mergePaneEntries(agents: Agent[], browsers: BrowserPane[], terminals: TerminalPane[], paneOrder: readonly string[]): PaneEntry[] {
  const rank = (id: string) => {
    const at = paneOrder.indexOf(id);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const entries: PaneEntry[] = [
    ...agents.map(agent => ({ kind: 'agent' as const, id: agent.id, agent })),
    ...browsers.map(browser => ({ kind: 'browser' as const, id: browser.id, browser })),
    ...terminals.map(terminal => ({ kind: 'terminal' as const, id: terminal.id, terminal })),
  ];
  return entries.sort((left, right) => rank(left.id) - rank(right.id));
}

/**
 * The pane this view shows: the remembered pane when it still exists, then the
 * Agent that was showing before another pane was selected, then the first
 * Agent. A tab with no Agent keeps its browser mirror visible, but plain
 * terminals are a launch choice rather than a default: an empty tab resolves
 * to nothing so the workbench can offer Agent or terminal. Choosing the
 * terminal writes it to `activePaneId`, and from then on it is the remembered
 * pane above.
 */
export function resolvePaneSelection(entries: PaneEntry[], paneId: string | undefined, agentId?: string): PaneEntry | undefined {
  const chosen = paneId ? entries.find(entry => entry.id === paneId) : undefined;
  if (chosen) return chosen;
  const fallback = agentId ? entries.find(entry => entry.kind === 'agent' && entry.id === agentId) : undefined;
  if (fallback) return fallback;
  return entries.find(entry => entry.kind === 'agent')
    ?? entries.find(entry => entry.kind === 'browser');
}

/** A remembered pane can disappear with its terminal; that selection must fall back, not render nothing. */
export function isStalePaneId(entries: PaneEntry[], paneId: string | undefined): boolean {
  return Boolean(paneId) && !entries.some(entry => entry.id === paneId);
}

/**
 * The pane Herdr focuses after one closes: the next pane in order, else the
 * previous one. The workbench applies the same choice locally so closing the
 * active pane of a terminal-only tab does not fall back to the launcher.
 */
export function neighbourPaneId(entries: PaneEntry[], paneId: string): string | undefined {
  const index = entries.findIndex(entry => entry.id === paneId);
  if (index < 0) return undefined;
  return (entries[index + 1] ?? entries[index - 1])?.id;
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
