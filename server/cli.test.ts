import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCli, printUrl, usage } from './cli.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-cli-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('parseCli defaults to serve and understands the basic commands', () => {
  assert.deepEqual(parseCli([]), { command: 'serve' });
  assert.deepEqual(parseCli(['serve']), { command: 'serve' });
  assert.deepEqual(parseCli(['url']), { command: 'url' });
  assert.deepEqual(parseCli(['--version']), { command: 'version' });
  assert.deepEqual(parseCli(['--help']), { command: 'help' });
  assert.throws(() => parseCli(['bogus']), /未知命令/);
});

test('usage mentions every command', () => {
  for (const text of ['serve', 'url', '--version', '--help']) {
    assert.match(usage(), new RegExp(text.replace(/-/g, '\\-')));
  }
});

test('printUrl reads the token from an explicit data directory', async t => {
  const dataDir = await temp(t);
  await writeFile(join(dataDir, 'access-token'), 'token-123\n');
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: string) => { lines.push(line); };
  t.after(() => { console.log = original; });
  await printUrl({ BETTER_HERDR_DATA: dataDir, PORT: '4319' }, process.cwd());
  assert.deepEqual(lines, ['http://127.0.0.1:4319/#token=token-123']);
});

test('printUrl prefers the port recorded by a fallback start', async t => {
  const dataDir = await temp(t);
  await writeFile(join(dataDir, 'access-token'), 'token-123\n');
  await writeFile(join(dataDir, 'port'), '5527\n');
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: string) => { lines.push(line); };
  t.after(() => { console.log = original; });
  await printUrl({ BETTER_HERDR_DATA: dataDir }, process.cwd());
  assert.deepEqual(lines, ['http://127.0.0.1:5527/#token=token-123']);
});
