import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Paths and transport settings shared by the API server and the Vite proxy.
 * Keeping one resolver is what prevents `BETTER_HERDR_DATA` or explicit TLS
 * paths from making the two processes disagree about HTTP versus HTTPS.
 */
export interface RuntimeConfig {
  dataDir: string;
  certPath: string;
  keyPath: string;
  /** Root certificate offered for download so new devices can trust the server. */
  caPath: string;
  /** TLS was requested by an explicit variable or by at least one existing file. */
  tlsRequested: boolean;
  /** Paths came from BETTER_HERDR_TLS_CERT / BETTER_HERDR_TLS_KEY and must not be auto-generated. */
  explicitTls: boolean;
  /** Paths that must exist before an HTTPS server can start. */
  missingTlsFiles: string[];
  port: number;
}

export interface RuntimeConfigOptions {
  /** Production builds keep data outside the launch directory. */
  production?: boolean;
  /** Injectable for tests. */
  home?: string;
}

export function resolveRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  options: RuntimeConfigOptions = {},
): RuntimeConfig {
  const dataDir = env.BETTER_HERDR_DATA
    ? resolve(cwd, env.BETTER_HERDR_DATA)
    : options.production
      ? join(options.home ?? homedir(), '.better-herdr')
      : resolve(cwd, '.better-herdr');
  const certPath = resolve(cwd, env.BETTER_HERDR_TLS_CERT ?? join(dataDir, 'tls', 'server.crt'));
  const keyPath = resolve(cwd, env.BETTER_HERDR_TLS_KEY ?? join(dataDir, 'tls', 'server.key'));
  // The CA lives beside the server pair by convention; nothing to configure.
  // HTTPS works without it, but then no device can pre-trust the certificate.
  const caPath = join(dataDir, 'tls', 'ca.crt');
  const explicitTls = Boolean(env.BETTER_HERDR_TLS_CERT || env.BETTER_HERDR_TLS_KEY);
  const certExists = existsSync(certPath);
  const keyExists = existsSync(keyPath);
  const tlsRequested = explicitTls || certExists || keyExists;
  const missingTlsFiles: string[] = [];
  if (tlsRequested) {
    if (!certExists) missingTlsFiles.push(certPath);
    if (!keyExists) missingTlsFiles.push(keyPath);
  }

  const rawPort = env.PORT ?? (options.production ? '5525' : '4310');
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT 必须是 1-65535 之间的整数，当前值为“${rawPort}”。`);
  }

  return { dataDir, certPath, keyPath, caPath, tlsRequested, explicitTls, missingTlsFiles, port };
}

/**
 * Read-only observe mirrors are an operational optimization, disabled explicitly
 * with `BETTER_HERDR_MIRROR=0`. Any other value (including unset) keeps them on.
 */
export function mirrorsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BETTER_HERDR_MIRROR !== '0';
}
