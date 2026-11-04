import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addTrustedRoot, canonicalDirectory, canonicalRoots, isTrusted, isWithinRoot, parseRootList, removeTrustedRoot, TrustError } from './trust.js';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'bh-trust-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'code'), nested = join(root, 'app'), sibling = join(base, 'code-other');
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(sibling)]);
  return { base, root, nested, sibling };
}

async function rejects(action: () => Promise<unknown>, status: number, ...paths: string[]) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof TrustError, `应抛出 TrustError：${String(error)}`);
    assert.equal(error.statusCode, status, error.message);
    assert.ok(error.message.length > 0);
    for (const path of paths) assert.ok(!error.message.includes(path), `错误信息不应泄露路径：${error.message}`);
    return true;
  });
}

test('parseRootList splits, trims and drops empty entries', () => {
  assert.deepEqual(parseRootList(undefined), []);
  assert.deepEqual(parseRootList('  '), []);
  assert.deepEqual(parseRootList('/a, /b ,, ~/c'), ['/a', '/b', '~/c']);
});

test('canonicalDirectory resolves symlinks and requires an absolute readable directory', async t => {
  const { base, root, nested } = await fixture(t);
  const alias = join(base, 'code-alias');
  await symlink(root, alias, 'dir');
  assert.equal(await canonicalDirectory(alias), root, '别名会解析为真实路径');
  assert.equal(await canonicalDirectory(nested), nested);
  await writeFile(join(base, 'file.txt'), 'text');
  await rejects(() => canonicalDirectory('relative/path'), 400, base);
  await rejects(() => canonicalDirectory('~other/path'), 400, base);
  await rejects(() => canonicalDirectory('bad\0path'), 400, base);
  await rejects(() => canonicalDirectory(join(base, 'missing')), 400, base);
  await rejects(() => canonicalDirectory(join(base, 'file.txt')), 400, base);
});

test('canonicalDirectory rejects an unreadable directory', { skip: process.getuid?.() === 0 }, async t => {
  const { root } = await fixture(t);
  await chmod(root, 0);
  try { await rejects(() => canonicalDirectory(root), 403, root); }
  finally { await chmod(root, 0o700); }
});

test('canonicalRoots seeds best effort and dedupes canonical spellings', async t => {
  const { base, root, nested } = await fixture(t);
  const alias = join(base, 'code-alias');
  await symlink(root, alias, 'dir');
  assert.deepEqual(await canonicalRoots([alias, root, nested, join(base, 'missing'), 'relative']), [root, nested]);
});

test('isWithinRoot compares whole path segments on every platform', () => {
  assert.equal(isWithinRoot('/code', '/code', false), true);
  assert.equal(isWithinRoot('/code', '/code/app/src', false), true);
  assert.equal(isWithinRoot('/code', '/code-other/app', false), false, '前缀相同的兄弟目录不算包含');
  assert.equal(isWithinRoot('/code', '/', false), false);
  assert.equal(isWithinRoot('/code/', '/code/app', false), true, '尾部斜杠不影响包含判断');
  // Windows spellings are case- and separator-insensitive.
  assert.equal(isWithinRoot('C:\\Code', 'c:/code/app', true), true);
  assert.equal(isWithinRoot('C:\\Code', 'C:\\Coder\\app', true), false);
  assert.equal(isWithinRoot('C:\\Code', 'D:\\Code\\app', true), false, '不同盘符不算包含');
  assert.equal(isWithinRoot('D:', String.raw`D:\Projects`, true), true, 'realpath 返回的盘根没有尾斜杠时仍按盘根处理');
});

test('isTrusted accepts an existing directory and a not-yet-created worktree destination', async t => {
  const { base, root, nested } = await fixture(t);
  assert.equal(await isTrusted(root, [root]), true);
  assert.equal(await isTrusted(nested, [root]), true, '子目录属于信任根');
  assert.equal(await isTrusted(join(root, 'worktrees', 'feature'), [root]), true, '尚不存在的目标按拼写判断');
  assert.equal(await isTrusted(base, [root]), false, '父目录不属于信任根');
  assert.equal(await isTrusted(nested, []), false, '空信任列表不接受任何路径');
});

test('isTrusted resolves existing symlink ancestors so a trusted alias cannot escape', async t => {
  const { base, root } = await fixture(t);
  const outside = join(base, 'outside');
  await mkdir(outside);
  await mkdir(join(outside, 'existing'));
  await symlink(outside, join(root, 'link'), 'dir');
  assert.equal(await isTrusted(join(root, 'link'), [root]), false, '已存在符号链接指向根外');
  assert.equal(await isTrusted(join(root, 'link', 'dest'), [root]), false, '符号链接下尚不存在的子路径也指向根外');
  assert.equal(await isTrusted(join(root, 'link', 'existing'), [root]), false, '符号链接下已存在的子路径仍指向根外');
  assert.equal(await isTrusted(join(root, 'missing', 'dest'), [root]), true, '普通不存在的子路径仍属于信任根');
  assert.equal(await isTrusted(join(root, 'missing'), [root]), true, '不存在的直接子路径按拼写判断');
});

test('addTrustedRoot ignores duplicates and children, and a broader root replaces narrower ones', async t => {
  const { root, nested, sibling } = await fixture(t);
  assert.deepEqual(await addTrustedRoot([root], root), [root], '重复添加根保持原样');
  assert.deepEqual(await addTrustedRoot([root], nested), [root], '已有根包含新根时列表不变');
  assert.deepEqual(await addTrustedRoot([nested, sibling], root), [sibling, root], '新根包含旧根时移除被包含的旧根');
  assert.deepEqual(await addTrustedRoot([], root), [root]);
});

test('addTrustedRoot rejects unusable paths without leaking them', async t => {
  const { base, root } = await fixture(t);
  await rejects(() => addTrustedRoot([root], join(base, 'missing')), 400, base);
  await rejects(() => addTrustedRoot([root], 'relative'), 400, base);
});

test('removeTrustedRoot is idempotent and matches canonical spellings and removed roots', async t => {
  const { base, root, sibling } = await fixture(t);
  const alias = join(base, 'code-alias');
  await symlink(root, alias, 'dir');
  assert.deepEqual(await removeTrustedRoot([root, sibling], alias), [sibling], '别名按真实路径删除');
  assert.deepEqual(await removeTrustedRoot([sibling], root), [sibling], '不存在的根幂等成功');
  assert.deepEqual(await removeTrustedRoot([join(base, 'gone'), sibling], join(base, 'gone')), [sibling], '已从磁盘移除的根也能删除');
  assert.deepEqual(await removeTrustedRoot([sibling], root), [sibling], '重复删除保持成功');
  await rejects(() => removeTrustedRoot([sibling], 'relative'), 400, base);
});
