import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { chmod, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, parse, relative, sep } from 'node:path';
import { createDirectory, listDirectories } from './directories.js';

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
    assert.equal((error as Error & { statusCode: number }).statusCode, status, error.message);
    assert.ok(error.message.length > 0);
    for (const path of paths) assert.ok(!error.message.includes(path), `错误信息不应泄露路径：${error.message}`);
    assert.equal((error as NodeJS.ErrnoException).path, undefined);
    assert.equal(error.cause, undefined);
    return true;
  });
}

test('starts at home by default and lists sorted real directories only', async t => {
  const { root } = await fixture(t);
  await Promise.all(['zeta', 'alpha', '.git', '.ssh', 'node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', '.venv']
    .map(name => mkdir(join(root, name))));
  await writeFile(join(root, 'file.txt'), 'not a directory');
  const home = await realpath(homedir());
  const result = await listDirectories(undefined, [join(root, 'missing'), root, root]);
  assert.equal(result.path, home, '不传 path 时从 home 开始');
  assert.equal(result.parent, home === parse(home).root ? null : dirname(home));
  assert.equal((await listDirectories('', [root])).path, home, '空字符串等同于未传 path');
  // Quick locations are readable canonical directories without duplicates.
  const listing = await listDirectories(root, [join(root, 'missing'), root, root]);
  assert.deepEqual(listing, { path: root, parent: dirname(root),
    entries: [{ name: 'alpha', path: join(root, 'alpha') }, { name: 'zeta', path: join(root, 'zeta') }],
    roots: [{ name: basename(root), path: root, trusted: true }] });
});

test('browses any readable directory, not only the quick locations', async t => {
  const { root, outside } = await fixture(t);
  await mkdir(join(outside, 'nested'));
  const listing = await listDirectories(outside, [root]);
  assert.equal(listing.path, outside, '未列为快捷位置的目录也可以浏览');
  assert.deepEqual(listing.entries, [{ name: 'nested', path: join(outside, 'nested') }]);
  assert.deepEqual(listing.roots, [{ name: basename(root), path: root, trusted: true }], 'roots 只是快捷入口');
  assert.equal((await listDirectories(join(outside, 'nested'), [])).path, join(outside, 'nested'), '没有快捷位置也能浏览');
});

test('marks each quick location by real trust instead of listing alone', async t => {
  const { root, outside } = await fixture(t);
  assert.deepEqual((await listDirectories(root, [root, outside], [root])).roots, [
    { name: basename(root), path: root, trusted: true },
    { name: basename(outside), path: outside, trusted: false },
  ], '未列入 trustedRoots 的快捷位置标记为未信任');
  assert.deepEqual((await listDirectories(root, [root, outside])).roots.map(entry => entry.trusted), [true, true], '省略第三个参数时快捷位置按信任处理');
});

test('parent navigation continues to the filesystem root', async t => {
  const { root } = await fixture(t);
  const child = join(root, 'src'), nested = join(child, 'nested');
  await mkdir(nested, { recursive: true });
  assert.equal((await listDirectories(nested, [root])).parent, child);
  assert.equal((await listDirectories(child, [root])).parent, root);
  assert.equal((await listDirectories(root, [root])).parent, dirname(root), '根目录之外仍可继续返回');
  const filesystemRoot = parse(root).root;
  assert.equal((await listDirectories(filesystemRoot, [root])).parent, null, '文件系统根没有 parent');
});

test('rejects malformed and missing paths but allows traversal that resolves to a real directory', async t => {
  const { base, root } = await fixture(t);
  assert.equal((await listDirectories(join(root, '..'), [root])).path, base, '.. 现在可以正常浏览');
  for (const path of ['relative', '~other', 'bad\0path', '..\\escape']) {
    await rejectsSafely(() => listDirectories(path, [root]), 400, base);
  }
  await rejectsSafely(() => listDirectories(join(root, 'missing'), [root]), 404, base);
  await writeFile(join(root, 'file.txt'), 'text');
  await rejectsSafely(() => listDirectories(join(root, 'file.txt'), [root]), 400, base);
});

test('opens hidden directories directly but still hides hidden, dependency and aliased entries', async t => {
  const { root, outside } = await fixture(t);
  for (const name of ['src', '.private', 'node_modules']) await mkdir(join(root, name));
  await symlink(join(root, 'src'), join(root, 'alias'), 'dir');
  await symlink(join(root, '.private'), join(root, 'hidden-alias'), 'dir');
  await symlink(join(root, 'node_modules'), join(root, 'dependency-alias'), 'dir');
  await symlink(outside, join(root, 'escape'), 'dir');
  assert.deepEqual((await listDirectories(root, [root])).entries.map(e => e.name), ['alias', 'escape', 'src'], '指向隐藏/依赖目录的别名仍然隐藏，指向外部目录的别名可见');
  assert.equal((await listDirectories(join(root, 'alias'), [root])).path, join(root, 'src'));
  assert.equal((await listDirectories(join(root, '.private'), [root])).path, join(root, '.private'), '直接打开隐藏目录允许');
  assert.equal((await listDirectories(join(root, 'escape'), [root])).path, outside, '浏览不再受信任边界限制');
});

