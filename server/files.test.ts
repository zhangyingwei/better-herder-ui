import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { listFiles, readProjectFile, searchFiles, validateProjectPath } from './files.js';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'better-herder-files-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const outside = join(base, 'project-other');
  await Promise.all([mkdir(root), mkdir(outside)]);
  await writeFile(join(outside, 'secret.txt'), 'outside secret');
  return { base, root, outside };
}

async function rejectsSafely(action: () => Promise<unknown>, status: number, ...privatePaths: string[]) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { statusCode: number }).statusCode, status);
    assert.ok(error.message.length > 0);
    for (const path of privatePaths) assert.ok(!error.message.includes(path), error.message);
    assert.equal((error as NodeJS.ErrnoException).path, undefined);
    assert.equal(error.cause, undefined);
    return true;
  });
}

test('external previews follow the configured scope', async t => {
  const { base, root, outside } = await fixture(t);
  const canonicalRoot = await validateProjectPath(root, [base]);
  const external = await realpath(join(outside, 'secret.txt'));

  // The default scope keeps the project boundary even for absolute paths.
  await rejectsSafely(() => readProjectFile(canonicalRoot, external), 403, base);
  await rejectsSafely(() => readProjectFile(canonicalRoot, external, { scope: 'roots', allowedRoots: [root] }), 403, base);

  const allowed = await readProjectFile(canonicalRoot, external, { scope: 'roots', allowedRoots: [base] });
  assert.equal(allowed.content, 'outside secret');
  assert.equal(allowed.path, external);

  // Bypassing the allowlist needs the explicit "any" scope.
  assert.equal((await readProjectFile(canonicalRoot, external, { scope: 'any', allowedRoots: [] })).content, 'outside secret');

  // Hidden files are readable within the "roots" boundary.
  const hidden = join(outside, '.hidden.txt');
  await writeFile(hidden, 'hidden secret');
  assert.equal((await readProjectFile(canonicalRoot, hidden, { scope: 'roots', allowedRoots: [base] })).content, 'hidden secret');
  assert.equal((await readProjectFile(canonicalRoot, hidden, { scope: 'any', allowedRoots: [] })).content, 'hidden secret');

  // Relative paths never escape the project, whichever scope is selected.
  await rejectsSafely(() => readProjectFile(canonicalRoot, '../project-other/secret.txt', { scope: 'any', allowedRoots: [base] }), 403, base);
});

test('validates an existing project and canonicalizes a root alias', async t => {
  const { base, root } = await fixture(t);
  const alias = join(base, 'allowed-alias');
  await symlink(root, alias, 'dir');
  assert.equal(await validateProjectPath(root, [alias]), root);
  assert.equal(await validateProjectPath(alias, [root]), root);
});

test('expands the current user home shorthand', async () => {
  assert.equal(await validateProjectPath('~', [homedir()]), await realpath(homedir()));
  assert.equal(await validateProjectPath('~/', ['~']), await realpath(homedir()));
});

test('rejects roots outside the allowlist including sibling prefix collisions', async t => {
  const { base, root, outside } = await fixture(t);
  await rejectsSafely(() => validateProjectPath(outside, [root]), 403, base, outside);
  await rejectsSafely(() => validateProjectPath(root, []), 403, base);
});

test('project validation rejects symlink escapes', async t => {
  const { base, root, outside } = await fixture(t);
  await symlink(outside, join(root, 'escape'), 'dir');
  await rejectsSafely(() => validateProjectPath(join(root, 'escape'), [root]), 403, base, outside);
});

test('file APIs reject a stored canonical root replaced by an external symlink', async t => {
  const { base, root, outside } = await fixture(t);
  const storedRoot = await validateProjectPath(root, [base]);
  await rename(root, join(base, 'original-project'));
  await symlink(outside, root, 'dir');
  for (const action of [
    () => listFiles(storedRoot),
    () => readProjectFile(storedRoot, 'secret.txt'),
    () => searchFiles(storedRoot, 'secret'),
  ]) {
    await assert.rejects(action, {
      statusCode: 403, message: '项目根目录已变化，请重新接入',
    });
  }
});

