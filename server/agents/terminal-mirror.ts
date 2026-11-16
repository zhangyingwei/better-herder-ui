import { createTerminalScreen, OutputFormat } from '@gkoreli/ghostty-vt-js/terminal-screen-emulator';
import type { TerminalScreen } from '@gkoreli/ghostty-vt-js/terminal-screen-emulator';

/**
 * Fixed-size terminal mirrors.
 *
 * The Agent TUIs draw with absolute cursor moves on the normal screen, so the
 * Herdr observe stream alone is a set of diffs, not a readable frame. One
 * headless Ghostty screen per active pane replays those diffs and gives the
 * adapters the same text the user sees.
 *
 * The projection must be at least as wide as the PTY. `observe --cols` is a
 * read-only projection and does not resize the PTY (verified: `stty size`
 * stays 40x120 while observing 80x24), but a narrow projection crops hard
 * lines instead of wrapping them (110 A's observed at 80 columns came back as
 * 80). 200x60 covers the usual 120x40 TUI and ultra-wide panes without
 * changing the Agent's own layout.
 *
 * Cost: one WASM instance per mirrored pane (roughly 1 MB + screen cells).
 * The pool is capped and evicts idle panes; a pane that scrolls off has its
 * mirror recreated from a fresh full frame on demand.
 */
export const MIRROR_COLUMNS = 200;
export const MIRROR_ROWS = 60;

export interface TerminalMirrorOptions {
  columns?: number;
  rows?: number;
  /** Idle mirrors above this count are disposed. */
  maxMirrors?: number;
  /** A mirror unused for this long is disposed even under the cap. */
  idleMs?: number;
  now?: () => number;
}

export class TerminalMirror {
  private screen: TerminalScreen | null = null;
  private init: Promise<void> | null = null;
  private pending: Array<string | Uint8Array> = [];
  private disposed = false;
  private error: string | null = null;
  private text = '';
  private dirty = true;
  private lastUsed: number;
  private readonly columns: number;
  private readonly rows: number;

  constructor(options: { columns?: number; rows?: number; now?: () => number } = {}) {
    this.columns = options.columns ?? MIRROR_COLUMNS;
    this.rows = options.rows ?? MIRROR_ROWS;
    this.now = options.now ?? Date.now;
    this.lastUsed = this.now();
  }

  private readonly now: () => number;

  /** Lazy because creation is async and most panes never show a prompt. */
  private ready(): Promise<void> {
    if (!this.init) {
      this.init = createTerminalScreen({ columns: this.columns, rows: this.rows })
        .then(screen => {
          if (this.disposed) {
            screen.dispose();
            return;
          }
          this.screen = screen;
          for (const data of this.pending.splice(0)) this.writeNow(data);
        })
        .catch(error => {
          this.error = error instanceof Error ? error.message : String(error);
        });
    }
    return this.init;
  }

  get available(): boolean {
    return !this.disposed && !this.error;
  }

  get failure(): string | null {
    return this.error;
  }

  touch(): void {
    this.lastUsed = this.now();
  }

  get idleSince(): number {
    return this.lastUsed;
  }

  /** Feed raw terminal bytes. Order is preserved even before WASM is ready. */
  write(data: string | Uint8Array): void {
    if (this.disposed || this.error) return;
    this.lastUsed = this.now();
    this.dirty = true;
    if (!this.screen) {
      this.pending.push(data);
      // Bound the queue if a pane produces output before its first snapshot.
      if (this.pending.length > 512) this.pending.splice(0, this.pending.length - 512);
      void this.ready();
      return;
    }
    this.writeNow(data);
  }

  private writeNow(data: string | Uint8Array): void {
    try {
      this.screen?.write(data);
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  /** The visible screen as plain text; empty when the mirror is unavailable. */
  async snapshot(): Promise<string> {
    if (this.disposed) return '';
    await this.ready();
    if (!this.screen || this.error) return '';
    if (!this.dirty && this.text) return this.text;
    try {
      this.text = this.screen.render({
        format: OutputFormat.PlainText,
        trimTrailingWhitespace: true,
      });
      this.dirty = false;
      this.lastUsed = this.now();
      return this.text;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return '';
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending = [];
    this.screen?.dispose();
    this.screen = null;
  }
}

export class TerminalMirrorPool {
  private readonly mirrors = new Map<string, TerminalMirror>();
  private readonly options: Required<Omit<TerminalMirrorOptions, 'now'>>;
  private readonly now: () => number;

  constructor(options: TerminalMirrorOptions = {}) {
    this.options = {
      columns: options.columns ?? MIRROR_COLUMNS,
      rows: options.rows ?? MIRROR_ROWS,
      maxMirrors: options.maxMirrors ?? 12,
      idleMs: options.idleMs ?? 10 * 60_000,
    };
    this.now = options.now ?? Date.now;
  }

  private create(): TerminalMirror {
    return new TerminalMirror({ columns: this.options.columns, rows: this.options.rows, now: this.now });
  }

  get(paneId: string): TerminalMirror {
    let mirror = this.mirrors.get(paneId);
    if (!mirror) {
      this.evict();
      mirror = this.create();
      this.mirrors.set(paneId, mirror);
    }
    mirror.touch();
    return mirror;
  }

  feed(paneId: string, data: string | Uint8Array): void {
    this.get(paneId).write(data);
  }

  /** Returns null when no mirror exists; callers should not create one just to read. */
  async snapshot(paneId: string): Promise<string | null> {
    const mirror = this.mirrors.get(paneId);
    if (!mirror) return null;
    const text = await mirror.snapshot();
    return text || null;
  }

  drop(paneId: string): void {
    const mirror = this.mirrors.get(paneId);
    if (!mirror) return;
    this.mirrors.delete(paneId);
    mirror.dispose();
  }

  /** Drop idle mirrors, then the least-recently-used ones above the cap. */
  private evict(): void {
    const now = this.now();
    for (const [paneId, mirror] of this.mirrors) {
      if (now - mirror.idleSince > this.options.idleMs) this.drop(paneId);
    }
    while (this.mirrors.size >= this.options.maxMirrors) {
      let oldest: string | null = null;
      let oldestAt = Infinity;
      for (const [paneId, mirror] of this.mirrors) {
        if (mirror.idleSince < oldestAt) {
          oldest = paneId;
          oldestAt = mirror.idleSince;
        }
      }
      if (!oldest) return;
      this.drop(oldest);
    }
  }

  stats(): { panes: number; max: number } {
    return { panes: this.mirrors.size, max: this.options.maxMirrors };
  }

  clear(): void {
    for (const mirror of this.mirrors.values()) mirror.dispose();
    this.mirrors.clear();
  }
}
