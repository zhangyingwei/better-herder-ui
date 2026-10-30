const KEEP_KEYBOARD_KEY = 'better-herdr:keep-keyboard';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(candidate?: StorageLike): StorageLike | undefined {
  if (candidate) return candidate;
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

/**
 * Phones keep the keyboard up after sending by default so a follow-up can be
 * typed without tapping the field again. Keyboards are per-device, so this
 * preference never goes through the server's shared UI state.
 */
export function loadKeepKeyboard(target?: StorageLike): boolean {
  const store = resolveStorage(target);
  try { return store?.getItem(KEEP_KEYBOARD_KEY) !== '0'; } catch { return true; }
}

export function saveKeepKeyboard(enabled: boolean, target?: StorageLike): void {
  const store = resolveStorage(target);
  try { store?.setItem(KEEP_KEYBOARD_KEY, enabled ? '1' : '0'); } catch { /* Storage is optional. */ }
}
