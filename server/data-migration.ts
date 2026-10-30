import { chmod, cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILES = [
  'access-token',
  'settings.json',
  'ui-preferences.json',
  'push-subscriptions.json',
  'push-vapid.json',
];

/**
 * Production builds default to `~/.better-herdr`. The first production start
 * from a project that already has `.better-herdr` adopts the credentials, TLS
 * pair and preferences so devices keep their sessions and HTTPS keeps working.
 * Backups, QA projects and logs deliberately stay behind.
 */
export async function migrateDataDir(source: string, target: string): Promise<boolean> {
  const sourceStat = await stat(source).catch(() => undefined);
  if (!sourceStat?.isDirectory()) return false;
  const existing = await readdir(target).catch(() => []);
  if (existing.length > 0) return false;

  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of FILES) {
    const body = await readFile(join(source, name)).catch(() => undefined);
    if (body === undefined) continue;
    await writeFile(join(target, name), body, { mode: 0o600 });
  }
  const tls = join(source, 'tls');
  if ((await stat(tls).catch(() => undefined))?.isDirectory()) {
    await cp(tls, join(target, 'tls'), { recursive: true });
    await chmod(join(target, 'tls'), 0o700);
  }
  return true;
}
