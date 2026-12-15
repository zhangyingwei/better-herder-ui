/**
 * WebGL2 renderer for the terminal worker.
 *
 * Runs entirely inside a Worker against an `OffscreenCanvas`. It consumes a
 * caller-owned SoA `RenderFrame` (packed colors, per-cell flags, dirty rows),
 * not DOM objects. Instanced unit quads are uploaded in staged passes:
 *
 *  1. row backgrounds: cell backgrounds, selection and block fills;
 *  2. row glyphs from a shelf-packed RGBA8 atlas (monochrome masks tinted in
 *     the shader, colour emoji kept intact);
 *  3. foreground decorations: underline variants, strike/overline, hover link;
 *  4. cursor overlays: cursor background, cursor glyphs, cursor decorations.
 *
 * Box drawing / block elements are emitted as pixel-aligned rectangles so TUI
 * borders stay connected even at fractional cell advances.
 */
import {
  CellFlags,
  CursorVisualStyle,
} from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { RenderFrame } from './frame';
import type { SelectionRange } from './protocol';

export const WEBGL2_CONTEXT_LOSS_TIMEOUT_MS = 10_000;
const MINIMUM_CONTRAST_RATIO = 1.5;
const LINK_COLOR = packRgba(74, 144, 226);
/** Ghostty cell flags have no overline bit; adapters may set this bit explicitly. */
export const OVERLINE_FLAG = 0x100;
const ATLAS_PAGE_SIZE = 1024;
const ATLAS_PAGES = 4;
const GLYPH_STRIDE = 40;
const RECT_WORDS = 6;
const RECT_STRIDE = 24;
const GLYPH_WORDS = 10;

