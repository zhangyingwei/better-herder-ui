import { breadcrumbs, folderName, isAbsolutePath, isWithin, parentPath, pathKey, samePath } from './path-utils';

export interface RecentProject { name: string; path: string; at: number }
export interface PickerRecent { name: string; path: string; open: boolean; active: boolean }
export interface OpenProjectRef { name: string; path: string }

export { breadcrumbs, folderName, isWithin, parentPath };

const RECENT_KEY = 'better-herdr:recent-projects';
const LAST_FOLDER_KEY = 'better-herdr:last-folder';
const MAX_RECENT = 8;
const PICKER_LIMIT = 6;
const MAX_PATH = 4096;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(candidate?: StorageLike): StorageLike | undefined {
  if (candidate) return candidate;
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}
function usablePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolutePath(value) && value.length <= MAX_PATH && !/[\x00-\x1f\x7f]/.test(value);
}
function usableName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);
}
function isRecent(value: unknown): value is RecentProject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return usableName(item.name) && usablePath(item.path) && typeof item.at === 'number' && Number.isFinite(item.at);
}

/** Read the local recent list; malformed or unavailable storage degrades to an empty list. */
export function loadRecentProjects(target?: StorageLike): RecentProject[] {
  const store = resolveStorage(target);
  try {
    const raw = store?.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    return parsed
      .filter(isRecent)
      .sort((a, b) => b.at - a.at || a.path.localeCompare(b.path))
      .filter(item => (seen.has(pathKey(item.path)) ? false : (seen.add(pathKey(item.path)), true)))
      .slice(0, MAX_RECENT);
  } catch { return []; }
}

/** Remember a successfully attached project once; failures never block the attach flow. */
export function rememberRecentProject(name: string, path: string, now = Date.now(), target?: StorageLike): RecentProject[] {
  const store = resolveStorage(target);
  if (!usableName(name) || !usablePath(path)) return loadRecentProjects(store);
  const next = [{ name: name.trim(), path, at: now }, ...loadRecentProjects(store).filter(item => pathKey(item.path) !== pathKey(path))].slice(0, MAX_RECENT);
  try { store?.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* Storage is optional. */ }
  return next;
}

/** A purged checkout must not stay clickable in the picker and fail on attach. */
export function forgetRecentProject(path: string, target?: StorageLike): RecentProject[] {
  const store = resolveStorage(target);
  const next = loadRecentProjects(store).filter(item => pathKey(item.path) !== pathKey(path));
  try { store?.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* Storage is optional. */ }
  return next;
}

export function loadLastFolder(target?: StorageLike): string {
  const store = resolveStorage(target);
  try {
    const value = store?.getItem(LAST_FOLDER_KEY);
    return usablePath(value) ? value : '';
  } catch { return ''; }
}

export function rememberLastFolder(path: string, target?: StorageLike): void {
  const store = resolveStorage(target);
  if (!usablePath(path)) return;
  try { store?.setItem(LAST_FOLDER_KEY, path); } catch { /* Storage is optional. */ }
}

/** Open projects lead; stored recents fill the rest unless a root filter excludes them. */
export function mergeRecentProjects(
  open: OpenProjectRef[],
  stored: RecentProject[],
  { roots = [], activePath = '', limit = PICKER_LIMIT }: { roots?: string[]; activePath?: string; limit?: number } = {},
): PickerRecent[] {
  const result: PickerRecent[] = [];
  const seen = new Set<string>();
  for (const item of open) {
    if (!usableName(item.name) || !usablePath(item.path)) continue;
    const key = pathKey(item.path);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ name: item.name.trim(), path: item.path, open: true, active: samePath(item.path, activePath) });
  }
  const allowed = (path: string) => !roots.length || roots.some(root => isWithin(root, path));
  for (const item of stored) {
    if (!usablePath(item.path) || !allowed(item.path)) continue;
    const key = pathKey(item.path);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ name: item.name.trim() || folderName(item.path), path: item.path, open: false, active: false });
  }
  return result.slice(0, Math.max(0, limit));
}
