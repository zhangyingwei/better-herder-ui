import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { codexHomeFromPsLine } from './codex-home.js';
import { codexThreadIdFromPath, codexThreadsForCwd } from './codex-threads.js';

test('CODEX_HOME is read from the environment part of a ps line', () => {
  assert.equal(codexHomeFromPsLine('codex --model x PATH=/usr/bin CODEX_HOME=/Users/alice/Codex Profiles/work TERM=xterm'), '/Users/alice/Codex Profiles/work');
  assert.equal(codexHomeFromPsLine('codex CODEX_HOME=/tmp/arg HOME=/Users/alice CODEX_HOME=/Users/alice/.codex-work'), '/Users/alice/.codex-work');
  assert.equal(codexHomeFromPsLine('codex exec HOME=/Users/alice TERM=xterm'), null);
  assert.equal(codexHomeFromPsLine('codex CODEX_HOME= HOME=/Users/alice'), null);
});

test('thread id comes from the canonical rollout name', () => {
  assert.equal(codexThreadIdFromPath('/x/rollout-2026-11-16T22-27-18-01a1e4c1-5698-7a11-b567-67769f58c422.jsonl'), '01a1e4c1-5698-7a11-b567-67769f58c422');
  assert.equal(codexThreadIdFromPath('/x/not-a-rollout.jsonl'), null);
});

test('thread candidates come from Codex state and exclude non-conversations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-codex-threads-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const home = join(root, 'codex');
  const day = join(home, 'sessions', '2026', '11', '16');
  await mkdir(day, { recursive: true });
  const id = '01a1e4c1-5698-7a11-b567-67769f58c422';
  const path = join(day, `rollout-2026-11-16T22-27-18-${id}.jsonl`);
  await writeFile(path, `${JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work' } })}\n`);
  const child = join(day, 'rollout-2026-11-16T22-28-18-01a1e4c1-5698-7a11-b567-67769f58c423.jsonl');
  await writeFile(child, '{}\n');
  const db = new DatabaseSync(join(home, 'state_5.sqlite'));
  try {
    db.exec(`CREATE TABLE threads (
      id TEXT, cwd TEXT, rollout_path TEXT, first_user_message TEXT,
      created_at INTEGER, created_at_ms INTEGER, updated_at INTEGER,
      archived INTEGER, agent_role TEXT, source TEXT
    )`);
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run(id, '/work', path, '问我一个问题', 1, 1000, 9, 0, null, 'cli');
    insert.run('01a1e4c1-5698-7a11-b567-67769f58c423', '/work', child, 'subagent', 1, 1000, 8, 0, 'guardian', 'cli');
    insert.run('01a1e4c1-5698-7a11-b567-67769f58c424', '/work', path, 'archived', 1, 1000, 7, 1, null, 'cli');
    insert.run('01a1e4c1-5698-7a11-b567-67769f58c425', '/work', join(day, 'missing.jsonl'), 'missing', 1, 1000, 6, 0, null, 'cli');
    insert.run('01a1e4c1-5698-7a11-b567-67769f58c426', '/work', path, 'exec', 1, 1000, 5, 0, null, 'exec');
  } finally { db.close(); }
  const threads = codexThreadsForCwd(home, '/work');
  assert.deepEqual(threads.map(thread => thread.id), [id], 'only the interactive root thread survives');
  assert.equal(threads[0]?.firstUser, '问我一个问题');
  assert.equal(threads[0]?.createdAtMs, 1000);
});
