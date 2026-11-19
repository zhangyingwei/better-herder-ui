import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import forge from 'node-forge';

const DAY_MS = 24 * 60 * 60 * 1000;
const CA_DAYS = 3650;
/** Apple rejects server certificates valid for more than 398 days. */
const SERVER_DAYS = 397;
const RENEW_BEFORE_MS = 30 * DAY_MS;

export interface TlsPaths {
  certPath: string;
  keyPath: string;
  /** Public root certificate; its private key is derived as `ca.key` beside it. */
  caPath: string;
}

export interface TlsMaterial {
  cert: Buffer;
  key: Buffer;
}

export interface CertificateNames {
  dns: string[];
  ips: string[];
}

/**
 * Every address the server may be reached on: loopback, LAN, VPN and Tailscale.
 * Link-local IPv6 is skipped because its zone id cannot appear in a SAN.
 */
export function localCertificateNames(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
  host: string = hostname(),
): CertificateNames {
  const ips = new Set(['127.0.0.1', '::1']);
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4') {
        if (!entry.internal) ips.add(entry.address);
        continue;
      }
      if (/^fe80:/i.test(entry.address) || entry.address.includes('%')) continue;
      ips.add(entry.address);
    }
  }
  const dns = new Set(['localhost']);
  const trimmed = host.trim();
  if (trimmed && !/^[\d.:]+$/.test(trimmed)) dns.add(trimmed);
  return { dns: [...dns], ips: [...ips] };
}

function serialNumber(): string {
  const bytes = randomBytes(16);
  // X.509 serials are positive integers; keep the top bit clear.
  bytes[0] &= 0x7f;
  return bytes.toString('hex');
}

function authority(names: CertificateNames) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serialNumber();
  cert.validity.notBefore = new Date(Date.now() - DAY_MS);
  cert.validity.notAfter = new Date(Date.now() + CA_DAYS * DAY_MS);
  const attributes = [
    { name: 'commonName', value: 'Better Herdr Local CA' },
    { name: 'organizationName', value: 'Better Herdr' },
  ];
  cert.setSubject(attributes);
  cert.setIssuer(attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert, keys, names };
}

function serverCertificate(names: CertificateNames, ca: { cert: forge.pki.Certificate; keys: { privateKey: forge.pki.rsa.PrivateKey } }) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serialNumber();
  cert.validity.notBefore = new Date(Date.now() - DAY_MS);
  cert.validity.notAfter = new Date(Date.now() + SERVER_DAYS * DAY_MS);
  cert.setSubject([{ name: 'commonName', value: 'better-herdr' }]);
  cert.setIssuer(ca.cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        ...names.dns.map(value => ({ type: 2, value })),
        ...names.ips.map(ip => ({ type: 7, ip })),
      ],
    },
    { name: 'subjectKeyIdentifier' },
    // forge's `keyIdentifier: true` hashes the leaf's own key; an issued leaf
    // must name the CA's key or strict chain building reports an unknown issuer.
    { name: 'authorityKeyIdentifier', keyIdentifier: ca.cert.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(ca.keys.privateKey, forge.md.sha256.create());
  return { cert, keys };
}