export interface RendererCanvas {
  width: number;
  height: number;
  style?: { width: string; height: string };
  getContext(type: 'webgl2', options?: WebGLContextAttributes): WebGL2RenderingContext | null;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface RendererCellMetrics {
  width: number;
  height: number;
  baseline: number;
}

export interface RendererOptions {
  fontFamily: string;
  fontSize: number;
  cellMetrics: RendererCellMetrics;
  surfaceSize: { width: number; height: number };
  dpr: number;
  /** Inset between the surface edge and the first cell, in CSS px per side. */
  padding: number;
  theme: {
    background: string;
    foreground: string;
    cursor: string;
    cursorAccent: string;
    selectionBackground: string;
    selectionForeground: string;
  };
  cjkCalibration: boolean;
  /** Resolve a loaded slice-scoped CJK family for desktop calibration (or null while loading). */
  resolveCjkFont?: (text: string, bold: boolean) => string | null;
  onFatalFailure?: (reason: string) => void;
  contextLossTimeoutMs?: number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function packRgba(r: number, g: number, b: number, a = 255): number {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;
}

export function unpackRgba(color: number): [number, number, number, number] {
  return [color & 0xff, (color >>> 8) & 0xff, (color >>> 16) & 0xff, (color >>> 24) & 0xff];
}

export function parseCssColor(value: string): number {
  const text = value.trim();
  if (text.startsWith('#')) {
    let hex = text.slice(1);
    if (hex.length === 3) hex = hex.split('').map(part => part + part).join('');
    if (hex.length === 6) {
      const parsed = Number.parseInt(hex, 16);
      if (Number.isFinite(parsed)) return packRgba((parsed >> 16) & 0xff, (parsed >> 8) & 0xff, parsed & 0xff);
    }
    if (hex.length === 8) {
      const parsed = Number.parseInt(hex, 16);
      if (Number.isFinite(parsed)) {
        return packRgba((parsed >>> 24) & 0xff, (parsed >>> 16) & 0xff, (parsed >>> 8) & 0xff, parsed & 0xff);
      }
    }
  }
  const match = text.match(/^rgba?\(([^)]+)\)$/i);
  if (match) {
    const parts = match[1]!.split(',').map(part => Number.parseFloat(part.trim()));
    if (parts.length >= 3 && parts.every(Number.isFinite)) {
      const alpha = parts.length >= 4 && Number.isFinite(parts[3]) ? Math.round(parts[3]! * 255) : 255;
      return packRgba(Math.round(parts[0]!), Math.round(parts[1]!), Math.round(parts[2]!), alpha);
    }
  }
  return packRgba(0, 0, 0);
}

export function withAlpha(color: number, alpha: number): number {
  return ((color & 0x00ffffff) | ((alpha & 0xff) << 24)) >>> 0;
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: number): number {
  const [r, g, b] = unpackRgba(color);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function contrastRatio(a: number, b: number): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const contrastCache = new Map<number, number>();

function computeMinimumContrast(foreground: number, background: number, minimum: number): number {
  if (contrastRatio(foreground, background) >= minimum) return foreground;
  const black = packRgba(0, 0, 0);
  const white = packRgba(255, 255, 255);
  return contrastRatio(black, background) > contrastRatio(white, background) ? black : white;
}

/** Clamp low-contrast text so GitHub Light stays readable; cached glyphs stay colourless. */
export function ensureMinimumContrast(foreground: number, background: number, minimum = MINIMUM_CONTRAST_RATIO): number {
  if (minimum === MINIMUM_CONTRAST_RATIO && (foreground >>> 24) === 0xff && (background >>> 24) === 0xff) {
    const key = (foreground & 0xffffff) * 0x1000000 + (background & 0xffffff);
    const cached = contrastCache.get(key);
    if (cached !== undefined) return cached;
    const result = computeMinimumContrast(foreground, background, minimum);
    if (contrastCache.size >= 4096) contrastCache.clear();
    contrastCache.set(key, result);
    return result;
  }
  return computeMinimumContrast(foreground, background, minimum);
}

/**
 * Snap both edges from the same grid equation. Adjacent cells share an exact
 * device-pixel boundary even when the CSS cell advance is fractional.
 */
export function deviceCellRect(
  originX: number,
  originY: number,
  cellWidth: number,
  cellHeight: number,
  col: number,
  row: number,
  span = 1,
): NormalizedRect & { x: number; y: number; width: number; height: number } {
  const x = Math.round(originX + col * cellWidth);
  const y = Math.round(originY + row * cellHeight);
  const right = Math.round(originX + (col + span) * cellWidth);
  const bottom = Math.round(originY + (row + 1) * cellHeight);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** Grid origin in device px: padding plus half the sub-cell leftover, matching TerminalGeometry. */
export function gridOrigin(
  surfaceSize: { width: number; height: number },
  dpr: number,
  cellMetrics: { width: number; height: number },
  cols: number,
  rows: number,
): { x: number; y: number } {
  const cssWidth = surfaceSize.width / dpr;
  const cssHeight = surfaceSize.height / dpr;
  const gridWidth = cols * cellMetrics.width;
  const gridHeight = rows * cellMetrics.height;
  return {
    x: Math.round(Math.max(0, (cssWidth - gridWidth) / 2) * dpr),
    y: Math.round(Math.max(0, (cssHeight - gridHeight) / 2) * dpr),
  };
}

export function isCjkCodepoint(codepoint: number): boolean {
  if (!Number.isFinite(codepoint) || codepoint <= 0) return false;
  return (codepoint >= 0x3000 && codepoint <= 0x303f)
    || (codepoint >= 0x3400 && codepoint <= 0x4dbf)
    || (codepoint >= 0x4e00 && codepoint <= 0x9fff)
    || (codepoint >= 0xf900 && codepoint <= 0xfaff)
    || (codepoint >= 0xff00 && codepoint <= 0xffef);
}

export function cjkFontFamily(bold: boolean): string {
  return bold ? '"MiSans Terminal Bold"' : '"MiSans Terminal"';
}

export function fontString(
  fontFamily: string,
  fontSize: number,
  bold: boolean,
  italic: boolean,
  cjk: boolean | string | null,
): string {
  const size = `${fontSize}px`;
  if (typeof cjk === 'string' && cjk.length > 0) return `${italic ? 'italic ' : ''}${size} ${cjk}`;
  if (cjk === true) return `${italic ? 'italic ' : ''}${size} ${cjkFontFamily(bold)}`;
  return `${italic ? 'italic ' : ''}${bold ? '700 ' : ''}${size} ${fontFamily}`;
}

/* ------------------------------------------------------------------------- */
/* Procedural box drawing / block elements (U+2500..U+259F)                   */
/* ------------------------------------------------------------------------- */

const LIGHT = 1 / 8;
const HEAVY = 1 / 4;
const DOUBLE_STROKE = 1 / 12;
const DOUBLE_OFFSET = 1 / 8;

function rect(x: number, y: number, width: number, height: number): NormalizedRect {
  return { x, y, width, height };
}

function horizontal(thickness: number, x = 0, width = 1, centerY = 0.5): NormalizedRect {
  return rect(x, centerY - thickness / 2, width, thickness);
}

function vertical(thickness: number, y = 0, height = 1, centerX = 0.5): NormalizedRect {
  return rect(centerX - thickness / 2, y, thickness, height);
}

type Direction = 'up' | 'right' | 'down' | 'left';

function singleArms(directions: Direction[], thickness: number): NormalizedRect[] {
  const overlap = thickness / 2;
  const result: NormalizedRect[] = [];
  for (const direction of directions) {
    if (direction === 'up') result.push(vertical(thickness, 0, 0.5 + overlap));
    else if (direction === 'right') result.push(horizontal(thickness, 0.5 - overlap, 0.5 + overlap));
    else if (direction === 'down') result.push(vertical(thickness, 0.5 - overlap, 0.5 + overlap));
    else result.push(horizontal(thickness, 0, 0.5 + overlap));
  }
  return result;
}

function doubleArms(directions: Direction[]): NormalizedRect[] {
  const result: NormalizedRect[] = [];
  const low = 0.5 - DOUBLE_OFFSET;
  const high = 0.5 + DOUBLE_OFFSET;
  for (const direction of directions) {
    if (direction === 'up') {
      result.push(vertical(DOUBLE_STROKE, 0, 0.5, low), vertical(DOUBLE_STROKE, 0, 0.5, high));
    } else if (direction === 'right') {
      result.push(horizontal(DOUBLE_STROKE, 0.5, 0.5, low), horizontal(DOUBLE_STROKE, 0.5, 0.5, high));
    } else if (direction === 'down') {
      result.push(vertical(DOUBLE_STROKE, 0.5, 0.5, low), vertical(DOUBLE_STROKE, 0.5, 0.5, high));
    } else {
      result.push(horizontal(DOUBLE_STROKE, 0, 0.5, low), horizontal(DOUBLE_STROKE, 0, 0.5, high));
    }
  }
  return result;
}

const DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

function weightedArms(encoded: string): NormalizedRect[] {
  const result: NormalizedRect[] = [];
  for (let index = 0; index < DIRECTIONS.length; index++) {
    const weight = Number(encoded[index]);
    if (weight === 0) continue;
    result.push(...singleArms([DIRECTIONS[index]!], weight === 1 ? LIGHT : HEAVY));
  }
  return result;
}

function singleDoubleArms(encoded: string): NormalizedRect[] {
  const result: NormalizedRect[] = [];
  for (let index = 0; index < DIRECTIONS.length; index++) {
    const weight = Number(encoded[index]);
    if (weight === 1) result.push(...singleArms([DIRECTIONS[index]!], LIGHT));
    else if (weight === 3) result.push(...doubleArms([DIRECTIONS[index]!]));
  }
  return result;
}

/** Per-arm U/R/D/L weights for U+250C..U+254B (0=none, 1=light, 2=heavy). */
const MIXED_SINGLE_BOX_ARMS = [
  '0110', '0210', '0120', '0220', '0011', '0012', '0021', '0022',
  '1100', '1200', '2100', '2200', '1001', '1002', '2001', '2002',
  '1110', '1210', '2110', '1120', '2120', '2210', '1220', '2220',
  '1011', '1012', '2011', '1021', '2021', '2012', '1022', '2022',
  '0111', '0112', '0211', '0212', '0121', '0122', '0221', '0222',
  '1101', '1102', '1201', '1202', '2101', '2102', '2201', '2202',
  '1111', '1112', '1211', '1212', '2111', '1121', '2121', '2112',
  '2211', '1122', '1221', '2212', '1222', '2122', '2221', '2222',
];

/** Per-arm U/R/D/L styles for U+2552..U+256C (1=single, 3=double). */
const SINGLE_DOUBLE_BOX_ARMS = [
  '0310', '0130', '0330', '0013', '0031', '0033',
  '1300', '3100', '3300', '1003', '3001', '3003',
  '1310', '3130', '3330', '1013', '3031', '3033',
  '0313', '0131', '0333', '1303', '3101', '3303',
  '1313', '3131', '3333',
];

function dashed(horizontalAxis: boolean, heavy: boolean, segments: number): NormalizedRect[] {
  const thickness = heavy ? HEAVY : LIGHT;
  const gap = 1 / (segments * 3);
  const length = (1 - gap * (segments - 1)) / segments;
  return Array.from({ length: segments }, (_, index) => {
    const offset = index * (length + gap);
    return horizontalAxis ? horizontal(thickness, offset, length) : vertical(thickness, offset, length);
  });
}

const STEP_COUNT = 8;

function staircase(descending: boolean, thickness = LIGHT): NormalizedRect[] {
  const step = 1 / STEP_COUNT;
  return Array.from({ length: STEP_COUNT }, (_, index) => {
    const x = descending ? 1 - (index + 1) * step : index * step;
    return rect(x, index * step, step, Math.max(step, thickness));
  });
}

function emitBoxDrawing(codepoint: number): NormalizedRect[] {
  if (codepoint <= 0x2503) {
    const horizontalAxis = codepoint <= 0x2501;
    const thickness = codepoint % 2 === 0 ? LIGHT : HEAVY;
    return [horizontalAxis ? horizontal(thickness) : vertical(thickness)];
  }
  if (codepoint >= 0x2504 && codepoint <= 0x250b) {
    const offset = codepoint - 0x2504;
    return dashed(offset < 4, offset % 2 === 1, offset < 4 ? (offset < 2 ? 3 : 4) : offset < 6 ? 3 : 4);
  }
  if (codepoint >= 0x250c && codepoint <= 0x254b) {
    return weightedArms(MIXED_SINGLE_BOX_ARMS[codepoint - 0x250c]!);
  }
  if (codepoint >= 0x254c && codepoint <= 0x254f) {
    const offset = codepoint - 0x254c;
    return dashed(offset < 2, offset % 2 === 1, 2);
  }
  if (codepoint === 0x2550) {
    return [horizontal(DOUBLE_STROKE, 0, 1, 0.5 - DOUBLE_OFFSET), horizontal(DOUBLE_STROKE, 0, 1, 0.5 + DOUBLE_OFFSET)];
  }
  if (codepoint === 0x2551) {
    return [vertical(DOUBLE_STROKE, 0, 1, 0.5 - DOUBLE_OFFSET), vertical(DOUBLE_STROKE, 0, 1, 0.5 + DOUBLE_OFFSET)];
  }
  if (codepoint >= 0x2552 && codepoint <= 0x256c) {
    return singleDoubleArms(SINGLE_DOUBLE_BOX_ARMS[codepoint - 0x2552]!);
  }
  if (codepoint >= 0x256d && codepoint <= 0x2570) {
    const arcs: Direction[][] = [
      ['down', 'right'],
      ['down', 'left'],
      ['up', 'left'],
      ['up', 'right'],
    ];
    return singleArms(arcs[codepoint - 0x256d]!, LIGHT);
  }
  if (codepoint >= 0x2571 && codepoint <= 0x2573) {
    if (codepoint === 0x2571) return staircase(true);
    if (codepoint === 0x2572) return staircase(false);
    return [...staircase(true), ...staircase(false)];
  }
  const halfLines: Direction[][] = [
    ['left'], ['up'], ['right'], ['down'],
    ['left'], ['up'], ['right'], ['down'],
    ['left', 'right'], ['up', 'down'], ['left', 'right'], ['up', 'down'],
  ];
  const offset = codepoint - 0x2574;
  return singleArms(halfLines[offset]!, offset >= 4 ? HEAVY : LIGHT);
}

function shadedBlock(level: number): NormalizedRect[] {
  const result: NormalizedRect[] = [];
  const unit = 1 / 4;
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      const rank = (row * 3 + column * 5) % 4;
      if (rank < level) result.push(rect(column * unit, row * unit, unit / 2, unit / 2));
    }
  }
  return result;
}

function emitBlockElement(codepoint: number): NormalizedRect[] {
  if (codepoint === 0x2580) return [rect(0, 0, 1, 0.5)];
  if (codepoint >= 0x2581 && codepoint <= 0x2588) {
    const height = (codepoint - 0x2580) / 8;
    return [rect(0, 1 - height, 1, height)];
  }
  if (codepoint >= 0x2589 && codepoint <= 0x258f) {
    return [rect(0, 0, (0x2590 - codepoint) / 8, 1)];
  }
  if (codepoint === 0x2590) return [rect(0.5, 0, 0.5, 1)];
  if (codepoint >= 0x2591 && codepoint <= 0x2593) return shadedBlock(codepoint - 0x2590);
  if (codepoint === 0x2594) return [rect(0, 0, 1, 1 / 8)];
  if (codepoint === 0x2595) return [rect(7 / 8, 0, 1 / 8, 1)];
  const quadrantMasks = [
    0b0100, 0b1000, 0b0001, 0b1101, 0b1001,
    0b0111, 0b1011, 0b0010, 0b0110, 0b1110,
  ];
  const mask = quadrantMasks[codepoint - 0x2596] ?? 0;
  const quadrants = [
    rect(0, 0, 0.5, 0.5),
    rect(0.5, 0, 0.5, 0.5),
    rect(0, 0.5, 0.5, 0.5),
    rect(0.5, 0.5, 0.5, 0.5),
  ];
  return quadrants.filter((_, index) => (mask & (1 << index)) !== 0);
}

/**
 * Rectangles for TUI box/block characters in cell-local normalised space.
 * `null` means the codepoint should be rasterised as text instead.
 */
export function emitProceduralShape(codepoint: number): NormalizedRect[] | null {
  if (codepoint >= 0x2500 && codepoint <= 0x257f) return emitBoxDrawing(codepoint);
  if (codepoint >= 0x2580 && codepoint <= 0x259f) return emitBlockElement(codepoint);
  return null;
}

function snapBlockRects(shapes: NormalizedRect[], x: number, y: number, width: number, height: number): NormalizedRect[] {
  return shapes.map(shape => {
    const x0 = Math.round(x + shape.x * width);
    const x1 = Math.round(x + (shape.x + shape.width) * width);
    const y0 = Math.round(y + shape.y * height);
    const y1 = Math.round(y + (shape.y + shape.height) * height);
    return rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  });
}

/**
 * Centre a stroke within `[origin, origin + span)` while aligning even-width
 * strokes (`2px`, `4px`) to even absolute device pixels. On 1x displays where
 * 2x supersampling downscales 2:1, an odd-aligned 2px stroke splits across two
 * half-gray CSS pixels instead of one crisp full-contrast line.
 */
function alignStrokeOffset(origin: number, span: number, stroke: number): number {
  const raw = Math.floor((span - stroke) / 2);
  if (stroke < 2 || stroke % 2 !== 0) return raw;
  if (((origin + raw) & 1) === 0) return raw;
  if (raw > 0) return raw - 1;
  if (raw + 1 + stroke <= span) return raw + 1;
  return raw;
}

function emitWeightedBoxDeviceRects(
  encoded: string,
  x: number,
  y: number,
  width: number,
  height: number,
  light: number,
  heavy: number,
): NormalizedRect[] {
  const weights = [Number(encoded[0]), Number(encoded[1]), Number(encoded[2]), Number(encoded[3])];
  const strokeFor = (w: number) => (w === 2 ? heavy : w === 1 ? light : 0);
  const up = strokeFor(weights[0]!);
  const right = strokeFor(weights[1]!);
  const down = strokeFor(weights[2]!);
  const left = strokeFor(weights[3]!);
  const vMax = Math.max(up, down);
  const hMax = Math.max(left, right);
  const centerV = vMax > 0 ? vMax : hMax;
  const centerH = hMax > 0 ? hMax : vMax;
  const vx0 = alignStrokeOffset(x, width, centerV);
  const vx1 = vx0 + centerV;
  const hy0 = alignStrokeOffset(y, height, centerH);
  const hy1 = hy0 + centerH;
  const result: NormalizedRect[] = [];
  if (up > 0) result.push(rect(x + alignStrokeOffset(x, width, up), y, up, hy1));
  if (down > 0) result.push(rect(x + alignStrokeOffset(x, width, down), y + hy0, down, height - hy0));
  if (left > 0) result.push(rect(x, y + alignStrokeOffset(y, height, left), vx1, left));
  if (right > 0) result.push(rect(x + vx0, y + alignStrokeOffset(y, height, right), width - vx0, right));
  return result;
}

function emitSingleDoubleDeviceRects(
  encoded: string,
  x: number,
  y: number,
  width: number,
  height: number,
  light: number,
  dblStroke: number,
  dblGap: number,
): NormalizedRect[] {
  const u = Number(encoded[0]);
  const r = Number(encoded[1]);
  const d = Number(encoded[2]);
  const l = Number(encoded[3]);
  const dblSpan = dblStroke * 2 + dblGap;
  const dxLow = Math.floor((width - dblSpan) / 2);
  const dxHigh = dxLow + dblStroke + dblGap;
  const dyLow = Math.floor((height - dblSpan) / 2);
  const dyHigh = dyLow + dblStroke + dblGap;
  const vx0 = alignStrokeOffset(x, width, light);
  const vx1 = vx0 + light;
  const hy0 = alignStrokeOffset(y, height, light);
  const hy1 = hy0 + light;
  const vLeft = u === 3 || d === 3 ? dxLow : vx0;
  const vRight = u === 3 || d === 3 ? dxHigh + dblStroke : vx1;
  const hTop = l === 3 || r === 3 ? dyLow : hy0;
  const hBot = l === 3 || r === 3 ? dyHigh + dblStroke : hy1;
  const result: NormalizedRect[] = [];
  if (u === 1) result.push(rect(x + vx0, y, light, hBot));
  else if (u === 3) {
    result.push(rect(x + dxLow, y, dblStroke, l === 3 ? dyLow + dblStroke : hBot));
    result.push(rect(x + dxHigh, y, dblStroke, r === 3 ? dyLow + dblStroke : hBot));
  }
  if (d === 1) result.push(rect(x + vx0, y + hTop, light, height - hTop));
  else if (d === 3) {
    const lowStart = l === 3 ? dyHigh : hTop;
    const highStart = r === 3 ? dyHigh : hTop;
    result.push(rect(x + dxLow, y + lowStart, dblStroke, height - lowStart));
    result.push(rect(x + dxHigh, y + highStart, dblStroke, height - highStart));
  }
  if (l === 1) result.push(rect(x, y + hy0, vRight, light));
  else if (l === 3) {
    result.push(rect(x, y + dyLow, u === 3 ? dxLow + dblStroke : vRight, dblStroke));
    result.push(rect(x, y + dyHigh, d === 3 ? dxLow + dblStroke : vRight, dblStroke));
  }
  if (r === 1) result.push(rect(x + vLeft, y + hy0, width - vLeft, light));
  else if (r === 3) {
    const lowStart = u === 3 ? dxHigh : vLeft;
    const highStart = d === 3 ? dxHigh : vLeft;
    result.push(rect(x + lowStart, y + dyLow, width - lowStart, dblStroke));
    result.push(rect(x + highStart, y + dyHigh, width - highStart, dblStroke));
  }
  return result;
}

function emitDashedDeviceRects(
  horizontalAxis: boolean,
  stroke: number,
  segments: number,
  x: number,
  y: number,
  width: number,
  height: number,
): NormalizedRect[] {
  const gap = 1 / (segments * 3);
  const length = (1 - gap * (segments - 1)) / segments;
  const cy = y + alignStrokeOffset(y, height, stroke);
  const cx = x + alignStrokeOffset(x, width, stroke);
  return Array.from({ length: segments }, (_, index) => {
    const start = index * (length + gap);
    if (horizontalAxis) {
      const x0 = Math.round(x + start * width);
      const x1 = Math.round(x + (start + length) * width);
      return rect(x0, cy, Math.max(1, x1 - x0), stroke);
    }
    const y0 = Math.round(y + start * height);
    const y1 = Math.round(y + (start + length) * height);
    return rect(cx, y0, stroke, Math.max(1, y1 - y0));
  });
}

/**
 * Pixel-aligned device-space rectangles for TUI box/block characters.
 *
 * Horizontal and vertical box strokes share the exact same device-pixel width
 * (derived from cell width, independent of the ~2:1 cell aspect ratio), and
 * corner arms terminate flush on the orthogonal stroke boundary with zero
 * overhang or seam.
 */
export function emitProceduralDeviceRects(
  codepoint: number,
  x: number,
  y: number,
  width: number,
  height: number,
): NormalizedRect[] | null {
  if (codepoint >= 0x2580 && codepoint <= 0x259f) {
    return snapBlockRects(emitBlockElement(codepoint), x, y, width, height);
  }
  if (codepoint < 0x2500 || codepoint > 0x257f) return null;
  const light = Math.max(1, Math.round(width / 8));
  const heavy = Math.max(light + 1, light * 2);
  const dblStroke = Math.max(1, Math.round(width / 12));
  const dblGap = Math.max(1, light);
  if (codepoint <= 0x2503) {
    const stroke = codepoint % 2 === 0 ? light : heavy;
    if (codepoint <= 0x2501) return [rect(x, y + alignStrokeOffset(y, height, stroke), width, stroke)];
    return [rect(x + alignStrokeOffset(x, width, stroke), y, stroke, height)];
  }
  if (codepoint >= 0x2504 && codepoint <= 0x250b) {
    const offset = codepoint - 0x2504;
    const stroke = offset % 2 === 1 ? heavy : light;
    const horizontalAxis = offset < 4;
    const segments = offset < 4 ? (offset < 2 ? 3 : 4) : offset < 6 ? 3 : 4;
    return emitDashedDeviceRects(horizontalAxis, stroke, segments, x, y, width, height);
  }
  if (codepoint >= 0x250c && codepoint <= 0x254b) {
    return emitWeightedBoxDeviceRects(MIXED_SINGLE_BOX_ARMS[codepoint - 0x250c]!, x, y, width, height, light, heavy);
  }
  if (codepoint >= 0x254c && codepoint <= 0x254f) {
    const offset = codepoint - 0x254c;
    return emitDashedDeviceRects(offset < 2, offset % 2 === 1 ? heavy : light, 2, x, y, width, height);
  }
  if (codepoint === 0x2550) {
    const span = dblStroke * 2 + dblGap;
    const dyLow = Math.floor((height - span) / 2);
    return [
      rect(x, y + dyLow, width, dblStroke),
      rect(x, y + dyLow + dblStroke + dblGap, width, dblStroke),
    ];
  }
  if (codepoint === 0x2551) {
    const span = dblStroke * 2 + dblGap;
    const dxLow = Math.floor((width - span) / 2);
    return [
      rect(x + dxLow, y, dblStroke, height),
      rect(x + dxLow + dblStroke + dblGap, y, dblStroke, height),
    ];
  }
  if (codepoint >= 0x2552 && codepoint <= 0x256c) {
    return emitSingleDoubleDeviceRects(
      SINGLE_DOUBLE_BOX_ARMS[codepoint - 0x2552]!,
      x,
      y,
      width,
      height,
      light,
      dblStroke,
      dblGap,
    );
  }
  if (codepoint >= 0x256d && codepoint <= 0x2570) {
    const arcEncodings = ['0110', '0011', '1001', '1100'];
    return emitWeightedBoxDeviceRects(arcEncodings[codepoint - 0x256d]!, x, y, width, height, light, heavy);
  }
  if (codepoint >= 0x2571 && codepoint <= 0x2573) {
    return snapBlockRects(emitBoxDrawing(codepoint), x, y, width, height);
  }
  const halfEncodings = [
    '0001', '1000', '0100', '0010',
    '0002', '2000', '0200', '0020',
    '0201', '1020', '0102', '2010',
  ];
  return emitWeightedBoxDeviceRects(halfEncodings[codepoint - 0x2574]!, x, y, width, height, light, heavy);
}

/* ------------------------------------------------------------------------- */
/* Context-loss watchdog                                                     */
/* ------------------------------------------------------------------------- */

export interface ContextLossController {
  lost(): void;
  restored(): void;
  /** Restoration failed: keep the watchdog armed for the next render retry. */
  restoreFailed(): void;
  dispose(): void;
  readonly waiting: boolean;
}

export function createContextLossController(options: {
  onFatalFailure(reason: string): void;
  timeoutMs?: number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}): ContextLossController {
  const timeoutMs = options.timeoutMs ?? WEBGL2_CONTEXT_LOSS_TIMEOUT_MS;
  const schedule = options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clear = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as never));
  let handle: unknown;
  let waiting = false;
  const arm = () => {
    if (handle !== undefined) clear(handle);
    waiting = true;
    handle = schedule(() => {
      handle = undefined;
      waiting = false;
      options.onFatalFailure(
        `WebGL2 context did not recover within ${timeoutMs}ms; remount the terminal to use the Canvas fallback.`,
      );
    }, timeoutMs);
  };
  return {
    lost() {
      arm();
    },
    restored() {
      if (handle !== undefined) clear(handle);
      handle = undefined;
      waiting = false;
    },
    restoreFailed() {
      arm();
    },
    dispose() {
      if (handle !== undefined) clear(handle);
      handle = undefined;
      waiting = false;
    },
    get waiting() {
      return waiting;
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Glyph atlas                                                               */
/* ------------------------------------------------------------------------- */

export interface RasterCanvas {
  width: number;
  height: number;
  getContext(type: '2d', options?: CanvasRenderingContext2DSettings): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
}

interface RasterizedGlyph {
  pixels: Uint8Array;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  colored: boolean;
}

interface GlyphPlacement {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  colored: boolean;
}

interface GlyphRequest {
  text: string;
  bold: boolean;
  italic: boolean;
  span: number;
  cjk: boolean;
}

interface AtlasUpdate {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: Uint8Array;
}

interface AtlasPage {
  shelfX: number;
  shelfY: number;
  shelfHeight: number;
}

const COLOR_GLYPH_PATTERN = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}]|\uFE0F|\u200D/u;