test('rejects missing projects and non-directory projects without raw filesystem errors', async t => {
  const { base, root } = await fixture(t);
  await writeFile(join(root, 'plain.txt'), 'text');
  await rejectsSafely(() => validateProjectPath(join(root, 'missing'), [root]), 404, base);
  await rejectsSafely(() => validateProjectPath(join(root, 'plain.txt'), [root]), 400, base);
});

test('rejects malformed project inputs', async t => {
  const { root } = await fixture(t);
  for (const input of ['', 'relative/project', '~another/project', 'bad\0path']) {
    await rejectsSafely(() => validateProjectPath(input, [root]), 400);
  }
});

test('requires a readable and traversable project directory', async t => {
  if (process.getuid?.() === 0) return t.skip('root bypasses filesystem permission checks');
  const { base, root } = await fixture(t);
  await chmod(root, 0);
  try {
    await rejectsSafely(() => validateProjectPath(root, [base]), 403, base);
  } finally { await chmod(root, 0o700); }
});

test('lists only immediate children with relative paths and directories first', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'nested.ts'), 'const nested = true;');
  await writeFile(join(root, 'README.md'), 'hello');
  const entries = await listFiles(root);
  assert.deepEqual(entries.map(({ name, path, type }) => ({ name, path, type })), [
    { name: 'src', path: 'src', type: 'directory' },
    { name: 'README.md', path: 'README.md', type: 'file' },
  ]);
  assert.equal(entries[1].size, 5);
  assert.equal((await listFiles(root, 'src'))[0].path, 'src/nested.ts');
});

test('lists and searches hidden, dependency and generated paths', async t => {
  const { root } = await fixture(t);
  for (const name of ['.git', '.ssh', 'node_modules', 'dist', 'coverage']) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, 'secret.txt'), 'hidden');
  }
  await writeFile(join(root, '.env'), 'TOKEN=private');
  await writeFile(join(root, 'safe.txt'), 'safe');
  const paths = (await listFiles(root)).map(e => e.path);
  for (const name of ['.env', '.git', '.ssh', 'coverage', 'dist', 'node_modules', 'safe.txt']) {
    assert.ok(paths.includes(name), `lists ${name}`);
  }
  assert.equal(paths.length, 7);
  assert.deepEqual((await searchFiles(root, 'secret')).map(e => e.path).sort(), [
    '.git/secret.txt', '.ssh/secret.txt', 'coverage/secret.txt', 'dist/secret.txt', 'node_modules/secret.txt',
  ]);
});

test('all file APIs reject parent traversal and absolute paths', async t => {
  const { base, root, outside } = await fixture(t);
  for (const path of ['../project-other/secret.txt', 'src/../../project-other/secret.txt', outside]) {
    await rejectsSafely(() => listFiles(root, path), 403, base, outside);
    await rejectsSafely(() => readProjectFile(root, path), 403, base, outside);
  }
});

test('rejects malformed relative paths and unvalidated relative roots', async t => {
  const { root } = await fixture(t);
  for (const path of ['bad\0name', '..\\project-other\\secret.txt']) {
    await rejectsSafely(() => listFiles(root, path), 400);
    await rejectsSafely(() => readProjectFile(root, path), 400);
  }
  await rejectsSafely(() => listFiles('relative-root'), 400);
  await rejectsSafely(() => readProjectFile('relative-root', 'a.txt'), 400);
  await rejectsSafely(() => searchFiles('relative-root', 'a'), 400);
});

