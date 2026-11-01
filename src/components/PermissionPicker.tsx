import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CLAUDE_PERMISSION_MODES, type ClaudePermissionMode } from '../../shared/permission-modes';
import { useIsMobile } from '../modal';
import { useHistoryDismiss } from '../use-history-dismiss';

function Check() {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>;
}

/** The launch-only permission mode of a new Claude Code Agent, inside the Claude Code choice. */
export function PermissionPicker({ value, onChange, label = 'Claude Code 权限' }: { value: ClaudePermissionMode; onChange: (mode: ClaudePermissionMode) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [confirmDanger, setConfirmDanger] = useState(false);
  const [anchor, setAnchor] = useState<{ top?: number; bottom?: number; left?: number; width?: number }>();
  const mobile = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const current = CLAUDE_PERMISSION_MODES.find(mode => mode.id === value) ?? CLAUDE_PERMISSION_MODES[0];
  const opensUp = anchor?.bottom !== undefined;
  // The phone presents the list as a sheet; back must close it.
  useHistoryDismiss(open, close);

  function show() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(280, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const below = window.innerHeight - rect.bottom - 12;
      // A picker near the bottom edge grows upward, keeping the trigger in view.
      setAnchor(below >= 320 ? { top: rect.bottom + 8, left, width } : { bottom: window.innerHeight - rect.top + 8, left, width });
    }
    setConfirmDanger(false);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setConfirmDanger(false);
    triggerRef.current?.focus();
  }
  function choose(mode: ClaudePermissionMode) {
    const option = CLAUDE_PERMISSION_MODES.find(item => item.id === mode);
    // Bypassing every check needs one deliberate confirmation, not a stray tap.
    if (option?.danger && value !== mode) { setConfirmDanger(true); return; }
    onChange(mode);
    close();
  }
  function confirmBypass() { onChange('bypassPermissions'); close(); }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (confirmDanger) { event.stopPropagation(); setConfirmDanger(false); return; }
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, confirmDanger]);
  // The alert owns the keyboard until it is answered.
  useEffect(() => { if (confirmDanger) cancelRef.current?.focus(); }, [confirmDanger]);

  const options = <div role="radiogroup" aria-label="Claude Code 权限模式" className="permission-group">
    {CLAUDE_PERMISSION_MODES.map(mode => <button key={mode.id} type="button" role="radio" aria-checked={value === mode.id} className={`permission-row${mode.danger ? ' is-danger' : ''}${value === mode.id ? ' is-selected' : ''}`} onClick={() => choose(mode.id)}>
      <span className="permission-row-label">{mode.label}</span>
      <span className="permission-row-check" aria-hidden="true">{value === mode.id && <Check />}</span>
    </button>)}
  </div>;
  const note = <p className="permission-note">{current.description}</p>;

  return <div className="agent-permission">
    <button ref={triggerRef} type="button" className={`agent-permission-trigger${value === 'bypassPermissions' ? ' is-danger' : ''}`} aria-label={`Claude Code 权限：${current.label}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => open ? close() : show()}>
      <span className="agent-permission-label">{label}</span>
      <span className="agent-permission-value">{current.label}</span>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </button>
    {open && createPortal(<>
      <button type="button" className={`permission-scrim${mobile ? ' is-sheet' : ''}`} aria-label="关闭权限模式选择" onClick={close} />
      {mobile
        ? <div className="permission-sheet" role="dialog" aria-modal="true" aria-label="权限模式">
            <div className="permission-grabber" aria-hidden="true" />
            <header className="permission-sheet-nav">
              <button type="button" className="permission-sheet-cancel" onClick={close}>取消</button>
              <h2>权限模式</h2>
              <span aria-hidden="true" />
            </header>
            <div className="permission-sheet-body">
              {options}
              {note}
            </div>
          </div>
        : <div className={`permission-pop${opensUp ? ' is-up' : ''}`} role="dialog" aria-label="权限模式" style={anchor}>
            <header className="permission-pop-head"><strong>Claude Code 权限</strong></header>
            {options}
            {note}
          </div>}
      {confirmDanger && <>
        <button type="button" className="permission-alert-scrim" aria-label="取消绕过权限" onClick={() => setConfirmDanger(false)} />
        <div className="permission-alert" role="alertdialog" aria-modal="true" aria-labelledby="permission-alert-title" aria-describedby="permission-alert-message">
          <div className="permission-alert-body">
            <h2 id="permission-alert-title">启用 bypassPermissions？</h2>
            <p id="permission-alert-message">这会跳过所有权限检查，Claude Code 将不再询问。仅在你信任当前任务时使用。</p>
          </div>
          <div className="permission-alert-actions">
            <button ref={cancelRef} type="button" className="permission-alert-cancel" onClick={() => setConfirmDanger(false)}>取消</button>
            <button type="button" className="permission-alert-confirm" onClick={confirmBypass}>启用</button>
          </div>
        </div>
      </>}
    </>, document.body)}
  </div>;
}
