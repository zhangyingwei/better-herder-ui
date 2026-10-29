import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from 'motion/react';
import type { Agent, Message, Project, Run } from '../../shared/types';
import { STATUS_TEXT } from '../status-copy';
import { subagentMark, subagentStack } from '../subagents';
import { useScrimDismiss } from '../scrim';
import { useHistoryDismiss } from '../use-history-dismiss';
import { SubagentDetail } from './SubagentView';
import './subagents.css';

const CloseIcon = () => (
  <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

const BackIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m14 6-6 6 6 6" />
  </svg>
);

const ChevronIcon = () => (
  <svg className="subagent-sheet-chevron" width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m9 5 7 7-7 7" />
  </svg>
);

/** The header stack and its sheet follow the active Agent; App hides it when there are no children. */
export function SubagentSwitcher({ subagents, messages, runs, project, onOpenFile }: {
  subagents: Agent[];
  messages: Message[];
  runs: Run[];
  project: Project;
  onOpenFile: (path: string) => void;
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
  // The sheet is a top-level overlay; system back must close it, not the app.
  useHistoryDismiss(open, closeSheet);
  if (!visible.length) return null;
  const running = subagents.filter(agent => agent.status === 'running').length;
  const selected = subagents.find(agent => agent.id === selectedId);
  return <>
    <button ref={triggerRef} type="button" className="subagent-stack" aria-label={`查看子代理，共 ${subagents.length} 个${running > 0 ? `，${running} 个进行中` : ''}`} aria-haspopup="dialog" aria-expanded={open} data-edge-swipe="ignore" onClick={() => setOpen(true)}>
      {visible.map(agent => <span key={agent.id} className="subagent-avatar" aria-hidden="true">
        <span>{subagentMark(agent)}</span>
        <i className={`subagent-avatar-state is-${agent.status}`} />
      </span>)}
      {overflow > 0 && <span className="subagent-avatar is-overflow" aria-hidden="true">+{overflow}</span>}
    </button>
    <AnimatePresence>
      {open && <SubagentSheet agents={subagents} selected={selected} onSelect={setSelectedId} onClose={closeSheet} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} />}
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
  const reduced = useReducedMotion();
  const dragControls = useDragControls();
  const dismiss = useScrimDismiss(onClose);
  const dragProps = reduced ? {} : {
    drag: 'y' as const,
    dragControls,
    dragListener: false,
    dragSnapToOrigin: true,
    dragConstraints: { top: 0, bottom: 0 },
    dragElastic: { top: 0, bottom: 0.35 },
    onDragEnd: (_: unknown, info: PanInfo) => {
      if (info.offset.y > 90 || info.velocity.y > 600) onClose();
    },
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]') ?? [])];
    // Focus the dialog itself, not a row: iOS Safari treats script focus as
    // :focus-visible and would paint a stray focus ring on open.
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
  // Opening a thread unmounts the row that had focus; hand it to the back button.
  useEffect(() => {
    if (selected) backRef.current?.focus({ preventScroll: true });
    else ref.current?.focus({ preventScroll: true });
  }, [selected?.id]);

  return <motion.div className="subagent-sheet-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} {...dismiss}>
    <motion.div ref={ref} className={`subagent-sheet${selected ? ' is-detail' : ''}`} role="dialog" aria-modal="true" aria-label="子代理" tabIndex={-1}
      initial={reduced ? { opacity: 0 } : { y: '100%' }} animate={reduced ? { opacity: 1 } : { y: 0 }} exit={reduced ? { opacity: 0 } : { y: '100%' }}
      transition={reduced ? { duration: .12 } : { type: 'spring', stiffness: 330, damping: 36 }} {...dragProps}>
      <div className="subagent-sheet-grab" aria-hidden="true" onPointerDown={event => { if (!reduced) dragControls.start(event); }} />
      <header>
        {selected && <button ref={backRef} type="button" className="icon-button subagent-sheet-back" aria-label="返回子代理列表" onClick={() => onSelect(undefined)}><BackIcon /></button>}
        <h2>{selected ? '子代理进度' : '子代理'}</h2>
        <button type="button" className="icon-button" aria-label="关闭子代理面板" onClick={onClose}><CloseIcon /></button>
      </header>
      <div className="subagent-sheet-body">
        {selected
          ? <div className="tools subagent-sheet-tools"><SubagentDetail key={selected.id} agent={selected} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} /></div>
          : <ul className="subagent-sheet-list" aria-label="选择子代理">{agents.map(agent => <li key={agent.id}>
            <button type="button" className="subagent-sheet-row" aria-label={`${agent.name}，${STATUS_TEXT[agent.status]}`} onClick={() => onSelect(agent.id)}>
              <span className="subagent-avatar" aria-hidden="true"><span>{subagentMark(agent)}</span><i className={`subagent-avatar-state is-${agent.status}`} /></span>
              <span className="subagent-sheet-name" title={agent.name}>{agent.name}</span>
              <span className={`subagent-sheet-state is-${agent.status}`}>{STATUS_TEXT[agent.status]}</span>
              <ChevronIcon />
            </button>
          </li>)}</ul>}
      </div>
    </motion.div>
  </motion.div>;
}
