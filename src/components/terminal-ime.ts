import type { Terminal } from '@gkoreli/ghostty-vt-js/browser-terminal';

/**
 * The library keeps a hidden 1×1 textarea for keyboard/IME input at the
 * terminal root's origin. Browsers anchor the IME candidate window to that
 * textarea's caret, so on Windows (and any IME) the candidate panel opens at
 * the terminal's top-left instead of the cursor.
 *
 * Move the textarea to the cursor cell whenever the cursor, geometry or font
 * changes. The renderer draws the cursor at the same grid origin/cell metrics,
 * so the IME panel follows the visible cursor. The element stays hidden
 * (opacity/clip-path), so this only changes the IME anchor.
 */
type TerminalInternals = {
  open(parent: HTMLElement): void;
  textarea?: HTMLTextAreaElement;
  wasmTerm?: { getCursor(): { x: number; y: number } };
  geometry?: { canvasBox(): { gridOriginX: number; gridOriginY: number } };
  renderer?: { getMetrics(): { width: number; height: number } };
  onCursorMove(listener: () => void): unknown;
  onRender(listener: () => void): unknown;
};

let patched = false;

export function installTerminalImeAnchor(TerminalClass: typeof Terminal): void {
  if (patched) return;
  patched = true;
  const proto = TerminalClass.prototype as unknown as TerminalInternals;
  const originalOpen = proto.open;
  proto.open = function (this: TerminalInternals, parent: HTMLElement) {
    originalOpen.call(this, parent);
    const textarea = this.textarea;
    if (!textarea) return;
    let last = '';
    const update = () => {
      if (!textarea.isConnected || !this.wasmTerm || !this.geometry || !this.renderer) return;
      const cursor = this.wasmTerm.getCursor();
      const box = this.geometry.canvasBox();
      const metrics = this.renderer.getMetrics();
      const left = box.gridOriginX + cursor.x * metrics.width;
      const top = box.gridOriginY + cursor.y * metrics.height;
      const next = `${left},${top}`;
      if (next === last) return;
      last = next;
      textarea.style.left = `${left}px`;
      textarea.style.top = `${top}px`;
    };
    this.onCursorMove(update);
    this.onRender(update);
    update();
  };
}
