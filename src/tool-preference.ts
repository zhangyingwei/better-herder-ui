import type { PanelUi, ToolTab } from '../shared/types';
import { DEFAULT_PANEL_UI } from '../shared/types';
import { FILE_TREE_MAX_WIDTH, FILE_TREE_VIEWER_MIN_WIDTH, clampFileTreeWidth } from './file-tree-width';

/**
 * The tool rail belongs to the view, not to the workbench.
 *
 * Which tab is open, how wide the rail is and which file it shows are decisions
 * this device made; another device (or a second window) doing something else
 * must not retarget them. The server keeps the same fields as the default for a
 * device that has never seen the panel.
 */
export interface ToolUiView {
  toolOpen: boolean;
  toolTab: ToolTab;
  toolWidth: number;
  /** Desktop split position inside the rail's range; absent until a device has measured it. */
  toolWidthRatio?: number;
  /** File tree width inside the Files tab; absent until this view drags it. */
  fileTreeWidth?: number;
  selectedFile: string;
  /**
   * The pane this view shows when it is not an Agent (a terminal or a browser
   * mirror). Empty means "no non-Agent pane selected", which is distinct from
   * absent: it lets this device fall back to its Agent even when another device
   * left a shared pane selection behind.
   */
  activePaneId?: string;
  /**
   * Whether this view shows the selected Agent's real CLI instead of the
   * transcript. It is per-view like the rail itself: another device looking at
   * the transcript must not be moved into a terminal.
   */
  cliOpen?: boolean;
}

export type ToolUiInput = Partial<PanelUi> & { toolWidthRatio?: number; fileTreeWidth?: number; cliOpen?: boolean };

export const TOOL_UI_KEY = 'better-herdr:tool-ui';
/** Tab ids outlive their tab, so the stored map is bounded instead of growing forever. */
const maxPanels = 80;
const toolTabs: ToolTab[] = ['files', 'subagents', 'background'];

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(candidate?: StorageLike): StorageLike | undefined {
  if (candidate) return candidate;
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

/** Pick the fields a view owns and make every one of them safe to render. */
export function toolUiView(input: ToolUiInput): ToolUiView {
  const open = input.toolOpen;
  const tab = input.toolTab;
  const width = input.toolWidth;
  const ratio = input.toolWidthRatio;
  const treeWidth = input.fileTreeWidth;
  const file = input.selectedFile;
  const view: ToolUiView = {
    toolOpen: typeof open === 'boolean' ? open : DEFAULT_PANEL_UI.toolOpen,
    toolTab: toolTabs.includes(tab as ToolTab) ? tab as ToolTab : DEFAULT_PANEL_UI.toolTab,
    toolWidth: typeof width === 'number' && Number.isFinite(width) ? Math.min(720, Math.max(280, width)) : DEFAULT_PANEL_UI.toolWidth,
    selectedFile: typeof file === 'string' ? file.slice(0, 4096) : DEFAULT_PANEL_UI.selectedFile,
  };
  if (typeof ratio === 'number' && Number.isFinite(ratio)) view.toolWidthRatio = Math.min(1, Math.max(0, ratio));
  // The empty string is a real value here: it clears a browser selection that
  // another device stored, so the fall back to this view's Agent is deliberate.
  if (typeof input.activePaneId === 'string') view.activePaneId = input.activePaneId.slice(0, 256);
  if (typeof input.cliOpen === 'boolean') view.cliOpen = input.cliOpen;
  // Stored widths share the file tree constants so a damaged entry can never
  // render a column wider than any live drag would allow.
  if (typeof treeWidth === 'number' && Number.isFinite(treeWidth)) view.fileTreeWidth = clampFileTreeWidth(treeWidth, FILE_TREE_MAX_WIDTH + FILE_TREE_VIEWER_MIN_WIDTH);
  return view;
}

/** A damaged entry is dropped, not repaired into a wrong-looking rail. */
export function loadToolUi(target?: StorageLike): Record<string, ToolUiView> {
  const store = resolveStorage(target);
  let raw: unknown;
  try { raw = JSON.parse(store?.getItem(TOOL_UI_KEY) ?? 'null'); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Record<string, ToolUiView> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !value || typeof value !== 'object') continue;
    const candidate = value as Partial<Omit<ToolUiView, 'toolTab'>> & { toolTab?: string };
    if (typeof candidate.toolOpen !== 'boolean' || typeof candidate.toolWidth !== 'number') continue;
    // A rail saved on the browser tab predates that tab's removal; keep its
    // width and open state, but land on the Files tab instead of dropping it.
    const tab = candidate.toolTab === 'browser' ? 'files' : candidate.toolTab;
    if (!toolTabs.includes(tab as ToolTab)) continue;
    entries[id] = toolUiView({ ...candidate, toolTab: tab as ToolTab });
  }
  return entries;
}

export function saveToolUi(entries: Record<string, ToolUiView>, target?: StorageLike): void {
  const store = resolveStorage(target);
  const keys = Object.keys(entries);
  const kept = keys.slice(Math.max(0, keys.length - maxPanels));
  const value = Object.fromEntries(kept.map(key => [key, entries[key]]));
  try { store?.setItem(TOOL_UI_KEY, JSON.stringify(value)); } catch { /* A blocked store only costs the next reload this preference. */ }
}
