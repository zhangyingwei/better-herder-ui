import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceDiscovery, parseWorkspaces } from './workspaces.js';

const snapshot = (workspaces: unknown[] = [], panes: unknown[] = [], agents: unknown[] = []) =>
  ({ result: { snapshot: { workspaces, panes, agents } } });
const workspace = { workspace_id: 'w1', label: 'project' };
const pane = { workspace_id: 'w1', pane_id: 'w1:p1', tab_id: 'w1:t1', cwd: '/projects/project',
  foreground_cwd: '/projects/project/tmp', agent: 'claude', agent_status: 'working' };

test('parses actual workspace labels, stable pane cwd and identified agents only', () => {
  const result = parseWorkspaces(snapshot([workspace], [pane, { ...pane, pane_id: 'w1:p2', agent: null }]));
  assert.deepEqual(result, [{ id: 'w1', name: 'project', path: '/projects/project',
    agents: [{ id: 'w1:p1', name: 'Claude Code', kind: 'claude', status: 'running', tabId: 'w1:t1' }] }]);
});

test('prefers a workspace root pane over nested and unrelated pane cwd', () => {
  const nested = { ...pane, pane_id: 'w1:p2', cwd: '/projects/project/scratch' };
  const other = { ...pane, pane_id: 'w1:p3', cwd: '/tmp', agent: null };
  assert.equal(parseWorkspaces(snapshot([workspace], [nested, other, pane]))[0].path, '/projects/project');
  assert.equal(parseWorkspaces(snapshot([{ ...workspace, label: 'Custom label' }], [nested, pane]))[0].path, '/projects/project');
});

test('never borrows a cwd or agent from another workspace', () => {
  assert.deepEqual(parseWorkspaces(snapshot([workspace], [{ ...pane, workspace_id: 'other' }])), []);
  assert.deepEqual(parseWorkspaces(snapshot([workspace], [{ ...pane, agent: null }], [{ ...pane, workspace_id: 'other' }]))[0].agents, []);
});

test('uses foreground cwd only when the pane has no usable cwd', () => {
  const result = parseWorkspaces(snapshot([workspace], [{ ...pane, cwd: null, foreground_cwd: '/projects/project' }]));
  assert.equal(result[0].path, '/projects/project');
  assert.deepEqual(parseWorkspaces(snapshot([workspace], [{ ...pane, cwd: 'relative', foreground_cwd: '' }])), []);
});

test('deduplicates agents reported in panes and agents and preserves unfamiliar identified kinds', () => {
  const gemini = { ...pane, pane_id: 'w1:p2', tab_id: 'w1:t2', agent: 'gemini', agent_status: 'idle' };
  const result = parseWorkspaces(snapshot([workspace], [pane, gemini], [pane, gemini]));
  assert.deepEqual(result[0].agents.map(a => [a.id, a.kind, a.status]),
    [['w1:p1', 'claude', 'running'], ['w1:p2', 'gemini', 'idle']]);
});

test('uses linked agent metadata when a pane has no agent identification', () => {
  const result = parseWorkspaces(snapshot([workspace], [{ ...pane, agent: null }], [pane]));
  assert.equal(result[0].agents.length, 1);
  assert.equal(result[0].agents[0].kind, 'claude');
});

test('normalizes Herdr statuses to shared Status values', () => {
  for (const [source, expected] of Object.entries({ working: 'running', waiting: 'idle', idle: 'idle', done: 'done',
    error: 'error', running: 'running', queued: 'queued', cancelled: 'cancelled', unknown: 'idle' })) {
    assert.equal(parseWorkspaces(snapshot([workspace], [{ ...pane, agent_status: source }]))[0].agents[0].status, expected);
  }
});

test('ignores terminal, session, title and other non-metadata contents', () => {
  const secret = 'PRIVATE_TERMINAL_TEXT';
  const result = parseWorkspaces(snapshot([workspace], [{ ...pane, scroll: secret, terminal_title: secret,
    terminal_title_stripped: secret, agent_session: { token: secret }, content: secret }]));
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.deepEqual(Object.keys(result[0]).sort(), ['agents', 'id', 'name', 'path']);
});

test('malformed or unavailable snapshots return an empty list without leaking errors', () => {
  for (const input of [null, '', [], {}, { error: { message: 'PRIVATE_ERROR' } }, snapshot([null, {}, workspace], [null, {}]),
    { result: { snapshot: { workspaces: {}, panes: null } } }]) assert.deepEqual(parseWorkspaces(input), []);
});

test('discovery invokes only the explicitly authorized read-only command with a three-second limit', async () => {
  const discover = createWorkspaceDiscovery(async (command, args, options) => {
    assert.equal(command, 'herdr');
    assert.deepEqual(args, ['--session', 'default', 'api', 'snapshot']);
    assert.equal(options.timeout, 3000);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal('env' in options, false);
    assert.equal('shell' in options, false);
    return JSON.stringify(snapshot([workspace], [pane]));
  });
  assert.equal((await discover())[0].name, 'project');
});

test('coalesces requests, caches briefly and protects cached metadata from caller mutation', async () => {
  let calls = 0, now = 0;
  const discover = createWorkspaceDiscovery(async () => { calls++; return JSON.stringify(snapshot([workspace], [pane])); }, () => now);
  const [first, second] = await Promise.all([discover(), discover()]);
  first[0].name = 'mutated'; first[0].agents[0].kind = 'mutated';
  assert.equal(second[0].name, 'project');
  assert.equal((await discover())[0].agents[0].kind, 'claude');
  assert.equal(calls, 1);
  now = 5001;
  await discover();
  assert.equal(calls, 2);
});

test('missing CLI, failed service and invalid JSON all return empty metadata', async () => {
  for (const runner of [async () => { throw Object.assign(new Error('PRIVATE_STDERR'), { code: 'ENOENT' }); },
    async () => '{PRIVATE_INVALID_JSON', async () => JSON.stringify({ error: { message: 'PRIVATE_SERVICE_ERROR' } })]) {
    assert.deepEqual(await createWorkspaceDiscovery(runner)(), []);
  }
});

test('a hanging runner times out after three seconds and late results cannot refill the cache', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: (value: string) => void;
  const discover = createWorkspaceDiscovery(() => new Promise(resolve => { finish = resolve; }));
  const pending = discover();
  t.mock.timers.tick(3000);
  assert.deepEqual(await pending, []);
  finish(JSON.stringify(snapshot([workspace], [pane])));
  await Promise.resolve();
  assert.deepEqual(await discover(), []);
});
