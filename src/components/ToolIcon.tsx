import type { ReactNode } from 'react';

export type ToolIconName = 'close' | 'refresh' | 'search' | 'file' | 'folder' | 'chevron' | 'agents' | 'lock' | 'tool' | 'terminal' | 'panel' | 'download';

/** The line icons shared by the tools rail and the phone subagent sheet. */
export function ToolIcon({ name, size = 15, className }: { name: ToolIconName; size?: number; className?: string }) {
  const paths: Record<ToolIconName, ReactNode> = {
    close: <path d="m6 6 12 12M18 6 6 18" />,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6.1A8 8 0 0 1 19.8 11M4.2 13A8 8 0 0 0 17.9 17.9" /></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
    file: <><path d="M14 3H6v18h12V7zM14 3v5h4M9 12h6M9 16h6" /></>,
    folder: <path d="M3 6h7l2 2h9v12H3z" />,
    chevron: <path d="m9 5 7 7-7 7" />,
    agents: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 15a5 5 0 0 1 4 5" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    tool: <path d="m14 5 5 5M4 20l7-7a6 6 0 0 0 8-8l-4 4-3-3 4-4a6 6 0 0 0-8 8l-7 7z" />,
    terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>,
    panel: <><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M15 3v18" /></>,
    download: <><path d="M12 4v11" /><path d="m7.5 10.5 4.5 4.5 4.5-4.5" /><path d="M5 20h14" /></>,
  };
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
