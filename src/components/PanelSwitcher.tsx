import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Agent, Panel } from '../../shared/types';
import { PANEL_STATUS_TEXT, panelMark, panelOrder, panelStack, panelState, type PanelState } from '../panel-switcher';
import { useScrimDismiss } from '../scrim';

const CloseIcon = () => (
  <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

function PanelAvatar({ panel, state, active }: { panel: Panel; state: PanelState; active: boolean }) {
  return (
    <span className={`panel-avatar${active ? ' is-active' : ''}`} aria-hidden="true">
      <span className="panel-avatar-mark">{panelMark(panel)}</span>
      <i className={`panel-avatar-state is-${state}`} />
    </span>
  );
}

function PanelSwitchSheet({ panels, activeId, agents, onSelect, onNewPanel, onClose }: {
  panels: Panel[];
  activeId: string;
  agents: Agent[];
  onSelect: (panel: Panel) => void;
  onNewPanel: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const dismiss = useScrimDismiss(onClose);
  const ordered = panelOrder(panels, activeId);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]') ?? [])];
    // Focus the dialog itself, not the current row: iOS Safari treats script focus as
    // :focus-visible and would paint a stray focus ring around the row on open.
    ref.current?.focus({ preventScroll: true });
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!ref.current?.contains(document.activeElement) || document.activeElement === ref.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);

  return (
    <motion.div className="panel-sheet-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} {...dismiss}>
      <motion.div ref={ref} className="panel-sheet" role="dialog" aria-modal="true" aria-label="切换会话" tabIndex={-1}
        initial={reduced ? { opacity: 0 } : { y: '100%' }} animate={reduced ? { opacity: 1 } : { y: 0 }} exit={reduced ? { opacity: 0 } : { y: '100%' }}
        transition={reduced ? { duration: .12 } : { type: 'spring', stiffness: 330, damping: 36 }}>
        <div className="panel-sheet-grab" aria-hidden="true" />
        <header><h2>切换会话</h2><button className="icon-button" aria-label="关闭切换会话" onClick={onClose}><CloseIcon /></button></header>
        <ul className="panel-sheet-list">
          {ordered.map(item => {
            const active = item.id === activeId;
            const state = panelState(agents, item.id);
            return <li key={item.id}>
              <button type="button" className={`panel-sheet-row${active ? ' is-active' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => { onSelect(item); onClose(); }}>
                <PanelAvatar panel={item} state={state} active={active} />
                <span className="panel-sheet-name" title={item.title || '未命名会话'}>{item.title || '未命名会话'}</span>
                {active && <span className="panel-sheet-current">当前</span>}
                <span className={`panel-sheet-state is-${state}`}>
                  {state === 'running' ? <i className="panel-state-pulse" aria-hidden="true" /> : state === 'done' ? <span aria-hidden="true">✓</span> : state === 'blocked' || state === 'error' ? <span aria-hidden="true">!</span> : null}
                  {PANEL_STATUS_TEXT[state]}
                </span>
              </button>
            </li>;
          })}
        </ul>
        <button type="button" className="panel-sheet-new" onClick={() => { onNewPanel(); onClose(); }}><span aria-hidden="true">＋</span>新建会话</button>
      </motion.div>
    </motion.div>
  );
}

export function PanelSwitcher({ panels, activeId, agents, onSelect, onNewPanel }: {
  panels: Panel[];
  activeId: string;
  agents: Agent[];
  onSelect: (panel: Panel) => void;
  onNewPanel: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { visible, overflow } = panelStack(panels, activeId);
  if (visible.length < 2) return null;
  const runningCount = panels.filter(item => panelState(agents, item.id) === 'running').length;

  return <>
    <button ref={triggerRef} type="button" className="panel-stack" aria-label={`切换会话，共 ${panels.length} 个${runningCount > 0 ? `，${runningCount} 个进行中` : ''}`} aria-haspopup="dialog" aria-expanded={open} data-edge-swipe="ignore" onClick={() => setOpen(true)}>
      {visible.map(item => <PanelAvatar key={item.id} panel={item} state={panelState(agents, item.id)} active={item.id === activeId} />)}
      {overflow > 0 && <span className="panel-avatar is-overflow" aria-hidden="true">+{overflow}</span>}
    </button>
    <AnimatePresence>
      {open && <PanelSwitchSheet panels={panels} activeId={activeId} agents={agents} onSelect={onSelect} onNewPanel={onNewPanel} onClose={() => { setOpen(false); triggerRef.current?.focus(); }} />}
    </AnimatePresence>
  </>;
}