test('canonicalizes quick location aliases', async t => {
  const { base, root } = await fixture(t);
  const alias = join(base, 'allowed-alias');
  await symlink(root, alias, 'dir');
  const result = await listDirectories(alias, [alias]);
  assert.equal(result.path, root);
  assert.deepEqual(result.roots, [{ name: basename(root), path: root, trusted: true }]);
});

test('expands tilde paths', async t => {
  const base = await mkdtemp(join(homedir(), 'better-herder-directories-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const short = `~/${relative(homedir(), base).split(sep).join('/')}`;
  const result = await listDirectories(short, [short]);
  assert.equal(result.path, await realpath(base));
  assert.equal(result.roots[0].name, basename(base));
});

test('empty or unusable quick locations never block browsing', async t => {
  const { base, root } = await fixture(t);
  await writeFile(join(root, 'file.txt'), 'text');
  for (const roots of [[], [join(root, 'missing'), join(root, 'file.txt')]]) {
    const listing = await listDirectories(root, roots);
    assert.equal(listing.path, root);
    assert.deepEqual(listing.roots, []);
  }
});

test('unreadable quick locations are omitted and explicit reads return 403', async t => {
  if (process.getuid?.() === 0) { t.skip('root bypasses filesystem permission checks'); return; }
  const { root, outside } = await fixture(t);
  const locked = join(root, 'locked');
  await mkdir(locked);
  await Promise.all([chmod(locked, 0), chmod(outside, 0)]);
  try {
    assert.deepEqual((await listDirectories(root, [outside, root])).roots, [{ name: basename(root), path: root, trusted: true }]);
    assert.deepEqual((await listDirectories(root, [root])).entries, []);
    await rejectsSafely(() => listDirectories(locked, [root]), 403, root);
  } finally {
    await Promise.all([chmod(locked, 0o700), chmod(outside, 0o700)]);
  }
});

test('creates one visible folder inside a trusted root', async t => {
  const { root } = await fixture(t);
  const created = await createDirectory(root, '新项目', [root]);
  assert.deepEqual(created, { name: '新项目', path: join(root, '新项目') });
  assert.equal((await stat(created.path)).isDirectory(), true);
  assert.deepEqual((await listDirectories(root, [root])).entries.map(entry => entry.name), ['新项目']);
});

test('trims folder names and keeps the canonical path through a root alias', async t => {
  const { base, root } = await fixture(t);
  const alias = join(base, 'allowed-alias');
  await symlink(root, alias, 'dir');
  const created = await createDirectory(alias, '  新目录  ', [alias]);
  assert.deepEqual(created, { name: '新目录', path: join(root, '新目录') });
});

test('rejects malformed folder names before touching the filesystem', async t => {
  const { root } = await fixture(t);
  for (const name of ['', '   ', '.', '..', 'a/b', 'a\\b', 'bad\0name', 'x'.repeat(81)]) {
    await rejectsSafely(() => createDirectory(root, name, [root]), 400, root);
  }
});

test('refuses hidden, dependency and build folder names', async t => {
  const { root } = await fixture(t);
  for (const name of ['.git', '.env', 'node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'venv']) {
    await rejectsSafely(() => createDirectory(root, name, [root]), 403, root);
  }
});

test('refuses untrusted parents with a trust_required code', async t => {
  const { base, root, outside } = await fixture(t);
  for (const parent of [outside, join(root, '..')]) {
    await assert.rejects(createDirectory(parent, 'nope', [root]), (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 409);
      assert.equal((error as { code?: string }).code, 'trust_required');
      assert.ok(!(error as Error).message.includes(base), '错误信息不应泄露路径');
      return true;
    });
  }
  await rejectsSafely(() => createDirectory(join(outside, 'child'), 'nope', [root]), 404, outside);
  assert.equal(await stat(join(outside, 'nope')).catch(() => null), null);
});

test('refuses duplicates, missing parents and non-directory parents', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'exists'));
  await rejectsSafely(() => createDirectory(root, 'exists', [root]), 409, root);
  await rejectsSafely(() => createDirectory(join(root, 'missing'), 'nope', [root]), 404, root);
  await writeFile(join(root, 'file.txt'), 'text');
  await rejectsSafely(() => createDirectory(join(root, 'file.txt'), 'nope', [root]), 400, root);
});

test('never creates inside a hidden parent and treats a symlink escape as untrusted', async t => {
  const { root, outside } = await fixture(t);
  await mkdir(join(root, '.private'));
  await symlink(outside, join(root, 'escape'), 'dir');
  await rejectsSafely(() => createDirectory(join(root, '.private'), 'created', [root]), 403, root);
  await assert.rejects(createDirectory(join(root, 'escape'), 'created', [root]), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 409);
    assert.equal((error as { code?: string }).code, 'trust_required');
    assert.ok(!(error as Error).message.includes(outside));
    return true;
  });
});

test('Windows absolute roots and nested paths are accepted', { skip: process.platform !== 'win32' }, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'bh-win-directories-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const child = join(base, '中文项目');
  await mkdir(child);
  const listing = await listDirectories(base, [base]);
  assert.equal(listing.path, base);
  assert.deepEqual(listing.entries.map(entry => entry.name), ['中文项目']);
  assert.equal((await createDirectory(base, '新项目', [base])).path, join(base, '新项目'));
});
