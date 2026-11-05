import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { materializeStatic } from './static-assets.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-static-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

const bundle = {
  buildId: 'build-abc123',
  files: {
    '/index.html': gzipSync('<html>ok</html>').toString('base64'),
    '/assets/app.js': gzipSync('console.log(1)').toString('base64'),
  },
};

test('materializeStatic writes the embedded files under the data directory', async t => {
  const dataDir = await temp(t);
  const dir = await materializeStatic(bundle, dataDir);
  assert.equal(dir, join(dataDir, 'static', 'build-abc123'));
  assert.equal(await readFile(join(dir, 'index.html'), 'utf8'), '<html>ok</html>');
  assert.equal(await readFile(join(dir, 'assets', 'app.js'), 'utf8'), 'console.log(1)');
});

test('materializeStatic reuses an existing build and keeps other builds for running instances', async t => {
  const dataDir = await temp(t);
  const old = join(dataDir, 'static', 'build-old');
  await mkdir(old, { recursive: true });
  await writeFile(join(old, 'index.html'), '<html>old</html>');
  const first = await materializeStatic(bundle, dataDir);
  const second = await materializeStatic(bundle, dataDir);
  assert.equal(second, first);
  assert.equal(await readFile(join(old, 'index.html'), 'utf8'), '<html>old</html>', '另一个运行中的实例仍能读取自己的构建');
  assert.equal(await readFile(join(first, 'index.html'), 'utf8'), '<html>ok</html>');
});

test('materializeStatic rejects paths that escape the target directory', async t => {
  const dataDir = await temp(t);
  await assert.rejects(
    materializeStatic({ buildId: 'bad', files: { '/../escape.txt': gzipSync('x').toString('base64') } }, dataDir),
    /非法静态资源路径/,
  );
  await assert.rejects(
    materializeStatic({ buildId: '../escape', files: { '/index.html': gzipSync('x').toString('base64') } }, dataDir),
    /非法构建标识/,
  );
});
