interface ScrollQueueOptions<T> {
  send(lines: number): Promise<T>;
  onState(state: T): void;
  onError(error: unknown): void;
}

/** One request at a time. A lost reply never replays potentially applied input. */
export class TerminalScrollQueue<T> {
  private pending = 0;
  private sending = false;
  private disposed = false;
  private failed = false;

  constructor(private readonly options: ScrollQueueOptions<T>) {}

  enqueue(lines: number): void {
    if (this.disposed || this.failed || !Number.isSafeInteger(lines) || lines === 0) return;
    this.pending += lines;
    void this.flush();
  }

  cancelPending(direction?: number): void {
    if (direction === undefined || Math.sign(this.pending) === Math.sign(direction)) this.pending = 0;
  }
  resume(): void { this.pending = 0; this.failed = false; }
  dispose(): void { this.disposed = true; this.pending = 0; }

  private async flush(): Promise<void> {
    if (this.sending || this.disposed || this.failed || !this.pending) return;
    const lines = Math.max(-2000, Math.min(2000, this.pending));
    this.pending -= lines;
    this.sending = true;
    try {
      const state = await this.options.send(lines);
      if (!this.disposed) this.options.onState(state);
    } catch (error) {
      this.pending = 0;
      this.failed = true;
      if (!this.disposed) this.options.onError(error);
    } finally {
      this.sending = false;
      if (!this.disposed && !this.failed && this.pending) void this.flush();
    }
  }
}
