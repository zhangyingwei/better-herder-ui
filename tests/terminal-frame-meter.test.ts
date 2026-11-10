import test from 'node:test';
import assert from 'node:assert/strict';
import { terminalPaneId } from '../src/terminal-frame-meter.js';

test('only pane terminal URLs name a pane to meter', () => {
  assert.equal(terminalPaneId('/api/panes/wY%3Ap6F/terminal?ticket=abc'), 'wY:p6F');
  assert.equal(terminalPaneId('wss://127.0.0.1:4310/api/panes/w1K%3Ap1/terminal'), 'w1K:p1');
  assert.equal(terminalPaneId('/api/panes/wY%3Ap6F/terminal'), 'wY:p6F');
  assert.equal(terminalPaneId('/api/events?ticket=x'), undefined, 'the event socket is not a pane');
  assert.equal(terminalPaneId('/api/browser-panes/wY%3Ap1/live'), undefined, 'a browser mirror is not a terminal');
  assert.equal(terminalPaneId('/api/panes/%E0%A4%A/terminal'), undefined, 'a malformed escape is not a pane');
});
