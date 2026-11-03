import { DEFAULT_PANEL_WIDTH } from '../shared/types';

/**
 * The desktop tool rail's width model, mirrored from the Codex app.
 *
 * The rail is not given an absolute maximum. Instead the drag range is derived
 * from the room the workspace actually has: the rail may take everything except
 * a readable conversation column. The remembered value is the position inside
 * that range, so widening the window widens both panes instead of leaving the
 * rail at a stale pixel width.
 */
export const PANEL_MIN_WIDTH = 320;
/** Room the conversation keeps before the rail is allowed to grow further. */
export const CONVERSATION_MIN_WIDTH = 352;
export const PANEL_DEFAULT_WIDTH = DEFAULT_PANEL_WIDTH;
export const PANEL_KEYBOARD_STEP = 10;
/** Below this workspace width the rail cannot sit beside the conversation. */
export const PANEL_OVERLAY_BREAKPOINT = PANEL_MIN_WIDTH + CONVERSATION_MIN_WIDTH;

export interface PanelWidthRange {
  min: number;
  max: number;
}

export function panelWidthRange(containerWidth: number): PanelWidthRange {
  const available = Number.isFinite(containerWidth) ? containerWidth : 0;
  const max = Math.max(PANEL_MIN_WIDTH, available - CONVERSATION_MIN_WIDTH);
  return { min: Math.min(PANEL_MIN_WIDTH, max), max };
}

export function clampPanelWidth(width: number, containerWidth: number): number {
  const { min, max } = panelWidthRange(containerWidth);
  const value = Number.isFinite(width) ? width : PANEL_DEFAULT_WIDTH;
  return Math.max(min, Math.min(max, value));
}

export function ratioFromPanelWidth(width: number, containerWidth: number): number {
  const { min, max } = panelWidthRange(containerWidth);
  const span = max - min;
  if (!(span > 0)) return 0;
  return Math.min(1, Math.max(0, (clampPanelWidth(width, containerWidth) - min) / span));
}

export function panelWidthFromRatio(ratio: number, containerWidth: number): number {
  const { min, max } = panelWidthRange(containerWidth);
  const value = Number.isFinite(ratio) ? ratio : 0;
  return min + Math.min(1, Math.max(0, value)) * (max - min);
}

export function defaultPanelRatio(containerWidth: number): number {
  return ratioFromPanelWidth(PANEL_DEFAULT_WIDTH, containerWidth);
}
