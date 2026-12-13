import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOmpSessionIndex, normalizeOmpTitle, ompSessionsRoot } from './omp-sessions.js';

const SESSION = '01a1f3e9-4417-7448-968c-c64cbea750d2';
const OTHER = '01a1f3e9-4417-7448-968c-000000000001';
const THIRD = '01a1f3e9-4417-7448-968c-000000000002';
const START = '2026-11-19T13-05-13-239Z';
const NOW = Date.parse('2026-11-19T13:10:00.000Z');

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'herdr-omp-sessions-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'sessions');
  const project = join(root, '-Users-me-project');
  const cwd = join(base, 'project');
  await Promise.all([project, cwd].map(path => mkdir(path, { recursive: true })));
  return { base, root, project, cwd };
}

/**
 * OMP writes a fixed 256-byte `title` record first and the `session` header second,
 * so the header is never record 0. `older` controls the file mtime the index ranks by.
 */
async function session(project: string, started: string, id: string, header: Record<string, unknown>, options: { title?: string; mtime?: number; body?: object[] } = {}) {
  const path = join(project, `${started}_${id}.jsonl`);
  const rows = [
    ...(options.title ? [{ type: 'title', v: 1, title: options.title, source: 'auto', pad: ' '.repeat(32) }] : []),
    { type: 'session', version: 3, id, timestamp: '2026-11-19T13:05:13.239Z', ...header },
    ...(options.body ?? [{ type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: '你好' }] } }]),
  ];
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  if (options.mtime !== undefined) await utimes(path, options.mtime / 1000, options.mtime / 1000);
  return path;
}

test('OMP sessions root follows the CLI override, the agent directory, then the default install', () => {
  assert.equal(ompSessionsRoot({ OMP_SESSIONS_DIR: '/tmp/omp-explicit', PI_CODING_AGENT_DIR: '/tmp/agent' }), '/tmp/omp-explicit');
  assert.equal(ompSessionsRoot({ PI_CODING_AGENT_DIR: '/tmp/agent' }), join('/tmp/agent', 'sessions'));
  assert.equal(ompSessionsRoot({}), join(homedir(), '.omp', 'agent', 'sessions'));
  assert.equal(normalizeOmpTitle('  🔘  BTNS:  Trace  '), '🔘 BTNS: Trace');
  assert.equal(normalizeOmpTitle('π > 🔘 BTNS: Trace'), '🔘 BTNS: Trace', 'the idle prompt marker is not part of the title');
  assert.equal(normalizeOmpTitle('π ⠙ 🔘 BTNS: Trace'), '🔘 BTNS: Trace', 'the working spinner is not part of the title');
  assert.equal(normalizeOmpTitle('π 🔘 BTNS: Trace'), '🔘 BTNS: Trace', 'a bare π prefix is stripped too');
});

test('OMP panes match the session whose title the terminal shows', async t => {
  const f = await fixture(t);
  const wanted = await session(f.project, START, SESSION, { cwd: f.cwd }, { title: '重构登录页' });
  const other = await session(f.project, '2026-11-19T13-06-00-000Z', OTHER, { cwd: f.cwd }, { title: '修复表格排序', mtime: NOW });
  const index = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW });

  const listed = await index.list();
  assert.deepEqual(listed.map(hit => [hit.id, hit.title, hit.cwd]).sort(), [[SESSION, '重构登录页', f.cwd], [OTHER, '修复表格排序', f.cwd]].sort());

  const hit = await index.findForPane({ cwd: f.cwd, title: '  重构登录页 ' });
  assert.equal(hit?.path, wanted, 'the pane title picks its own session, not the newest file in the cwd');
  assert.equal((await index.findForPane({ cwd: f.cwd, title: 'π > 重构登录页' }))?.path, wanted, 'Herdr keeps OMP prompt markers in the pane title');
  assert.equal((await index.findForPane({ cwd: f.cwd, title: '修复表格排序' }))?.path, other);
  assert.equal(await index.findForPane({ cwd: f.cwd, title: '这不是任何会话' }), undefined, 'an unknown title is not guessed from the cwd');
});

test('a symlinked cwd spelling still discovers the session', async t => {
  const f = await fixture(t);
  const link = join(f.base, 'linked-project');
  try { await symlink(f.cwd, link, 'dir'); } catch { t.skip('symlinks are not available'); return; }
  const path = await session(f.project, START, SESSION, { cwd: link }, { title: '链接目录' });
  const index = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW });
  // OMP records the logical path; Herdr reports the real one. They name the same directory.
  assert.equal((await index.findForPane({ cwd: f.cwd, title: '链接目录' }))?.path, path);
});

