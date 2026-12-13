import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  hasTerminalModifier,
  NO_TERMINAL_MODIFIERS,
  TERMINAL_COMBO_ROW,
  TERMINAL_EXTRA_ROW,
  TERMINAL_MAIN_ROW,
  type TerminalBarEntry,
  type TerminalKeyButton,
  type TerminalKeySpec,
  type TerminalModifierButton,
  type TerminalModifiers,
} from '../terminal-keys';
import { Icon } from '../ui';

/** Holding an arrow/paging key starts repeating like a hardware keyboard. */
const REPEAT_DELAY_MS = 420;
const REPEAT_INTERVAL_MS = 68;

/**
 * The phone's terminal accessory bar.
 *
 * Every button acts on `pointerdown` with `preventDefault` so the hidden
 * terminal textarea keeps focus — the software keyboard stays open and the
 * terminal keeps receiving the next key. Modifiers latch once and clear after
 * the following key, matching how a terminal keyboard behaves.
 */
export function TerminalKeyBar({ disabled, onKey }: {
  disabled: boolean;
  onKey: (spec: TerminalKeySpec, modifiers: TerminalModifiers) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [modifiers, setModifiers] = useState<TerminalModifiers>(NO_TERMINAL_MODIFIERS);
  const repeatDelay = useRef<number | null>(null);
  const repeatInterval = useRef<number | null>(null);

  const stopRepeat = () => {
    if (repeatDelay.current !== null) {
      window.clearTimeout(repeatDelay.current);
      repeatDelay.current = null;
    }
    if (repeatInterval.current !== null) {
      window.clearInterval(repeatInterval.current);
      repeatInterval.current = null;
    }
  };

  useEffect(() => () => {
    if (repeatDelay.current !== null) window.clearTimeout(repeatDelay.current);
    if (repeatInterval.current !== null) window.clearInterval(repeatInterval.current);
  }, []);

  const send = (key: TerminalKeySpec, atPress: TerminalModifiers) => {
    onKey(key, atPress);
    // The sticky modifier belongs to exactly one following key.
    if (hasTerminalModifier(atPress)) setModifiers(NO_TERMINAL_MODIFIERS);
  };

  const press = (key: TerminalKeyButton) => {
    stopRepeat();
    if (disabled) return;
    send(key, modifiers);
  };

  const startKey = (event: ReactPointerEvent<HTMLButtonElement>, key: TerminalKeyButton) => {
    event.preventDefault();
    stopRepeat();
    if (disabled) return;
    const atPress = modifiers;
    send(key, atPress);
    if (!key.repeat) return;
    repeatDelay.current = window.setTimeout(() => {
      repeatInterval.current = window.setInterval(() => onKey(key, atPress), REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };

  const toggleModifier = (id: TerminalModifierButton['id']) => {
    stopRepeat();
    if (disabled) return;
    setModifiers(current => ({ ...current, [id]: !current[id] }));
  };

  const toggleExpanded = () => {
    stopRepeat();
    if (disabled) return;
    const next = !expanded;
    setExpanded(next);
    // A latched Shift/Alt would be invisible once the panel folds away.
    if (!next) setModifiers(NO_TERMINAL_MODIFIERS);
  };

  const renderModifier = (modifier: TerminalModifierButton) => {
    const active = modifiers[modifier.id];
    return <button
      key={modifier.id}
      type="button"
      className={`terminal-pane-key is-modifier${active ? ' is-active' : ''}`}
      aria-label={modifier.aria}
      aria-pressed={active}
      disabled={disabled}
      onPointerDown={event => { event.preventDefault(); toggleModifier(modifier.id); }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => { if (event.detail === 0) toggleModifier(modifier.id); }}
    >{modifier.label}</button>;
  };

  const renderKey = (key: TerminalKeyButton) => {
    const className = `terminal-pane-key${key.wide ? ' is-wide' : ''}${key.compact ? ' is-compact' : ''}`;
    return <button
      key={key.id}
      type="button"
      className={className}
      aria-label={key.aria}
      disabled={disabled}
      onPointerDown={event => startKey(event, key)}
      onPointerUp={stopRepeat}
      onPointerCancel={stopRepeat}
      onPointerLeave={stopRepeat}
      onContextMenu={event => event.preventDefault()}
      onClick={event => { if (event.detail === 0) press(key); }}
    >{key.label}</button>;
  };

  const renderEntry = (entry: TerminalBarEntry) => {
    if (entry.kind === 'key') return renderKey(entry.key);
    if (entry.kind === 'modifier') return renderModifier(entry.modifier);
    return <button
      key="more"
      type="button"
      className={`terminal-pane-key is-more${expanded ? ' is-active' : ''}`}
      aria-label={expanded ? '收起更多按键' : '展开更多按键'}
      aria-expanded={expanded}
      disabled={disabled}
      onPointerDown={event => { event.preventDefault(); toggleExpanded(); }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => { if (event.detail === 0) toggleExpanded(); }}
    ><Icon name="chevron-down" size={14} /></button>;
  };

  return <div className={`terminal-pane-keys${disabled ? ' is-disabled' : ''}`} role="toolbar" aria-label="终端快捷键" data-tab-swipe="ignore" data-edge-swipe="ignore">
    {expanded && <div className="terminal-pane-keys-panel">
      <div className="terminal-pane-keys-row" role="group" aria-label="更多终端按键">
        {TERMINAL_EXTRA_ROW.map(renderEntry)}
      </div>
      <div className="terminal-pane-keys-row is-combos" role="group" aria-label="终端组合键">
        {TERMINAL_COMBO_ROW.map(renderKey)}
      </div>
    </div>}
    <div className="terminal-pane-keys-row is-main" role="group" aria-label="常用终端按键">
      {TERMINAL_MAIN_ROW.map(renderEntry)}
    </div>
  </div>;
}
