interface ScrollQueueOptions<T> {
  send(lines: number): Promise<T>;
  onState(state: T): void;
  onError(error: unknown): void;
  /** Maximum requests in flight at once; resolved per dispatch (default 1). */
  maxInFlight?: number | (() => number);
  /** Coalescing window for further requests while one is in flight (default 0). */
  coalesceMs?: number | (() => number);
}

/**
 * Bounded-concurrency scroll queue. The first gesture is sent immediately;
 * history and HTTP channels keep one request in flight, while the ws
 * application channel may pipeline up to `maxInFlight` requests. A lost reply
 * never replays potentially applied input.
 */
export class TerminalScrollQueue<T> {
  private pending = 0;
  private inFlight = 0;
  private disposed = false;
  private failed = false;
  private epoch = 0;
  private nextSeq = 0;
  private lastAppliedSeq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ScrollQueueOptions<T>) {}

  enqueue(lines: number): void {
    if (this.disposed || this.failed || !Number.isSafeInteger(lines) || lines === 0) return;
    this.pending += lines;
    this.scheduleFlush();
  }

  cancelPending(direction?: number): void {
    if (direction === undefined || Math.sign(this.pending) === Math.sign(direction)) this.pending = 0;
    if (this.pending === 0) this.clearTimer();
  }

  resume(): void {
    this.pending = 0;
    this.failed = false;
    this.clearTimer();
    this.epoch++;
    this.inFlight = 0;
    this.lastAppliedSeq = this.nextSeq;
  }

  dispose(): void {
    this.disposed = true;
    this.pending = 0;
    this.clearTimer();
    this.epoch++;
    this.inFlight = 0;
  }

  private limit(): number {
    const option = this.options.maxInFlight;
    const resolved = typeof option === 'function' ? option() : option;
    return Math.max(1, Math.floor(resolved ?? 1));
  }

  private delay(): number {
    const option = this.options.coalesceMs;
    const resolved = typeof option === 'function' ? option() : option;
    return Math.max(0, resolved ?? 0);
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private scheduleFlush(): void {
    if (this.disposed || this.failed || this.pending === 0) return;
    if (this.inFlight >= this.limit()) return;
    const delay = this.delay();
    // The first gesture (or a strictly serialized channel) dispatches at once;
    // an open pipeline slot waits one coalescing window to merge events.
    if (this.inFlight === 0 || delay === 0) {
      this.clearTimer();
      this.flush();
      return;
    }
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, delay);
  }

  private flush(): void {
    if (this.disposed || this.failed || this.pending === 0) return;
    if (this.inFlight >= this.limit()) return;
    const lines = Math.max(-2000, Math.min(2000, this.pending));
    this.pending -= lines;
    this.inFlight++;
    const requestEpoch = this.epoch;
    const requestSeq = ++this.nextSeq;
    void this.send(lines, requestEpoch, requestSeq);
  }

  private async send(lines: number, requestEpoch: number, requestSeq: number): Promise<void> {
    try {
      const state = await this.options.send(lines);
      if (this.disposed || requestEpoch !== this.epoch) return;
      this.inFlight = Math.max(0, this.inFlight - 1);
      if (requestSeq > this.lastAppliedSeq) {
        this.lastAppliedSeq = requestSeq;
        this.options.onState(state);
      }
      if (!this.failed && this.pending !== 0) this.scheduleFlush();
    } catch (error) {
      if (this.disposed || requestEpoch !== this.epoch) return;
      this.clearTimer();
      this.pending = 0;
      this.failed = true;
      this.epoch++;
      this.inFlight = 0;
      this.options.onError(error);
    }
  }
}
