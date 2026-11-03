import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import forge from 'node-forge';
import { createLocalCertificate, ensureTls, localCertificateNames, type TlsPaths } from './tls.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-tls-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

function paths(dir: string): TlsPaths {
  return {
    certPath: join(dir, 'tls', 'server.crt'),
    keyPath: join(dir, 'tls', 'server.key'),
    caPath: join(dir, 'tls', 'ca.crt'),
  };
}

const names = { dns: ['localhost'], ips: ['127.0.0.1', '::1'] };

test('a first start generates a CA, a server pair and a downloadable root certificate', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  const material = await createLocalCertificate(files, names);

  assert.match(material.cert.toString(), /BEGIN CERTIFICATE/, 'server certificate is PEM');
  assert.match(material.key.toString(), /PRIVATE KEY/, 'server key is PEM');
  for (const file of [files.certPath, files.keyPath, files.caPath, join(dir, 'tls', 'ca.key')]) {
    assert.equal((await stat(file)).isFile(), true, `${file} was written`);
  }
  assert.equal((await stat(files.keyPath)).mode & 0o777, 0o600, 'server key stays private');
  assert.equal((await stat(join(dir, 'tls', 'ca.key'))).mode & 0o777, 0o600, 'CA key stays private');

  const ca = forge.pki.certificateFromPem(await readFile(files.caPath, 'utf8'));
  const server = forge.pki.certificateFromPem(await readFile(files.certPath, 'utf8'));
  assert.equal(ca.verify(server as never), true, 'the server certificate is signed by the local CA');

  const caCert = new X509Certificate(await readFile(files.caPath));
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkIssued(caCert), true, 'the leaf names the CA key, so strict chain building finds the issuer');
  assert.equal(leaf.verify(caCert.publicKey), true, 'the leaf signature verifies');
  assert.equal(leaf.checkPrivateKey(createPrivateKey(await readFile(files.keyPath))), true, 'the server key opens the certificate');

  const parsed = new X509Certificate(await readFile(files.certPath));
  assert.match(parsed.subjectAltName ?? '', /IP Address:127\.0\.0\.1/, 'loopback IP is in the SAN');
  assert.match(parsed.subjectAltName ?? '', /DNS:localhost/, 'localhost is in the SAN');
});

test('local names include loopback and skip addresses that cannot appear in a SAN', () => {
  const names = localCertificateNames(
    { en0: [{ address: '192.0.2.10', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: '192.0.2.10/24' }],
      lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' }],
      utun: [{ address: 'fe80::1%utun0', family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00', cidr: 'fe80::1%utun0/64', scopeid: 0 }],
    },
    'workstation.local',
  );
  assert.ok(names.ips.includes('127.0.0.1'), 'loopback IPv4 is always present');
  assert.ok(names.ips.includes('::1'), 'loopback IPv6 is always present');
  assert.ok(names.ips.includes('192.0.2.10'), 'LAN addresses are included');
  assert.equal(names.ips.some(ip => ip.includes('%')), false, 'zoned IPv6 addresses are skipped');
  assert.ok(names.dns.includes('localhost'), 'localhost is always a DNS name');
  assert.ok(names.dns.includes('workstation.local'), 'the hostname is included');
});

test('an existing complete pair is reused instead of regenerated', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  const before = await readFile(files.certPath);
  const result = await ensureTls(files, { names });
  assert.equal(result.action, 'existing', 'nothing is regenerated');
  assert.deepEqual(await readFile(files.certPath), before, 'the certificate file is untouched');
});

test('a missing address re-signs the server certificate with the same CA', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  const caBefore = await readFile(files.caPath);
  const certBefore = await readFile(files.certPath);

  const result = await ensureTls(files, { names: { dns: ['localhost'], ips: ['127.0.0.1', '::1', '192.0.2.55'] } });
  assert.equal(result.action, 'renewed', 'a new network address triggers a renewal');
  assert.deepEqual(await readFile(files.caPath), caBefore, 'the root CA is unchanged, so devices keep trusting it');
  assert.notDeepEqual(await readFile(files.certPath), certBefore, 'the server certificate is re-signed');
  assert.match(new X509Certificate(result.material!.cert).subjectAltName ?? '', /IP Address:192\.0\.2\.55/, 'the new address is in the SAN');

  const ca = forge.pki.certificateFromPem(await readFile(files.caPath, 'utf8'));
  const server = forge.pki.certificateFromPem(await readFile(files.certPath, 'utf8'));
  assert.equal(ca.verify(server as never), true, 'the renewed certificate still chains to the CA');
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkIssued(new X509Certificate(caBefore)), true, 'strict chain building still finds the CA');
});

