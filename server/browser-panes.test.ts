import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserPaneDiscovery, parseBrowserPaneOutput, parseBrowserPaneSources, selectBrowserPanes } from './browser-panes.js';

const PANE_A = 'w1:p1', PANE_B = 'w1:p2', PANE_C = 'w1:p3';
const TAB = 'w1:t1';
const panes = [
  { pane_id: PANE_A, tab_id: TAB },
  { pane_id: PANE_B, tab_id: TAB },
  { pane_id: PANE_C, tab_id: TAB },
];

const instance = (paneId: string, tabs: unknown[], extra: Record<string, unknown> = {}) => ({
  cdpPort: 61058,
  pane: { pane: paneId, tab: TAB },
  tabs,
  ...extra,
});

const cliOutput = (browsers: unknown[]) => JSON.stringify({ self: { tab: 'w9:t1', pane: 'w9:p1' }, browsers });

test('parses instances, prefers the active tab, and orders by Herdr pane order', () => {
  const parsed = parseBrowserPaneOutput(cliOutput([
    instance(PANE_C, [{ title: 'Docs', url: 'http://127.0.0.1:3000/docs', active: false }, { title: '团队空间', url: 'http://127.0.0.1:5175/', active: true }]),
    instance(PANE_A, [{ title: '首页', url: 'http://127.0.0.1:3000/', active: true }], { cdpPort: 54321 }),
  ]), panes);
  assert.deepEqual(parsed, [
    { id: PANE_A, panelId: TAB, title: '首页', url: 'http://127.0.0.1:3000/', cdpPort: 54321, order: 0 },
    { id: PANE_C, panelId: TAB, title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 61058, order: 2 },
  ], 'the active tab wins and the order comes from native pane order');
});

test('a pane without an active flag falls back to its first tab, then to empty metadata', () => {
  const sources = parseBrowserPaneSources({ browsers: [
    instance(PANE_A, [{ title: 'First', url: 'http://127.0.0.1:3000/first' }]),
    instance(PANE_B, []),
  ] });
  assert.deepEqual(sources, [
    { paneId: PANE_A, panelId: TAB, cdpPort: 61058, title: 'First', url: 'http://127.0.0.1:3000/first' },
    { paneId: PANE_B, panelId: TAB, cdpPort: 61058, title: '', url: '' },
  ]);
});

test('drops panes that left the Herdr snapshot and panes whose tab no longer matches', () => {
  const sources = parseBrowserPaneSources({ browsers: [
    instance('w1:p999', [{ title: 'Gone', url: 'http://127.0.0.1:3000/' }]),
    instance(PANE_A, [{ title: 'Moved tab', url: 'http://127.0.0.1:3000/' }], { pane: { pane: PANE_A, tab: 'w1:t9' } }),
    instance(PANE_B, [{ title: 'Live', url: 'http://127.0.0.1:3000/' }]),
  ] });
  assert.deepEqual(selectBrowserPanes(sources, panes), [
    { id: PANE_B, panelId: TAB, title: 'Live', url: 'http://127.0.0.1:3000/', cdpPort: 61058, order: 1 },
  ]);
});

test('malformed entries are skipped instead of breaking discovery', () => {
  assert.deepEqual(parseBrowserPaneSources({ browsers: [
    null, 'nope', { pane: null }, { cdpPort: '61058', pane: { pane: PANE_A, tab: TAB } },
    { cdpPort: 0, pane: { pane: PANE_A, tab: TAB }, tabs: [] },
    { cdpPort: 70000, pane: { pane: PANE_A, tab: TAB }, tabs: [] },
    { cdpPort: 61058, pane: { pane: '', tab: TAB }, tabs: [] },
  ] }), [], 'invalid ports and ids never become browsers');
  assert.deepEqual(parseBrowserPaneSources({ browsers: 'nope' }), []);
  assert.deepEqual(parseBrowserPaneSources({}), []);
});

test('duplicate instances for one pane keep the first', () => {
  const sources = parseBrowserPaneSources({ browsers: [
    instance(PANE_A, [{ title: 'First', url: 'http://127.0.0.1:3000/first', active: true }]),
    instance(PANE_A, [{ title: 'Second', url: 'http://127.0.0.1:3000/second', active: true }], { cdpPort: 1 }),
  ] });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].title, 'First');
});

test('a missing binary, a timeout, or broken JSON degrades to an empty list', async t => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  t.after(() => { console.error = original; });
  for (const run of [
    async () => { throw Object.assign(new Error('spawn terminal-browser ENOENT'), { code: 'ENOENT' }); },
    async () => { throw Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }); },
    async () => ({ stdout: 'not json' }),
    async () => ({ stdout: JSON.stringify({ browsers: [{ cdpPort: 1 }] }) }),
  ]) {
    const discovery = createBrowserPaneDiscovery({ run });
    assert.deepEqual(await discovery(panes), [], 'failures never reach the snapshot');
  }
  assert.deepEqual(errors, [], 'discovery failures are silent');
});

test('discovery caches the CLI result for two seconds and shares an in-flight call', async () => {
  let calls = 0, clock = 1_000;
  const run = async () => {
    calls++;
    return { stdout: cliOutput([instance(PANE_A, [{ title: '首页', url: 'http://127.0.0.1:3000/', active: true }])]) };
  };
  const discovery = createBrowserPaneDiscovery({ run, now: () => clock });
  const [first, second] = await Promise.all([discovery(panes), discovery(panes)]);
  assert.equal(calls, 1, 'concurrent calls share one CLI run');
  assert.deepEqual(first, second);
  await discovery(panes);
  assert.equal(calls, 1, 'calls within the TTL reuse the cache');
  clock += 1_999;
  await discovery(panes);
  assert.equal(calls, 1, 'the cache is still valid just before two seconds');
  clock += 1;
  await discovery(panes);
  assert.equal(calls, 2, 'the cache expires after two seconds');
});

test('TERMINAL_BROWSER_BIN overrides the binary and failures are cached too', async t => {
  const previous = process.env.TERMINAL_BROWSER_BIN;
  process.env.TERMINAL_BROWSER_BIN = '/custom/terminal-browser';
  t.after(() => {
    if (previous === undefined) delete process.env.TERMINAL_BROWSER_BIN;
    else process.env.TERMINAL_BROWSER_BIN = previous;
  });
  let calls = 0; let clock = 5_000;
  const bin = '/custom/terminal-browser';
  const discovery = createBrowserPaneDiscovery({
    now: () => clock,
    run: async (invoked, args) => {
      calls++;
      assert.equal(invoked, bin);
      assert.deepEqual(args, ['ls', '--all', '--json']);
      throw new Error('unavailable');
    },
  });
  assert.deepEqual(await discovery(panes), []);
  assert.deepEqual(await discovery(panes), []);
  assert.equal(calls, 1, 'a failed run is cached for the TTL instead of retrying every refresh');
  clock += 2_000;
  assert.deepEqual(await discovery(panes), []);
  assert.equal(calls, 2);
});
