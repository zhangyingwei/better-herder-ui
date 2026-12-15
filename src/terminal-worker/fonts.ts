/**
 * Worker font registration and on-demand Unicode-range slice loading.
 *
 * Desktop MiSans is split into ~196 @font-face slices. Two constraints shape
 * how the worker loads them:
 *
 * 1. Startup must only await the base faces (Maple Mono and other non-Nerd
 *    base faces) so the first frame never waits behind CJK slices or
 *    `Symbols Nerd Font Mono`; Nerd Symbols loads in the background, joins
 *    `self.fonts` after its face resolves, and then triggers a repaint.
 * 2. Chromium's Worker `OffscreenFontSelector` freezes its resolved fallback
 *    list the first time `fillText` draws a family name, and does not refresh
 *    that family when additional slices finish loading later. Pre-registering
 *    unloaded slices under a shared `"MiSans Terminal"` family name would lock
 *    every CJK glyph onto the system fallback forever.
 *
 * Instead, CJK descriptors stay out of `self.fonts` until a glyph hits their
 * unicode-range. The loader fetches each slice's `.woff2` once, instantiates
 * normal (250) and bold (450) `FontFace`s under slice-scoped family names
 * (`"MiSans Terminal #N"` / `"MiSans Terminal Bold #N"`), adds them to
 * `self.fonts` only after `load()` resolves, and triggers a repaint. Until a
 * slice finishes loading, `resolve()` returns `null` so the renderer draws
 * with its fallback stack without ever touching that slice's family name.
 */
import type { WorkerFontDescriptor } from './protocol';

export interface FontFaceLike {
  load(): Promise<unknown>;
}

export interface FontFaceSetLike {
  check(font: string, text?: string): boolean;
  load(font: string, text?: string): Promise<unknown>;
  add(face: unknown): void;
}

export type CreateFontFace = (
  family: string,
  source: string | BufferSource,
  descriptors: FontFaceDescriptors,
) => FontFaceLike;

export interface RegisterFontsEnvironment {
  fontSet?: FontFaceSetLike;
  createFontFace?: CreateFontFace;
}

export interface RegisteredFonts {
  /** CJK slice descriptors deferred to {@link CjkFontLoader}. */
  cjkDescriptors: WorkerFontDescriptor[];
  /** Resolves when Maple (and any non-CJK base face except Nerd Symbols) is loaded. */
  baseLoads: Promise<unknown>;
  /** Resolves true once Symbols Nerd Font Mono loaded and was added to the font set. */
  nerdLoaded: Promise<boolean>;
}

export const NERD_FONT_FAMILY = 'Symbols Nerd Font Mono';
const BASE_FAMILIES = new Set(['Maple Mono Terminal', NERD_FONT_FAMILY]);
/**
 * The worker's Canvas terminal CJK family. Even its low-codepoint slices are
 * terminal-only fallbacks — Latin, box drawing and symbols come from Maple and
 * Nerd — so they must never be awaited at startup or pre-registered under a
 * shared family name.
 */
const CJK_FAMILIES = new Set(['MiSans Terminal', 'MiSans Terminal Bold']);

