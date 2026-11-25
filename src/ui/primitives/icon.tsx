import type { ReactNode, SVGProps } from 'react';
import { cx } from '../internal/cx';
import './icon.css';

/**
 * The single line-icon registry. Geometry follows App.tsx's `Glyph` where the
 * two disagree (see docs/implementation/design-system/02-primitives.md §4.4);
 * per-call sizes and stroke widths stay on the props so migrations keep their
 * current rendering. Brand marks (AgentMark, ModelIcon, Wordmark) are not line
 * icons and deliberately stay out.
 */
export const ICON_NAMES = [
  'alert', 'alert-circle', 'archive', 'arrow', 'back', 'bell', 'brain', 'branch', 'browser',
  'camera', 'check', 'chevron', 'chevron-down', 'clock', 'close', 'collapse', 'diff', 'disk', 'down', 'expand',
  'file', 'fit', 'folder', 'folder-open', 'folder-plus', 'forward', 'gear', 'globe',
  'go', 'image', 'install', 'link', 'lock', 'menu', 'more', 'panel', 'plus',
  'preview', 'refresh', 'reload', 'retry', 'search', 'send', 'source', 'spark',
  'stop', 'task', 'terminal', 'tool', 'type', 'up', 'upload', 'window', 'agents',
] as const;

export type IconName = (typeof ICON_NAMES)[number];

const PATHS: Record<IconName, ReactNode> = {
  // App.tsx Glyph
  alert: <><path d="M12 7.5v5.4" /><path d="M12 16.6h.01" /></>,
  // Lid, body and the middle label line: the same line weight as every other icon.
  archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12.5h4" /></>,
  arrow: <path d="M7 17 17 7M7 7h10v10" />,
  back: <path d="m15 6-6 6 6 6" />,
  branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" />,
  'folder-open': <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 8 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  panel: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M15 3v18" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>,

  // SettingsGlyph
  bell: <><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>,
  file: <><path d="M6 3h7l5 5v13H6Z" /><path d="M13 3v5h5" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.6 2.5 4 5.6 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.6-4-9s1.4-6.5 4-9Z" /></>,
  link: <><path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  type: <><path d="M4 7V4h16v3" /><path d="M12 4v16" /><path d="M8.5 20h7" /></>,
  window: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 8h18" /></>,

  // ProjectPicker
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  disk: <><rect x="3" y="5" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="6" rx="2" /><path d="M7 8.5h.01M7 16h.01" /></>,
  'folder-plus': <><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v12H3Z" /><path d="M12 11v6M9 14h6" /></>,
  go: <path d="M4 12h15M13 6l6 6-6 6" />,

  // Conversation
  brain: <path d="M12 18V5M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4M17.707 6.294A3 3 0 1 0 12 5a3 3 0 1 0-5.707 1.294M17.996 5.125a4 4 0 0 1 2.526 5.77M18 18a4 4 0 0 0 2-7.465M19.967 17.482a4 4 0 1 1-7.967.517 4 4 0 1 1-7.967-.517M6 18a4 4 0 0 1-2-7.465M6.004 5.125a4 4 0 0 0-2.526 5.77" />,
  camera: <path d="M4 8h3l2-2h6l2 2h3v11H4zM9 13a3 3 0 1 0 6 0 3 3 0 0 0-6 0" />,
  down: <path d="M12 4v16m-6-6 6 6 6-6" />,
  image: <path d="M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5" />,
  retry: <path d="M4 11a8 8 0 1 1 2 7M4 4v7h7" />,
  send: <path d="M12 19V5m-6 6 6-6 6 6" />,
  spark: <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" />,
  stop: <path d="M7 7h10v10H7z" />,
  up: <path d="M12 20V4m-6 6 6-6 6 6" />,
  upload: <path d="M12 16V4m-5 5 5-5 5 5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" />,

  // ToolIcon / EmptyState / ViewerNotice
  agents: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 15a5 5 0 0 1 4 5" /></>,
  'alert-circle': <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V13M12 16.5h.01" /></>,
  browser: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.4 4 5.5 4 9s-1.5 6.6-4 9c-2.5-2.4-4-5.5-4-9s1.5-6.6 4-9Z" /></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
  task: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>,
  tool: <path d="m14 5 5 5M4 20l7-7a6 6 0 0 0 8-8l-4 4-3-3 4-4a6 6 0 0 0-8 8l-7 7z" />,

  // PwaPrompts / FileViewer
  diff: <path d="M4 7h8M8 3v8M12 18h8" />,
  fit: <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />,
  forward: <path d="m10 6 6 6-6 6" />,
  install: <><path d="M12 4v10" /><path d="m8.5 10.5 3.5 3.5 3.5-3.5" /><path d="M5 19h14" /></>,
  preview: <><path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.5" /></>,
  reload: <path d="M20 7v5h-5M4 17v-5h5M6.1 6.1A8 8 0 0 1 19.8 11M4.2 13A8 8 0 0 0 17.9 17.9" />,
  source: <path d="m9 7-5 5 5 5M15 7l5 5-5 5" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  // File preview window: take the viewport, or return to the wide card.
  expand: <><path d="M14 4h6v6" /><path d="M20 4 13 11" /><path d="M10 20H4v-6" /><path d="M4 20l7-7" /></>,
  collapse: <><path d="M20 10h-6V4" /><path d="M14 10l7-7" /><path d="M4 14h6v6" /><path d="M10 14l-7 7" /></>,
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name' | 'width' | 'height' | 'viewBox' | 'fill' | 'stroke' | 'strokeWidth'> {
  name: IconName;
  /** Default 16. Existing call sites use 11–30; pass the old value to keep the same rendering. */
  size?: number;
  /** Default 1.55. Existing call sites use 1.5–2.3. */
  strokeWidth?: number;
  /** Only for an icon that carries meaning on its own; icon-only buttons label the button instead. */
  label?: string;
}

export function Icon({ name, size = 16, strokeWidth = 1.55, label, className, ...rest }: IconProps) {
  return (
    <svg
      {...rest}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx('ui-icon', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
