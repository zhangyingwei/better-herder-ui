/**
 * Display-side path helpers. The server can run on POSIX or Windows, so a path
 * may use `/`, `C:\...` or a UNC share. None of this may assume POSIX separators.
 */
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC = /^\\\\/;
const WINDOWS_ROOTED = /^\\/;

export function isWindowsPath(path: string): boolean {
  return WINDOWS_DRIVE.test(path) || WINDOWS_UNC.test(path) || WINDOWS_ROOTED.test(path);
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || isWindowsPath(path);
}

/** Normalize separators and trailing slashes for comparisons; keeps a drive/UNC root usable as a prefix. */
export function normalizePath(path: string): string {
  let value = isWindowsPath(path) ? path.replace(/\\/g, '/') : path;
  if (value.length > 1) value = value.replace(/\/+$/, '');
  if (/^[A-Za-z]:$/.test(value)) value += '/';
  return value || '/';
}

export function pathKey(path: string): string {
  const value = normalizePath(path);
  return isWindowsPath(path) ? value.toLowerCase() : value;
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** The separator style a path was written with, for breadcrumbs and labels. */
export function pathSeparator(path: string): '/' | '\\' {
  return path.includes('\\') ? '\\' : '/';
}

export function folderName(path: string): string {
  if (!path) return path;
  if (path === '/' || path === '\\') return path;
  if (/^[A-Za-z]:[\\/]?$/.test(path)) return path;
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path;
  if (!trimmed) return path;
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index < 0 ? trimmed : trimmed.slice(index + 1) || trimmed;
}

export function parentPath(path: string): string {
  if (!path) return path;
  if (path === '/' || path === '\\') return path;
  if (/^[A-Za-z]:[\\/]?$/.test(path)) return path;
  // A UNC share has no parent above it.
  if (/^(?:[\\/]{2})[^\\/]+[\\/][^\\/]+[\\/]?$/.test(path)) return path.replace(/[\\/]+$/, '');
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path;
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index < 0) return trimmed;
  const parent = trimmed.slice(0, index);
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}${pathSeparator(path)}`;
  return parent || '/';
}

/**
 * The filesystem root a breadcrumb can climb to: `/` for POSIX, `C:\` for a
 * drive, `\\server\share` for a UNC share. Browsing is no longer bounded by a
 * trust root, so any path must have a usable top. Relative paths fall back to `/`.
 */
export function filesystemRoot(path: string): string {
  const unc = path.match(/^(?:[\\/]{2})[^\\/]+[\\/][^\\/]+/);
  if (unc) return unc[0].replace(/[\\/]+$/, '');
  const drive = path.match(/^([A-Za-z]:)[\\/]/);
  if (drive) return `${drive[1]}${pathSeparator(path)}`;
  if (path.startsWith('\\')) return '\\';
  return '/';
}

export function isWithin(root: string, path: string): boolean {
  if (!isAbsolutePath(root) || !isAbsolutePath(path)) return false;
  const base = normalizePath(root);
  const target = normalizePath(path);
  const insensitive = isWindowsPath(root) || isWindowsPath(path);
  const left = insensitive ? base.toLowerCase() : base;
  const right = insensitive ? target.toLowerCase() : target;
  const prefix = left.endsWith('/') ? left : `${left}/`;
  return right === left || right.startsWith(prefix);
}

/** Path segments below a root, each clickable in the breadcrumb. */
export function breadcrumbs(root: string, path: string): { name: string; path: string }[] {
  if (!isWithin(root, path)) return [];
  const base = normalizePath(root);
  const target = normalizePath(path);
  const rest = target.slice(base.length).replace(/^\/+/, '');
  if (!rest) return [];
  const separator = pathSeparator(root);
  let current = root.length > 1 ? root.replace(/[\\/]+$/, '') : root;
  if (!current) current = separator;
  const result: { name: string; path: string }[] = [];
  for (const part of rest.split('/').filter(Boolean)) {
    current = current === '/' || current === '\\' ? `${current}${part}` : `${current}${separator}${part}`;
    result.push({ name: part, path: current });
  }
  return result;
}
