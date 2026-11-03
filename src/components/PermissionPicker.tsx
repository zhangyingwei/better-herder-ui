import { useRef, useState } from 'react';
import { CLAUDE_PERMISSION_MODES, type ClaudePermissionMode } from '../../shared/permission-modes';
import { useIsMobile } from '../modal';
import { AlertDialog, Icon, ListRow, Popover, Sheet } from '../ui';

/** The launch-only permission mode of a new Claude Code Agent, inside the Claude Code choice. */
export function PermissionPicker({ value, onChange, label = 'Claude Code 权限' }: { value: ClaudePermissionMode; onChange: (mode: ClaudePermissionMode) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [confirmDanger, setConfirmDanger] = useState(false);
  const mobile = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = CLAUDE_PERMISSION_MODES.find(mode => mode.id === value) ?? CLAUDE_PERMISSION_MODES[0];

  function show() {
    setConfirmDanger(false);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setConfirmDanger(false);
  }
  function choose(mode: ClaudePermissionMode) {
    const option = CLAUDE_PERMISSION_MODES.find(item => item.id === mode);
    // Bypassing every check needs one deliberate confirmation, not a stray tap.
    if (option?.danger && value !== mode) { setConfirmDanger(true); return; }
    onChange(mode);
    close();
  }
  function confirmBypass() { onChange('bypassPermissions'); close(); }

  const options = <div role="radiogroup" aria-label="Claude Code 权限模式" className="permission-group">
    {CLAUDE_PERMISSION_MODES.map(mode => <ListRow key={mode.id} role="radio" aria-checked={value === mode.id} danger={mode.danger} className="permission-row" title={<span className="permission-row-label">{mode.label}</span>} trailing={<span className="permission-row-check" aria-hidden="true">{value === mode.id && <Icon name="check" size={20} strokeWidth={2.3} />}</span>} onClick={() => choose(mode.id)} />)}
  </div>;
  const note = <p className="permission-note">{current.description}</p>;

  return <div className="agent-permission">
    <button ref={triggerRef} type="button" className={`agent-permission-trigger${value === 'bypassPermissions' ? ' is-danger' : ''}`} aria-label={`Claude Code 权限：${current.label}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => open ? close() : show()}>
      <span className="agent-permission-label">{label}</span>
      <span className="agent-permission-value">{current.label}</span>
      <Icon name="chevron" size={12} strokeWidth={1.8} />
    </button>
    {!mobile && <Popover open={open} onClose={close} title="Claude Code 权限" anchor={triggerRef.current} navAction="none">
      {options}
      {note}
    </Popover>}
    {mobile && <Sheet open={open} onClose={close} title="权限模式" mobile={mobile} navAction="cancel">
      {options}
      {note}
    </Sheet>}
    <AlertDialog open={confirmDanger} title="启用 bypassPermissions？" message="这会跳过所有权限检查，Claude Code 将不再询问。仅在你信任当前任务时使用。" className="permission-confirm" actions={[
      { label: '取消', tone: 'cancel', onSelect: () => setConfirmDanger(false) },
      { label: '启用', tone: 'destructive', onSelect: confirmBypass },
    ]} onClose={() => setConfirmDanger(false)} />
  </div>;
}
