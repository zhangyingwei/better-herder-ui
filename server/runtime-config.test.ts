import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mirrorsEnabled, resolveRuntimeConfig } from './runtime-config.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-runtime-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

async function certPair(dir: string): Promise<{ cert: string; key: string }> {
  await mkdir(join(dir, 'tls'), { recursive: true });
  const cert = join(dir, 'tls', 'server.crt');
  const key = join(dir, 'tls', 'server.key');
  await writeFile(cert, 'certificate');
  await writeFile(key, 'private key');
  return { cert, key };
}

test('runtime config defaults to HTTP on port 4310 under the working directory', async t => {
  const cwd = await temp(t);
  const config = resolveRuntimeConfig({}, cwd);
  assert.equal(config.dataDir, join(cwd, '.better-herdr'));
  assert.equal(config.certPath, join(cwd, '.better-herdr', 'tls', 'server.crt'));
  assert.equal(config.keyPath, join(cwd, '.better-herdr', 'tls', 'server.key'));
  assert.equal(config.caPath, join(cwd, '.better-herdr', 'tls', 'ca.crt'));
  assert.equal(config.tlsRequested, false);
  assert.equal(config.explicitTls, false);
  assert.deepEqual(config.missingTlsFiles, []);
  assert.equal(config.port, 4310);
});

test('a custom data directory moves the default TLS paths with it', async t => {
  const cwd = await temp(t);
  const config = resolveRuntimeConfig({ BETTER_HERDR_DATA: 'private-data', PORT: '4321' }, cwd);
  assert.equal(config.dataDir, join(cwd, 'private-data'));
  assert.equal(config.certPath, join(cwd, 'private-data', 'tls', 'server.crt'));
  assert.equal(config.keyPath, join(cwd, 'private-data', 'tls', 'server.key'));
  assert.equal(config.tlsRequested, false);
  assert.equal(config.port, 4321);
});

test('a complete default certificate pair enables HTTPS without missing files', async t => {
  const cwd = await temp(t);
  const dataDir = join(cwd, 'data');
  const pair = await certPair(dataDir);
  const config = resolveRuntimeConfig({ BETTER_HERDR_DATA: 'data' }, cwd);
  assert.equal(config.tlsRequested, true);
  assert.deepEqual(config.missingTlsFiles, []);
  assert.equal(config.certPath, pair.cert);
  assert.equal(config.keyPath, pair.key);
});

test('explicit certificate paths are honored even outside the data directory', async t => {
  const cwd = await temp(t);
  const pair = await certPair(join(cwd, 'certs'));
  const config = resolveRuntimeConfig({
    BETTER_HERDR_DATA: 'data',
    BETTER_HERDR_TLS_CERT: pair.cert,
    BETTER_HERDR_TLS_KEY: pair.key,
  }, cwd);
  assert.equal(config.certPath, pair.cert);
  assert.equal(config.keyPath, pair.key);
  assert.equal(config.tlsRequested, true);
  assert.equal(config.explicitTls, true);
  assert.deepEqual(config.missingTlsFiles, []);
});

test('the root certificate always sits beside the server certificate', async t => {
  const cwd = await temp(t);
  const config = resolveRuntimeConfig({ BETTER_HERDR_DATA: 'data' }, cwd);
  assert.equal(config.caPath, join(cwd, 'data', 'tls', 'ca.crt'));
});

test('an explicit TLS path that is missing is reported instead of falling back to HTTP', async t => {
  const cwd = await temp(t);
  const missing = join(cwd, 'absent', 'server.crt');
  const config = resolveRuntimeConfig({ BETTER_HERDR_TLS_CERT: missing }, cwd);
  assert.equal(config.tlsRequested, true);
  assert.deepEqual(config.missingTlsFiles, [missing, join(cwd, '.better-herdr', 'tls', 'server.key')]);

  const onlyCert = await temp(t);
  await mkdir(join(onlyCert, '.better-herdr', 'tls'), { recursive: true });
  await writeFile(join(onlyCert, '.better-herdr', 'tls', 'server.crt'), 'certificate');
  const partial = resolveRuntimeConfig({}, onlyCert);
  assert.equal(partial.tlsRequested, true, 'one existing half must not silently switch to HTTP');
  assert.deepEqual(partial.missingTlsFiles, [join(onlyCert, '.better-herdr', 'tls', 'server.key')]);
});

test('PORT must be a valid TCP port', async t => {
  const cwd = await temp(t);
  for (const value of ['0', '65536', 'abc', '43.5', '-1']) {
    assert.throws(() => resolveRuntimeConfig({ PORT: value }, cwd), /PORT 必须是 1-65535/);
  }
});

test('production mode defaults to the home data directory', async t => {
  const cwd = await temp(t);
  const home = await temp(t);
  const config = resolveRuntimeConfig({}, cwd, { production: true, home });
  assert.equal(config.dataDir, join(home, '.better-herdr'));
  assert.equal(config.certPath, join(home, '.better-herdr', 'tls', 'server.crt'));
  assert.equal(config.keyPath, join(home, '.better-herdr', 'tls', 'server.key'));
  assert.equal(config.caPath, join(home, '.better-herdr', 'tls', 'ca.crt'));
});

test('an explicit data directory still wins in production mode', async t => {
  const cwd = await temp(t);
  const home = await temp(t);
  const config = resolveRuntimeConfig({ BETTER_HERDR_DATA: 'custom' }, cwd, { production: true, home });
  assert.equal(config.dataDir, join(cwd, 'custom'));
});

test('production defaults to 5525 while development keeps 4310', async t => {
  const cwd = await temp(t);
  const home = await temp(t);
  assert.equal(resolveRuntimeConfig({}, cwd).port, 4310);
  assert.equal(resolveRuntimeConfig({}, cwd, { production: true, home }).port, 5525);
  assert.equal(resolveRuntimeConfig({ PORT: '6001' }, cwd, { production: true, home }).port, 6001);
});

test('only an explicit BETTER_HERDR_MIRROR=0 disables observe mirrors', () => {
  assert.equal(mirrorsEnabled({}), true, 'unset keeps mirrors on');
  assert.equal(mirrorsEnabled({ BETTER_HERDR_MIRROR: '1' }), true);
  assert.equal(mirrorsEnabled({ BETTER_HERDR_MIRROR: '0' }), false);
  assert.equal(mirrorsEnabled({ BETTER_HERDR_MIRROR: 'off' }), true, 'unknown values keep the default');
});
