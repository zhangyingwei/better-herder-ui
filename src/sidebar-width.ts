export const SIDEBAR_DEFAULT_WIDTH = 260;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
export const SIDEBAR_WIDTH_KEY = 'better-herdr:sidebar-width';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function resolveStorage(candidate?: StorageLike): StorageLike | undefined {
  if (candidate) return candidate;
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

/** A dragged width is kept inside a desktop range; corrupt values fall back to the default. */
export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(value)));
}

/** null means "no custom width", so the responsive CSS default keeps applying. */
export function loadSidebarWidth(target?: StorageLike): number | null {
  const store = resolveStorage(target);
  try {
    const raw = store?.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? clampSidebarWidth(value) : null;
  } catch { return null; }
}

export function saveSidebarWidth(width: number, target?: StorageLike): number {
  const next = clampSidebarWidth(width);
  const store = resolveStorage(target);
  try { store?.setItem(SIDEBAR_WIDTH_KEY, String(next)); } catch { /* Storage is optional. */ }
  return next;
}

export function clearSidebarWidth(target?: StorageLike): void {
  const store = resolveStorage(target);
  try { store?.removeItem(SIDEBAR_WIDTH_KEY); } catch { /* Storage is optional. */ }
}
