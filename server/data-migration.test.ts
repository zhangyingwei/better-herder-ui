import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDataDir } from './data-migration.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-migrate-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('migrateDataDir copies only runtime credentials and preferences', async t => {
  const source = join(await temp(t), '.better-herdr');
  const target = join(await temp(t), '.better-herdr');
  await mkdir(join(source, 'tls'), { recursive: true });
  await mkdir(join(source, 'backups'), { recursive: true });
  await mkdir(join(source, 'qa-project'), { recursive: true });
  await writeFile(join(source, 'access-token'), 'token-value');
  await writeFile(join(source, 'settings.json'), '{}');
  await writeFile(join(source, 'ui-preferences.json'), '{}');
  await writeFile(join(source, 'push-vapid.json'), '{}');
  await writeFile(join(source, 'push-subscriptions.json'), '[]');
  await writeFile(join(source, 'tls', 'server.crt'), 'cert');
  await writeFile(join(source, 'tls', 'server.key'), 'key');
  await writeFile(join(source, 'backups', 'old.sqlite'), 'x');
  await writeFile(join(source, 'server.log'), 'x');

  assert.equal(await migrateDataDir(source, target), true);
  assert.equal(await readFile(join(target, 'access-token'), 'utf8'), 'token-value');
  assert.equal(await readFile(join(target, 'tls', 'server.key'), 'utf8'), 'key');
  await assert.rejects(access(join(target, 'backups')), /ENOENT/);
  await assert.rejects(access(join(target, 'qa-project')), /ENOENT/);
  await assert.rejects(access(join(target, 'server.log')), /ENOENT/);
});

test('migrateDataDir never overwrites an existing data directory', async t => {
  const source = join(await temp(t), '.better-herdr');
  const target = join(await temp(t), '.better-herdr');
  await mkdir(source, { recursive: true });
  await mkdir(target, { recursive: true });
  await writeFile(join(source, 'access-token'), 'old');
  await writeFile(join(target, 'access-token'), 'new');
  assert.equal(await migrateDataDir(source, target), false);
  assert.equal(await readFile(join(target, 'access-token'), 'utf8'), 'new');
});

test('migrateDataDir is a no-op when the source does not exist', async t => {
  const target = join(await temp(t), 'missing-target');
  assert.equal(await migrateDataDir(join(await temp(t), 'missing-source'), target), false);
});
