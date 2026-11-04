import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { expandHomePath, isAbsolutePath, isWindowsPlatform, restoreWindowsRoot, samePath } from './native-path.js';

/**
 * Trust is a creation boundary, not a read boundary: a trusted root allows
 * creating a workspace, a folder, or a worktree checkout inside it. Existing
 * Herdr projects are always readable regardless of this list.
 */
export class TrustError extends Error {
  constructor(message: string, public readonly statusCode = 400, public readonly code?: string) {
    super(message);
    this.name = 'TrustError';
  }
}

function invalidPath(error: unknown): TrustError {
  if (error instanceof TrustError) return error;
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': return new TrustError('目录不存在，请确认后重试', 400);
    case 'EACCES':
    case 'EPERM': return new TrustError('没有读取此目录的权限', 403);
    case 'ELOOP': return new TrustError('不允许访问此符号链接', 403);
    case 'ENOTDIR': return new TrustError('路径必须指向目录', 400);
    case 'ENAMETOOLONG': return new TrustError('目录路径过长', 400);
    default: return new TrustError('无法读取此目录，请重试', 500);
  }
}

/** The legacy environment variable is one comma-separated list; entries are canonicalized later. */
export function parseRootList(value: string | undefined): string[] {
  return (value ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
}

/** Expand `~`, require an absolute path, resolve symlinks, and require a readable directory. */
export async function canonicalDirectory(input: string): Promise<string> {
  if (typeof input !== 'string' || !input.trim() || /[\x00-\x1f\x7f]/.test(input)) {
    throw new TrustError('目录路径无效', 400);
  }
  const expanded = restoreWindowsRoot(expandHomePath(input.trim()));
  if (!isAbsolutePath(expanded)) throw new TrustError('请提供绝对目录路径，可使用 ~ 表示主目录', 400);
  try {
    const canonical = restoreWindowsRoot(await realpath(expanded));
    if (!(await stat(canonical)).isDirectory()) throw new TrustError('路径必须指向目录', 400);
    await access(canonical, constants.R_OK | constants.X_OK);
    return canonical;
  } catch (error) { throw invalidPath(error); }
}

/**
 * Seeding is best effort: a root that no longer exists must not stop the
 * workbench from starting. Unreadable entries are skipped like missing ones.
 */
export async function canonicalRoots(inputs: string[]): Promise<string[]> {
  const roots: string[] = [];
  for (const input of Array.isArray(inputs) ? inputs : []) {
    try {
      const root = await canonicalDirectory(input);
      if (!roots.some(item => samePath(item, root))) roots.push(root);
    } catch { /* Skip this entry; the remaining roots still apply. */ }
  }
  return roots;
}

/** Containment comparison without touching the filesystem, so a missing worktree destination still works. */
export function isWithinRoot(root: string, path: string, windows = isWindowsPlatform()): boolean {
  const impl = windows ? win32 : posix;
  const rest = impl.relative(impl.resolve(restoreWindowsRoot(root, windows)), impl.resolve(restoreWindowsRoot(path, windows)));
  return !rest || (!impl.isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${impl.sep}`));
}

/**
 * Resolve the longest existing prefix of a path, then re-append the missing
 * tail. A worktree destination does not exist yet, but an existing symlink
 * ancestor must still decide where the path really lands.
 */
async function canonicalTarget(path: string): Promise<string> {
  const impl = isWindowsPlatform() ? win32 : posix;
  const target = impl.resolve(restoreWindowsRoot(expandHomePath(path)));
  let prefix = target;
  const missing: string[] = [];
  for (;;) {
    try {
      const canonical = restoreWindowsRoot(await realpath(prefix));
      return missing.length ? impl.join(canonical, ...missing) : canonical;
    } catch {
      const parent = impl.dirname(prefix);
      // An unreadable filesystem root leaves only the spelling to compare.
      if (parent === prefix) return target;
      missing.unshift(impl.basename(prefix));
      prefix = parent;
    }
  }
}

/**
 * `roots` are canonical because they come from {@link canonicalRoots}. The
 * target is canonicalized through its longest existing prefix, so a symlink
 * inside a trusted root can never authorize a destination outside it — not
 * even for a not-yet-created child below that link.
 */
export async function isTrusted(path: string, roots: string[]): Promise<boolean> {
  const target = await canonicalTarget(path);
  return roots.some(root => isWithinRoot(root, target));
}

/** A broader root replaces the narrower roots it contains; a narrower root leaves the list alone. */
export async function addTrustedRoot(roots: string[], input: string): Promise<string[]> {
  const root = await canonicalDirectory(input);
  if (roots.some(existing => samePath(existing, root) || isWithinRoot(existing, root))) return [...roots];
  return [...roots.filter(existing => !isWithinRoot(root, existing)), root];
}

/** Removal is idempotent and works for a root that no longer exists on disk. */
export async function removeTrustedRoot(roots: string[], input: string): Promise<string[]> {
  if (typeof input !== 'string' || !input.trim() || /[\x00-\x1f\x7f]/.test(input)) {
    throw new TrustError('目录路径无效', 400);
  }
  const expanded = restoreWindowsRoot(expandHomePath(input.trim()));
  if (!isAbsolutePath(expanded)) throw new TrustError('请提供绝对目录路径，可使用 ~ 表示主目录', 400);
  const target = (isWindowsPlatform() ? win32 : posix).resolve(expanded);
  let canonical = target;
  try { canonical = restoreWindowsRoot(await realpath(target)); } catch { /* Removing a missing root is still a success. */ }
  return roots.filter(root => !samePath(root, target) && !samePath(root, canonical));
}
