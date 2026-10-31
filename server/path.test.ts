import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { enrichPath } from './path.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-path-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('enrichPath appends common CLI directories that exist', async t => {
  const home = await temp(t);
  await mkdir(join(home, '.local', 'bin'), { recursive: true });
  await mkdir(join(home, '.nvm', 'versions', 'node', 'v24.3.0', 'bin'), { recursive: true });
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  enrichPath(env, home);
  const entries = (env.PATH ?? '').split(delimiter);
  assert.deepEqual(entries.slice(0, 2), ['/usr/bin', '/bin']);
  assert.ok(entries.includes(join(home, '.local', 'bin')));
  assert.ok(entries.includes(join(home, '.nvm', 'versions', 'node', 'v24.3.0', 'bin')));
});

test('enrichPath puts explicit BETTER_HERDR_PATH entries first', async t => {
  const home = await temp(t);
  const custom = join(home, 'custom-bin');
  await mkdir(custom, { recursive: true });
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', BETTER_HERDR_PATH: custom };
  enrichPath(env, home);
  const entries = (env.PATH ?? '').split(delimiter);
  assert.equal(entries[0], custom);
  assert.ok(entries.includes('/usr/bin'));
  assert.ok(entries.includes('/bin'));
});

test('enrichPath does not add missing or duplicate directories', async t => {
  const home = await temp(t);
  const local = join(home, '.local', 'bin');
  await mkdir(local, { recursive: true });
  const env: NodeJS.ProcessEnv = { PATH: `${local}:/usr/bin` };
  enrichPath(env, home);
  const entries = (env.PATH ?? '').split(delimiter);
  assert.equal(entries.filter(entry => entry === local).length, 1);
  assert.ok(entries.includes('/usr/bin'));
  assert.ok(!entries.includes(join(home, '.volta', 'bin')));
});

test('enrichPath works when PATH is absent', async t => {
  const home = await temp(t);
  await mkdir(join(home, '.local', 'bin'), { recursive: true });
  const env: NodeJS.ProcessEnv = {};
  enrichPath(env, home);
  assert.equal((env.PATH ?? '').split(delimiter)[0], join(home, '.local', 'bin'));
});
