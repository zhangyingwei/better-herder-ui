import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from './app.js';
import { resolveRuntimeConfig } from './runtime-config.js';
const runtime = resolveRuntimeConfig();
const { dataDir, certPath, keyPath, port } = runtime;
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const tokenFile = join(dataDir, 'access-token');
let token: string;
try { token = (await readFile(tokenFile, 'utf8')).trim(); } catch { token = randomBytes(32).toString('hex'); await writeFile(tokenFile, token, { mode: 0o600 }); }
await chmod(tokenFile, 0o600);
let tls: { cert: Buffer; key: Buffer } | undefined;
if (runtime.tlsRequested) {
  if (runtime.missingTlsFiles.length > 0) {
    console.error(`Better Herdr: HTTPS 已启用，但找不到 ${runtime.missingTlsFiles.join('、')}。请检查 BETTER_HERDR_TLS_CERT / BETTER_HERDR_TLS_KEY，或移除证书文件以使用 HTTP。`);
    process.exit(1);
  }
  try {
    tls = { cert: await readFile(certPath), key: await readFile(keyPath) };
  } catch (error) {
    console.error(`Better Herdr: 无法读取 HTTPS 证书或私钥：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
const roots = (process.env.BETTER_HERDR_ROOTS ?? [join(homedir(), 'Developer'), join(homedir(), 'projects'), process.cwd()].join(',')).split(',').map(p => resolve(p));
const { app } = await createApp({ dataDir, token, tls, herdrSocket: process.env.BETTER_HERDR_SOCKET, allowedRoots: roots, staticDir: resolve('dist'), allowedOrigins: (process.env.BETTER_HERDR_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173').split(','), browserOrigins: (process.env.BETTER_HERDR_BROWSER_ORIGINS ?? '').split(',').filter(Boolean) });
await app.listen({ port, host: '0.0.0.0' });
console.log(`Better Herdr: ${tls ? 'https' : 'http'}://127.0.0.1:${port}/#token=${token}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { app.close().then(() => process.exit(0)); });
