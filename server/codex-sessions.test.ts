import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexSessionIndex } from './codex-sessions.js';

const PARENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CHILD = '33333333-3333-4333-8333-333333333333';
const START = '2026-11-16T10-12-06';
const TIME = '2026-11-16T02:12:06.000Z';

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'herdr-codex-sessions-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'sessions');
  const cwd = join(base, 'project');
  await Promise.all([root, cwd].map(path => mkdir(path)));
  return { base, root, cwd };
}

/** Codex names every rollout after its local start time; the directory mirrors that date. */
async function rollout(root: string, started: string, id: string, payload: object, rows: object[] = []) {
  const [date, clock] = started.split('T');
  const directory = join(root, ...date.split('-'));
  await mkdir(directory, { recursive: true });
  const path = join(directory, `rollout-${started}-${id}.jsonl`);
  await writeFile(path, [JSON.stringify({ type: 'session_meta', timestamp: TIME, payload: { id, ...payload } }), ...rows.map(row => JSON.stringify(row))].join('\n') + '\n');
  return path;
}

test('Codex match adopts only the single recently active thread in a cwd', async t => {
  const f = await fixture(t);
  const parent = await rollout(f.root, START, PARENT, { cwd: f.cwd, thread_source: 'user' });
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0 });
  assert.deepEqual(await index.match({ cwd: f.cwd }), { id: PARENT, path: parent });

  const second = await rollout(f.root, '2026-11-16T10-13-00', OTHER, { cwd: f.cwd, thread_source: 'user' });
  assert.equal(await index.match({ cwd: f.cwd }), undefined, 'two live threads are ambiguous');
  assert.deepEqual(await index.match({ cwd: f.cwd, exclude: [PARENT] }), { id: OTHER, path: second }, 'a claimed thread is not offered again');

  const otherCwd = join(f.base, 'other');
  await mkdir(otherCwd);
  const elsewhere = await rollout(f.root, '2026-11-16T10-14-00', CHILD, { cwd: otherCwd, thread_source: 'user' });
  assert.deepEqual(await index.match({ cwd: otherCwd }), { id: CHILD, path: elsewhere }, 'cwd separates the same machine sessions');
});

test('Codex match ignores subagents and stale threads', async t => {
  const f = await fixture(t);
  await rollout(f.root, '2026-11-16T09-00-00', PARENT, { cwd: f.cwd, thread_source: 'user' });
  await rollout(f.root, '2026-11-16T10-14-51', CHILD, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Cicero' });
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0, activeWindowMs: 1 });
  assert.equal(await index.match({ cwd: f.cwd, now: Date.now() + 10_000 }), undefined, 'a thread that stopped writing is not the live one');
});

test('Codex children follow parent_thread_id and exclude unrelated sessions', async t => {
  const f = await fixture(t);
  const parent = await rollout(f.root, START, PARENT, { cwd: f.cwd, thread_source: 'user' });
  const first = await rollout(f.root, '2026-11-16T10-14-51', CHILD, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Cicero' }, [
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '审计完成' }] } },
  ]);
  await rollout(f.root, '2026-11-16T10-14-52', OTHER, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: '44444444-4444-4444-8444-444444444444', agent_nickname: 'Parfit' });
  await rollout(f.root, '2026-11-16T10-14-53', '55555555-5555-4555-8555-555555555555', { cwd: join(f.base, 'elsewhere'), thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Turing' });
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0 });

  const children = await index.children({ parentId: PARENT, parentPath: parent, cwd: f.cwd });
  assert.deepEqual(children.map(child => [child.id, child.name, child.path]), [[CHILD, 'Cicero', first]]);
  assert.match(children[0].stamp, /^\d+:\d+$/);

  await appendFile(first, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
  const grown = await index.children({ parentId: PARENT, parentPath: parent, cwd: f.cwd });
  assert.notEqual(grown[0].stamp, children[0].stamp, 'a growing child refreshes its stamp');
  assert.ok(grown[0].size > children[0].size);
});

test('Codex children only consider rollouts created after the parent log', async t => {
  const f = await fixture(t);
  const parent = await rollout(f.root, START, PARENT, { cwd: f.cwd, thread_source: 'user' });
  // A filename earlier than the parent cannot be its child, even if the header claims so.
  await rollout(f.root, '2026-11-16T09-00-00', CHILD, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: '早了' });
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0 });
  assert.deepEqual(await index.children({ parentId: PARENT, parentPath: parent, cwd: f.cwd }), []);
});

test('Codex children dedupe resumed files and keep the newest start order', async t => {
  const f = await fixture(t);
  const parent = await rollout(f.root, START, PARENT, { cwd: f.cwd, thread_source: 'user' });
  // A resumed thread can leave a second rollout file; it must not become a duplicate child.
  await rollout(f.root, '2026-11-16T10-14-51', CHILD, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Cicero' });
  await rollout(f.root, '2026-11-16T10-15-51', CHILD, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Cicero' });
  await rollout(f.root, '2026-11-16T10-14-52', OTHER, { cwd: f.cwd, thread_source: 'subagent', parent_thread_id: PARENT, agent_nickname: 'Parfit' });
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0 });
  const children = await index.children({ parentId: PARENT, parentPath: parent, cwd: f.cwd });
  assert.deepEqual(children.map(child => child.id), [CHILD, OTHER]);
  assert.deepEqual((await index.children({ parentId: PARENT, parentPath: parent, cwd: f.cwd, limit: 1 })).map(child => child.id), [CHILD], 'the limit keeps the earliest child, not an arbitrary one');
});

test('Codex index ignores symlinked rollout files', async t => {
  const f = await fixture(t);
  const parent = await rollout(f.root, START, PARENT, { cwd: f.cwd, thread_source: 'user' });
  const link = join(f.root, '2026', '11', '16', `rollout-2026-11-16T10-13-00-${OTHER}.jsonl`);
  await symlink(parent, link);
  const index = createCodexSessionIndex(f.root, { scanTtlMs: 0 });
  assert.deepEqual((await index.match({ cwd: f.cwd }))?.id, PARENT, 'a symlink is not a second live thread');
});