/** A rename keeps readers from seeing a half-written key or certificate. */
async function writeFileAtomic(path: string, body: string, mode: number) {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await writeFile(temporary, body, { mode });
    await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeMaterial(paths: TlsPaths, ca: { cert: forge.pki.Certificate; keys: { privateKey: forge.pki.rsa.PrivateKey } }, server: { cert: forge.pki.Certificate; keys: { privateKey: forge.pki.rsa.PrivateKey } }) {
  const directory = dirname(paths.certPath);
  const caKeyPath = join(dirname(paths.caPath), 'ca.key');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const certPem = forge.pki.certificateToPem(server.cert);
  const keyPem = forge.pki.privateKeyToPem(server.keys.privateKey);
  // The CA pair lands first so a crash cannot leave a leaf signed by a CA
  // whose key was never written; the next start repairs any mismatch anyway.
  await writeFileAtomic(paths.caPath, forge.pki.certificateToPem(ca.cert), 0o644);
  await writeFileAtomic(caKeyPath, forge.pki.privateKeyToPem(ca.keys.privateKey), 0o600);
  await writeFileAtomic(paths.certPath, certPem, 0o644);
  await writeFileAtomic(paths.keyPath, keyPem, 0o600);
  return { cert: Buffer.from(certPem), key: Buffer.from(keyPem) };
}

/** Create a fresh local CA and a server certificate signed by it. */
export async function createLocalCertificate(paths: TlsPaths, names: CertificateNames = localCertificateNames()): Promise<TlsMaterial> {
  const ca = authority(names);
  const server = serverCertificate(names, ca);
  return writeMaterial(paths, ca, server);
}

/** OpenSSL may print the same IPv6 address in expanded form; compare canonically. */
function canonicalIp(value: string): string {
  const zone = value.indexOf('%');
  const ip = (zone >= 0 ? value.slice(0, zone) : value).toLowerCase();
  if (!ip.includes(':')) return ip;
  const shorten = (part: string) => part.replace(/^0+(?=.)/, '') || '0';
  const halves = ip.split('::');
  if (halves.length === 1) return ip.split(':').map(shorten).join(':');
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves[1] ? halves[1].split(':') : [];
  const zeroes = Math.max(0, 8 - head.length - tail.length);
  return [...head, ...Array(zeroes).fill('0'), ...tail].map(shorten).join(':');
}

function needsRenewal(certPem: Buffer, names: CertificateNames): boolean {
  const cert = new X509Certificate(certPem);
  if (new Date(cert.validTo).getTime() - Date.now() < RENEW_BEFORE_MS) return true;
  const entries = (cert.subjectAltName ?? '').split(',').map(part => part.trim());
  const dns = new Set(entries.filter(entry => entry.startsWith('DNS:')).map(entry => entry.slice(4)));
  const sanIps = new Set(entries
    .filter(entry => entry.startsWith('IP Address:'))
    .map(entry => canonicalIp(entry.slice('IP Address:'.length))));
  if (!dns.has('localhost')) return true;
  return names.ips.some(ip => !sanIps.has(canonicalIp(ip)));
}

/** Re-sign the server certificate with the existing CA, keeping its trust intact. */
async function renewServer(paths: TlsPaths, names: CertificateNames): Promise<TlsMaterial | undefined> {
  const caKeyPath = join(dirname(paths.caPath), 'ca.key');
  if (!existsSync(paths.caPath) || !existsSync(caKeyPath)) return undefined;
  const caCert = forge.pki.certificateFromPem(await readFile(paths.caPath, 'utf8'));
  if (caCert.validity.notAfter.getTime() - Date.now() < RENEW_BEFORE_MS) return undefined;
  const caKey = forge.pki.privateKeyFromPem(await readFile(caKeyPath, 'utf8'));
  const server = serverCertificate(names, { cert: caCert, keys: { privateKey: caKey } });
  return writeMaterial(paths, { cert: caCert, keys: { privateKey: caKey } }, server);
}

/** Strict chain check: the issuer must name the CA and the signature must verify. */
function certificateChainsTo(certPem: Buffer, caPem: Buffer): boolean {
  try {
    const cert = new X509Certificate(certPem);
    const ca = new X509Certificate(caPem);
    return cert.checkIssued(ca) && cert.verify(ca.publicKey);
  } catch { return false; }
}

function keyMatchesCertificate(certPem: Buffer, keyPem: Buffer): boolean {
  try { return new X509Certificate(certPem).checkPrivateKey(createPrivateKey(keyPem)); }
  catch { return false; }
}

const LOCK_STALE_MS = 15_000;
const LOCK_TIMEOUT_MS = 20_000;

/**
 * Two launches must never write the same TLS directory at once: interleaved
 * writes leave a leaf signed by a CA whose key is gone. The lock covers the
 * whole read-decide-write sequence, so waiters see the finished pair.
 */
async function withTlsLock<T>(paths: TlsPaths, run: () => Promise<T>): Promise<T> {
  const directory = dirname(paths.certPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(directory, '.tls.lock');
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const info = await stat(lockPath).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) { await rm(lockPath, { force: true }); continue; }
      if (Date.now() > deadline) throw new Error(`等待证书目录锁超时：${lockPath}`, { cause: error });
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try { return await run(); }
  finally { await rm(lockPath, { force: true }).catch(() => undefined); }
}

export type TlsAction = 'existing' | 'generated' | 'renewed' | 'none';

export interface EnsureTlsOptions {
  /** Explicit BETTER_HERDR_TLS_* paths: never generate over a deliberate setup. */
  explicit?: boolean;
  names?: CertificateNames;
}

export interface EnsureTlsResult {
  material?: TlsMaterial;
  action: TlsAction;
  notice?: string;
}

/**
 * Resolve the certificate pair without making the user run openssl. Existing
 * files win; a missing pair is generated locally on first start. Only a
 * half-configured or explicitly named path stays a hard error, so a typo never
 * silently downgrades HTTPS to HTTP.
 */
export async function ensureTls(paths: TlsPaths, options: EnsureTlsOptions = {}): Promise<EnsureTlsResult> {
  const names = options.names ?? localCertificateNames();
  const resolvePair = async (): Promise<EnsureTlsResult> => {
    const certExists = existsSync(paths.certPath);
    const keyExists = existsSync(paths.keyPath);
    if (certExists && keyExists) {
      const cert = await readFile(paths.certPath);
      const key = await readFile(paths.keyPath);
      let renew: boolean;
      try { renew = needsRenewal(cert, names); }
      catch { renew = true; }
      // An explicit pair may come from any public CA, so only the managed pair
      // is checked against the local CA. A key that does not open the
      // certificate is broken either way.
      let broken = !keyMatchesCertificate(cert, key);
      if (options.explicit) {
        if (broken) throw new Error('BETTER_HERDR_TLS_CERT 与 BETTER_HERDR_TLS_KEY 不匹配。');
      } else if (!broken && existsSync(paths.caPath)) {
        broken = !certificateChainsTo(cert, await readFile(paths.caPath));
      }
      if (!renew && !broken) return { material: { cert, key }, action: 'existing' };
      const renewed = await renewServer(paths, names).catch(() => undefined);
      if (renewed) return {
        material: renewed,
        action: 'renewed',
        notice: broken ? '服务器证书与根证书不匹配，已用现有根 CA 重新签发。' : '服务器证书已按当前网络地址重新签发。',
      };
      if (!options.explicit) {
        // No usable CA left to re-sign with. A fresh pair keeps HTTPS working,
        // at the cost of every device installing the new root certificate.
        const regenerated = await createLocalCertificate(paths, names).catch(() => undefined);
        if (regenerated) return {
          material: regenerated,
          action: 'generated',
          notice: '服务器证书与根证书不匹配，且无法用现有根 CA 重签，已重新生成本机证书；已安装旧根证书的设备需要重新安装。',
        };
      }
      return {
        material: { cert, key },
        action: 'existing',
        notice: broken
          ? '服务器证书与根证书不匹配，也没有可用的 ca.crt / ca.key，无法自动修复。'
          : '服务器证书缺少当前 IP 或即将过期，但找不到可用的 ca.crt / ca.key，无法自动重签。',
      };
    }
    if (certExists || keyExists || options.explicit) {
      const missing = [!certExists ? paths.certPath : '', !keyExists ? paths.keyPath : ''].filter(Boolean);
      throw new Error(`HTTPS 已启用，但找不到 ${missing.join('、')}。请检查 BETTER_HERDR_TLS_CERT / BETTER_HERDR_TLS_KEY，或移除证书文件以使用 HTTP。`);
    }
    try {
      const material = await createLocalCertificate(paths, names);
      return { material, action: 'generated', notice: `已生成本机 HTTPS 证书（${names.ips.join('、')}）。` };
    } catch (error) {
      return {
        action: 'none',
        notice: `无法自动生成 HTTPS 证书，将以 HTTP 启动：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
  // Explicit paths live outside the managed directory and must not gain a lock file.
  return options.explicit ? resolvePair() : withTlsLock(paths, resolvePair);
}
