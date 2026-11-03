import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_WIDTH_KEY,
  clampSidebarWidth, clearSidebarWidth, loadSidebarWidth, saveSidebarWidth,
} from '../src/sidebar-width.js';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('sidebar width is clamped to the desktop range', () => {
  assert.equal(clampSidebarWidth(SIDEBAR_MIN_WIDTH - 40), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(SIDEBAR_MAX_WIDTH + 40), SIDEBAR_MAX_WIDTH);
  assert.equal(clampSidebarWidth(312.6), 313);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(clampSidebarWidth(Number.POSITIVE_INFINITY), SIDEBAR_DEFAULT_WIDTH);
});

test('a missing or damaged stored width leaves the responsive default alone', () => {
  assert.equal(loadSidebarWidth(storage()), null);
  assert.equal(loadSidebarWidth(storage({ [SIDEBAR_WIDTH_KEY]: 'wide' })), null);
  assert.equal(loadSidebarWidth(storage({ [SIDEBAR_WIDTH_KEY]: '' })), null);
  assert.equal(loadSidebarWidth(storage({ [SIDEBAR_WIDTH_KEY]: '999' })), SIDEBAR_MAX_WIDTH);
});

test('saving and clearing the width round-trips through storage', () => {
  const target = storage();
  assert.equal(saveSidebarWidth(320, target), 320);
  assert.equal(loadSidebarWidth(target), 320);
  assert.equal(saveSidebarWidth(10, target), SIDEBAR_MIN_WIDTH);
  assert.equal(loadSidebarWidth(target), SIDEBAR_MIN_WIDTH);
  clearSidebarWidth(target);
  assert.equal(target.values.has(SIDEBAR_WIDTH_KEY), false);
  assert.equal(loadSidebarWidth(target), null);
});

test('unavailable storage never breaks the workbench', () => {
  const broken = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  };
  assert.equal(loadSidebarWidth(broken), null);
  assert.doesNotThrow(() => saveSidebarWidth(300, broken));
  assert.doesNotThrow(() => clearSidebarWidth(broken));
});