test('a reused title resolves to the newest unclaimed session', async t => {
  const f = await fixture(t);
  const older = await session(f.project, START, SESSION, { cwd: f.cwd }, { title: '同名会话', mtime: NOW - 120_000 });
  const newer = await session(f.project, '2026-11-19T13-06-00-000Z', OTHER, { cwd: f.cwd }, { title: '同名会话', mtime: NOW - 1_000 });
  const index = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW });

  assert.equal((await index.findForPane({ cwd: f.cwd, title: '同名会话' }))?.path, newer);

  const claimedPath = await index.findForPane({ cwd: f.cwd, title: '同名会话', claimed: new Set([newer]) });
  assert.equal(claimedPath?.path, older, 'a claimed session is not handed to a second pane');

  const claimedId = await index.findForPane({ cwd: f.cwd, title: '同名会话', claimed: new Set([OTHER.toUpperCase()]) });
  assert.equal(claimedId?.path, older, 'claimed ids compare case-insensitively');

  assert.equal(await index.findForPane({ cwd: f.cwd, title: '同名会话', claimed: new Set([newer, older]) }), undefined);
});

test('without a title OMP only adopts one single fresh session in the cwd', async t => {
  const f = await fixture(t);
  const only = await session(f.project, START, SESSION, { cwd: f.cwd }, { mtime: NOW - 5_000 });
  const index = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW });

  assert.equal((await index.findForPane({ cwd: f.cwd, title: 'OMP' }))?.path, only, 'a single fresh session is the pane');

  const second = await session(f.project, '2026-11-19T13-06-00-000Z', OTHER, { cwd: f.cwd }, { mtime: NOW - 4_000 });
  assert.equal(await index.findForPane({ cwd: f.cwd, title: 'OMP' }), undefined, 'two fresh sessions are ambiguous');
  assert.equal((await index.findForPane({ cwd: f.cwd, title: 'OMP', claimed: new Set([second]) }))?.path, only, 'the sibling pane claims one of them');

  const stale = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW + 10 * 60_000 });
  assert.equal(await stale.findForPane({ cwd: f.cwd, title: 'OMP', claimed: new Set([second]) }), undefined, 'an idle cwd with no recent write is not proof');
});

test('OMP index ignores artifacts, locks, hidden files, subagents and forked sessions', async t => {
  const f = await fixture(t);
  const mainPath = await session(f.project, START, SESSION, { cwd: f.cwd }, { title: '主会话', mtime: NOW });
  // The artifact directory beside a session file holds changes.jsonl and its subagents.
  const artifacts = join(f.project, `${START}_${SESSION}`);
  await mkdir(artifacts);
  await writeFile(join(artifacts, 'changes.jsonl'), JSON.stringify({ type: 'call', agent: 'Main', tool: 'bash' }) + '\n');
  await writeFile(join(artifacts, 'OmpTranscriptLab.jsonl'), [JSON.stringify({ type: 'session', version: 3, id: 'child-1', cwd: f.cwd, parentSession: mainPath })].join('\n') + '\n');
  // A live session's lock file and stray hidden files are not sessions.
  await writeFile(join(f.project, `.${START}_${OTHER}.jsonl.lock.os`), '');
  await writeFile(join(f.project, '.hidden.jsonl'), '');
  // A fork names its origin: it is not the conversation this pane runs.
  const forked = join(f.project, `${START}_${THIRD}.jsonl`);
  await writeFile(forked, [JSON.stringify({ type: 'title', title: '分叉会话' }), JSON.stringify({ type: 'session', version: 3, id: THIRD, cwd: f.cwd, parentSession: mainPath })].join('\n') + '\n');

  const index = createOmpSessionIndex(f.root, { scanTtlMs: 0, now: () => NOW });
  const listed = await index.list();
  assert.deepEqual(listed.map(hit => hit.path), [mainPath], 'only the main session file is a candidate');
  // A fork is never offered; an unmatched title still falls back to the one fresh session here.
  assert.equal((await index.findForPane({ cwd: f.cwd, title: '分叉会话' }))?.path, mainPath);
  assert.equal((await index.findForPane({ cwd: f.cwd, title: '主会话' }))?.id, SESSION);
});

test('OMP index rescans only after its TTL and tolerates unreadable entries', async t => {
  const f = await fixture(t);
  await session(f.project, START, SESSION, { cwd: f.cwd }, { title: '第一个', mtime: NOW });
  let clock = 0;
  const index = createOmpSessionIndex(f.root, { scanTtlMs: 3_000, now: () => clock });

  assert.deepEqual((await index.list()).map(hit => hit.id), [SESSION]);
  await session(f.project, '2026-11-19T13-06-00-000Z', OTHER, { cwd: f.cwd }, { title: '第二个', mtime: NOW });

  clock = 1_000;
  assert.deepEqual((await index.list()).map(hit => hit.id), [SESSION], 'a scan inside the TTL is reused');
  clock = 4_000;
  assert.deepEqual((await index.list()).map(hit => hit.id).sort(), [SESSION, OTHER].sort(), 'the next scan sees the new session');

  // A session directory that does not exist is an empty index, never an exception.
  const missing = createOmpSessionIndex(join(f.base, 'absent'), { scanTtlMs: 0 });
  assert.deepEqual(await missing.list(), []);
  assert.equal(await missing.findForPane({ cwd: f.cwd, title: '第一个' }), undefined);
  assert.equal(await missing.findForPane({ cwd: 'relative/path' }), undefined, 'a relative cwd never matches an absolute header');
});
