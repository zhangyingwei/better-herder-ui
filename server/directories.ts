import { constants } from 'node:fs';
import { access, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DirectoryListing } from '../shared/types.js';

const IGNORED = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'venv']);
const MAX_FOLDER_NAME = 80;

export class DirectoryServiceError extends Error {
  constructor(message: string, public readonly statusCode: number) {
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
  if (typeof input !== 'string' || !input || /[\x00-\x1f\x7f\\]/.test(input)) {
    throw new DirectoryServiceError('目录路径无效', 400);
  }
  if (input === '~') input = homedir();
  else if (input.startsWith('~/')) input = resolve(homedir(), input.slice(2));
  if (!isAbsolute(input)) throw new DirectoryServiceError('请提供绝对目录路径，可使用 ~ 表示主目录', 400);
  return resolve(input);
}
function within(root: string, path: string): boolean {
  const rest = relative(root, path);
  return !rest || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}
function ignored(name: string): boolean { return name.startsWith('.') || IGNORED.has(name); }
function assertVisible(root: string, path: string): void {
  if (relative(root, path).split(sep).some(ignored)) {
    throw new DirectoryServiceError('不允许访问隐藏、依赖或构建目录', 403);
  }
}
async function readable(path: string): Promise<void> {
  if (!(await stat(path)).isDirectory()) throw new DirectoryServiceError('路径必须指向目录', 400);
  await access(path, constants.R_OK | constants.X_OK);
}

interface AllowedRoot { path: string; aliases: string[] }

async function configuredRoots(inputs: string[]): Promise<AllowedRoot[]> {
  if (!Array.isArray(inputs)) throw new DirectoryServiceError('目录配置无效', 400);
  const roots: AllowedRoot[] = [];
  for (const input of inputs) {
    try {
      const alias = absolutePath(input), root = await realpath(alias);
      await readable(root);
      const existing = roots.find(item => item.path === root);
      if (existing) existing.aliases.push(alias);
      else roots.push({ path: root, aliases: [alias, root] });
    } catch (error) {
      if (safeError(error).statusCode >= 500) throw error;
    }
  }
  if (!roots.length) throw new DirectoryServiceError('没有可读取的目录，请检查服务配置', 403);
  return roots;
}

/** Resolve a requested path to a real directory inside the most specific configured root. */
async function resolveAllowed(path: string | undefined, roots: AllowedRoot[]): Promise<{ root: AllowedRoot; target: string }> {
  const requested = path === undefined || path === '' ? roots[0].path : absolutePath(path);
  const candidates = roots.filter(root => root.aliases.some(alias => within(alias, requested)));
  if (!candidates.length) throw new DirectoryServiceError('目录不在允许访问的范围内', 403);
  const target = await realpath(requested);
  const root = candidates.filter(root => within(root.path, target)).sort((a, b) => b.path.length - a.path.length)[0];
  if (!root) throw new DirectoryServiceError('目录不在允许访问的范围内', 403);
  const alias = root.aliases.filter(alias => within(alias, requested)).sort((a, b) => b.length - a.length)[0];
  assertVisible(alias, requested);
  assertVisible(root.path, target);
  return { root, target };
}

export async function listDirectories(path: string | undefined, allowedRoots: string[]): Promise<DirectoryListing> {
  try {
    const roots = await configuredRoots(allowedRoots);
    const { root, target } = await resolveAllowed(path, roots);
    await readable(target);
    const entries: DirectoryListing['entries'] = [];
    for (const item of await readdir(target, { withFileTypes: true })) {
      if (ignored(item.name) || (!item.isDirectory() && !item.isSymbolicLink())) continue;
      try {
        const child = await realpath(join(target, item.name));
        if (!within(root.path, child)) continue;
        assertVisible(root.path, child);
        await readable(child);
        entries.push({ name: item.name, path: child });
      } catch (error) {
        if (safeError(error).statusCode >= 500) throw error;
      }
    }
    return { path: target, parent: target === root.path ? null : dirname(target),
      entries: entries.sort((a, b) => a.name.localeCompare(b.name, 'en')),
      roots: roots.map(root => ({ name: basename(root.path) || root.path, path: root.path })) };
  } catch (error) { throw safeError(error); }
}

function folderName(value: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > MAX_FOLDER_NAME || /[\/\\\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..') {
    throw new DirectoryServiceError('文件夹名称无效', 400);
  }
  if (ignored(name)) throw new DirectoryServiceError('不能创建隐藏或依赖目录', 403);
  return name;
}

/** Create one folder inside an allowed root without opening a broader filesystem boundary. */
export async function createDirectory(path: string | undefined, name: string, allowedRoots: string[]): Promise<{ name: string; path: string }> {
  try {
    const folder = folderName(name);
    const roots = await configuredRoots(allowedRoots);
    const { target } = await resolveAllowed(path, roots);
    await readable(target);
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
