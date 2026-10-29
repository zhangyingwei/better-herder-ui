import { existsSync } from 'node:fs';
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
  /** TLS was requested by an explicit variable or by at least one existing file. */
  tlsRequested: boolean;
  /** Paths that must exist before an HTTPS server can start. */
  missingTlsFiles: string[];
  port: number;
}

export function resolveRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): RuntimeConfig {
  const dataDir = resolve(cwd, env.BETTER_HERDR_DATA ?? '.better-herdr');
  const certPath = resolve(cwd, env.BETTER_HERDR_TLS_CERT ?? join(dataDir, 'tls', 'server.crt'));
  const keyPath = resolve(cwd, env.BETTER_HERDR_TLS_KEY ?? join(dataDir, 'tls', 'server.key'));
  const explicit = Boolean(env.BETTER_HERDR_TLS_CERT || env.BETTER_HERDR_TLS_KEY);
  const certExists = existsSync(certPath);
  const keyExists = existsSync(keyPath);
  const tlsRequested = explicit || certExists || keyExists;
  const missingTlsFiles: string[] = [];
  if (tlsRequested) {
    if (!certExists) missingTlsFiles.push(certPath);
    if (!keyExists) missingTlsFiles.push(keyPath);
  }

  const rawPort = env.PORT ?? '4310';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT 必须是 1-65535 之间的整数，当前值为“${rawPort}”。`);
  }

  return { dataDir, certPath, keyPath, tlsRequested, missingTlsFiles, port };
}
