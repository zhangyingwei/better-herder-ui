import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createApp } from './app.js';
import { resolveRuntimeConfig } from './runtime-config.js';
import { embeddedStatic } from './embedded-static.js';
import { materializeStatic } from './static-assets.js';
import { migrateDataDir } from './data-migration.js';
import { listenWithFallback } from './listen.js';
import { enrichPath } from './path.js';
import { ensureTls, type TlsMaterial } from './tls.js';
import { MirrorRuntime } from './agents/terminal-observer.js';
import { resolveHerdrSocketPath } from './herdr-socket.js';

export interface StartServerOptions {
  /** Production keeps its data in the home directory and serves embedded assets. */
  production?: boolean;
  /** First production start can migrate from an explicit directory. */
  migrateFrom?: string;
}

export async function startServer(options: StartServerOptions = {}) {
  // Finder launches the app with launchd's minimal PATH; make sure the agent
  // CLIs and Herdr are discoverable before createApp probes them.
  enrichPath();
  const cwd = process.cwd();
  // The first production start may migrate a TLS pair into the data directory.
  // Resolve once to find that directory, migrate, then resolve again so the
  // HTTPS probe sees the files that were just copied.
  const initial = resolveRuntimeConfig(process.env, cwd, { production: options.production });
  if (options.production && !process.env.BETTER_HERDR_DATA) {
    const source = options.migrateFrom ?? join(cwd, '.better-herdr');
    const migrated = await migrateDataDir(source, initial.dataDir).catch(() => false);
    if (migrated) console.log(`Better Herdr: 已将现有数据迁移到 ${initial.dataDir}`);
  }
  const runtime = resolveRuntimeConfig(process.env, cwd, { production: options.production });
  const { dataDir, certPath, keyPath, caPath, port } = runtime;
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const tokenFile = join(dataDir, 'access-token');
  let token: string;
  try { token = (await readFile(tokenFile, 'utf8')).trim(); } catch { token = randomBytes(32).toString('hex'); await writeFile(tokenFile, token, { mode: 0o600 }); }
  await chmod(tokenFile, 0o600);
  let tls: TlsMaterial | undefined;
  try {
    // Existing files win; a first start without any generates its own CA and
    // server pair so HTTPS works without openssl or manual file placement.
    const ensured = await ensureTls({ certPath, keyPath, caPath }, { explicit: runtime.explicitTls });
    if (ensured.notice) console.log(`Better Herdr: ${ensured.notice}`);
    tls = ensured.material;
  } catch (error) {
    console.error(`Better Herdr: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  // Herdr's default worktree directory is seeded as a preview root by createApp;
  // trusted roots come from settings.json and no longer from the environment.
  const staticDir = embeddedStatic ? await materializeStatic(embeddedStatic, dataDir) : resolve('dist');
  const variant = options.production ? 'production' : 'development';
  // The dev icon set lives in `public/dev`; a dev server pointed at an old
  // `dist` would silently keep the production icon on the phone's home screen.
  if (variant === 'development' && !existsSync(join(staticDir, 'dev', 'manifest-dev.webmanifest'))) {
    console.warn('Better Herdr: dist 中缺少研发图标（public/dev），将使用正式图标；请先运行 npm run build。');
  }
  // Read-only terminal mirrors are an operational optimization; an explicit
  // BETTER_HERDR_MIRROR=0 disables every observe child without changing prompts.
  const mirror = process.env.BETTER_HERDR_MIRROR === '0'
    ? undefined
    : new MirrorRuntime({ socketPath: resolveHerdrSocketPath({ socketPath: process.env.BETTER_HERDR_SOCKET }) });
  const { app } = await createApp({ dataDir, token, tls, caCertPath: caPath, herdrSocket: process.env.BETTER_HERDR_SOCKET, staticDir, variant, mirror, allowedOrigins: (process.env.BETTER_HERDR_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173').split(','), browserOrigins: (process.env.BETTER_HERDR_BROWSER_ORIGINS ?? '').split(',').filter(Boolean) });
  // Production starts on its own port and walks forward when the development
  // server (or another instance) already owns it. Development stays strict so
  // a port mistake is visible immediately.
  const actualPort = await listenWithFallback(
    candidate => app.listen({ port: candidate, host: '0.0.0.0' }),
    port,
    { attempts: options.production ? 100 : 1 },
  );
  if (actualPort !== port) console.log(`Better Herdr: 端口 ${port} 已被占用，改用 ${actualPort}`);
  await writeFile(join(dataDir, 'port'), String(actualPort), { mode: 0o600 }).catch(() => undefined);
  const url = `${tls ? 'https' : 'http'}://127.0.0.1:${actualPort}/#token=${token}`;
  console.log(`Better Herdr: ${url}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { app.close().then(() => process.exit(0)); });
  return { app, url };
}
