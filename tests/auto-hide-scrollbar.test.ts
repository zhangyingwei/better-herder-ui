import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCROLLBAR_CLASS, watchScrollbarVisibility } from '../src/use-auto-hide-scrollbar.js';

/** The watcher only touches classList and the scroll listener, so a stand-in is enough. */
function fakeHost() {
  const listeners = new Set<() => void>();
  const classes = new Set<string>();
  return {
    classList: {
      add: (token: string) => { classes.add(token); },
      remove: (token: string) => { classes.delete(token); },
    },
    addEventListener: (type: 'scroll', listener: () => void) => { if (type === 'scroll') listeners.add(listener); },
    removeEventListener: (type: 'scroll', listener: () => void) => { if (type === 'scroll') listeners.delete(listener); },
    scroll: () => { for (const listener of listeners) listener(); },
    has: (token: string) => classes.has(token),
    listenerCount: () => listeners.size,
  };
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('the scrollbar shows only while the list scrolls', async () => {
  const host = fakeHost();
  const stop = watchScrollbarVisibility(host, 20);
  assert.equal(host.has(SCROLLBAR_CLASS), false, 'hidden before any scroll');
  host.scroll();
  assert.equal(host.has(SCROLLBAR_CLASS), true, 'scrolling reveals the thumb');
  await wait(60);
  assert.equal(host.has(SCROLLBAR_CLASS), false, 'idling hides the thumb again');
  assert.equal(host.listenerCount(), 1, 'the listener stays attached after the thumb hides');
  stop();
});

test('another scroll restarts the idle timer instead of hiding mid-gesture', async () => {
  const host = fakeHost();
  const stop = watchScrollbarVisibility(host, 40);
  host.scroll();
  await wait(25);
  host.scroll();
  await wait(25);
  assert.equal(host.has(SCROLLBAR_CLASS), true, 'a second scroll keeps the thumb visible past the first deadline');
  await wait(40);
  assert.equal(host.has(SCROLLBAR_CLASS), false, 'the thumb hides once scrolling really stops');
  stop();
});

test('cleanup detaches the listener and clears the class', () => {
  const host = fakeHost();
  const stop = watchScrollbarVisibility(host, 1000);
  host.scroll();
  stop();
  assert.equal(host.listenerCount(), 0, 'the scroll listener is removed');
  assert.equal(host.has(SCROLLBAR_CLASS), false, 'the class is cleared on cleanup');
});

test('the stylesheet hides the project list thumb until the list scrolls', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.sidebar \.project-list \{[^}]*scrollbar-color:\s*transparent transparent/, 'idle thumb is transparent for Firefox');
  assert.match(css, /\.sidebar \.project-list::-webkit-scrollbar-thumb \{[^}]*background:\s*transparent/, 'idle thumb is transparent for WebKit');
  assert.match(css, /\.sidebar \.project-list\.is-scrolling::-webkit-scrollbar-thumb \{[^}]*background:\s*#d8d8d2/, 'scrolling shows the WebKit thumb');
  assert.match(css, /\.sidebar \.project-list\.is-scrolling \{[^}]*scrollbar-color:\s*#d8d8d2 transparent/, 'scrolling shows the Firefox thumb');
});
