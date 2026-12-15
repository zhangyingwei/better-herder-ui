/**
 * Struct-of-arrays frame consumed by the worker renderer and selection/link
 * helpers. Its shape matches the library's `RenderState.updateInto` writer
 * contract, which is not re-exported from `@gkoreli/ghostty-vt-js`.
 */
import type { SelectionRange } from './protocol';

export type FrameDirtyLevel = 'none' | 'cursor' | 'partial' | 'full';

export interface RenderFrameCursor {
  x: number;
  y: number;
  visible: boolean;
  hasValue: boolean;
  blinking: boolean;
  visualStyle: number;
  wideTail: boolean;
}

/** Packed little-endian RGBA with alpha 0xff, matching `webgl2-renderer.packRgba`. */
export function packFrameColor(r: number, g: number, b: number): number {
  return (r | (g << 8) | (b << 16) | 0xff000000) >>> 0;
}

export interface RenderFrameWriter {
  ensureSize(cols: number, rows: number): boolean;
  beginWrite(fullRedraw: boolean, hasChanges?: boolean): void;
  readonly codepoints: Uint32Array;
  readonly widths: Uint8Array;
  readonly foregrounds: Uint32Array;
  readonly backgrounds: Uint32Array;
  readonly styles: Uint16Array;
  readonly hyperlinks: Uint8Array;
  readonly graphemeOffsets: Uint32Array;
  readonly graphemeLengths: Uint16Array;
  readonly dirtyRows: Uint8Array;
  defaultForeground: number;
  defaultBackground: number;
  cursorColor: number;
  cursor: { x: number; y: number; visible: boolean };
  setGrapheme(cellIndex: number, codepoints: Uint32Array, sourceOffset?: number, length?: number): void;
  endWrite(): void;
}

export class RenderFrame implements RenderFrameWriter {
  cols = 0;
  rows = 0;
  fullRedraw = true;
  dirtyLevel: FrameDirtyLevel = 'full';
  codepoints = new Uint32Array(0);
  widths = new Uint8Array(0);
  foregrounds = new Uint32Array(0);
  backgrounds = new Uint32Array(0);
  styles = new Uint16Array(0);
  hyperlinks = new Uint8Array(0);
  graphemeOffsets = new Uint32Array(0);
  graphemeLengths = new Uint16Array(0);
  dirtyRows = new Uint8Array(0);
  graphemeCodepoints = new Uint32Array(64);
  graphemeCount = 0;
  private graphemeScratch = new Uint32Array(64);
  private compactAfterWrite = false;
  defaultForeground = packFrameColor(212, 212, 212);
  defaultBackground = packFrameColor(0, 0, 0);
  cursorColor = packFrameColor(255, 255, 255);
  private readonly cursorState: RenderFrameCursor = {
    x: 0,
    y: 0,
    visible: false,
    hasValue: false,
    blinking: false,
    visualStyle: 1,
    wideTail: false,
  };
  selection: SelectionRange | null = null;
  hoverLink: { hyperlinkId: number; range: SelectionRange | null } | null = null;
  cursorBlinkOn = true;
  underlineStyleAt?: (row: number, col: number) => number;

  get cursor(): RenderFrameCursor {
    return this.cursorState;
  }

  /** `updateInto` assigns `{x, y, visible}`; keep overlay fields on the stable object. */
  set cursor(value: { x: number; y: number; visible: boolean }) {
    this.cursorState.x = value.x;
    this.cursorState.y = value.y;
    this.cursorState.visible = value.visible;
  }

  /** Resize the arrays; geometry changes invalidate all cells. */
  ensureSize(cols: number, rows: number): boolean {
    if (!Number.isInteger(cols) || cols < 0 || !Number.isInteger(rows) || rows < 0) {
      throw new RangeError('RenderFrame dimensions must be non-negative integers');
    }
    if (this.cols === cols && this.rows === rows) return false;
    this.cols = cols;
    this.rows = rows;
    const cells = cols * rows;
    this.codepoints = new Uint32Array(cells);
    this.widths = new Uint8Array(cells);
    this.widths.fill(1);
    this.foregrounds = new Uint32Array(cells);
    this.backgrounds = new Uint32Array(cells);
    this.styles = new Uint16Array(cells);
    this.hyperlinks = new Uint8Array(cells);
    this.graphemeOffsets = new Uint32Array(cells);
    this.graphemeLengths = new Uint16Array(cells);
    this.dirtyRows = new Uint8Array(rows);
    this.dirtyRows.fill(1);
    this.fullRedraw = true;
    this.graphemeCount = 0;
    return true;
  }

  beginWrite(fullRedraw: boolean, hasChanges = true): void {
    this.fullRedraw = fullRedraw;
    this.dirtyRows.fill(fullRedraw ? 1 : 0);
    this.compactAfterWrite = !fullRedraw && hasChanges;
    if (fullRedraw) this.graphemeCount = 0;
  }

  endWrite(): void {
    if (this.compactAfterWrite) this.compactGraphemes();
    this.compactAfterWrite = false;
  }

  setGrapheme(cellIndex: number, codepoints: Uint32Array, sourceOffset = 0, length = codepoints.length - sourceOffset): void {
    if (length <= 1) {
      this.graphemeOffsets[cellIndex] = 0;
      this.graphemeLengths[cellIndex] = 0;
      return;
    }
    if (length > 0xffff) throw new RangeError('grapheme cluster exceeds Uint16 length capacity');
    this.ensureGraphemeCapacity(this.graphemeCount + length);
    const offset = this.graphemeCount;
    for (let index = 0; index < length; index++) {
      this.graphemeCodepoints[offset + index] = codepoints[sourceOffset + index]!;
    }
    this.graphemeOffsets[cellIndex] = offset;
    this.graphemeLengths[cellIndex] = length;
    this.graphemeCount += length;
  }

  cellText(cellIndex: number): string {
    const length = this.graphemeLengths[cellIndex]!;
    if (length === 0) {
      const codepoint = this.codepoints[cellIndex]!;
      return String.fromCodePoint(codepoint || 32);
    }
    const offset = this.graphemeOffsets[cellIndex]!;
    let result = '';
    for (let i = 0; i < length; i++) {
      result += String.fromCodePoint(this.graphemeCodepoints[offset + i]!);
    }
    return result;
  }

  private ensureGraphemeCapacity(required: number): void {
    if (required <= this.graphemeCodepoints.length) return;
    let capacity = this.graphemeCodepoints.length;
    while (capacity < required) capacity *= 2;
    const next = new Uint32Array(capacity);
    next.set(this.graphemeCodepoints.subarray(0, this.graphemeCount));
    this.graphemeCodepoints = next;
  }

  private compactGraphemes(): void {
    if (this.graphemeCount === 0) return;
    const previous = this.graphemeCodepoints;
    if (this.graphemeScratch.length < previous.length) {
      this.graphemeScratch = new Uint32Array(previous.length);
    }
    const compacted = this.graphemeScratch;
    let nextOffset = 0;
    for (let index = 0; index < this.graphemeLengths.length; index++) {
      const length = this.graphemeLengths[index]!;
      if (length === 0) continue;
      const oldOffset = this.graphemeOffsets[index]!;
      for (let codepoint = 0; codepoint < length; codepoint++) {
        compacted[nextOffset + codepoint] = previous[oldOffset + codepoint]!;
      }
      this.graphemeOffsets[index] = nextOffset;
      nextOffset += length;
    }
    this.graphemeCodepoints = compacted;
    this.graphemeScratch = previous;
    this.graphemeCount = nextOffset;
  }
}