export function fontSource(descriptor: WorkerFontDescriptor): string {
  const src = descriptor.src.trim();
  if (/^url\(/i.test(src) || src.startsWith('local(')) return src;
  return `url("${src.replace(/"/g, '\\"')}")`;
}

function unquoteFamily(token: string): string {
  const trimmed = token.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/** True when the CSS font stack mentions Symbols Nerd Font Mono. */
export function hasNerdFontFamily(fontFamily: string): boolean {
  return fontFamily.split(',').some(token => unquoteFamily(token) === NERD_FONT_FAMILY);
}

/** Remove Symbols Nerd Font Mono from a CSS font stack until it has loaded. */
export function withoutNerdFontFamily(fontFamily: string): string {
  const tokens = fontFamily.split(',').map(token => token.trim()).filter(Boolean);
  const kept = tokens.filter(token => unquoteFamily(token) !== NERD_FONT_FAMILY);
  if (kept.length === tokens.length) return fontFamily;
  return kept.length > 0 ? kept.join(', ') : 'Maple Mono Terminal';
}

function rawFontUrl(src: string): string {
  const trimmed = src.trim();
  const match = /^url\((["']?)([^"')]+)\1\)$/i.exec(trimmed);
  return match ? match[2]! : trimmed;
}

export type UnicodeInterval = readonly [start: number, end: number];

/** Parse a CSS `unicode-range` descriptor into inclusive codepoint intervals. */
export function parseUnicodeRange(unicodeRange: string | undefined): UnicodeInterval[] {
  if (!unicodeRange) return [[0, 0x10ffff]];
  const result: UnicodeInterval[] = [];
  for (const raw of unicodeRange.split(',')) {
    const token = raw.trim();
    if (!token) continue;
    const wildcard = /^U\+([0-9a-f]+)(\?+)$/i.exec(token);
    if (wildcard) {
      const prefix = wildcard[1]!;
      const count = wildcard[2]!.length;
      const start = Number.parseInt(prefix + '0'.repeat(count), 16);
      const end = Number.parseInt(prefix + 'f'.repeat(count), 16);
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
        result.push([start, end]);
      }
      continue;
    }
    const match = /^U\+([0-9a-f]+)(?:-([0-9a-f]+))?$/i.exec(token);
    if (!match) continue;
    const start = Number.parseInt(match[1]!, 16);
    const end = match[2] ? Number.parseInt(match[2], 16) : start;
    if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
      result.push([start, end]);
    }
  }
  return result;
}

function isLatinOnlyRange(unicodeRange: string): boolean {
  const intervals = parseUnicodeRange(unicodeRange);
  if (intervals.length === 0) return false;
  return intervals.every(([, end]) => end <= 0x2e7f);
}

export function isBaseFont(descriptor: WorkerFontDescriptor): boolean {
  if (CJK_FAMILIES.has(descriptor.family)) return false;
  if (BASE_FAMILIES.has(descriptor.family)) return true;
  if (!descriptor.unicodeRange) return true;
  return isLatinOnlyRange(descriptor.unicodeRange);
}

function defaultCreateFontFace(): CreateFontFace | undefined {
  if (typeof FontFace === 'undefined') return undefined;
  return (family, source, options) => new FontFace(family, source, options);
}

/**
 * Register non-CJK base faces immediately and await them; defer Nerd Symbols
 * until its face finishes loading, then add it to `fontSet`. CJK slices are
 * returned separately for {@link CjkFontLoader} so Blink never caches an
 * unloaded family snapshot in the Worker.
 */
export function registerFonts(descriptors: WorkerFontDescriptor[], env: RegisterFontsEnvironment): RegisteredFonts {
  const cjkDescriptors = descriptors.filter(descriptor => CJK_FAMILIES.has(descriptor.family));
  const create = env.createFontFace ?? defaultCreateFontFace();
  const fontSet = env.fontSet;
  if (!create || !fontSet) {
    return { cjkDescriptors, baseLoads: Promise.resolve([]), nerdLoaded: Promise.resolve(false) };
  }
  const baseFaces: FontFaceLike[] = [];
  const nerdFaces: FontFaceLike[] = [];
  for (const descriptor of descriptors) {
    if (CJK_FAMILIES.has(descriptor.family)) continue;
    try {
      const face = create(descriptor.family, fontSource(descriptor), {
        weight: descriptor.weight ?? '400',
        style: descriptor.style ?? 'normal',
        unicodeRange: descriptor.unicodeRange ?? 'U+0-10FFFF',
      });
      if (descriptor.family === NERD_FONT_FAMILY) {
        // Deferred: never register a family before its face has loaded, and
        // never make startup wait for the ~1.17 MB symbol font.
        nerdFaces.push(face);
        continue;
      }
      fontSet.add(face);
      if (isBaseFont(descriptor)) baseFaces.push(face);
    } catch {
      // One malformed/missing face must not take the whole terminal down.
    }
  }
  const baseLoads = Promise.all(baseFaces.map(face => face.load().catch(() => undefined)));
  const nerdLoads = nerdFaces.map(face => face.load().then(() => {
    fontSet.add(face);
    return true;
  }).catch(() => false));
  return {
    cjkDescriptors,
    baseLoads,
    nerdLoaded: nerdLoads.length > 0
      ? Promise.all(nerdLoads).then(results => results.every(Boolean))
      : Promise.resolve(false),
  };
}

interface CjkSlice {
  readonly id: number;
  readonly src: string;
  readonly unicodeRange: string;
  readonly ranges: UnicodeInterval[];
  normalWeight: string;
  boldWeight: string;
  style: string;
  readonly normalFamily: string;
  readonly boldFamily: string;
  status: 'idle' | 'loading' | 'loaded' | 'failed';
}

export interface CjkFontLoaderOptions {
  fontSet?: FontFaceSetLike;
  descriptors: WorkerFontDescriptor[];
  /** Called with the newly loaded slice's Unicode ranges; coalesce before invalidating. */
  onLoaded: (ranges: UnicodeInterval[]) => void;
  fetchBytes?: (url: string) => Promise<ArrayBuffer>;
  createFontFace?: CreateFontFace;
}

async function defaultFetchBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`font slice fetch failed (${response.status}): ${url}`);
  return response.arrayBuffer();
}

/**
 * Deduplicated per-slice loader for desktop MiSans CJK calibration.
 *
 * Each `.woff2` slice is fetched at most once, instantiated as both its
 * calibrated normal (250) and bold (450) weights under unique slice-scoped
 * family names, and added to `self.fonts` only after both faces are loaded.
 */
export class CjkFontLoader {
  private readonly fontSet?: FontFaceSetLike;
  private readonly onLoaded: (ranges: UnicodeInterval[]) => void;
  private readonly fetchBytes: (url: string) => Promise<ArrayBuffer>;
  private readonly createFontFace?: CreateFontFace;
  private readonly slices: CjkSlice[] = [];
  private readonly codepointCache = new Map<number, CjkSlice | null>();
  private pending = 0;
  private disposed = false;

  constructor(options: CjkFontLoaderOptions) {
    this.fontSet = options.fontSet;
    this.onLoaded = options.onLoaded;
    this.fetchBytes = options.fetchBytes ?? defaultFetchBytes;
    this.createFontFace = options.createFontFace ?? defaultCreateFontFace();
    const byUrl = new Map<string, CjkSlice>();
    let nextId = 0;
    for (const descriptor of options.descriptors) {
      if (!CJK_FAMILIES.has(descriptor.family)) continue;
      const url = rawFontUrl(descriptor.src);
      let slice = byUrl.get(url);
      if (!slice) {
        nextId += 1;
        slice = {
          id: nextId,
          src: url,
          unicodeRange: descriptor.unicodeRange ?? 'U+0-10FFFF',
          ranges: parseUnicodeRange(descriptor.unicodeRange),
          normalWeight: '250',
          boldWeight: '450',
          style: descriptor.style ?? 'normal',
          normalFamily: `MiSans Terminal #${nextId}`,
          boldFamily: `MiSans Terminal Bold #${nextId}`,
          status: 'idle',
        };
        byUrl.set(url, slice);
        this.slices.push(slice);
      }
      if (descriptor.family === 'MiSans Terminal' && descriptor.weight) {
        slice.normalWeight = descriptor.weight;
      } else if (descriptor.family === 'MiSans Terminal Bold' && descriptor.weight) {
        slice.boldWeight = descriptor.weight;
      }
      if (descriptor.style) slice.style = descriptor.style;
    }
  }

  /**
   * Return the loaded slice-scoped family string for a CJK glyph, or `null`
   * while the slice is loading (triggering one fetch) or when no slice covers
   * this codepoint.
   */
  resolve(text: string, bold: boolean): string | null {
    if (this.disposed || !this.fontSet || !this.createFontFace || !text) return null;
    const codepoint = text.codePointAt(0);
    if (codepoint === undefined) return null;
    const slice = this.findSlice(codepoint);
    if (!slice) return null;
    if (slice.status === 'loaded') {
      return `"${bold ? slice.boldFamily : slice.normalFamily}"`;
    }
    if (slice.status === 'idle') this.loadSlice(slice);
    return null;
  }

  dispose(): void {
    this.disposed = true;
  }

  get pendingCount(): number {
    return this.pending;
  }

  get sliceCount(): number {
    return this.slices.length;
  }

  private findSlice(codepoint: number): CjkSlice | null {
    const cached = this.codepointCache.get(codepoint);
    if (cached !== undefined) return cached;
    for (const slice of this.slices) {
      for (const [start, end] of slice.ranges) {
        if (codepoint >= start && codepoint <= end) {
          this.codepointCache.set(codepoint, slice);
          return slice;
        }
      }
    }
    this.codepointCache.set(codepoint, null);
    return null;
  }

  private loadSlice(slice: CjkSlice): void {
    const fontSet = this.fontSet;
    const create = this.createFontFace;
    if (!fontSet || !create) return;
    slice.status = 'loading';
    this.pending += 1;
    void this.fetchBytes(slice.src)
      .then(async bytes => {
        if (this.disposed) return;
        const normal = create(slice.normalFamily, bytes.slice(0), {
          weight: slice.normalWeight,
          style: slice.style,
          unicodeRange: slice.unicodeRange,
        });
        const bold = create(slice.boldFamily, bytes.slice(0), {
          weight: slice.boldWeight,
          style: slice.style,
          unicodeRange: slice.unicodeRange,
        });
        await Promise.all([normal.load(), bold.load()]);
        if (this.disposed) return;
        fontSet.add(normal);
        fontSet.add(bold);
        slice.status = 'loaded';
        this.onLoaded(slice.ranges);
      })
      .catch(() => {
        slice.status = 'failed';
      })
      .finally(() => {
        this.pending = Math.max(0, this.pending - 1);
      });
  }
}