/** Emoji / pictographs / multi-codepoint graphemes may be intrinsically coloured. */
export function mayHaveColorGlyph(text: string): boolean {
  return text.length > 1 || COLOR_GLYPH_PATTERN.test(text);
}

export class GlyphCache {
  readonly pageSize: number;
  readonly pages: AtlasPage[] = [];
  readonly entries = new Map<string, GlyphPlacement>();
  readonly misses = new Set<string>();
  readonly updates: AtlasUpdate[] = [];
  /** Single-codepoint fast path (numeric key) so hot row rebuilds skip string keys. */
  private readonly fastEntries = new Map<number, GlyphPlacement | null>();
  private readonly rasterPool = new Map<string, { canvas: RasterCanvas; context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D }>();
  private readonly providedSurface?: { canvas: RasterCanvas; context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D };
  private fontFamily: string;
  private metrics: RendererCellMetrics;
  private dpr: number;

  constructor(
    fontFamily: string,
    private readonly fontSize: number,
    metrics: RendererCellMetrics,
    dpr: number,
    private readonly cjkCalibration: boolean,
    private readonly maxPages: number,
    pageSize: number,
    private readonly resolveCjkFont?: (text: string, bold: boolean) => string | null,
    rasterSurface?: { canvas: RasterCanvas; context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D },
  ) {
    this.fontFamily = fontFamily;
    this.metrics = { ...metrics };
    this.dpr = dpr;
    this.pageSize = pageSize;
    if (rasterSurface) {
      this.providedSurface = rasterSurface;
      return;
    }
    if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') {
      throw new Error('Glyph rasterization needs OffscreenCanvas or a document');
    }
  }

  setFontFamily(fontFamily: string): void {
    this.fontFamily = fontFamily;
  }

  updateMetrics(metrics: RendererCellMetrics, dpr: number): void {
    this.metrics = { ...metrics };
    this.dpr = dpr;
    this.clear();
    this.rasterPool.clear();
  }

  clear(): void {
    this.entries.clear();
    this.misses.clear();
    this.fastEntries.clear();
    this.updates.length = 0;
    this.pages.length = 0;
  }

  get(request: GlyphRequest): GlyphPlacement | null | 'overflow' {
    return this.getGlyph(request.text, request.bold, request.italic, request.span, request.cjk);
  }

  getGlyph(text: string, bold: boolean, italic: boolean, span: number, cjk: boolean): GlyphPlacement | null | 'overflow' {
    if (text.length === 0) return null;
    const styleBits = (span << 3) | (bold ? 4 : 0) | (italic ? 2 : 0) | (cjk ? 1 : 0);
    let fastKey = -1;
    if (text.length === 1) {
      fastKey = text.charCodeAt(0) * 32 + styleBits;
    } else if (text.length === 2) {
      const high = text.charCodeAt(0);
      const low = text.charCodeAt(1);
      if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
        fastKey = ((high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000) * 32 + styleBits;
      }
    }
    if (fastKey >= 0 && this.fastEntries.has(fastKey)) return this.fastEntries.get(fastKey)!;
    const key = `${span}|${bold ? 1 : 0}${italic ? 1 : 0}${cjk ? 1 : 0}|${text.length}|${text}`;
    const cached = this.entries.get(key);
    if (cached) {
      if (fastKey >= 0) this.fastEntries.set(fastKey, cached);
      return cached;
    }
    if (this.misses.has(key)) {
      if (fastKey >= 0) this.fastEntries.set(fastKey, null);
      return null;
    }
    const cjkFont = cjk && this.cjkCalibration
      ? (this.resolveCjkFont ? this.resolveCjkFont(text, bold) : true)
      : false;
    const rasterized = this.rasterize(text, bold, italic, span, cjkFont);
    if (!rasterized) {
      this.misses.add(key);
      if (fastKey >= 0) this.fastEntries.set(fastKey, null);
      return null;
    }
    const placement = this.allocate(rasterized);
    if (placement === 'overflow') return 'overflow';
    if (!placement) {
      this.misses.add(key);
      if (fastKey >= 0) this.fastEntries.set(fastKey, null);
      return null;
    }
    this.entries.set(key, placement);
    if (fastKey >= 0) this.fastEntries.set(fastKey, placement);
    this.updates.push({
      page: placement.page,
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      pixels: rasterized.pixels,
    });
    return placement;
  }

  /** Drop only the glyphs selected by the predicate; unrelated atlas entries stay. */
  invalidate(predicate: (codepoint: number) => boolean): boolean {
    let removed = false;
    const matches = (key: string): boolean => {
      let index = 0;
      for (let pipe = 0; pipe < 3; pipe++) {
        index = key.indexOf('|', index);
        if (index < 0) return false;
        index += 1;
      }
      const text = key.slice(index);
      for (const char of text) {
        const codepoint = char.codePointAt(0);
        if (codepoint !== undefined && predicate(codepoint)) return true;
      }
      return false;
    };
    for (const key of this.entries.keys()) {
      if (matches(key)) {
        this.entries.delete(key);
        removed = true;
      }
    }
    for (const key of this.misses) {
      if (matches(key)) {
        this.misses.delete(key);
        removed = true;
      }
    }
    for (const key of this.fastEntries.keys()) {
      if (predicate(Math.floor(key / 32))) {
        this.fastEntries.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  drainUpdates(): AtlasUpdate[] {
    return this.updates.splice(0);
  }

  private rasterize(
    text: string,
    bold: boolean,
    italic: boolean,
    span: number,
    cjkFont: boolean | string | null,
  ): RasterizedGlyph | null {
    const dpr = this.dpr;
    const padding = Math.ceil(this.fontSize * dpr * 0.25);
    const width = Math.max(1, Math.ceil(this.metrics.width * span * dpr) + padding * 2);
    const height = Math.max(1, Math.ceil(this.metrics.height * dpr) + padding * 2);
    const poolKey = `${width}x${height}`;
    let surface = this.rasterPool.get(poolKey);
    if (!surface) {
      if (this.providedSurface) {
        this.rasterPool.clear();
        const canvas = this.providedSurface.canvas;
        canvas.width = width;
        canvas.height = height;
        surface = { canvas, context: this.providedSurface.context };
      } else {
        if (this.rasterPool.size >= 16) {
          const oldest = this.rasterPool.keys().next().value;
          if (oldest !== undefined) this.rasterPool.delete(oldest);
        }
        const canvas = typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(width, height) as unknown as RasterCanvas
          : document.createElement('canvas') as unknown as RasterCanvas;
        if (typeof OffscreenCanvas === 'undefined') {
          canvas.width = width;
          canvas.height = height;
        }
        const context = canvas.getContext('2d', { alpha: true, willReadFrequently: true });
        if (!context) throw new Error('Failed to get a 2D context for glyph rasterization');
        surface = { canvas, context };
      }
      this.rasterPool.set(poolKey, surface);
    } else {
      surface.context.clearRect(0, 0, width, height);
    }
    const context = surface.context;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillStyle = '#ffffff';
    context.font = fontString(this.fontFamily, this.fontSize * dpr, bold, italic, cjkFont);
    const baseline = padding + this.metrics.baseline * dpr;
    context.fillText(text, padding, baseline);
    const image = context.getImageData(0, 0, width, height).data;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (image[(y * width + x) * 4 + 3] === 0) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const croppedWidth = maxX - minX + 1;
    const croppedHeight = maxY - minY + 1;
    const pixels = new Uint8Array(croppedWidth * croppedHeight * 4);
    let colored = false;
    for (let y = 0; y < croppedHeight; y++) {
      const sourceRow = (minY + y) * width;
      for (let x = 0; x < croppedWidth; x++) {
        const source = (sourceRow + minX + x) * 4;
        const target = (y * croppedWidth + x) * 4;
        const r = image[source]!;
        const g = image[source + 1]!;
        const b = image[source + 2]!;
        const a = image[source + 3]!;
        pixels[target] = r;
        pixels[target + 1] = g;
        pixels[target + 2] = b;
        pixels[target + 3] = a;
        if (a > 0 && (r !== 255 || g !== 255 || b !== 255)) colored = true;
      }
    }
    if (!colored && mayHaveColorGlyph(text)) {
      // Probe with green: colour fonts ignore fillStyle, monochrome masks follow it. Only
      // glyphs that could be intrinsically coloured pay for the second fill + readback.
      context.clearRect(0, 0, width, height);
      context.fillStyle = '#00ff00';
      context.fillText(text, padding, baseline);
      const probe = context.getImageData(0, 0, width, height).data;
      colored = true;
      for (let y = minY; y <= maxY && colored; y++) {
        for (let x = minX; x <= maxX; x++) {
          const source = (y * width + x) * 4;
          if (image[source] !== probe[source] || image[source + 1] !== probe[source + 1] || image[source + 2] !== probe[source + 2]) {
            colored = false;
            break;
          }
        }
      }
    }
    if (!colored) {
      for (let index = 0; index < pixels.length; index += 4) {
        pixels[index] = 255;
        pixels[index + 1] = 255;
        pixels[index + 2] = 255;
      }
    }
    return {
      pixels,
      width: croppedWidth,
      height: croppedHeight,
      offsetX: minX - padding,
      offsetY: minY - padding,
      colored,
    };
  }

  private allocate(glyph: RasterizedGlyph): GlyphPlacement | null | 'overflow' {
    const padding = 1;
    const width = glyph.width + padding * 2;
    const height = glyph.height + padding * 2;
    if (width > this.pageSize || height > this.pageSize) return null;
    for (let index = 0; index < this.pages.length; index++) {
      const placement = this.tryPack(index, width, height, padding, glyph);
      if (placement) return placement;
    }
    if (this.pages.length >= this.maxPages) return 'overflow';
    this.pages.push({ shelfX: 0, shelfY: 0, shelfHeight: 0 });
    return this.tryPack(this.pages.length - 1, width, height, padding, glyph) ?? 'overflow';
  }

  private tryPack(pageIndex: number, width: number, height: number, padding: number, glyph: RasterizedGlyph): GlyphPlacement | null {
    const page = this.pages[pageIndex]!;
    if (page.shelfX + width > this.pageSize) {
      page.shelfY += page.shelfHeight;
      page.shelfX = 0;
      page.shelfHeight = 0;
    }
    if (page.shelfY + height > this.pageSize) return null;
    const x = page.shelfX + padding;
    const y = page.shelfY + padding;
    page.shelfX += width;
    page.shelfHeight = Math.max(page.shelfHeight, height);
    return {
      page: pageIndex,
      x,
      y,
      width: glyph.width,
      height: glyph.height,
      offsetX: glyph.offsetX,
      offsetY: glyph.offsetY,
      u0: x / this.pageSize,
      v0: y / this.pageSize,
      u1: (x + glyph.width) / this.pageSize,
      v1: (y + glyph.height) / this.pageSize,
      colored: glyph.colored,
    };
  }
}

/* ------------------------------------------------------------------------- */
/* Instanced batches                                                         */
/* ------------------------------------------------------------------------- */

class StagingBuffer {
  buffer = new ArrayBuffer(4096);
  u8 = new Uint8Array(this.buffer);

  ensure(bytes: number): void {
    if (this.buffer.byteLength >= bytes) return;
    let capacity = this.buffer.byteLength;
    while (capacity < bytes) capacity *= 2;
    const buffer = new ArrayBuffer(capacity);
    new Uint8Array(buffer).set(this.u8);
    this.buffer = buffer;
    this.u8 = new Uint8Array(buffer);
  }

  slice(bytes: number): Uint8Array {
    return new Uint8Array(this.buffer, 0, bytes);
  }
}

class RowRects {
  private f32: Float32Array;
  private u32: Uint32Array;
  u8: Uint8Array;
  count = 0;

  constructor() {
    const buffer = new ArrayBuffer(RECT_STRIDE * 16);
    this.f32 = new Float32Array(buffer);
    this.u32 = new Uint32Array(buffer);
    this.u8 = new Uint8Array(buffer);
  }

  reset(): void {
    this.count = 0;
  }

  get bytes(): number {
    return this.count * RECT_STRIDE;
  }

  private ensure(extra: number): void {
    const needed = (this.count + extra) * RECT_WORDS;
    if (needed <= this.u32.length) return;
    let capacity = this.u32.length * 2;
    while (capacity < needed) capacity *= 2;
    const buffer = new ArrayBuffer(capacity * 4);
    const f32 = new Float32Array(buffer);
    const u32 = new Uint32Array(buffer);
    u32.set(this.u32.subarray(0, this.count * RECT_WORDS));
    this.f32 = f32;
    this.u32 = u32;
    this.u8 = new Uint8Array(buffer);
  }

  push(x: number, y: number, width: number, height: number, color: number, radius = 0): void {
    this.ensure(1);
    const offset = this.count * RECT_WORDS;
    this.f32[offset] = x;
    this.f32[offset + 1] = y;
    this.f32[offset + 2] = width;
    this.f32[offset + 3] = height;
    this.f32[offset + 4] = radius;
    this.u32[offset + 5] = color;
    this.count += 1;
  }
}

class RowGlyphs {
  private f32: Float32Array;
  private u32: Uint32Array;
  u8: Uint8Array;
  count = 0;

  constructor() {
    const buffer = new ArrayBuffer(GLYPH_STRIDE * 16);
    this.f32 = new Float32Array(buffer);
    this.u32 = new Uint32Array(buffer);
    this.u8 = new Uint8Array(buffer);
  }

  reset(): void {
    this.count = 0;
  }

  get bytes(): number {
    return this.count * GLYPH_STRIDE;
  }

  private ensure(extra: number): void {
    const needed = (this.count + extra) * GLYPH_WORDS;
    if (needed <= this.u32.length) return;
    let capacity = this.u32.length * 2;
    while (capacity < needed) capacity *= 2;
    const buffer = new ArrayBuffer(capacity * 4);
    const f32 = new Float32Array(buffer);
    const u32 = new Uint32Array(buffer);
    u32.set(this.u32.subarray(0, this.count * GLYPH_WORDS));
    this.f32 = f32;
    this.u32 = u32;
    this.u8 = new Uint8Array(buffer);
  }

  push(
    x: number,
    y: number,
    width: number,
    height: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    color: number,
    meta: number,
  ): void {
    this.ensure(1);
    const offset = this.count * GLYPH_WORDS;
    this.f32[offset] = x;
    this.f32[offset + 1] = y;
    this.f32[offset + 2] = width;
    this.f32[offset + 3] = height;
    this.f32[offset + 4] = u0;
    this.f32[offset + 5] = v0;
    this.f32[offset + 6] = u1;
    this.f32[offset + 7] = v1;
    this.u32[offset + 8] = color;
    this.u32[offset + 9] = meta;
    this.count += 1;
  }
}

interface RowCache {
  bg: RowRects;
  fg: RowRects;
  glyphs: RowGlyphs;
}

function createRowCache(): RowCache {
  return { bg: new RowRects(), fg: new RowRects(), glyphs: new RowGlyphs() };
}

/* ------------------------------------------------------------------------- */
/* Shaders                                                                   */
/* ------------------------------------------------------------------------- */

const QUAD_VERTEX = `
  vec2 corner(int id) {
    if (id == 0) return vec2(0.0, 0.0);
    if (id == 1) return vec2(1.0, 0.0);
    if (id == 2) return vec2(0.0, 1.0);
    return vec2(1.0, 1.0);
  }
`;

const COLOR_GLSL = `
  vec4 unpackColor(uint value) {
    return vec4(
      float(value & 255u),
      float((value >> 8u) & 255u),
      float((value >> 16u) & 255u),
      float((value >> 24u) & 255u)
    ) / 255.0;
  }
`;

const RECT_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec4 a_rect;
  layout(location = 1) in float a_radius;
  layout(location = 2) in uint a_color;
  uniform vec2 u_surface;
  flat out uint v_color;
  out vec2 v_local;
  flat out vec2 v_size;
  flat out float v_radius;
  ${QUAD_VERTEX}
  void main() {
    vec2 c = corner(gl_VertexID);
    vec2 p = a_rect.xy + c * a_rect.zw;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_color = a_color;
    v_local = c;
    v_size = a_rect.zw;
    v_radius = a_radius;
  }
`;

const RECT_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  flat in uint v_color;
  in vec2 v_local;
  flat in vec2 v_size;
  flat in float v_radius;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    vec4 color = unpackColor(v_color);
    vec2 halfSize = v_size * 0.5;
    float radius = min(v_radius, min(halfSize.x, halfSize.y));
    vec2 point = v_local * v_size;
    vec2 q = abs(point - halfSize) - (halfSize - vec2(radius));
    float distanceToEdge = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
    float coverage = radius <= 0.0 ? 1.0 : 1.0 - smoothstep(-0.5, 0.5, distanceToEdge);
    outColor = vec4(color.rgb * color.a * coverage, color.a * coverage);
  }
`;

const GLYPH_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec4 a_rect;
  layout(location = 1) in vec4 a_uv;
  layout(location = 2) in uint a_color;
  layout(location = 3) in uint a_meta;
  uniform vec2 u_surface;
  out vec2 v_uv;
  flat out uint v_color;
  flat out uint v_meta;
  ${QUAD_VERTEX}
  void main() {
    vec2 c = corner(gl_VertexID);
    vec2 p = a_rect.xy + c * a_rect.zw;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_uv = mix(a_uv.xy, a_uv.zw, c);
    v_color = a_color;
    v_meta = a_meta;
  }
`;

const GLYPH_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  uniform highp sampler2DArray u_atlas;
  in vec2 v_uv;
  flat in uint v_color;
  flat in uint v_meta;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    uint page = v_meta & 65535u;
    bool colored = (v_meta & 65536u) != 0u;
    vec4 sampleColor = texture(u_atlas, vec3(v_uv, float(page)));
    vec4 foreground = unpackColor(v_color);
    float alpha = sampleColor.a * foreground.a;
    vec3 rgb = colored ? sampleColor.rgb * alpha : foreground.rgb * alpha;
    outColor = vec4(rgb, alpha);
  }
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2 failed to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? 'unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error('WebGL2 failed to create program');
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? 'unknown program link error';
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

interface SelectionState {
  active: boolean;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

interface HoverState {
  active: boolean;
  hyperlinkId: number;
  hasRange: boolean;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

const ASCII_TEXT: string[] = Array.from({ length: 128 }, (_, index) => String.fromCharCode(index));

/* ------------------------------------------------------------------------- */
/* Renderer                                                                  */
/* ------------------------------------------------------------------------- */

export class WorkerWebGl2Renderer {
  readonly canvas: RendererCanvas;
  readonly gl: WebGL2RenderingContext;
  private cellMetrics: RendererCellMetrics;
  private surfaceSize: { width: number; height: number };
  private dpr: number;
  private readonly glyphs: GlyphCache;
  private rectProgram?: WebGLProgram;
  private glyphProgram?: WebGLProgram;
  private rectVao?: WebGLVertexArrayObject;
  private glyphVao?: WebGLVertexArrayObject;
  private rectBuffer?: WebGLBuffer;
  private glyphBuffer?: WebGLBuffer;
  private atlasTexture?: WebGLTexture;
  private readonly pageSize: number;
  private readonly maxPages: number;
  private readonly contextLoss: ContextLossController;
  private readonly bgStaging = new StagingBuffer();
  private readonly fgStaging = new StagingBuffer();
  private readonly glyphStaging = new StagingBuffer();
  private rectSurfaceLocation: WebGLUniformLocation | null = null;
  private glyphSurfaceLocation: WebGLUniformLocation | null = null;
  private glyphAtlasLocation: WebGLUniformLocation | null = null;
  private contextLost = false;
  private restorationFailed = false;
  private restoreNeedsFrame = true;
  private disposed = false;
  private currentDefaultBackground: number;
  private currentDefaultForeground: number;
  private cursorAccent: number;
  private selectionBackground: number;
  private selectionForeground: number;
  private lastCols = -1;
  private lastRows = -1;
  private allRowsDirty = true;
  private rowCaches: RowCache[] = [];
  private rowDirty = new Uint8Array(0);
  private rowBgBytes = 0;
  private rowBgCount = 0;
  private rowFgBytes = 0;
  private rowFgCount = 0;
  private rowGlyphBytes = 0;
  private rowGlyphCount = 0;
  private readonly cursorBg = new RowRects();
  private readonly cursorFg = new RowRects();
  private readonly cursorGlyphs = new RowGlyphs();
  private readonly lastSelection: SelectionState = {
    active: false,
    startRow: 0,
    startCol: 0,
    endRow: -1,
    endCol: 0,
  };
  private readonly lastHover: HoverState = {
    active: false,
    hyperlinkId: 0,
    hasRange: false,
    startRow: 0,
    startCol: 0,
    endRow: -1,
    endCol: 0,
  };
  private selActive = false;
  private selStartRow = 0;
  private selStartCol = 0;
  private selEndRow = -1;
  private selEndCol = 0;
  private hoverActive = false;
  private hoverHyperlinkId = 0;
  private hoverHasRange = false;
  private hoverStartRow = 0;
  private hoverStartCol = 0;
  private hoverEndRow = -1;
  private hoverEndCol = 0;
  private lastCursorX = 0;
  private lastCursorY = 0;
  private lastCursorVisible = false;
  private lastCursorBlinking = false;
  private lastCursorVisualStyle = -1;
  private lastCursorBlinkOn = true;
  private lastCursorWideTail = false;
  private lastCursorColor = -1;

  constructor(canvas: RendererCanvas, options: RendererOptions) {
    this.canvas = canvas;
    this.cellMetrics = { ...options.cellMetrics };
    this.surfaceSize = { ...options.surfaceSize };
    this.dpr = options.dpr;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is unavailable');
    this.gl = gl;
    try {
      // Chromium supports wide-gamut buffers; everything else keeps sRGB.
      (gl as WebGL2RenderingContext & { drawingBufferColorSpace?: string }).drawingBufferColorSpace = 'display-p3';
    } catch {
      // Older engines throw on the setter; sRGB remains correct there.
    }
    this.maxPages = Math.max(1, Math.min(ATLAS_PAGES, Number(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)) || 1));
    this.pageSize = Math.min(ATLAS_PAGE_SIZE, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || ATLAS_PAGE_SIZE);
    this.glyphs = new GlyphCache(
      options.fontFamily,
      options.fontSize,
      this.cellMetrics,
      this.dpr,
      options.cjkCalibration,
      this.maxPages,
      this.pageSize,
      options.resolveCjkFont,
    );
    this.currentDefaultBackground = parseCssColor(options.theme.background);
    this.currentDefaultForeground = parseCssColor(options.theme.foreground);
    this.cursorAccent = parseCssColor(options.theme.cursorAccent);
    this.selectionBackground = parseCssColor(options.theme.selectionBackground);
    this.selectionForeground = parseCssColor(options.theme.selectionForeground);
    this.contextLoss = createContextLossController({
      onFatalFailure: reason => options.onFatalFailure?.(reason),
      timeoutMs: options.contextLossTimeoutMs,
      setTimeout: options.setTimeout,
      clearTimeout: options.clearTimeout,
    });
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.createResources();
    this.resize({ surfaceSize: this.surfaceSize, dpr: this.dpr, cellMetrics: this.cellMetrics });
  }

  private onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.contextLoss.lost();
  };

  private onContextRestored = (): void => {
    this.contextLost = false;
    try {
      this.createResources();
      this.glyphs.clear();
      this.allRowsDirty = true;
      this.restoreNeedsFrame = true;
      this.lastCursorVisualStyle = -1;
      this.restorationFailed = false;
      this.contextLoss.restored();
    } catch {
      // The browser restored the surface but resource creation failed; keep the
      // watchdog armed and retry from the next render.
      this.restorationFailed = true;
      this.contextLoss.restoreFailed();
    }
  };

  resize(input: { surfaceSize: { width: number; height: number }; dpr: number; cellMetrics: RendererCellMetrics }): void {
    this.assertLive();
    const surfaceChanged = input.surfaceSize.width !== this.surfaceSize.width
      || input.surfaceSize.height !== this.surfaceSize.height;
    const dprChanged = input.dpr !== this.dpr;
    const metricsChanged = input.cellMetrics.width !== this.cellMetrics.width
      || input.cellMetrics.height !== this.cellMetrics.height
      || input.cellMetrics.baseline !== this.cellMetrics.baseline;
    this.surfaceSize = { ...input.surfaceSize };
    this.dpr = input.dpr;
    this.cellMetrics = { ...input.cellMetrics };
    const nextWidth = Math.max(1, Math.round(this.surfaceSize.width));
    const nextHeight = Math.max(1, Math.round(this.surfaceSize.height));
    const canvasChanged = this.canvas.width !== nextWidth || this.canvas.height !== nextHeight;
    if (this.canvas.width !== nextWidth) this.canvas.width = nextWidth;
    if (this.canvas.height !== nextHeight) this.canvas.height = nextHeight;
    if (this.canvas.style) {
      const cssWidth = `${this.surfaceSize.width / this.dpr}px`;
      const cssHeight = `${this.surfaceSize.height / this.dpr}px`;
      if (this.canvas.style.width !== cssWidth) this.canvas.style.width = cssWidth;
      if (this.canvas.style.height !== cssHeight) this.canvas.style.height = cssHeight;
    }
    if (canvasChanged || surfaceChanged || dprChanged) {
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    // Only font metrics/dpr invalidate glyph rasterisation; viewport-only
    // resizes keep the atlas and its raster canvases.
    if (dprChanged || metricsChanged) {
      this.glyphs.updateMetrics(this.cellMetrics, this.dpr);
    }
    if (surfaceChanged || dprChanged || metricsChanged || canvasChanged) {
      this.allRowsDirty = true;
      this.restoreNeedsFrame = true;
    }
  }

  /** Switch the base font stack without throwing away unrelated glyph entries. */
  setFontFamily(fontFamily: string): void {
    this.glyphs.setFontFamily(fontFamily);
    this.allRowsDirty = true;
    this.restoreNeedsFrame = true;
  }

  /** Drop only glyphs matching a predicate (e.g. freshly loaded MiSans/Nerd ranges). */
  invalidateGlyphs(predicate: (codepoint: number) => boolean): void {
    this.glyphs.invalidate(predicate);
    this.allRowsDirty = true;
    this.restoreNeedsFrame = true;
  }

  /** Paint one snapshot. Returns false when the frame carried no visible change. */
  render(frame: RenderFrame): boolean {
    this.assertLive();
    if (this.contextLost) return false;
    if (this.restorationFailed) {
      try {
        this.createResources();
        this.glyphs.clear();
        this.allRowsDirty = true;
        this.restoreNeedsFrame = true;
        this.restorationFailed = false;
        this.contextLoss.restored();
      } catch {
        return false;
      }
    }
    const rows = frame.rows;
    const cols = frame.cols;
    if (rows !== this.lastRows || cols !== this.lastCols) {
      this.lastRows = rows;
      this.lastCols = cols;
      this.allRowsDirty = true;
      this.restoreNeedsFrame = true;
    }
    const defaultBg = frame.defaultBackground;
    const defaultFg = frame.defaultForeground;
    if (defaultBg !== this.currentDefaultBackground || defaultFg !== this.currentDefaultForeground) {
      this.currentDefaultBackground = defaultBg;
      this.currentDefaultForeground = defaultFg;
      this.allRowsDirty = true;
    }
    this.ensureRowCapacity(rows);
    const rowDirty = this.rowDirty;
    rowDirty.fill(0);
    let anyRowDirty = false;
    if (this.allRowsDirty || frame.fullRedraw || frame.dirtyLevel === 'full') {
      rowDirty.fill(1);
      anyRowDirty = true;
    } else {
      for (let row = 0; row < rows; row++) {
        if (frame.dirtyRows[row]) {
          rowDirty[row] = 1;
          anyRowDirty = true;
        }
      }
    }
    if (this.markSelectionRows(frame.selection, rowDirty, rows)) anyRowDirty = true;
    if (this.markHoverRows(frame.hoverLink, rowDirty, rows)) anyRowDirty = true;
    const cursor = frame.cursor;
    const cursorColor = frame.cursorColor;
    const cursorChanged = cursor.x !== this.lastCursorX
      || cursor.y !== this.lastCursorY
      || cursor.visible !== this.lastCursorVisible
      || cursor.blinking !== this.lastCursorBlinking
      || cursor.visualStyle !== this.lastCursorVisualStyle
      || cursor.wideTail !== this.lastCursorWideTail
      || frame.cursorBlinkOn !== this.lastCursorBlinkOn
      || cursorColor !== this.lastCursorColor;
    const needsPaint = anyRowDirty
      || cursorChanged
      || this.restoreNeedsFrame
      || frame.dirtyLevel === 'partial'
      || frame.dirtyLevel === 'cursor'
      || frame.dirtyLevel === 'full';
    if (!needsPaint) return false;

    const cellWidth = this.cellMetrics.width * this.dpr;
    const cellHeight = this.cellMetrics.height * this.dpr;
    const baseline = this.cellMetrics.baseline * this.dpr;
    const origin = gridOrigin(this.surfaceSize, this.dpr, this.cellMetrics, frame.cols, frame.rows);
    this.prepareSelection(frame.selection);
    this.prepareHover(frame.hoverLink);

    let overflow = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      overflow = false;
      for (let row = 0; row < rows; row++) {
        if (!rowDirty[row]) continue;
        if (this.buildRow(frame, row, origin.x, origin.y, cellWidth, cellHeight, baseline, defaultBg)) {
          overflow = true;
          break;
        }
      }
      if (!overflow) break;
      if (attempt === 0) {
        this.glyphs.clear();
        rowDirty.fill(1);
        anyRowDirty = true;
      }
    }
    if (anyRowDirty) this.assembleRowStaging(rows);
    this.buildCursorOverlay(frame, origin.x, origin.y, cellWidth, cellHeight, baseline);
    this.drawFrameStaged(defaultBg, origin.x, origin.y, frame.cols, frame.rows, cellWidth, cellHeight);

    this.lastCursorX = cursor.x;
    this.lastCursorY = cursor.y;
    this.lastCursorVisible = cursor.visible;
    this.lastCursorBlinking = cursor.blinking;
    this.lastCursorVisualStyle = cursor.visualStyle;
    this.lastCursorWideTail = cursor.wideTail;
    this.lastCursorBlinkOn = frame.cursorBlinkOn;
    this.lastCursorColor = cursorColor;
    this.allRowsDirty = false;
    this.restoreNeedsFrame = false;
    return true;
  }

  private ensureRowCapacity(rows: number): void {
    if (this.rowCaches.length < rows) {
      while (this.rowCaches.length < rows) this.rowCaches.push(createRowCache());
    } else if (this.rowCaches.length > rows) {
      this.rowCaches.length = rows;
    }
    if (this.rowDirty.length !== rows) this.rowDirty = new Uint8Array(rows);
  }

  private markRangeRows(startRow: number, endRow: number, rowDirty: Uint8Array, rows: number): void {
    const from = Math.max(0, startRow);
    const to = Math.min(rows - 1, endRow);
    if (from > to) return;
    rowDirty.fill(1, from, to + 1);
  }

  private markSelectionRows(range: SelectionRange | null, rowDirty: Uint8Array, rows: number): boolean {
    let active = false;
    let startRow = 0;
    let startCol = 0;
    let endRow = -1;
    let endCol = 0;
    if (range) {
      active = true;
      const { anchor, focus } = range;
      if (anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)) {
        startRow = anchor.row;
        startCol = anchor.column;
        endRow = focus.row;
        endCol = focus.column;
      } else {
        startRow = focus.row;
        startCol = focus.column;
        endRow = anchor.row;
        endCol = anchor.column;
      }
    }
    const last = this.lastSelection;
    const changed = active !== last.active
      || (active && (startRow !== last.startRow || startCol !== last.startCol || endRow !== last.endRow || endCol !== last.endCol));
    if (!changed) return false;
    if (last.active) this.markRangeRows(last.startRow, last.endRow, rowDirty, rows);
    if (active) this.markRangeRows(startRow, endRow, rowDirty, rows);
    last.active = active;
    last.startRow = startRow;
    last.startCol = startCol;
    last.endRow = endRow;
    last.endCol = endCol;
    return true;
  }

  private markHoverRows(
    hover: { hyperlinkId: number; range: SelectionRange | null } | null,
    rowDirty: Uint8Array,
    rows: number,
  ): boolean {
    let active = false;
    let hyperlinkId = 0;
    let hasRange = false;
    let startRow = 0;
    let startCol = 0;
    let endRow = -1;
    let endCol = 0;
    if (hover) {
      active = true;
      hyperlinkId = hover.hyperlinkId;
      if (hover.range) {
        hasRange = true;
        const { anchor, focus } = hover.range;
        if (anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)) {
          startRow = anchor.row;
          startCol = anchor.column;
          endRow = focus.row;
          endCol = focus.column;
        } else {
          startRow = focus.row;
          startCol = focus.column;
          endRow = anchor.row;
          endCol = anchor.column;
        }
      }
    }
    const last = this.lastHover;
    const changed = active !== last.active
      || (active && (hyperlinkId !== last.hyperlinkId
        || hasRange !== last.hasRange
        || (hasRange && (startRow !== last.startRow || startCol !== last.startCol || endRow !== last.endRow || endCol !== last.endCol))));
    if (!changed) return false;
    if (last.active && last.hasRange) this.markRangeRows(last.startRow, last.endRow, rowDirty, rows);
    if (active && hasRange) this.markRangeRows(startRow, endRow, rowDirty, rows);
    // The SoA hyperlink id is a boolean (0/1); a hovered hyperlink can underline
    // matching cells on any row.
    if ((last.active && last.hyperlinkId !== 0) || (active && hyperlinkId !== 0)) rowDirty.fill(1);
    last.active = active;
    last.hyperlinkId = hyperlinkId;
    last.hasRange = hasRange;
    last.startRow = startRow;
    last.startCol = startCol;
    last.endRow = endRow;
    last.endCol = endCol;
    return true;
  }

  private prepareSelection(range: SelectionRange | null): void {
    if (!range) {
      this.selActive = false;
      return;
    }
    this.selActive = true;
    const { anchor, focus } = range;
    if (anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)) {
      this.selStartRow = anchor.row;
      this.selStartCol = anchor.column;
      this.selEndRow = focus.row;
      this.selEndCol = focus.column;
    } else {
      this.selStartRow = focus.row;
      this.selStartCol = focus.column;
      this.selEndRow = anchor.row;
      this.selEndCol = anchor.column;
    }
  }

  private prepareHover(hover: { hyperlinkId: number; range: SelectionRange | null } | null): void {
    if (!hover) {
      this.hoverActive = false;
      return;
    }
    this.hoverActive = true;
    this.hoverHyperlinkId = hover.hyperlinkId;
    if (!hover.range) {
      this.hoverHasRange = false;
      return;
    }
    this.hoverHasRange = true;
    const { anchor, focus } = hover.range;
    if (anchor.row < focus.row || (anchor.row === focus.row && anchor.column <= focus.column)) {
      this.hoverStartRow = anchor.row;
      this.hoverStartCol = anchor.column;
      this.hoverEndRow = focus.row;
      this.hoverEndCol = focus.column;
    } else {
      this.hoverStartRow = focus.row;
      this.hoverStartCol = focus.column;
      this.hoverEndRow = anchor.row;
      this.hoverEndCol = anchor.column;
    }
  }

  private isSelected(row: number, col: number): boolean {
    if (!this.selActive || row < this.selStartRow || row > this.selEndRow) return false;
    if (this.selStartRow === this.selEndRow) return col >= this.selStartCol && col <= this.selEndCol;
    if (row === this.selStartRow) return col >= this.selStartCol;
    if (row === this.selEndRow) return col <= this.selEndCol;
    return true;
  }

  private isHovered(row: number, col: number, cellHyperlink: number): boolean {
    if (!this.hoverActive) return false;
    if (cellHyperlink !== 0 && this.hoverHyperlinkId !== 0 && cellHyperlink === this.hoverHyperlinkId) return true;
    if (!this.hoverHasRange || row < this.hoverStartRow || row > this.hoverEndRow) return false;
    if (this.hoverStartRow === this.hoverEndRow) return col >= this.hoverStartCol && col <= this.hoverEndCol;
    if (row === this.hoverStartRow) return col >= this.hoverStartCol;
    if (row === this.hoverEndRow) return col <= this.hoverEndCol;
    return true;
  }

  private cellTextFor(frame: RenderFrame, index: number, codepoint: number): string {
    if (codepoint < 128) return ASCII_TEXT[codepoint]!;
    if (frame.graphemeLengths[index] === 0) {
      return codepoint < 0x10000 ? String.fromCharCode(codepoint) : String.fromCodePoint(codepoint);
    }
    return frame.cellText(index);
  }

  private buildRow(
    frame: RenderFrame,
    row: number,
    originX: number,
    originY: number,
    cellWidth: number,
    cellHeight: number,
    baseline: number,
    defaultBg: number,
  ): boolean {
    const cache = this.rowCaches[row]!;
    cache.bg.reset();
    cache.fg.reset();
    cache.glyphs.reset();
    const cols = frame.cols;
    const base = row * cols;
    const y = Math.round(originY + row * cellHeight);
    const bottom = Math.round(originY + (row + 1) * cellHeight);
    const height = Math.max(1, bottom - y);
    const thickness = Math.max(1, Math.round(this.dpr));
    const selectionRadius = Math.round(2 * this.dpr);
    const underlineOffset = baseline + 2 * this.dpr;
    const hoverLineOffset = Math.round(y + underlineOffset);
    for (let col = 0; col < cols; col++) {
      const index = base + col;
      const widthFlag = frame.widths[index]!;
      if (widthFlag === 0) continue;
      const span = widthFlag === 2 ? 2 : 1;
      const x = Math.round(originX + col * cellWidth);
      const right = Math.round(originX + (col + span) * cellWidth);
      const width = Math.max(1, right - x);
      const selected = this.isSelected(row, col);
      let foreground = frame.foregrounds[index]!;
      let background = frame.backgrounds[index]!;
      const flags = frame.styles[index]!;
      if ((flags & CellFlags.INVERSE) !== 0) {
        const swap = foreground;
        foreground = background;
        background = swap;
      }
      if (selected) {
        foreground = this.selectionForeground;
        background = this.selectionBackground;
      }
      if (background !== defaultBg || selected) {
        cache.bg.push(x, y, width, height, background, selected ? selectionRadius : 0);
      }
      const codepoint = frame.codepoints[index]!;
      const invisible = (flags & CellFlags.INVISIBLE) !== 0;
      const blank = codepoint === 0 || codepoint === 32;
      const hasDecoration = (flags & (CellFlags.UNDERLINE | CellFlags.STRIKETHROUGH | OVERLINE_FLAG)) !== 0;
      const hovered = !invisible && this.isHovered(row, col, frame.hyperlinks[index]!);
      if (blank && !hasDecoration && !selected) {
        if (hovered) {
          const lineY = Math.min(y + height - thickness, hoverLineOffset);
          cache.fg.push(x, lineY, width, thickness, LINK_COLOR);
        }
        continue;
      }
      foreground = ensureMinimumContrast(foreground, background);
      if ((flags & CellFlags.FAINT) !== 0) foreground = withAlpha(foreground, 128);
      if (!invisible && !blank) {
        const procedural = codepoint >= 0x2500 && codepoint <= 0x259f
          ? emitProceduralDeviceRects(codepoint, x, y, width, height)
          : null;
        if (procedural) {
          for (let shapeIndex = 0; shapeIndex < procedural.length; shapeIndex++) {
            const shape = procedural[shapeIndex]!;
            cache.fg.push(shape.x, shape.y, shape.width, shape.height, foreground);
          }
        } else {
          const text = this.cellTextFor(frame, index, codepoint);
          const bold = (flags & CellFlags.BOLD) !== 0;
          const italic = (flags & CellFlags.ITALIC) !== 0;
          const placement = this.glyphs.getGlyph(text, bold, italic, span, isCjkCodepoint(codepoint));
          if (placement === 'overflow') return true;
          if (placement) {
            cache.glyphs.push(
              x + placement.offsetX,
              y + placement.offsetY,
              placement.width,
              placement.height,
              placement.u0,
              placement.v0,
              placement.u1,
              placement.v1,
              foreground,
              placement.page | (placement.colored ? 0x10000 : 0),
            );
          }
        }
      }
      if (!invisible && (flags & CellFlags.UNDERLINE) !== 0) {
        const kind = frame.underlineStyleAt ? frame.underlineStyleAt(row, col) : 1;
        pushUnderline(cache.fg, x, y, width, height, baseline, thickness, kind, foreground, this.dpr);
      }
      if (!invisible && (flags & CellFlags.STRIKETHROUGH) !== 0) {
        cache.fg.push(x, Math.round(y + height / 2), width, thickness, foreground);
      }
      if (!invisible && (flags & OVERLINE_FLAG) !== 0) {
        cache.fg.push(x, y, width, thickness, foreground);
      }
      if (hovered) {
        const lineY = Math.min(y + height - thickness, hoverLineOffset);
        cache.fg.push(x, lineY, width, thickness, LINK_COLOR);
      }
    }
    return false;
  }

  private buildCursorOverlay(
    frame: RenderFrame,
    originX: number,
    originY: number,
    cellWidth: number,
    cellHeight: number,
    baseline: number,
  ): void {
    this.cursorBg.reset();
    this.cursorFg.reset();
    this.cursorGlyphs.reset();
    const cursor = frame.cursor;
    const visible = cursor.visible && (!cursor.blinking || frame.cursorBlinkOn);
    if (!visible) return;
    const cols = frame.cols;
    const rows = frame.rows;
    if (cols <= 0 || rows <= 0) return;
    const col = cursor.wideTail && cursor.x > 0 ? cursor.x - 1 : cursor.x;
    const row = cursor.y;
    if (col < 0 || col >= cols || row < 0 || row >= rows) return;
    const base = row * cols;
    const widthFlag = frame.widths[base + col]!;
    const span = widthFlag === 2 ? 2 : 1;
    const x = Math.round(originX + col * cellWidth);
    const right = Math.round(originX + (col + span) * cellWidth);
    const y = Math.round(originY + row * cellHeight);
    const bottom = Math.round(originY + (row + 1) * cellHeight);
    const width = Math.max(1, right - x);
    const height = Math.max(1, bottom - y);
    const cursorBgColor = frame.cursorColor;
    const cursorAccent = ensureMinimumContrast(this.cursorAccent, cursorBgColor);
    const thickness = Math.max(1, Math.round(this.dpr));
    if (cursor.visualStyle === CursorVisualStyle.BLOCK) {
      this.cursorBg.push(x, y, width, height, cursorBgColor, 0);
      const index = base + col;
      const flags = frame.styles[index]!;
      const codepoint = frame.codepoints[index]!;
      const invisible = (flags & CellFlags.INVISIBLE) !== 0;
      if (!invisible && codepoint !== 0 && codepoint !== 32) {
        const procedural = codepoint >= 0x2500 && codepoint <= 0x259f
          ? emitProceduralDeviceRects(codepoint, x, y, width, height)
          : null;
        if (procedural) {
          for (let shapeIndex = 0; shapeIndex < procedural.length; shapeIndex++) {
            const shape = procedural[shapeIndex]!;
            this.cursorFg.push(shape.x, shape.y, shape.width, shape.height, cursorAccent);
          }
        } else {
          const text = this.cellTextFor(frame, index, codepoint);
          const placement = this.glyphs.getGlyph(
            text,
            (flags & CellFlags.BOLD) !== 0,
            (flags & CellFlags.ITALIC) !== 0,
            span,
            isCjkCodepoint(codepoint),
          );
          if (placement && placement !== 'overflow') {
            this.cursorGlyphs.push(
              x + placement.offsetX,
              y + placement.offsetY,
              placement.width,
              placement.height,
              placement.u0,
              placement.v0,
              placement.u1,
              placement.v1,
              cursorAccent,
              placement.page | (placement.colored ? 0x10000 : 0),
            );
          }
        }
      }
      if (!invisible && (flags & CellFlags.UNDERLINE) !== 0) {
        const kind = frame.underlineStyleAt ? frame.underlineStyleAt(row, col) : 1;
        pushUnderline(this.cursorFg, x, y, width, height, baseline, thickness, kind, cursorAccent, this.dpr);
      }
      if (!invisible && (flags & CellFlags.STRIKETHROUGH) !== 0) {
        this.cursorFg.push(x, Math.round(y + height / 2), width, thickness, cursorAccent);
      }
      if (!invisible && (flags & OVERLINE_FLAG) !== 0) {
        this.cursorFg.push(x, y, width, thickness, cursorAccent);
      }
      return;
    }
    if (cursor.visualStyle === CursorVisualStyle.UNDERLINE) {
      const lineHeight = Math.max(Math.round(2 * this.dpr), Math.floor(height * 0.15));
      this.cursorFg.push(x, y + height - lineHeight, width, lineHeight, cursorBgColor);
    } else if (cursor.visualStyle === CursorVisualStyle.BLOCK_HOLLOW) {
      this.cursorFg.push(x, y, width, thickness, cursorBgColor);
      this.cursorFg.push(x, y + height - thickness, width, thickness, cursorBgColor);
      this.cursorFg.push(x, y, thickness, height, cursorBgColor);
      this.cursorFg.push(x + width - thickness, y, thickness, height, cursorBgColor);
    } else {
      const barWidth = Math.max(Math.round(2 * this.dpr), Math.floor(width * 0.15));
      this.cursorFg.push(x, y, barWidth, height, cursorBgColor);
    }
  }

  private assembleRowStaging(rows: number): void {
    let bgBytes = 0;
    let bgCount = 0;
    let fgBytes = 0;
    let fgCount = 0;
    let glyphBytes = 0;
    let glyphCount = 0;
    for (let row = 0; row < rows; row++) {
      const cache = this.rowCaches[row]!;
      bgBytes += cache.bg.bytes;
      bgCount += cache.bg.count;
      fgBytes += cache.fg.bytes;
      fgCount += cache.fg.count;
      glyphBytes += cache.glyphs.bytes;
      glyphCount += cache.glyphs.count;
    }
    this.bgStaging.ensure(bgBytes);
    this.fgStaging.ensure(fgBytes);
    this.glyphStaging.ensure(glyphBytes);
    let bgOffset = 0;
    let fgOffset = 0;
    let glyphOffset = 0;
    for (let row = 0; row < rows; row++) {
      const cache = this.rowCaches[row]!;
      const bgLen = cache.bg.bytes;
      if (bgLen > 0) {
        this.bgStaging.u8.set(cache.bg.u8.subarray(0, bgLen), bgOffset);
        bgOffset += bgLen;
      }
      const fgLen = cache.fg.bytes;
      if (fgLen > 0) {
        this.fgStaging.u8.set(cache.fg.u8.subarray(0, fgLen), fgOffset);
        fgOffset += fgLen;
      }
      const glyphLen = cache.glyphs.bytes;
      if (glyphLen > 0) {
        this.glyphStaging.u8.set(cache.glyphs.u8.subarray(0, glyphLen), glyphOffset);
        glyphOffset += glyphLen;
      }
    }
    this.rowBgBytes = bgBytes;
    this.rowBgCount = bgCount;
    this.rowFgBytes = fgBytes;
    this.rowFgCount = fgCount;
    this.rowGlyphBytes = glyphBytes;
    this.rowGlyphCount = glyphCount;
  }

  private drawFrameStaged(
    defaultBackground: number,
    originX: number,
    originY: number,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): void {
    const gl = this.gl;
    if (this.glyphs.updates.length > 0) this.uploadAtlas(this.glyphs.drainUpdates());
    const surfaceWidth = Math.max(1, Math.round(this.surfaceSize.width));
    const surfaceHeight = Math.max(1, Math.round(this.surfaceSize.height));
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    const [r, g, b] = unpackRgba(defaultBackground);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(r / 255, g / 255, b / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const gridRight = Math.round(originX + cols * cellWidth);
    const gridBottom = Math.round(originY + rows * cellHeight);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(originX, surfaceHeight - gridBottom, Math.max(0, gridRight - originX), Math.max(0, gridBottom - originY));
    this.drawRectsStaged(this.bgStaging.slice(this.rowBgBytes), this.rowBgCount, surfaceWidth, surfaceHeight);
    this.drawGlyphsStaged(this.glyphStaging.slice(this.rowGlyphBytes), this.rowGlyphCount, surfaceWidth, surfaceHeight);
    this.drawRectsStaged(this.fgStaging.slice(this.rowFgBytes), this.rowFgCount, surfaceWidth, surfaceHeight);
    this.drawRectsStaged(this.cursorBg.u8.subarray(0, this.cursorBg.bytes), this.cursorBg.count, surfaceWidth, surfaceHeight);
    this.drawGlyphsStaged(this.cursorGlyphs.u8.subarray(0, this.cursorGlyphs.bytes), this.cursorGlyphs.count, surfaceWidth, surfaceHeight);
    this.drawRectsStaged(this.cursorFg.u8.subarray(0, this.cursorFg.bytes), this.cursorFg.count, surfaceWidth, surfaceHeight);
    gl.disable(gl.SCISSOR_TEST);
  }

  private uploadAtlas(updates: AtlasUpdate[]): void {
    if (updates.length === 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture ?? null);
    for (const update of updates) {
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        update.x,
        update.y,
        update.page,
        update.width,
        update.height,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        update.pixels,
      );
    }
  }

  private drawRectsStaged(data: Uint8Array, count: number, surfaceWidth: number, surfaceHeight: number): void {
    if (count === 0 || data.byteLength === 0) return;
    const gl = this.gl;
    gl.useProgram(this.rectProgram ?? null);
    gl.uniform2f(this.rectSurfaceLocation, surfaceWidth, surfaceHeight);
    gl.bindVertexArray(this.rectVao ?? null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rectBuffer ?? null);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  private drawGlyphsStaged(data: Uint8Array, count: number, surfaceWidth: number, surfaceHeight: number): void {
    if (count === 0 || data.byteLength === 0) return;
    const gl = this.gl;
    gl.useProgram(this.glyphProgram ?? null);
    gl.uniform2f(this.glyphSurfaceLocation, surfaceWidth, surfaceHeight);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture ?? null);
    gl.uniform1i(this.glyphAtlasLocation, 0);
    gl.bindVertexArray(this.glyphVao ?? null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuffer ?? null);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  private createResources(): void {
    const gl = this.gl;
    this.deleteResources();
    this.rectProgram = createProgram(gl, RECT_VERTEX, RECT_FRAGMENT);
    this.glyphProgram = createProgram(gl, GLYPH_VERTEX, GLYPH_FRAGMENT);
    this.rectBuffer = gl.createBuffer() ?? undefined;
    this.glyphBuffer = gl.createBuffer() ?? undefined;
    this.rectVao = gl.createVertexArray() ?? undefined;
    this.glyphVao = gl.createVertexArray() ?? undefined;
    this.atlasTexture = gl.createTexture() ?? undefined;
    if (!this.rectBuffer || !this.glyphBuffer || !this.rectVao || !this.glyphVao || !this.atlasTexture) {
      throw new Error('WebGL2 failed to allocate renderer resources');
    }
    this.rectSurfaceLocation = gl.getUniformLocation(this.rectProgram, 'u_surface');
    this.glyphSurfaceLocation = gl.getUniformLocation(this.glyphProgram, 'u_surface');
    this.glyphAtlasLocation = gl.getUniformLocation(this.glyphProgram, 'u_atlas');
    gl.bindVertexArray(this.rectVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rectBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, RECT_STRIDE, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, RECT_STRIDE, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, RECT_STRIDE, 20);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(this.glyphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, GLYPH_STRIDE, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, GLYPH_STRIDE, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, GLYPH_STRIDE, 32);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, GLYPH_STRIDE, 36);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, this.pageSize, this.pageSize, this.maxPages);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  private deleteResources(): void {
    const gl = this.gl;
    if (this.rectProgram) gl.deleteProgram(this.rectProgram);
    if (this.glyphProgram) gl.deleteProgram(this.glyphProgram);
    if (this.rectVao) gl.deleteVertexArray(this.rectVao);
    if (this.glyphVao) gl.deleteVertexArray(this.glyphVao);
    if (this.rectBuffer) gl.deleteBuffer(this.rectBuffer);
    if (this.glyphBuffer) gl.deleteBuffer(this.glyphBuffer);
    if (this.atlasTexture) gl.deleteTexture(this.atlasTexture);
    this.rectProgram = undefined;
    this.glyphProgram = undefined;
    this.rectVao = undefined;
    this.glyphVao = undefined;
    this.rectBuffer = undefined;
    this.glyphBuffer = undefined;
    this.atlasTexture = undefined;
    this.rectSurfaceLocation = null;
    this.glyphSurfaceLocation = null;
    this.glyphAtlasLocation = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.contextLoss.dispose();
    this.deleteResources();
    this.glyphs.clear();
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WorkerWebGl2Renderer used after dispose()');
  }
}

/** Underline decorations for the five SGR kinds. */
export function pushUnderline(
  batch: { push(x: number, y: number, width: number, height: number, color: number): void },
  x: number,
  y: number,
  width: number,
  height: number,
  baseline: number,
  thickness: number,
  kind: number,
  color: number,
  dpr: number,
): void {
  const lineY = Math.min(y + height - thickness, Math.round(y + baseline + 2 * dpr));
  if (kind === 2) {
    batch.push(x, lineY - thickness * 2, width, thickness, color);
    batch.push(x, lineY, width, thickness, color);
    return;
  }
  if (kind === 3) {
    // Curly: four short slanted segments approximated with axis-aligned steps.
    const segments = 8;
    const segment = Math.max(1, Math.floor(width / segments));
    for (let index = 0; index < segments; index++) {
      const offset = index % 2 === 0 ? 0 : thickness;
      batch.push(x + index * segment, lineY - offset, segment, thickness, color);
    }
    return;
  }
  if (kind === 4) {
    const dot = Math.max(1, Math.round(dpr));
    for (let offset = 0; offset < width; offset += dot * 2) batch.push(x + offset, lineY, Math.min(dot, width - offset), thickness, color);
    return;
  }
  if (kind === 5) {
    const dash = Math.max(2, Math.round(4 * dpr));
    for (let offset = 0; offset < width; offset += dash * 2) batch.push(x + offset, lineY, Math.min(dash, width - offset), thickness, color);
    return;
  }
  batch.push(x, lineY, width, thickness, color);
}

export type { GlyphPlacement };
