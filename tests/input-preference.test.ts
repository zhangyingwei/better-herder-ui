import test from 'node:test';
import assert from 'node:assert/strict';
import { loadKeepKeyboard, saveKeepKeyboard } from '../src/input-preference.js';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test('keep-keyboard defaults on and only an explicit 0 turns it off', () => {
  assert.equal(loadKeepKeyboard(storage()), true, 'missing preference should default on');
  assert.equal(loadKeepKeyboard(storage({ 'better-herdr:keep-keyboard': '1' })), true);
  assert.equal(loadKeepKeyboard(storage({ 'better-herdr:keep-keyboard': '0' })), false);
  assert.equal(loadKeepKeyboard(storage({ 'better-herdr:keep-keyboard': 'garbage' })), true, 'unreadable values fall back to the safe default');
});

test('saving rewrites the same device key', () => {
  const store = storage();
  saveKeepKeyboard(false, store);
  assert.equal(store.values.get('better-herdr:keep-keyboard'), '0');
  assert.equal(loadKeepKeyboard(store), false);
  saveKeepKeyboard(true, store);
  assert.equal(store.values.get('better-herdr:keep-keyboard'), '1');
  assert.equal(loadKeepKeyboard(store), true);
});

test('storage failures never break sending', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(loadKeepKeyboard(broken), true);
  assert.doesNotThrow(() => saveKeepKeyboard(false, broken));
});
