import { posix } from 'node:path';

/**
 * Layouts of the macOS server executable inside a `.app` bundle:
 * - legacy launcher: `Contents/MacOS/<exe>` (4 levels up from its directory),
 * - mygo bundle: `Contents/Resources/bin/<exe>` (5 levels up from its directory).
 * Both resolve to the grandparent of the bundle, which is the project root when
 * the app sits in `<project>/release/`.
 */
function migrationLevels(execPath: string): number | undefined {
  if (!execPath.startsWith('/') || execPath.includes('\0')) return undefined;
  const normalized = posix.normalize(execPath);
  if (normalized.endsWith('/')) return undefined;
  const parts = normalized.split('/');
  // parts[0] is "" for an absolute POSIX path; the last part is the executable.
  const name = parts.at(-1);
  if (!name || name === '.' || name === '..') return undefined;
  const hasAppDir = (index: number) => {
    const dir = parts[index];
    return dir !== undefined && dir.endsWith('.app') && dir.length > '.app'.length;
  };
  if (parts.at(-4) === 'Contents' && parts.at(-3) === 'Resources' && parts.at(-2) === 'bin' && hasAppDir(parts.length - 5)) {
    return 5;
  }
  if (parts.at(-3) === 'Contents' && parts.at(-2) === 'MacOS' && hasAppDir(parts.length - 4)) {
    return 4;
  }
  return undefined;
}

/** True when the executable path sits inside either supported macOS bundle layout. */
export function isAppBundleExecutable(execPath: string): boolean {
  return migrationLevels(execPath) !== undefined;
}

/**
 * Finder launches a bundle with an unrelated working directory. A `.app` kept
 * in `release/` can still find the project's existing data directory above the
 * bundle; elsewhere the existence check simply fails.
 */
export function appMigrationSource(
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== 'darwin') return undefined;
  const levels = migrationLevels(execPath);
  if (levels === undefined) return undefined;
  const dir = posix.dirname(posix.normalize(execPath));
  const projectDir = posix.normalize(posix.join(dir, ...Array<string>(levels).fill('..')));
  // A bundle directly under `/` has no project directory to migrate from.
  if (projectDir === '/' || projectDir === '..' || projectDir.startsWith('../')) return undefined;
  const source = posix.join(projectDir, '.better-herdr');
  const bundle = posix.normalize(posix.join(dir, ...Array<string>(levels - 2).fill('..')));
  // The migration source must stay outside the bundle that launched us.
  if (source === bundle || source.startsWith(bundle + '/')) return undefined;
  return source;
}

export function shouldOpenBrowser(
  requested: boolean,
  options: { execPath?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'darwin' || env.BETTER_HERDR_NO_OPEN) return false;
  return requested || isAppBundleExecutable(options.execPath ?? process.execPath);
}