test('a leaf signed by another CA is rebuilt on the existing root', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  const caBefore = await readFile(files.caPath);
  const other = paths(join(dir, 'other'));
  await createLocalCertificate(other, names);
  await writeFile(files.certPath, await readFile(other.certPath));
  await writeFile(files.keyPath, await readFile(other.keyPath));

  const result = await ensureTls(files, { names });
  assert.equal(result.action, 'renewed', 'a foreign leaf is detected and re-signed');
  assert.deepEqual(await readFile(files.caPath), caBefore, 'the trusted root stays the same');
  const ca = new X509Certificate(caBefore);
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkIssued(ca), true, 'the repaired leaf names the existing CA');
  assert.equal(leaf.verify(ca.publicKey), true, 'the repaired signature verifies');
  assert.equal(leaf.checkPrivateKey(createPrivateKey(await readFile(files.keyPath))), true, 'the repaired key opens the certificate');
});

test('a server key that does not open the certificate is replaced', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  const other = paths(join(dir, 'other'));
  await createLocalCertificate(other, names);
  await writeFile(files.keyPath, await readFile(other.keyPath));

  const result = await ensureTls(files, { names });
  assert.equal(result.action, 'renewed', 'a mismatched private key is replaced');
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkPrivateKey(createPrivateKey(await readFile(files.keyPath))), true);
});

test('explicit pairs are never rewritten, but a mismatched key is reported', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  const other = paths(join(dir, 'other'));
  await createLocalCertificate(other, names);
  await writeFile(files.keyPath, await readFile(other.keyPath));
  const certBefore = await readFile(files.certPath);
  await assert.rejects(() => ensureTls(files, { names, explicit: true }), /不匹配/);
  assert.deepEqual(await readFile(files.certPath), certBefore, 'an explicit certificate is never replaced');
});

test('a broken pair without a CA key regenerates the root and says trust must be reinstalled', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await createLocalCertificate(files, names);
  await rm(join(dir, 'tls', 'ca.key'));
  const other = paths(join(dir, 'other'));
  await createLocalCertificate(other, names);
  await writeFile(files.certPath, await readFile(other.certPath));
  await writeFile(files.keyPath, await readFile(other.keyPath));

  const result = await ensureTls(files, { names });
  assert.equal(result.action, 'generated', 'without ca.key the only repair is a fresh pair');
  assert.match(result.notice ?? '', /重新安装/, 'the user is told the old root no longer applies');
  const ca = new X509Certificate(await readFile(files.caPath));
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkIssued(ca), true, 'the regenerated pair is consistent');
  assert.equal(leaf.verify(ca.publicKey), true);
});

test('concurrent first starts leave one consistent pair', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  const results = await Promise.all(Array.from({ length: 4 }, () => ensureTls(files, { names })));
  assert.ok(results.every(result => result.material), 'every start gets usable material');
  const ca = new X509Certificate(await readFile(files.caPath));
  const leaf = new X509Certificate(await readFile(files.certPath));
  assert.equal(leaf.checkIssued(ca), true, 'the lock prevents interleaved CA writes');
  assert.equal(leaf.verify(ca.publicKey), true);
  assert.equal(leaf.checkPrivateKey(createPrivateKey(await readFile(files.keyPath))), true);
});

test('half a pair or explicit missing paths fail instead of being overwritten', async t => {
  const dir = await temp(t);
  const files = paths(dir);
  await mkdir(join(dir, 'tls'), { recursive: true });
  await writeFile(files.certPath, 'certificate');
  await assert.rejects(() => ensureTls(files, { names }), /找不到/, 'one half alone is a hard error');
  await assert.rejects(() => ensureTls(paths(join(dir, 'absent')), { names, explicit: true }), /找不到/, 'explicit paths are never auto-generated');
});
