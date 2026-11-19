import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from './settings.js';

test('settings start empty, persist atomically with 0600 and reload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'settings.json');
  const store = new SettingsStore(path);
  await store.load();
  assert.deepEqual(store.settings, {});

  await store.update({ previewScope: 'roots' });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { previewScope: 'roots' });

  const reloaded = new SettingsStore(path);
  await reloaded.load();
  assert.deepEqual(reloaded.settings.previewScope, 'roots');

  await reloaded.update({ previewScope: 'project' });
  const cleared = new SettingsStore(path);
  await cleared.load();
  assert.deepEqual(cleared.settings.previewScope, 'project');
});

test('the push proxy persists and unreadable values are dropped', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'settings.json');

  const store = new SettingsStore(path);
  await store.load();
  await store.update({ pushProxy: 'http://127.0.0.1:6152' });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { pushProxy: 'http://127.0.0.1:6152' });

  const reloaded = new SettingsStore(path);
  await reloaded.load();
  assert.deepEqual(reloaded.settings, { pushProxy: 'http://127.0.0.1:6152' });

  // A proxy the server cannot parse would silently disable delivery; drop it so
  // the environment default applies instead.
  const broken = join(root, 'broken.json');
  await writeFile(broken, JSON.stringify({ pushProxy: 'socks5://127.0.0.1:6153' }));
  const brokenStore = new SettingsStore(broken);
  await brokenStore.load();
  assert.deepEqual(brokenStore.settings, {}, '不可用的代理不会被读进配置');
});

test('corrupt or unexpected settings fall back to launch defaults', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const corrupt = join(root, 'corrupt.json');
  await writeFile(corrupt, '{not json');
  const corruptStore = new SettingsStore(corrupt);
  await corruptStore.load();
  assert.deepEqual(corruptStore.settings, {});

  const wrongShape = join(root, 'wrong.json');
  await writeFile(wrongShape, JSON.stringify({ previewRoots: ['/preview', 42] }));
  const wrongStore = new SettingsStore(wrongShape);
  await wrongStore.load();
  assert.deepEqual(wrongStore.settings, {});
});

test('trusted and preview roots persist independently and an empty list is kept', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'settings.json');

  const store = new SettingsStore(path);
  await store.load();
  await store.update({ trustedRoots: ['/code'], previewRoots: ['/preview', '/code'] });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { trustedRoots: ['/code'], previewRoots: ['/preview', '/code'] });

  const reloaded = new SettingsStore(path);
  await reloaded.load();
  assert.deepEqual(reloaded.settings, { trustedRoots: ['/code'], previewRoots: ['/preview', '/code'] });

  // An empty list means "no trusted roots" and must survive a reload as an
  // explicit value rather than being treated as missing and reseeded.
  await reloaded.update({ trustedRoots: [] });
  const cleared = new SettingsStore(path);
  await cleared.load();
  assert.deepEqual(cleared.settings.trustedRoots, []);
  assert.deepEqual(cleared.settings.previewRoots, ['/preview', '/code']);
});

test('a corrupt root field is dropped on its own', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mixed = join(root, 'mixed.json');
  await writeFile(mixed, JSON.stringify({ trustedRoots: ['/code', 42], previewRoots: ['/preview'] }));
  const mixedStore = new SettingsStore(mixed);
  await mixedStore.load();
  assert.deepEqual(mixedStore.settings, { previewRoots: ['/preview'] });

  const oversized = join(root, 'oversized.json');
  await writeFile(oversized, JSON.stringify({ trustedRoots: ['/code'], previewRoots: Array.from({ length: 201 }, () => '/preview'), previewScope: 'roots' }));
  const oversizedStore = new SettingsStore(oversized);
  await oversizedStore.load();
  assert.deepEqual(oversizedStore.settings, { previewScope: 'roots', trustedRoots: ['/code'] }, '超过 200 项的列表被丢弃，其他字段保留');
});

test('preview scope persists independently and invalid values are dropped', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bh-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'settings.json');

  const store = new SettingsStore(path);
  await store.load();
  await store.update({ previewScope: 'roots' });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { previewScope: 'roots' });

  const reloaded = new SettingsStore(path);
  await reloaded.load();
  assert.deepEqual(reloaded.settings, { previewScope: 'roots' });

  await reloaded.update({ previewRoots: ['/preview'] });
  const both = new SettingsStore(path);
  await both.load();
  assert.deepEqual(both.settings, { previewScope: 'roots', previewRoots: ['/preview'] });

  // A bad scope must not discard a valid root list saved beside it.
  const invalid = join(root, 'invalid.json');
  await writeFile(invalid, JSON.stringify({ previewScope: 'everything', previewRoots: ['/preview'] }));
  const invalidStore = new SettingsStore(invalid);
  await invalidStore.load();
  assert.deepEqual(invalidStore.settings, { previewRoots: ['/preview'] });
});
