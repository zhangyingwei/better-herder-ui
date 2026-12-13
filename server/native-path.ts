import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

/**
 * Path spellings differ per platform: Windows accepts drive and UNC paths and
 * compares them case-insensitively, while POSIX treats a backslash as an
 * ordinary filename character. These helpers keep that choice in one place and
 * stay injectable so Windows spellings can be tested on any host.
 */
export function isWindowsPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

export function isHomePath(value: string, windows = isWindowsPlatform()): boolean {
  return value === '~' || value.startsWith('~/') || (windows && value.startsWith('~\\'));
}

export function expandHomePath(value: string, home = homedir(), windows = isWindowsPlatform()): string {
  if (value === '~') return home;
  if (!isHomePath(value, windows)) return value;
  return (windows ? win32 : posix).resolve(home, value.slice(2));
}

export function isAbsolutePath(value: string, windows = isWindowsPlatform()): boolean {
  return (windows ? win32 : posix).isAbsolute(value);
}

/**
 * Windows `fs.realpath` returns a drive root as `D:` without its trailing
 * separator. Node then treats that spelling as drive-relative, not absolute,
 * so every canonical path must restore `D:\` before it is browsed or trusted.
 */
export function restoreWindowsRoot(value: string, windows = isWindowsPlatform()): string {
  return windows && /^[A-Za-z]:$/.test(value) ? `${value}\\` : value;
}

/** Project-relative paths always leave the server with forward slashes. */
export function normalizeRelativePath(value: string, windows = isWindowsPlatform()): string {
  return windows ? value.replace(/\\/g, '/') : value;
}

/** Windows paths are case- and separator-insensitive; POSIX paths are exact. */
export function samePath(a: string, b: string, windows = isWindowsPlatform()): boolean {
  if (!windows) return a === b;
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return normalize(a) === normalize(b);
}

/**
 * A path's canonical spelling: symlinks resolved when the path exists. A removed or
 * not-yet-created path keeps its spelling, so callers can still compare it literally;
 * the failed resolution is not cached because the path may exist on a later call.
 * Successful results are memoized because a session parser may compare the same cwd
 * once per row; the bound keeps an adversarial log from growing the map without limit.
 */
const canonicalPaths = new Map<string, string>();
export function canonicalPathSync(value: string): string {
  const cached = canonicalPaths.get(value);
  if (cached !== undefined) return cached;
  let canonical: string;
  try { canonical = restoreWindowsRoot(realpathSync(value)); } catch { return value; }
  if (canonicalPaths.size >= 256) canonicalPaths.clear();
  canonicalPaths.set(value, canonical);
  return canonical;
}

/**
 * Path identity that also follows symlinks: `/tmp/x` and `/private/tmp/x` name one
 * directory on macOS even though the spellings differ.
 */
export function sameRealPath(a: string, b: string, windows = isWindowsPlatform()): boolean {
  return samePath(a, b, windows) || samePath(canonicalPathSync(a), canonicalPathSync(b), windows);
}