test('lists and reads an internal file symlink while hiding external and broken symlinks', async t => {
  const { base, root, outside } = await fixture(t);
  await writeFile(join(root, 'safe.txt'), 'inside');
  await symlink(join(root, 'safe.txt'), join(root, 'alias.txt'));
  await symlink(join(outside, 'secret.txt'), join(root, 'escape.txt'));
  await symlink(join(outside, 'missing.txt'), join(root, 'broken.txt'));
  await symlink(outside, join(root, 'escape-dir'), 'dir');
  assert.deepEqual((await listFiles(root)).map(e => e.path), ['alias.txt', 'safe.txt']);
  assert.equal((await readProjectFile(root, 'alias.txt')).content, 'inside');
  await rejectsSafely(() => readProjectFile(root, 'escape.txt'), 403, base, outside);
  await rejectsSafely(() => listFiles(root, 'escape-dir'), 403, base, outside);
  await rejectsSafely(() => readProjectFile(root, 'escape-dir/secret.txt'), 403, base, outside);
});

test('allows dot-path symlink aliases while keeping them inside the project', async t => {
  const { base, root, outside } = await fixture(t);
  await mkdir(join(root, '.ssh'));
  await writeFile(join(root, '.ssh', 'key'), 'PRIVATE');
  await symlink(join(root, '.ssh', 'key'), join(root, 'alias.txt'));
  await symlink(join(root, '.ssh'), join(root, 'alias-dir'), 'dir');
  assert.deepEqual((await listFiles(root)).map(e => e.path), ['.ssh', 'alias-dir', 'alias.txt']);
  for (const path of ['.ssh/key', 'alias.txt', 'alias-dir/key']) {
    assert.equal((await readProjectFile(root, path)).content, 'PRIVATE');
  }
  assert.equal((await listFiles(root, 'alias-dir')).length, 1);
  // An alias that leaves the project is still rejected.
  await symlink(join(outside, 'secret.txt'), join(root, 'escape.txt'));
  await rejectsSafely(() => readProjectFile(root, 'escape.txt'), 403, base, outside);
});

test('returns UTF-8 text, byte size and language with a relative path', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'src'));
  const content = 'const 文本 = "你好 🌍";\n';
  await writeFile(join(root, 'src', 'index.ts'), content);
  assert.deepEqual(await readProjectFile(root, 'src/index.ts'), {
    path: 'src/index.ts', content, size: Buffer.byteLength(content), language: 'typescript', encoding: 'utf-8',
  });
});

test('rejects directories and absent files with usable HTTP status codes', async t => {
  const { root } = await fixture(t);
  await rejectsSafely(() => readProjectFile(root, ''), 400, root);
  await rejectsSafely(() => readProjectFile(root, 'missing.txt'), 404, root);
  await writeFile(join(root, 'file.txt'), 'text');
  await rejectsSafely(() => listFiles(root, 'file.txt'), 400, root);
});

test('allows exactly 2 MiB and rejects larger files', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'limit.txt'), Buffer.alloc(2 * 1024 * 1024, 0x61));
  await writeFile(join(root, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
  assert.equal((await readProjectFile(root, 'limit.txt')).size, 2 * 1024 * 1024);
  await rejectsSafely(() => readProjectFile(root, 'large.txt'), 413, root);
});

test('rejects binary data including valid-UTF8 control bytes', async t => {
  const { root } = await fixture(t);
  for (const [name, data] of [['nul.bin', Buffer.from([0, 1, 2])], ['control.txt', Buffer.from('abc\x01def')]] as const) {
    await writeFile(join(root, name), data);
    await rejectsSafely(() => readProjectFile(root, name), 415, root);
  }
});

test('invalid UTF-8 returns an actionable UTF-8 hint', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'legacy.txt'), Buffer.from([0xc3, 0x28]));
  await rejectsSafely(() => readProjectFile(root, 'legacy.txt'), 415, root);
  await assert.rejects(() => readProjectFile(root, 'legacy.txt'), /UTF-8/);
});

test('supports empty text and a UTF-8 BOM', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'empty.txt'), '');
  await writeFile(join(root, 'bom.txt'), '\uFEFF你好');
  assert.equal((await readProjectFile(root, 'empty.txt')).content, '');
  assert.equal((await readProjectFile(root, 'bom.txt')).content, '你好');
});

