/**
 * On-screen keys for the phone terminal.
 *
 * A phone keyboard only produces printable characters, so Esc, Tab, arrows and
 * control combinations are unreachable. The Ghostty input handler reads
 * `code`/modifiers off a real `keydown`, so the bar can synthesise the same
 * event the hardware keyboard would send — no separate input protocol.
 */

/** What the Ghostty key encoder reads; the visible label never matters. */
export interface TerminalKeySpec {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface TerminalKeyButton extends TerminalKeySpec {
  id: string;
  label: string;
  aria: string;
  /** Takes the leftover width in the main row (the space bar). */
  wide?: boolean;
  /** Compresses to a narrow keycap; used for ▲▼◀▶ and ^C-style labels. */
  compact?: boolean;
  /** Holding the key repeats it (arrows, paging, backspace). */
  repeat?: boolean;
}

export interface TerminalModifierButton {
  id: 'ctrl' | 'alt' | 'shift';
  label: string;
  aria: string;
}

export type TerminalModifiers = Record<'ctrl' | 'alt' | 'shift', boolean>;

export const NO_TERMINAL_MODIFIERS: TerminalModifiers = { ctrl: false, alt: false, shift: false };

export function hasTerminalModifier(modifiers: TerminalModifiers): boolean {
  return modifiers.ctrl || modifiers.alt || modifiers.shift;
}

/**
 * Merge a key's own modifiers with the sticky ones the user armed.
 * Ctrl+C, Ctrl+Shift+arrow and Alt+arrow are all reachable this way.
 */
export function terminalKeyInit(spec: TerminalKeySpec, modifiers: TerminalModifiers = NO_TERMINAL_MODIFIERS): KeyboardEventInit {
  return {
    key: spec.key,
    code: spec.code,
    bubbles: true,
    cancelable: true,
    ctrlKey: Boolean(spec.ctrlKey || modifiers.ctrl),
    altKey: Boolean(spec.altKey || modifiers.alt),
    shiftKey: Boolean(spec.shiftKey || modifiers.shift),
    metaKey: false,
  };
}

/**
 * Send one key to the Ghostty terminal mounted under `root`.
 * Dispatching on the hidden textarea mirrors a hardware keydown; the library's
 * listener sits on the host and receives it through bubbling even when the
 * software keyboard is closed.
 */
export function dispatchTerminalKey(root: ParentNode | null | undefined, spec: TerminalKeySpec, modifiers: TerminalModifiers = NO_TERMINAL_MODIFIERS): boolean {
  const textarea = root?.querySelector<HTMLTextAreaElement>('.terminal-pane-host textarea');
  if (!textarea) return false;
  textarea.dispatchEvent(new KeyboardEvent('keydown', terminalKeyInit(spec, modifiers)));
  return true;
}

const ESC: TerminalKeyButton = { id: 'esc', label: 'Esc', aria: 'Escape 键', key: 'Escape', code: 'Escape' };
const TAB: TerminalKeyButton = { id: 'tab', label: 'Tab', aria: 'Tab 键', key: 'Tab', code: 'Tab' };
const LEFT: TerminalKeyButton = { id: 'left', label: '←', aria: '左方向键', key: 'ArrowLeft', code: 'ArrowLeft', compact: true, repeat: true };
const UP: TerminalKeyButton = { id: 'up', label: '↑', aria: '上方向键', key: 'ArrowUp', code: 'ArrowUp', compact: true, repeat: true };
const DOWN: TerminalKeyButton = { id: 'down', label: '↓', aria: '下方向键', key: 'ArrowDown', code: 'ArrowDown', compact: true, repeat: true };
const RIGHT: TerminalKeyButton = { id: 'right', label: '→', aria: '右方向键', key: 'ArrowRight', code: 'ArrowRight', compact: true, repeat: true };
const SPACE: TerminalKeyButton = { id: 'space', label: '空格', aria: '空格键', key: ' ', code: 'Space', wide: true };
const BACKSPACE: TerminalKeyButton = { id: 'backspace', label: '⌫', aria: '退格键', key: 'Backspace', code: 'Backspace', compact: true, repeat: true };
const ENTER: TerminalKeyButton = { id: 'enter', label: '⏎', aria: '回车键', key: 'Enter', code: 'Enter' };
const HOME: TerminalKeyButton = { id: 'home', label: 'Home', aria: '行首键', key: 'Home', code: 'Home' };
const END: TerminalKeyButton = { id: 'end', label: 'End', aria: '行尾键', key: 'End', code: 'End' };
const PAGE_UP: TerminalKeyButton = { id: 'pageup', label: 'PgUp', aria: '上一页', key: 'PageUp', code: 'PageUp', repeat: true };
const PAGE_DOWN: TerminalKeyButton = { id: 'pagedown', label: 'PgDn', aria: '下一页', key: 'PageDown', code: 'PageDown', repeat: true };

export const TERMINAL_CTRL: TerminalModifierButton = {
  id: 'ctrl',
  label: 'Ctrl',
  aria: 'Control 组合键，点按后再按一个键',
};

export const TERMINAL_ALT: TerminalModifierButton = {
  id: 'alt',
  label: 'Alt',
  aria: 'Alt 组合键，点按后再按一个键',
};

export const TERMINAL_SHIFT: TerminalModifierButton = {
  id: 'shift',
  label: 'Shift',
  aria: 'Shift 组合键，点按后再按一个键',
};

/** One row entry in the always-visible bar. */
export type TerminalBarEntry =
  | { kind: 'key'; key: TerminalKeyButton }
  | { kind: 'modifier'; modifier: TerminalModifierButton }
  | { kind: 'more' };

/** Esc, Tab, Ctrl, arrows, space, and the expander — the keys a phone keyboard lacks most. */
export const TERMINAL_MAIN_ROW: readonly TerminalBarEntry[] = [
  { kind: 'key', key: ESC },
  { kind: 'key', key: TAB },
  { kind: 'modifier', modifier: TERMINAL_CTRL },
  { kind: 'key', key: LEFT },
  { kind: 'key', key: UP },
  { kind: 'key', key: DOWN },
  { kind: 'key', key: RIGHT },
  { kind: 'key', key: SPACE },
  { kind: 'more' },
];

/** The first row of the expandable panel: modifiers and non-printable navigation. */
export const TERMINAL_EXTRA_ROW: readonly TerminalBarEntry[] = [
  { kind: 'modifier', modifier: TERMINAL_ALT },
  { kind: 'modifier', modifier: TERMINAL_SHIFT },
  { kind: 'key', key: PAGE_UP },
  { kind: 'key', key: PAGE_DOWN },
  { kind: 'key', key: HOME },
  { kind: 'key', key: END },
  { kind: 'key', key: BACKSPACE },
  { kind: 'key', key: ENTER },
];

/** Terminal-control combos users reach for constantly; tapping one sends the whole chord. */
export const TERMINAL_COMBO_ROW: readonly TerminalKeyButton[] = [
  { id: 'ctrl-c', label: '^C', aria: 'Ctrl+C，中断当前命令', key: 'c', code: 'KeyC', ctrlKey: true, compact: true },
  { id: 'ctrl-d', label: '^D', aria: 'Ctrl+D，发送文件结束', key: 'd', code: 'KeyD', ctrlKey: true, compact: true },
  { id: 'ctrl-z', label: '^Z', aria: 'Ctrl+Z，挂起当前进程', key: 'z', code: 'KeyZ', ctrlKey: true, compact: true },
  { id: 'ctrl-l', label: '^L', aria: 'Ctrl+L，清屏', key: 'l', code: 'KeyL', ctrlKey: true, compact: true },
  { id: 'ctrl-r', label: '^R', aria: 'Ctrl+R，搜索历史命令', key: 'r', code: 'KeyR', ctrlKey: true, compact: true },
  { id: 'ctrl-a', label: '^A', aria: 'Ctrl+A，移到行首', key: 'a', code: 'KeyA', ctrlKey: true, compact: true },
  { id: 'ctrl-e', label: '^E', aria: 'Ctrl+E，移到行尾', key: 'e', code: 'KeyE', ctrlKey: true, compact: true },
  { id: 'ctrl-u', label: '^U', aria: 'Ctrl+U，删除到行首', key: 'u', code: 'KeyU', ctrlKey: true, compact: true },
  { id: 'ctrl-k', label: '^K', aria: 'Ctrl+K，删除到行尾', key: 'k', code: 'KeyK', ctrlKey: true, compact: true },
  { id: 'ctrl-w', label: '^W', aria: 'Ctrl+W，删除前一个词', key: 'w', code: 'KeyW', ctrlKey: true, compact: true },
];
