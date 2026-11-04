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
