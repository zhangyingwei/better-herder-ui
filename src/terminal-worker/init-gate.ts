/**
 * Buffers main-thread messages that arrive while the worker is still loading
 * WASM/fonts, and drops everything once the host has disposed the terminal.
 */
import type { MainToWorkerMessage } from './protocol';

export interface MessageSink {
  handleMessage(message: MainToWorkerMessage): void;
}

export class MessageGate {
  private pending: MainToWorkerMessage[] = [];
  private closed = false;

  get disposed(): boolean {
    return this.closed;
  }

  push(message: MainToWorkerMessage): void {
    if (this.closed) return;
    this.pending.push(message);
  }

  dispose(): void {
    this.closed = true;
    this.pending.length = 0;
  }

  /** Replay buffered messages in arrival order after core.start(). */
  drain(sink: MessageSink): void {
    if (this.closed) return;
    const queued = this.pending.splice(0);
    for (const message of queued) sink.handleMessage(message);
  }
}
