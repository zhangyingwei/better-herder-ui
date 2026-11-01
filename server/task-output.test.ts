import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskOutput, TaskOutputError } from './task-output.js';

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'bh-task-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tasks = join(root, 'tasks');
  await mkdir(tasks);
  return { root, tasks, path: (id: string) => join(tasks, `${id}.output`) };
}

test('a background task output is read from its own file', async t => {
  const f = await fixture(t);
  await writeFile(f.path('task-1'), 'server ready\n');
  assert.deepEqual(await readTaskOutput(f.path('task-1'), 'task-1'), { output: 'server ready\n', truncated: false, size: 13 });
});

test('only the tail of a long output is returned', async t => {
  const f = await fixture(t);
  await writeFile(f.path('task-2'), 'x'.repeat(200) + 'TAIL');
  const result = await readTaskOutput(f.path('task-2'), 'task-2', 4);
  assert.equal(result.output, 'TAIL');
  assert.equal(result.truncated, true);
  assert.equal(result.size, 204);
});

test('a missing file and a name that does not belong to the task are refused', async t => {
  const f = await fixture(t);
  await assert.rejects(readTaskOutput(f.path('task-3'), 'task-3'), TaskOutputError);
  await writeFile(join(f.root, 'elsewhere.output'), 'secret');
  await assert.rejects(readTaskOutput(join(f.root, 'elsewhere.output'), 'elsewhere'), TaskOutputError);
  await writeFile(f.path('task-4'), 'secret');
  await assert.rejects(readTaskOutput(f.path('task-4'), 'task-5'), TaskOutputError);
});

test('a symlinked output is refused even under the task name', async t => {
  const f = await fixture(t);
  const real = join(f.root, 'real.txt');
  await writeFile(real, 'not a task log');
  await symlink(real, f.path('task-6'));
  await assert.rejects(readTaskOutput(f.path('task-6'), 'task-6'), TaskOutputError);
});
