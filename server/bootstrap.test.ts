import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRuntime } from './bootstrap.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-bootstrap-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('prepareRuntime points Playwright at a browsers directory beside the executable', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'browsers'));
  const env: NodeJS.ProcessEnv = {};
  prepareRuntime(env, join(root, 'better-herdr'));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, join(root, 'browsers'));
});

test('prepareRuntime keeps an explicit browser path', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'browsers'));
  const env: NodeJS.ProcessEnv = { PLAYWRIGHT_BROWSERS_PATH: '/custom/browsers' };
  prepareRuntime(env, join(root, 'better-herdr'));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, '/custom/browsers');
});

test('prepareRuntime leaves the environment alone when no bundled browsers exist', async t => {
  const root = await temp(t);
  const env: NodeJS.ProcessEnv = {};
  prepareRuntime(env, join(root, 'better-herdr'));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, undefined);
});
