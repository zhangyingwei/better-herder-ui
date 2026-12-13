import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from 'motion/react';
import type { Agent, Message, Project, Run } from '../../shared/types';
import { useOverlayState } from '../ui/primitives/overlay-stack';
import { SubagentList } from './SubagentList';
import { subagentMark, subagentStack } from '../subagents';
import { useScrimDismiss } from '../scrim';
import { useHistoryDismiss } from '../use-history-dismiss';
import { SubagentDetail } from './SubagentView';
import './subagents.css';

const BackIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m14 6-6 6 6 6" />
  </svg>
);

/** The header stack and its sheet follow the active Agent; App hides it when there are no children. */
export function SubagentSwitcher({ subagents, messages, runs, project, onOpenFile, onOpenPanel, panelOpen = false }: {
  subagents: Agent[];
  messages: Message[];
  runs: Run[];
  project: Project;
  onOpenFile: (path: string) => void;
  /** Desktop uses the existing tools rail; phones own the sheet below. */
  onOpenPanel?: () => void;
  panelOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { visible, overflow } = subagentStack(subagents);
  function closeSheet() {
    setOpen(false);
    setSelectedId(undefined);
    triggerRef.current?.focus();
  }
  // A removed child must not reopen itself if a later snapshot brings it back.
  useEffect(() => {
    if (selectedId && !subagents.some(agent => agent.id === selectedId)) setSelectedId(undefined);
  }, [subagents, selectedId]);
  // The sheet is a top-level overlay; system back must close it, not the app.
  useHistoryDismiss(!onOpenPanel && open, closeSheet);
  if (!visible.length) return null;
  const running = subagents.filter(agent => agent.status === 'running').length;
  const selected = subagents.find(agent => agent.id === selectedId);
  return <>
    <button ref={triggerRef} type="button" className="subagent-stack" aria-label={`查看子代理，共 ${subagents.length} 个${running > 0 ? `，${running} 个进行中` : ''}`} aria-haspopup={onOpenPanel ? undefined : 'dialog'} aria-expanded={onOpenPanel ? panelOpen : open} data-edge-swipe="ignore" onClick={() => onOpenPanel ? onOpenPanel() : setOpen(true)}>
      {visible.map(agent => <span key={agent.id} className="subagent-avatar" aria-hidden="true">
        <span>{subagentMark(agent)}</span>
        <i className={`subagent-avatar-state is-${agent.status}`} />
      </span>)}
      {overflow > 0 && <span className="subagent-avatar is-overflow" aria-hidden="true">+{overflow}</span>}
    </button>
    <AnimatePresence>
      {!onOpenPanel && open && <SubagentSheet agents={subagents} selected={selected} onSelect={setSelectedId} onClose={closeSheet} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} />}
    </AnimatePresence>
  </>;
}

function SubagentSheet({ agents, selected, onSelect, onClose, project, messages, runs, onOpenFile }: {
  agents: Agent[];
  selected?: Agent;
  onSelect: (id: string | undefined) => void;
  onClose: () => void;
  project: Project;
  messages: Message[];
  runs: Run[];
  onOpenFile: (path: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [lastViewedId, setLastViewedId] = useState<string>();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const overlayId = useId();
  // The one overlay stack owns Esc and tells App that a dialog is open, so the
  // conversation's tab/edge gestures stay inert under the sheet. Esc follows
  // the sheet's own rule: leave the detail first, then close.
  useOverlayState({
    id: overlayId,
    active: true,
    trap: true,
    dismissible: true,
    history: false,
    close: () => { if (selectedRef.current) onSelect(undefined); else onClose(); },
  });
  const reduced = useReducedMotion();
  const dragControls = useDragControls();
  const dismiss = useScrimDismiss(onClose);
  const dragProps = reduced ? {} : {
    drag: 'y' as const,
    dragControls,
    dragListener: false,
    dragSnapToOrigin: true,
    dragConstraints: { top: 0, bottom: 0 },
    dragElastic: { top: 0, bottom: 1 },
    onDragEnd: (_: unknown, info: PanInfo) => {
      if (info.offset.y > 90 || info.velocity.y > 600) onClose();
    },
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),summary,a[href],[tabindex="0"]') ?? [])]
      .filter(element => element.getClientRects().length > 0 && !element.closest('[hidden]'));
    // Focus the dialog itself, not a row: iOS Safari treats script focus as
    // :focus-visible and would paint a stray focus ring on open.
    ref.current?.focus({ preventScroll: true });
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); if (selectedRef.current) onSelect(undefined); else onClose(); return; }
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!ref.current?.contains(document.activeElement) || document.activeElement === ref.current) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  // The list restores its own row focus on return; only entering a detail moves it here.
  useEffect(() => {
    if (selected) backRef.current?.focus({ preventScroll: true });
  }, [selected?.id]);

  return <motion.div className="subagent-sheet-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} {...dismiss}>
    <motion.div ref={ref} className={`subagent-sheet${selected ? ' is-detail' : ''}`} role="dialog" aria-modal="true" aria-label="子代理" tabIndex={-1}
      initial={reduced ? { opacity: 0 } : { y: '100%' }} animate={reduced ? { opacity: 1 } : { y: 0 }} exit={reduced ? { opacity: 0 } : { y: '100%' }}
      transition={reduced ? { duration: .12 } : { type: 'spring', stiffness: 330, damping: 36 }} {...dragProps}>
      <div className="subagent-sheet-grab" aria-hidden="true" onPointerDown={event => { if (!reduced) dragControls.start(event); }} />
      <header>
        {selected && <button ref={backRef} type="button" className="icon-button subagent-sheet-back" aria-label="返回子代理列表" onClick={() => onSelect(undefined)}><BackIcon /></button>}
        <h2>{selected ? '子代理进度' : '子代理'}</h2>
        <button type="button" className="subagent-sheet-done" aria-label="完成，关闭子代理面板" onClick={onClose}>完成</button>
      </header>
      <div className="subagent-sheet-body">
        <SubagentList agents={agents} active={!selected} lastViewedId={lastViewedId} onSelect={id => { setLastViewedId(id); onSelect(id); }} />
        {selected && <div className="tools subagent-sheet-tools"><SubagentDetail key={selected.id} agent={selected} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} /></div>}
      </div>
    </motion.div>
  </motion.div>;
}
