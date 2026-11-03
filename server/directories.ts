import { constants } from 'node:fs';
import { access, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import type { DirectoryListing } from '../shared/types.js';
import { expandHomePath, isAbsolutePath, samePath } from './native-path.js';
import { isTrusted, isWithinRoot, canonicalRoots } from './trust.js';

const IGNORED = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'venv']);
const MAX_FOLDER_NAME = 80;
const TRUST_REQUIRED = '此目录尚未信任，请确认后添加信任。';

export class DirectoryServiceError extends Error {
  constructor(message: string, public readonly statusCode: number, public readonly code?: string) {
    super(message);
    this.name = 'DirectoryServiceError';
  }
}
function safeError(error: unknown): DirectoryServiceError {
  if (error instanceof DirectoryServiceError) return error;
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': return new DirectoryServiceError('目录不存在，请选择其他目录', 404);
    case 'EACCES':
    case 'EPERM': return new DirectoryServiceError('没有读取此目录的权限', 403);
    case 'ELOOP': return new DirectoryServiceError('不允许访问此符号链接', 403);
    case 'ENOTDIR': return new DirectoryServiceError('路径必须指向目录', 400);
    case 'ENAMETOOLONG': return new DirectoryServiceError('目录路径过长', 400);
    default: return new DirectoryServiceError('无法读取目录，请重试', 500);
  }
}
function absolutePath(input: string): string {
  if (typeof input !== 'string' || !input || /[\x00-\x1f\x7f]/.test(input)) {
    throw new DirectoryServiceError('目录路径无效', 400);
  }
  const expanded = expandHomePath(input);
  if (!isAbsolutePath(expanded)) throw new DirectoryServiceError('请提供绝对目录路径，可使用 ~ 表示主目录', 400);
  return resolve(expanded);
}
function ignored(name: string): boolean { return name.startsWith('.') || IGNORED.has(name); }
async function readable(path: string): Promise<void> {
  if (!(await stat(path)).isDirectory()) throw new DirectoryServiceError('路径必须指向目录', 400);
  await access(path, constants.R_OK | constants.X_OK);
}

interface QuickLocation { name: string; path: string; trusted: boolean }

/**
 * Quick-access entries are not an access boundary. A configured location that
 * cannot be read is simply not offered, like a missing bookmark. `trusted`
 * tells the picker whether the entry may act as a creation boundary.
 */
async function readableLocations(inputs: string[], trustedRoots: string[]): Promise<QuickLocation[]> {
  // A caller may pass a trusted root in its alias spelling; compare canonical
  // paths so the chip marking matches what creation would actually allow.
  const trust = await canonicalRoots(trustedRoots);
  const locations: QuickLocation[] = [];
  for (const input of Array.isArray(inputs) ? inputs : []) {
    try {
      const path = await realpath(absolutePath(input));
      await readable(path);
      if (locations.some(item => samePath(item.path, path))) continue;
      locations.push({ name: basename(path) || path, path, trusted: trust.some(root => samePath(root, path)) });
    } catch { /* Skip unreadable or missing locations. */ }
  }
  return locations;
}

/** Home first, then the first quick location, then the filesystem root of the current path. */
async function startPath(locations: QuickLocation[]): Promise<string> {
  try {
    const home = await realpath(homedir());
    await readable(home);
    return home;
  } catch { /* A missing or unreadable home falls through to the quick locations. */ }
  if (locations.length) return locations[0].path;
  return parse(resolve(process.cwd())).root;
}

/**
 * Browse any readable absolute directory. `locations` only seeds the default
 * start path and the quick-access chips; it never limits which paths may be
 * listed. The third argument marks which chips are real trusted roots.
 */
export async function listDirectories(path: string | undefined, locations: string[], trustedRoots: string[] = locations): Promise<DirectoryListing> {
  try {
    const roots = await readableLocations(locations, trustedRoots);
    const target = path === undefined || path === '' ? await startPath(roots) : await realpath(absolutePath(path));
    await readable(target);
    const entries: DirectoryListing['entries'] = [];
    for (const item of await readdir(target, { withFileTypes: true })) {
      if (ignored(item.name) || (!item.isDirectory() && !item.isSymbolicLink())) continue;
      try {
        const child = await realpath(join(target, item.name));
        // Browsing is unrestricted, but an alias into a hidden or dependency
        // directory would expose what the entry filters deliberately hide.
        if (ignored(basename(child))) continue;
        await readable(child);
        entries.push({ name: item.name, path: child });
      } catch (error) {
        if (safeError(error).statusCode >= 500) throw error;
      }
    }
    const filesystemRoot = parse(target).root;
    return {
      path: target,
      parent: samePath(target, filesystemRoot) ? null : dirname(target),
      entries: entries.sort((a, b) => a.name.localeCompare(b.name, 'en')),
      roots,
    };
  } catch (error) { throw safeError(error); }
}

const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function folderName(value: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > MAX_FOLDER_NAME || /[\/\\\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..') {
    throw new DirectoryServiceError('文件夹名称无效', 400);
  }
  // Windows silently rejects these names (and trailing dots/spaces) at mkdir.
  if (process.platform === 'win32' && (WINDOWS_RESERVED_NAME.test(name) || /[. ]$/.test(name))) {
    throw new DirectoryServiceError('文件夹名称无效', 400);
  }
  if (ignored(name)) throw new DirectoryServiceError('不能创建隐藏或依赖目录', 403);
  return name;
}

/** Create one folder inside a trusted root; browsing itself is not restricted. */
export async function createDirectory(path: string | undefined, name: string, trustedRoots: string[]): Promise<{ name: string; path: string }> {
  try {
    const folder = folderName(name);
    const target = await realpath(absolutePath(path ?? ''));
    await readable(target);
    // Accept both a canonical root and an alias spelling (settings stores the
    // canonical form; a direct caller may still pass the path it was given).
    const roots = await canonicalRoots(trustedRoots);
    if (!(await isTrusted(target, roots))) {
      throw new DirectoryServiceError(TRUST_REQUIRED, 409, 'trust_required');
    }
    // The folder name itself is checked above; a hidden or dependency parent
    // would still make the new folder unreachable through the browser.
    const root = roots.find(item => isWithinRoot(item, target));
    if (root && relative(root, target).split(sep).some(ignored)) {
      throw new DirectoryServiceError('不允许在隐藏、依赖或构建目录中创建文件夹', 403);
    }
    await access(target, constants.W_OK);
    const created = join(target, folder);
    try {
      await mkdir(created);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
        throw new DirectoryServiceError('已有同名文件夹', 409);
      }
      throw error;
    }
    return { name: folder, path: created };
  } catch (error) { throw safeError(error); }
}
