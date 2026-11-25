import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  hasTerminalModifier,
  NO_TERMINAL_MODIFIERS,
  terminalKeyInit,
  TERMINAL_COMBO_ROW,
  TERMINAL_CTRL,
  TERMINAL_EXTRA_ROW,
  TERMINAL_MAIN_ROW,
  type TerminalBarEntry,
  type TerminalKeyButton,
} from '../src/terminal-keys.js';

const keyOf = (entry: TerminalBarEntry): TerminalKeyButton => {
  assert.equal(entry.kind, 'key', 'entry must be a key');
  return (entry as { kind: 'key'; key: TerminalKeyButton }).key;
};

test('the main row carries every key a phone keyboard cannot produce', () => {
  const kinds = TERMINAL_MAIN_ROW.map(entry => entry.kind === 'key' ? entry.key.id : entry.kind === 'modifier' ? entry.modifier.id : entry.kind);
  assert.deepEqual(kinds, ['esc', 'tab', 'ctrl', 'left', 'up', 'down', 'right', 'space', 'more'],
    'Esc, Tab, Ctrl, the arrow cluster, space and the expander lead the bar');
  const codes = TERMINAL_MAIN_ROW.filter(entry => entry.kind === 'key').map(entry => keyOf(entry).code);
  assert.deepEqual(codes, ['Escape', 'Tab', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Space'],
    'the encoder reads physical codes, so each key must name its real code');
  const space = TERMINAL_MAIN_ROW.map(entry => entry.kind === 'key' ? entry.key : undefined).find(key => key?.id === 'space');
  assert.equal(space?.key, ' ', 'space sends the printable space character');
  assert.equal(space?.wide, true, 'space takes the leftover width like a keyboard space bar');
});

test('the expandable row adds modifiers and non-printable navigation', () => {
  const kinds = TERMINAL_EXTRA_ROW.map(entry => entry.kind === 'key' ? entry.key.id : entry.kind === 'modifier' ? entry.modifier.id : 'more');
  assert.deepEqual(kinds, ['alt', 'shift', 'pageup', 'pagedown', 'home', 'end', 'backspace', 'enter'],
    'Alt/Shift latch, and paging/home/end/backspace/enter are one tap away');
  for (const id of ['pageup', 'pagedown', 'backspace']) {
    const key = TERMINAL_EXTRA_ROW.map(entry => entry.kind === 'key' ? entry.key : undefined).find(item => item?.id === id);
    assert.equal(key?.repeat, true, `${id} repeats while held`);
  }
});

test('combo keys send a real control chord', () => {
  const ids = TERMINAL_COMBO_ROW.map(key => key.id);
  for (const id of ['ctrl-c', 'ctrl-d', 'ctrl-z', 'ctrl-l', 'ctrl-r', 'ctrl-a', 'ctrl-e', 'ctrl-u', 'ctrl-k', 'ctrl-w']) {
    assert.ok(ids.includes(id), `${id} must be in the combo row`);
  }
  const ctrlC = TERMINAL_COMBO_ROW.find(key => key.id === 'ctrl-c');
  assert.deepEqual(
    { key: ctrlC?.key, code: ctrlC?.code, ctrlKey: ctrlC?.ctrlKey },
    { key: 'c', code: 'KeyC', ctrlKey: true },
    'Ctrl+C must encode as the Control modifier plus KeyC',
  );
  assert.ok(TERMINAL_COMBO_ROW.every(key => key.ctrlKey === true), 'every combo carries Control');
});

test('sticky modifiers merge with the key and do not leak into the next press', () => {
  const arrow = { key: 'ArrowLeft', code: 'ArrowLeft' };
  const plain = terminalKeyInit(arrow);
  assert.deepEqual(
    { ctrlKey: plain.ctrlKey, altKey: plain.altKey, shiftKey: plain.shiftKey, metaKey: plain.metaKey },
    { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
    'an unmodified key keeps every modifier off',
  );
  const altArrow = terminalKeyInit(arrow, { ...NO_TERMINAL_MODIFIERS, alt: true });
  assert.equal(altArrow.altKey, true, 'Alt latches onto the next key for word navigation');
  assert.equal(altArrow.ctrlKey, false, 'latching Alt does not also send Control');
  const shiftTab = terminalKeyInit({ key: 'Tab', code: 'Tab' }, { ...NO_TERMINAL_MODIFIERS, shift: true });
  assert.equal(shiftTab.shiftKey, true, 'Shift+Tab stays reachable from the extra row');
  assert.equal(hasTerminalModifier(NO_TERMINAL_MODIFIERS), false, 'nothing is latched by default');
  assert.equal(hasTerminalModifier({ ctrl: false, alt: true, shift: false }), true, 'any latch counts');
  assert.equal(TERMINAL_CTRL.id, 'ctrl', 'the always-visible modifier is Control');
});

test('the phone bar is hidden on desktop and keeps a 44px touch row on phones', () => {
  const css = readFileSync(fileURLToPath(new URL('../src/components/terminal-pane.css', import.meta.url)), 'utf8');
  assert.match(css, /\.terminal-pane-keys\{display:none\}/, 'the desktop has a hardware keyboard and no bar');
  assert.match(css, /\.terminal-pane-key\{[^}]*height:38px/s, 'each keycap is 38 high inside the bar');
  assert.match(css, /\.terminal-pane-keys\{[^}]*padding:3px 8px calc\(3px \+ var\(--safe-bottom\)\)/s,
    'the bar keeps the home-indicator inset when the keyboard is closed');
  assert.match(css, /:root\[data-keyboard="open"\] \.terminal-pane-keys\{padding-bottom:3px\}/,
    'the inset is dropped while the keyboard covers it');
  assert.match(css, /\.terminal-pane-keys-panel\{[^}]*position:absolute[^}]*bottom:100%/s,
    'the extra rows float above the bar instead of resizing the terminal');
  assert.match(css, /@media \(max-width:959px\)/, 'the bar belongs to the phone layout only');
});
