import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStoredTextSizes,
  applyTextSize,
  loadTextSize,
  saveTextSize,
  textScale,
  type TextScope,
} from '../src/text-size.js';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

function root() {
  const properties = new Map<string, string>();
  return {
    properties,
    style: {
      setProperty(name: string, value: string | null) { properties.set(name, value ?? ''); },
    },
  };
}

test('both text sizes default to normal when nothing is stored', () => {
  assert.equal(loadTextSize('conversation', storage()), 'normal', 'conversation should default to normal');
  assert.equal(loadTextSize('ui', storage()), 'normal', 'workbench should default to normal');
  assert.equal(textScale('normal'), 1, 'normal is the shipped scale');
});

test('conversation and workbench sizes are stored independently', () => {
  const store = storage();
  saveTextSize('conversation', 'xlarge', store);
  saveTextSize('ui', 'small', store);
  assert.equal(store.values.get('better-herdr:text-size:conversation'), 'xlarge');
  assert.equal(store.values.get('better-herdr:text-size:ui'), 'small');
  assert.equal(loadTextSize('conversation', store), 'xlarge', 'conversation keeps its own value');
  assert.equal(loadTextSize('ui', store), 'small', 'workbench keeps its own value');
});

test('unreadable stored values fall back to normal per scope', () => {
  const store = storage({
    'better-herdr:text-size:conversation': 'huge',
    'better-herdr:text-size:ui': '',
  });
  assert.equal(loadTextSize('conversation', store), 'normal', 'unknown values use the safe default');
  assert.equal(loadTextSize('ui', store), 'normal', 'empty values use the safe default');
});

test('applying a size writes the matching root variable', () => {
  const target = root();
  applyTextSize('conversation', 'large', target);
  applyTextSize('ui', 'xlarge', target);
  assert.equal(target.properties.get('--cv-text-scale'), '1.12', 'conversation drives its own variable');
  assert.equal(target.properties.get('--ui-text-scale'), '1.25', 'workbench drives its own variable');
});

test('boot applies both stored sizes before the first render', () => {
  const store = storage({ 'better-herdr:text-size:conversation': 'large' });
  const target = root();
  const values = applyStoredTextSizes(store, target);
  assert.deepEqual(values, { conversation: 'large', ui: 'normal' });
  assert.equal(target.properties.get('--cv-text-scale'), '1.12', 'stored conversation size is applied');
  assert.equal(target.properties.get('--ui-text-scale'), '1', 'missing workbench size falls back to normal');
});

test('storage failures never break rendering', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(loadTextSize('conversation', broken), 'normal');
  assert.doesNotThrow(() => saveTextSize('ui', 'large', broken));
  const target = { style: { setProperty: () => { throw new Error('denied'); } } };
  assert.doesNotThrow(() => applyTextSize('ui', 'large', target));
});

test('every scope and size has a usable scale', () => {
  const scopes: TextScope[] = ['conversation', 'ui'];
  const sizes = ['small', 'normal', 'large', 'xlarge'] as const;
  for (const scope of scopes) {
    for (const size of sizes) {
      const target = root();
      applyTextSize(scope, size, target);
      const property = scope === 'conversation' ? '--cv-text-scale' : '--ui-text-scale';
      assert.ok(Number(target.properties.get(property)) > 0, `${scope}/${size} should write a positive scale`);
    }
  }
});
