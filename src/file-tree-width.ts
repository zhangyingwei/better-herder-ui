/**
 * The file tree's own drag range inside the tools rail.
 *
 * The tree sits beside the file preview, so the rail's width decision is not
 * enough: a long path may need more room while the panel itself stays the same.
 * The width is kept in pixels (paths are absolute) and capped so the preview
 * never drops below a usable column.
 */
export const FILE_TREE_MIN_WIDTH = 108;
export const FILE_TREE_MAX_WIDTH = 480;
export const FILE_TREE_VIEWER_MIN_WIDTH = 220;
export const FILE_TREE_DEFAULT_WIDTH = 190;
export const FILE_TREE_KEYBOARD_STEP = 10;

export interface FileTreeRange {
  min: number;
  max: number;
}

export function fileTreeRange(containerWidth: number): FileTreeRange {
  const available = Number.isFinite(containerWidth) ? containerWidth : 0;
  const max = Math.max(FILE_TREE_MIN_WIDTH, Math.min(FILE_TREE_MAX_WIDTH, available - FILE_TREE_VIEWER_MIN_WIDTH));
  return { min: Math.min(FILE_TREE_MIN_WIDTH, max), max };
}

export function clampFileTreeWidth(width: number, containerWidth: number): number {
  const { min, max } = fileTreeRange(containerWidth);
  const value = Number.isFinite(width) ? width : FILE_TREE_DEFAULT_WIDTH;
  return Math.round(Math.max(min, Math.min(max, value)));
}
