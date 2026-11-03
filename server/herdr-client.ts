import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { resolveHerdrSocketPath } from './herdr-socket.js';

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;
type Connection = { socket: Socket; ready: boolean; stop: (error: Error, notify?: boolean) => void };

export interface HerdrClientOptions { socketPath?: string; timeoutMs?: number }
export interface HerdrConnectionContext { method: string }
export class HerdrClientError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'HerdrClientError'; }
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validTimeout(value: number): boolean { return Number.isInteger(value) && value > 0 && value <= 2_147_483_647; }

/** Ordinary RPCs use one socket each; events.subscribe retains its socket until EOF or close().
 * connect emits { method }; disconnected emits (error, { method }) for an unexpected socket loss.
 * Callers own subscriptions and reconnect scheduling; this transport never retries a request.
 */
export class HerdrClient extends EventEmitter {
  private readonly socketPath: string;
  private readonly timeoutMs: number;
  private readonly connections = new Set<Connection>();
  private closed = false;

  constructor({ socketPath, timeoutMs = DEFAULT_TIMEOUT_MS }: HerdrClientOptions = {}) {
    super();
    if (socketPath !== undefined && typeof socketPath !== 'string') {
      throw new HerdrClientError('invalid_request', 'Invalid Herdr socket path or timeout');
    }
    const resolved = resolveHerdrSocketPath({ socketPath });
    if (!resolved || resolved.includes('\0') || !validTimeout(timeoutMs)) {
      throw new HerdrClientError('invalid_request', 'Invalid Herdr socket path or timeout');
    }
    this.socketPath = resolved; this.timeoutMs = timeoutMs;
  }

  /** True while at least one RPC or explicit subscription socket is connected. */
  get connected(): boolean { return [...this.connections].some(connection => connection.ready && !connection.socket.destroyed); }

  async call<T = any>(method: string, params: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closed) throw new HerdrClientError('closed', 'Herdr client is closed');
    if (typeof method !== 'string' || !/^[A-Za-z][\w.-]*$/.test(method) || !object(params) || !validTimeout(timeoutMs)) {
      throw new HerdrClientError('invalid_request', 'Invalid Herdr method, params or timeout');
    }
    const id = randomUUID();
    let request: Buffer;
    try { request = Buffer.from(JSON.stringify({ id, method, params }) + '\n', 'utf8'); }
    catch { throw new HerdrClientError('invalid_request', 'Herdr request could not be encoded as JSON'); }
    if (request.length - 1 > MAX_FRAME_BYTES) throw new HerdrClientError('frame_too_large', 'Herdr request exceeds the 16 MiB frame limit');

    return new Promise<T>((resolve, reject) => {
      const socket = new Socket();
      let awaitingReply = true, ended = false;
      let chunks: Buffer[] = [], bytes = 0;
      const connection: Connection = { socket, ready: false, stop };
      const timer = setTimeout(() => stop(new HerdrClientError('timeout',
        `Herdr ${method} timed out after ${timeoutMs}ms; result is unknown and the request was not retried`)), timeoutMs);
      this.connections.add(connection);

      function release() {
        ended = true; clearTimeout(timer); chunks = []; bytes = 0;
        socket.destroy();
      }
      const remove = () => this.connections.delete(connection);
      const notify = (error: Error) => this.emit('disconnected', error, { method } satisfies HerdrConnectionContext);
      function stop(error: Error, emit = true) {
        if (ended) return;
        remove(); release();
        if (awaitingReply) { awaitingReply = false; reject(error); }
        if (emit) notify(error);
      }
      const invalid = (reason: string) => stop(new HerdrClientError('protocol_error', `Invalid Herdr JSONL frame: ${reason}`));

      const receive = (line: Buffer) => {
        if (!line.length) return;
        let frame: unknown;
        try { frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)); }
        catch { invalid('invalid JSON or UTF-8'); return; }
        if (!object(frame)) { invalid('expected an object'); return; }
        // Both schema event envelopes use a string event; do not filter event names or copy their contents.
        if (typeof frame.event === 'string') { this.emit('change', Object.hasOwn(frame, 'data') ? frame.data : frame); return; }
        if (typeof frame.id !== 'string') { invalid('missing response ID'); return; }
        if (frame.id !== id || !awaitingReply) return;
        if (frame.error != null) {
          if (!object(frame.error) || typeof frame.error.code !== 'string' || typeof frame.error.message !== 'string') {
            invalid('malformed RPC error'); return;
          }
          // A valid RPC rejection is a completed exchange, not a lost connection.
          awaitingReply = false; remove(); release();
          reject(new HerdrClientError(frame.error.code, frame.error.message)); return;
        }
        if (!Object.hasOwn(frame, 'result')) { invalid('missing result'); return; }
        if (method === 'events.subscribe' && (!object(frame.result) || frame.result.type !== 'subscription_started')) {
          invalid('unexpected subscription acknowledgement'); return;
        }
        awaitingReply = false; clearTimeout(timer);
        if (method !== 'events.subscribe') { remove(); release(); }
        resolve(frame.result as T);
      };

      socket.on('data', (chunk: Buffer) => {
        let offset = 0;
        while (!ended && offset < chunk.length) {
          const newline = chunk.indexOf(10, offset);
          const end = newline < 0 ? chunk.length : newline;
          const part = chunk.subarray(offset, end);
          if (bytes + part.length > MAX_FRAME_BYTES) {
            stop(new HerdrClientError('frame_too_large', 'Herdr response exceeds the 16 MiB frame limit')); return;
          }
          if (part.length) { chunks.push(part); bytes += part.length; }
          if (newline < 0) return;
          const line = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bytes);
          chunks = []; bytes = 0;
          receive(line);
          offset = newline + 1;
        }
      });
      socket.on('connect', () => {
        if (ended) return;
        connection.ready = true;
        socket.write(request);
        this.emit('connect', { method } satisfies HerdrConnectionContext);
      });
      socket.on('end', () => {
        if (bytes) invalid('incomplete frame at EOF');
        else stop(new HerdrClientError('disconnected', 'Herdr disconnected before the exchange completed'));
      });
      socket.on('error', error => stop(new HerdrClientError('connection_failed',
        `Herdr socket connection failed (${(error as NodeJS.ErrnoException).code || 'socket_error'})`)));
      socket.on('close', () => stop(new HerdrClientError('disconnected', 'Herdr socket disconnected')));
      try { socket.connect({ path: this.socketPath }); }
      catch { stop(new HerdrClientError('connection_failed', 'Unable to connect to the Herdr socket')); }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const error = new HerdrClientError('closed', 'Herdr client is closed');
    const active = this.connections.size > 0;
    for (const connection of [...this.connections]) connection.stop(error, false);
    if (active) this.emit('disconnected', error);
  }
}
