import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_UI_KEY, loadToolUi, saveToolUi, toolUiView } from '../src/tool-preference.js';
import { DEFAULT_PANEL_UI } from '../shared/types.js';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

const closed = { toolOpen: false, toolTab: 'files' as const, toolWidth: 600, selectedFile: '' };

test('only the fields a view owns are taken from the panel state', () => {
  const view = toolUiView({ ...DEFAULT_PANEL_UI, toolOpen: true, toolTab: 'files', toolWidth: 510, selectedFile: 'a.txt' });
  assert.deepEqual(view, { toolOpen: true, toolTab: 'files', toolWidth: 510, selectedFile: 'a.txt' }, 'shared fields stay out of the view record');
});

test('every picked field falls back to a renderable value', () => {
  assert.deepEqual(toolUiView({}), closed, 'an empty panel state opens closed on the files tab');
  assert.equal(toolUiView({ toolWidth: 5000 }).toolWidth, 720, 'width is clamped to the handle range');
  assert.equal(toolUiView({ toolWidth: 10 }).toolWidth, 280);
  assert.equal(toolUiView({ toolWidth: Number.NaN }).toolWidth, 600, 'a non-number width falls back to the default');
  assert.equal(toolUiView({ toolWidth: 510, toolWidthRatio: 0.42 }).toolWidthRatio, 0.42, 'the remembered split ratio survives');
  assert.equal(toolUiView({ toolWidth: 510, toolWidthRatio: 4 }).toolWidthRatio, 1, 'a ratio is clamped to its range');
  assert.equal(toolUiView({ toolWidth: 510, toolWidthRatio: Number.NaN }).toolWidthRatio, undefined, 'an unusable ratio is dropped, not guessed');
  assert.equal(toolUiView({ toolWidth: 510, fileTreeWidth: 240 }).fileTreeWidth, 240, 'the file tree width survives');
  assert.equal(toolUiView({ toolWidth: 510, fileTreeWidth: 5000 }).fileTreeWidth, 480, 'the file tree width is capped');
  assert.equal(toolUiView({ toolWidth: 510, fileTreeWidth: 10 }).fileTreeWidth, 108, 'the file tree width is floored');
  assert.equal(toolUiView({ toolWidth: 510, fileTreeWidth: Number.NaN }).fileTreeWidth, undefined, 'an unusable file tree width is dropped');
  assert.equal(toolUiView({ toolTab: 'nope' as never }).toolTab, 'files', 'an unknown tab falls back to files');
});

test('a view remembers its rail across reloads', () => {
  const store = storage();
  saveToolUi({ 'wY:tR': { toolOpen: true, toolTab: 'files', toolWidth: 640, toolWidthRatio: 0.35, fileTreeWidth: 240, selectedFile: 'README.md' } }, store);
  assert.deepEqual(loadToolUi(store), { 'wY:tR': { toolOpen: true, toolTab: 'files', toolWidth: 640, toolWidthRatio: 0.35, fileTreeWidth: 240, selectedFile: 'README.md' } });
});

test('damaged or unreadable storage costs the preference, never the app', () => {
  assert.deepEqual(loadToolUi(storage({ [TOOL_UI_KEY]: 'not json' })), {}, 'unreadable json is ignored');
  assert.deepEqual(loadToolUi(storage({ [TOOL_UI_KEY]: '[]' })), {}, 'an array is not a panel map');
  const mixed = JSON.stringify({
    good: { toolOpen: true, toolTab: 'files', toolWidth: 500, selectedFile: 'x' },
    badTab: { toolOpen: true, toolTab: 'terminal', toolWidth: 500, selectedFile: '' },
    noOpen: { toolTab: 'files', toolWidth: 500, selectedFile: '' },
    noWidth: { toolOpen: false, toolTab: 'files', selectedFile: '' },
    nullish: null,
  });
  assert.deepEqual(Object.keys(loadToolUi(storage({ [TOOL_UI_KEY]: mixed }))), ['good'], 'only complete entries survive');
  const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.deepEqual(loadToolUi(throwing), {});
  assert.doesNotThrow(() => saveToolUi({ a: closed }, throwing));
});

test('the stored map stops growing once a device has seen many panels', () => {
  const store = storage();
  const entries: Record<string, ReturnType<typeof toolUiView>> = {};
  for (let index = 0; index < 120; index += 1) entries[`p${index}`] = { ...closed, selectedFile: `${index}.txt` };
  saveToolUi(entries, store);
  const loaded = loadToolUi(store);
  assert.equal(Object.keys(loaded).length, 80, 'only the newest 80 panels are kept');
  assert.equal(loaded.p0, undefined, 'the oldest entry is dropped');
  assert.equal(loaded.p119?.selectedFile, '119.txt', 'the newest entry survives');
});

test('a rail saved on the removed browser tab lands on files instead of being dropped', () => {
  const store = storage({ [TOOL_UI_KEY]: JSON.stringify({ tab: { toolOpen: true, toolTab: 'browser', toolWidth: 500, selectedFile: '' } }) });
  assert.deepEqual(loadToolUi(store), { tab: { toolOpen: true, toolTab: 'files', toolWidth: 500, selectedFile: '' } });
});

test('the background tools tab is a renderable saved value', () => {
  assert.equal(toolUiView({ toolTab: 'background' }).toolTab, 'background');
});

test('the remembered browser pane is a view choice that can be cleared', () => {
  assert.equal(toolUiView({ toolWidth: 510, activePaneId: 'w1Z:p16' }).activePaneId, 'w1Z:p16');
  assert.equal(toolUiView({ toolWidth: 510 }).activePaneId, undefined, 'no selection stays absent');
  assert.equal(toolUiView({ toolWidth: 510, activePaneId: '' }).activePaneId, '', 'the empty string clears the selection');
  const store = storage();
  saveToolUi({ tab: { ...closed, activePaneId: 'w1Z:p16' } }, store);
  assert.equal(loadToolUi(store).tab?.activePaneId, 'w1Z:p16');
});

test('the CLI switch is a view choice that survives reloads', () => {
  assert.equal(toolUiView({}).cliOpen, undefined, 'a view starts on the transcript');
  assert.equal(toolUiView({ cliOpen: true }).cliOpen, true);
  assert.equal(toolUiView({ cliOpen: false }).cliOpen, false, 'closing the CLI is remembered, not dropped');
  const store = storage();
  saveToolUi({ tab: { ...closed, cliOpen: true } }, store);
  assert.equal(loadToolUi(store).tab?.cliOpen, true);
});
