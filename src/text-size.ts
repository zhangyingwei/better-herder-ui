export type TextSize = 'small' | 'normal' | 'large' | 'xlarge';
export type TextScope = 'conversation' | 'ui';

export const TEXT_SIZE_OPTIONS: ReadonlyArray<{ value: TextSize; label: string }> = [
  { value: 'small', label: '小' },
  { value: 'normal', label: '标准' },
  { value: 'large', label: '大' },
  { value: 'xlarge', label: '特大' },
];

const SCALE: Record<TextSize, number> = { small: 0.9, normal: 1, large: 1.12, xlarge: 1.25 };
const STORAGE_PREFIX = 'better-herdr:text-size:';
const CSS_VARIABLE: Record<TextScope, string> = {
  conversation: '--cv-text-scale',
  ui: '--ui-text-scale',
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
type RootLike = { style: Pick<CSSStyleDeclaration, 'setProperty'> };

function resolveStorage(candidate?: StorageLike): StorageLike | undefined {
  if (candidate) return candidate;
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

export function isTextSize(value: unknown): value is TextSize {
  return value === 'small' || value === 'normal' || value === 'large' || value === 'xlarge';
}

export function textScale(value: TextSize): number {
  return SCALE[value];
}

/**
 * Text size is per device: a phone wants a larger chat font than a desktop
 * window, and the server has no business knowing either. Missing or unreadable
 * values fall back to the shipped size instead of throwing.
 */
export function loadTextSize(scope: TextScope, target?: StorageLike): TextSize {
  const store = resolveStorage(target);
  try {
    const stored = store?.getItem(STORAGE_PREFIX + scope);
    return isTextSize(stored) ? stored : 'normal';
  } catch {
    return 'normal';
  }
}

export function saveTextSize(scope: TextScope, value: TextSize, target?: StorageLike): void {
  const store = resolveStorage(target);
  try { store?.setItem(STORAGE_PREFIX + scope, value); } catch { /* Storage is optional. */ }
}

/** Writes the scale onto <html> so every stylesheet sees the same value. */
export function applyTextSize(scope: TextScope, value: TextSize, root?: RootLike): void {
  const target = root ?? (typeof document === 'undefined' ? undefined : document.documentElement);
  try { target?.style.setProperty(CSS_VARIABLE[scope], String(SCALE[value])); } catch { /* Nothing to apply without a document. */ }
}

/** Applied before the first render so a stored size never flashes the default. */
export function applyStoredTextSizes(storage?: StorageLike, root?: RootLike): Record<TextScope, TextSize> {
  const values: Record<TextScope, TextSize> = {
    conversation: loadTextSize('conversation', storage),
    ui: loadTextSize('ui', storage),
  };
  applyTextSize('conversation', values.conversation, root);
  applyTextSize('ui', values.ui, root);
  return values;
}
