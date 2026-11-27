/** Accumulate fractional rows instead of rounding each trackpad event away. */
export class TerminalLineAccumulator {
  private remainder = 0;
  private mode = 0;

  add(delta: number, mode: number, lineHeight: number, viewportRows: number): number {
    if (!Number.isFinite(delta)) return 0;
    let rows: number;
    if (mode === 1) rows = delta;
    else if (mode === 2) {
      if (!Number.isFinite(viewportRows) || viewportRows <= 0) return 0;
      rows = delta * viewportRows;
    } else {
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) return 0;
      rows = delta / lineHeight;
    }
    if (!Number.isFinite(rows)) return 0;
    if (mode !== this.mode) this.reset();
    this.mode = mode;
    const total = this.remainder + rows;
    // Floating-point addition of e.g. twenty 0.1-row events must still earn 2 rows.
    const whole = Math.trunc(total + Math.sign(total) * 1e-9);
    this.remainder = Math.abs(total - whole) < 1e-9 ? 0 : total - whole;
    return whole === 0 ? 0 : whole;
  }

  reset(): void { this.remainder = 0; }

  discard(direction: number): void {
    if (Math.sign(this.remainder) === Math.sign(direction)) this.reset();
  }
}

/** Choose the axis once; only the initial slop distinguishes a drag from a tap. */
export class TerminalTouchTracker {
  private axis: 'idle' | 'pending' | 'horizontal' | 'vertical' = 'idle';
  private startX = 0;
  private startY = 0;
  private lastY = 0;
  private lastAt = 0;
  private velocity = 0;

  start(x: number, y: number, at: number): void {
    this.axis = 'pending';
    this.startX = x;
    this.startY = this.lastY = y;
    this.lastAt = at;
    this.velocity = 0;
  }

  move(x: number, y: number, at: number): { claimed: boolean; pixels: number } {
    if (this.axis === 'pending') {
      const dx = Math.abs(x - this.startX), dy = Math.abs(y - this.startY);
      if (Math.max(dx, dy) < 8) return { claimed: false, pixels: 0 };
      this.axis = dy >= dx ? 'vertical' : 'horizontal';
    }
    if (this.axis !== 'vertical') return { claimed: false, pixels: 0 };
    const pixels = this.lastY - y;
    this.velocity = this.velocity * 0.6 + pixels / Math.max(1, at - this.lastAt) * 0.4;
    this.lastY = y;
    this.lastAt = at;
    return { claimed: true, pixels };
  }

  finish(at: number, cancelled = false): { consumed: boolean; velocity: number } {
    const consumed = this.axis === 'vertical';
    const velocity = consumed && !cancelled && at - this.lastAt <= 90 ? this.velocity : 0;
    this.axis = 'idle';
    this.velocity = 0;
    return { consumed, velocity };
  }
}

/** Integrating the decay makes equal time travel equally on 60/120Hz screens. */
export function terminalMomentumStep(velocity: number, elapsedMs: number): { velocity: number; pixels: number } {
  const decay = Math.exp(-Math.max(0, elapsedMs) / 180);
  return { velocity: velocity * decay, pixels: velocity * 180 * (1 - decay) };
}