test('searches nested file paths case-insensitively without leaking an absolute path', async t => {
  const { root, outside } = await fixture(t);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'Hello.ts'), 'hello');
  await symlink(join(outside, 'secret.txt'), join(root, 'Hello-secret.txt'));
  assert.deepEqual((await searchFiles(root, 'HELLO')).map(e => e.path), ['src/Hello.ts']);
  assert.deepEqual((await searchFiles(root, 'src/Hello')).map(e => e.path), ['src/Hello.ts']);
  assert.deepEqual(await searchFiles(root, '   '), []);
});

test('search does not follow symlink directory loops', async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'needle.txt'), 'text');
  await symlink(root, join(root, 'src', 'loop'), 'dir');
  assert.equal((await searchFiles(root, 'needle')).length, 1);
});

test('search results are capped at 100 files', async t => {
  const { root } = await fixture(t);
  await Promise.all(Array.from({ length: 150 }, (_, i) => writeFile(join(root, `match-${i}.txt`), 'text')));
  assert.equal((await searchFiles(root, 'match')).length, 100);
});

test('search limits traversal depth', async t => {
  const { root } = await fixture(t);
  const deep = join(root, ...Array.from({ length: 20 }, () => 'deep'));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, 'needle.txt'), 'deep');
  assert.deepEqual(await searchFiles(root, 'needle'), []);
});

test('search queries are literal text and reject excessive input', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'normal.txt'), 'normal');
  assert.deepEqual(await searchFiles(root, '../'), []);
  assert.deepEqual(await searchFiles(root, '*'), []);
  await rejectsSafely(() => searchFiles(root, 'x'.repeat(201)), 400);
});

test('a lazy directory listing does not silently truncate immediate children', async t => {
  const { root } = await fixture(t);
  for (let batch = 0; batch < 11; batch++) {
    await Promise.all(Array.from({ length: 100 }, (_, i) => writeFile(join(root, `file-${batch}-${i}.txt`), 'text')));
  }
  assert.equal((await listFiles(root)).length, 1_100);
});

test('special files are skipped and rejected before attempting a blocking read', { timeout: 2_000 }, async t => {
  if (process.platform === 'win32') return t.skip('POSIX named pipe fixture');
  const { root } = await fixture(t);
  execFileSync('mkfifo', [join(root, 'named-pipe')]);
  assert.deepEqual(await listFiles(root), []);
  assert.deepEqual(await searchFiles(root, 'named-pipe'), []);
  await rejectsSafely(() => readProjectFile(root, 'named-pipe'), 400, root);
});

test('unreadable files return a sanitized permission error', async t => {
  if (process.getuid?.() === 0) return t.skip('root bypasses filesystem permission checks');
  const { root } = await fixture(t);
  const path = join(root, 'private.txt');
  await writeFile(path, 'private');
  await chmod(path, 0);
  try {
    await rejectsSafely(() => readProjectFile(root, 'private.txt'), 403, root, path);
  } finally { await chmod(path, 0o600); }
});

test('search includes safe file symlinks and dot-file aliases', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'safe.txt'), 'safe');
  await writeFile(join(root, '.env'), 'private');
  await symlink(join(root, 'safe.txt'), join(root, 'match.txt'));
  await symlink(join(root, '.env'), join(root, 'match-secret.txt'));
  assert.deepEqual((await searchFiles(root, 'match')).map(e => e.path), ['match-secret.txt', 'match.txt']);
});

test('invalid runtime HTTP input shapes fail with client errors', async t => {
  const { root } = await fixture(t);
  const invalid = null as unknown as string;
  await rejectsSafely(() => validateProjectPath(invalid, [root]), 400);
  await rejectsSafely(() => listFiles(root, invalid), 400);
  await rejectsSafely(() => readProjectFile(root, invalid), 400);
  await rejectsSafely(() => searchFiles(root, invalid), 400);
});
