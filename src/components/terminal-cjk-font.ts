/**
 * The Ghostty renderer draws one cell at a time and sets a single font string
 * for the whole stack, adding `bold` for bold cells. Two Canvas behaviours
 * make the terminal's Chinese differ from the transcript:
 *
 * 1. WebKit's fallback skips later families when the first family's
 *    unicode-range excludes CJK, so Chinese can settle on PingFang instead of
 *    the MiSans alias.
 * 2. `bold` asks for weight 700, which at 14px is far heavier than the
 *    transcript's 600 and looks smeared on a 1x Canvas.
 *
 * Patch fillText for CJK cells in the desktop terminal stack: draw them with
 * a single-family MiSans string at the calibrated weight (250 normal / 450
 * bold). A single family works in every engine, and the normal-weight 450
 * face avoids synthetic bold. Latin cells keep the original stack and weight,
 * so Maple's rendering is untouched. Phones have no "MiSans Terminal" family
 * in their stack and are not affected.
 */
const CJK = /[　-〿㐀-䶿一-鿿豈-﫿＀-￯]/;
let installed = false;

/**
 * The renderer reads `window.devicePixelRatio` when it builds its geometry and
 * canvas. On a 1x display (a Windows browser, or a remote desktop window that
 * is not HiDPI) 14px CJK is rasterized at 1x and thin strokes look jagged.
 * Render the terminal canvas at 2x and let the browser downscale it to its CSS
 * size: the glyph edges are then antialiased by the compositor (supersampling)
 * without changing the cell grid or font size. Retina devices already have a
 * ratio of 2 or more and are left untouched. The override is shared by every
 * open terminal pane and restored when the last one closes.
 */
let supersampleUsers = 0;
let hadOwnDpr = false;
let originalDpr: PropertyDescriptor | undefined;
let baseDpr = 1;

export function installTerminalSupersampling(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (supersampleUsers === 0) {
    hadOwnDpr = Object.prototype.hasOwnProperty.call(window, 'devicePixelRatio');
    originalDpr = hadOwnDpr ? Object.getOwnPropertyDescriptor(window, 'devicePixelRatio') : undefined;
    baseDpr = window.devicePixelRatio || 1;
    if (baseDpr < 2) {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get: () => 2,
      });
    }
  }
  supersampleUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    supersampleUsers -= 1;
    if (supersampleUsers === 0 && baseDpr < 2) {
      if (hadOwnDpr && originalDpr) Object.defineProperty(window, 'devicePixelRatio', originalDpr);
      else delete (window as unknown as { devicePixelRatio?: number }).devicePixelRatio;
    }
  };
}


export function installTerminalCjkFont(): void {
  if (installed || typeof CanvasRenderingContext2D === 'undefined') return;
  const proto = CanvasRenderingContext2D.prototype;
  const original = proto.fillText;
  proto.fillText = function (this: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth?: number) {
    const current = this.font;
    // WebKit normalizes the Canvas font string and drops the quotes around
    // family names, so match the family without them.
    if (current.includes('MiSans Terminal') && CJK.test(text)) {
      const size = /(\d+(?:\.\d+)?px)/.exec(current)?.[1] ?? '14px';
      const bold = /\bbold\b/.test(current);
      this.font = `${size} "MiSans Terminal${bold ? ' Bold' : ''}"`;
      if (maxWidth === undefined) original.call(this, text, x, y);
      else original.call(this, text, x, y, maxWidth);
      this.font = current;
      return;
    }
    if (maxWidth === undefined) original.call(this, text, x, y);
    else original.call(this, text, x, y, maxWidth);
  };
  installed = true;
}
