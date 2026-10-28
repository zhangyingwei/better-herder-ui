import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { listDirectories } from './directories.js';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'better-herder-directories-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project'), outside = join(base, 'project-other');
  await Promise.all([mkdir(root), mkdir(outside)]);
  return { base, root, outside };
}

async function rejectsSafely(action: () => Promise<unknown>, status: number, ...paths: string[]) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { statusCode: number }).statusCode, status);
    assert.ok(error.message.length > 0);
    for (const path of paths) assert.ok(!error.message.includes(path));
    assert.equal((error as NodeJS.ErrnoException).path, undefined);
    assert.equal(error.cause, undefined);
    return true;
  });
}

test('defaults to the first readable root and lists sorted real directories only', async t => {
  const { root, outside } = await fixture(t);
  await Promise.all(['zeta', 'alpha', '.git', '.ssh', 'node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', '.venv']
    .map(name => mkdir(join(root, name))));
  await writeFile(join(root, 'file.txt'), 'not a directory');
  const result = await listDirectories(undefined, [join(root, 'missing'), root, outside, root]);
  assert.deepEqual(result, { path: root, parent: null,
    entries: [{ name: 'alpha', path: join(root, 'alpha') }, { name: 'zeta', path: join(root, 'zeta') }],
    roots: [{ name: 'project', path: root }, { name: 'project-other', path: outside }] });
  assert.equal((await listDirectories('', [root])).path, root);
});

test('parent navigation stops at the most specific allowed root', async t => {
  const { root } = await fixture(t);
  const child = join(root, 'src'), nested = join(child, 'nested');
  await mkdir(nested, { recursive: true });
  assert.equal((await listDirectories(nested, [root])).parent, child);
  assert.equal((await listDirectories(child, [root])).parent, root);
  assert.equal((await listDirectories(root, [root])).parent, null);
  assert.equal((await listDirectories(child, [root, child])).parent, null);
});

test('rejects traversal, outside paths and sibling prefixes before reading them', async t => {
  const { base, root, outside } = await fixture(t);
  for (const path of [outside, join(root, '..'), `${root}/../project-other`, join(outside, 'absent')]) {
    await rejectsSafely(() => listDirectories(path, [root]), 403, base, outside);
  }
});

test('hides symlink escapes and refuses explicit traversal through them', async t => {
  const { base, root, outside } = await fixture(t);
  await mkdir(join(outside, 'private-directory'));
  await symlink(outside, join(root, 'escape'), 'dir');
  await symlink(join(outside, 'missing'), join(root, 'broken'), 'dir');
  assert.deepEqual((await listDirectories(root, [root])).entries, []);
  await rejectsSafely(() => listDirectories(join(root, 'escape'), [root]), 403, base, outside);
  await rejectsSafely(() => listDirectories(join(root, 'escape', 'private-directory'), [root]), 403, base, outside);
});

test('allows internal directory aliases but hides aliases to hidden and dependency targets', async t => {
  const { root } = await fixture(t);
  for (const name of ['src', '.private', 'node_modules']) await mkdir(join(root, name));
  await symlink(join(root, 'src'), join(root, 'alias'), 'dir');
  await symlink(join(root, '.private'), join(root, 'hidden-alias'), 'dir');
  await symlink(join(root, 'node_modules'), join(root, 'dependency-alias'), 'dir');
  assert.deepEqual((await listDirectories(root, [root])).entries.map(e => e.name), ['alias', 'src']);
  assert.equal((await listDirectories(join(root, 'alias'), [root])).path, join(root, 'src'));
  for (const name of ['.private', 'node_modules', 'hidden-alias', 'dependency-alias']) {
    await rejectsSafely(() => listDirectories(join(root, name), [root]), 403, root);
  }
});

test('canonicalizes configured root aliases without exposing parents outside them', async t => {
  const { base, root } = await fixture(t);
  const alias = join(base, 'allowed-alias');
  await symlink(root, alias, 'dir');
  const result = await listDirectories(alias, [alias]);
  assert.equal(result.path, root);
  assert.equal(result.parent, null);
  assert.deepEqual(result.roots, [{ name: 'project', path: root }]);
});

test('expands tilde paths and configured roots', async t => {
  const base = await mkdtemp(join(homedir(), 'better-herder-directories-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const short = `~/${relative(homedir(), base)}`;
  const result = await listDirectories(short, [short]);
  assert.equal(result.path, await realpath(base));
  assert.equal(result.roots[0].name, basename(base));
});

test('returns safe 400 or 404 errors for malformed, missing and non-directory paths', async t => {
  const { base, root } = await fixture(t);
  for (const path of ['relative', '~other', 'bad\0path', '..\\escape']) {
    await rejectsSafely(() => listDirectories(path, [root]), 400, base);
  }
  await rejectsSafely(() => listDirectories(join(root, 'missing'), [root]), 404, base);
  await writeFile(join(root, 'file.txt'), 'text');
  await rejectsSafely(() => listDirectories(join(root, 'file.txt'), [root]), 400, base);
});

test('empty or unusable allowed roots never fall back to home or cwd', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'file.txt'), 'text');
  for (const roots of [[], [join(root, 'missing'), join(root, 'file.txt')]]) {
    await rejectsSafely(() => listDirectories(undefined, roots), 403, root);
  }
});

test('unreadable directories are omitted from roots and entries, and explicit reads return 403', async t => {
  if (process.getuid?.() === 0) { t.skip('root bypasses filesystem permission checks'); return; }
  const { root, outside } = await fixture(t);
  const locked = join(root, 'locked');
  await mkdir(locked);
  t.after(async () => { await chmod(locked, 0o700).catch(() => {}); await chmod(outside, 0o700).catch(() => {}); });
  await Promise.all([chmod(locked, 0), chmod(outside, 0)]);
  assert.deepEqual((await listDirectories(root, [outside, root])).roots, [{ name: 'project', path: root }]);
  assert.deepEqual((await listDirectories(root, [root])).entries, []);
  await rejectsSafely(() => listDirectories(locked, [root]), 403, root);
});
