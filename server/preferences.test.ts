import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Preferences } from './preferences.js';

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'better-herdr-preferences-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { path: join(dir, 'ui-preferences.json'), preferences: new Preferences(join(dir, 'ui-preferences.json')) };
}

test('completionSeen and attentionSeen merge instead of replacing', async t => {
  const { preferences } = await setup(t);
  await preferences.load();
  await preferences.update({ completionSeen: { a1: 3 } });
  await preferences.update({ completionSeen: { a2: 7 }, attentionSeen: { a3: 4 } });
  assert.deepEqual(preferences.ui.completionSeen, { a1: 3, a2: 7 });
  assert.deepEqual(preferences.ui.attentionSeen, { a3: 4 });
});

test('both maps persist while drafts do not', async t => {
  const { path, preferences } = await setup(t);
  await preferences.load();
  await preferences.update({ completionSeen: { a1: 3 }, attentionSeen: { a2: 4 }, drafts: { a1: { text: 'secret', contexts: [] } } });
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.completionSeen, { a1: 3 });
  assert.deepEqual(saved.attentionSeen, { a2: 4 });
  assert.equal(saved.drafts, undefined);
});

test('legacy project display aliases are ignored and removed on the next save', async t => {
  const { path, preferences } = await setup(t);
  await writeFile(path, JSON.stringify({ collapsed: ['p1'], projectNames: { '/work/app': '别名' } }));
  await preferences.load();
  assert.deepEqual(preferences.ui.collapsed, ['p1']);
  await preferences.update({ collapsed: [] });
  assert.equal(JSON.parse(await readFile(path, 'utf8')).projectNames, undefined, 'Herdr label 是唯一名称来源');
});

test('a preferences file from the previous version loads with empty maps', async t => {
  const { path, preferences } = await setup(t);
  await writeFile(path, JSON.stringify({ collapsed: ['p1'], panels: {} }));
  await preferences.load();
  assert.deepEqual(preferences.ui.completionSeen, {});
  assert.deepEqual(preferences.ui.attentionSeen, {});
});

test('archivedProjects persist to disk while drafts still do not', async t => {
  const { path, preferences } = await setup(t);
  await preferences.load();
  const record = { id: 'archive-1', name: 'one', path: '/work/one', archivedAt: '2026-01-02T03:04:05.000Z', sessions: 2, worktrees: [{ path: '/work/wt', name: 'feature' }] };
  await preferences.update({ archivedProjects: [record], drafts: { a1: { text: 'secret', contexts: [] } } });
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.archivedProjects, [record]);
  assert.equal(saved.drafts, undefined);

  const reloaded = new Preferences(path);
  await reloaded.load();
  assert.deepEqual(reloaded.ui.archivedProjects, [record]);
});

test('a preferences file without archivedProjects loads an empty list', async t => {
  const { path, preferences } = await setup(t);
  await writeFile(path, JSON.stringify({ collapsed: ['p1'] }));
  await preferences.load();
  assert.deepEqual(preferences.ui.archivedProjects, []);
});
