import { spawn as nodeSpawn } from 'node:child_process';
import { MIRROR_COLUMNS, MIRROR_ROWS, TerminalMirrorPool } from './terminal-mirror.js';

/**
 * Read-only observe streams feeding the fixed-size terminal mirrors.
 *
 * `herdr terminal session observe <pane>` is independent from the control
 * stream the UI owns: it prints the same NDJSON `terminal.frame` records
 * (base64 ANSI) and never accepts input or resize on stdin. What the browser
 * shows depends on its own viewport, so the mirror projects the pane at
 * 200x60 while the PTY keeps its real size.
 *
 * Lifecycle: attach spawns one observe process per pane, LRU-capped and
 * reaped when idle. `terminal.closed`, stderr and process exit all detach the
 * pane — a mirror is never reused after its stream is gone.
 */

const STDERR_TAIL_CHARS = 4096;
const STDOUT_BUFFER_LIMIT = 2 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type ObserveRecord =
  | { type: 'frame'; chunk: Buffer; bytes: number; full: boolean }
  | { type: 'closed'; reason: string | null };

/**
 * Decode one NDJSON line from `herdr terminal session observe`.
 *
 * Returns undefined for empty lines, malformed JSON, unknown record types and
 * base64 that would decode to garbage, so a torn stream can never reach the VT.
 * `terminal.closed.reason` is present when the observe itself failed (e.g. the
 * pane no longer exists), as opposed to a pane that simply went away.
 */
export function parseObserveRecord(line: string): ObserveRecord | undefined {
  if (!line.trim()) return undefined;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  const value = record as Record<string, unknown>;
  if (value.type === 'terminal.closed') {
    const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
    return { type: 'closed', reason: reason || null };
  }
  if (value.type !== 'terminal.frame' || typeof value.bytes !== 'string') return undefined;
  if (value.bytes.length % 4 !== 0 || !BASE64.test(value.bytes)) return undefined;
  const chunk = Buffer.from(value.bytes, 'base64');
  if (chunk.length === 0) return undefined;
  return { type: 'frame', chunk, bytes: chunk.length, full: value.full === true };
}

/** The slice of a child process this runtime needs; fake streams satisfy it in tests. */
export interface ObservedChild {
  stdout: {
    setEncoding(encoding: BufferEncoding): unknown;
    on(event: 'data', listener: (chunk: string | Buffer) => void): unknown;
  };
  stderr: {
    setEncoding(encoding: BufferEncoding): unknown;
    on(event: 'data', listener: (chunk: string | Buffer) => void): unknown;
  };
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  kill(): unknown;
}

interface ObserverStream {
  paneId: string;
  child: ObservedChild;
  /** UTF-8 may split across frames; decode the byte stream, not each frame. */
  decoder: TextDecoder;
  stdoutBuffer: string;
  stderrTail: string;
  lastUsed: number;
}

export interface MirrorRuntimeStats {
  /** Mirrors currently held by the pool. */
  panes: number;
  /** Configured mirror cap. */
  max: number;
  /** Observe processes currently running. */
  attached: number;
  /** Frames accepted and replayed into a mirror. */
  frames: number;
  /** Decoded ANSI bytes accepted. */
  bytes: number;
  /** Malformed records, spawn errors and failed exits. */
  failures: number;
}

export interface MirrorRuntimeOptions {
  /** Herdr binary; defaults to BETTER_HERDR_BIN or `herdr`. */
  binary?: string;
  /** Socket for an embedded server; the CLI falls back to its own default. */
  socketPath?: string;
  /** Injected for tests. */
  spawn?: typeof nodeSpawn;
  columns?: number;
  rows?: number;
  /** Mirrors and observe processes are capped together (LRU). */
  maxMirrors?: number;
  /** A stream with no frame and no snapshot for this long is detached. */
  idleMs?: number;
  /** Sweep idle streams on this interval; 0 disables the timer. */
  sweepIntervalMs?: number;
  now?: () => number;
}

/**
 * Owns the observe children and the mirrors they feed.
 *
 * Wiring guidance:
 * - construct once per server (same place the terminal sessions live), with
 *   the Herdr socket path;
 * - `attach(paneId)` when a pane with a terminal-reading adapter (codex/pi) is
 *   opened or blocked, or when an answer needs before/after frames;
 * - `snapshot(paneId)` from the adapters; null means "not attached / no frame
 *   yet", never "the Agent is not waiting";
 * - `detach(paneId)` on pane close and `stopAll()` on shutdown.
 */
export class MirrorRuntime {
  private readonly streams = new Map<string, ObserverStream>();
  private readonly pool: TerminalMirrorPool;
  private readonly binary: string;
  private readonly socketPath: string | undefined;
  private readonly spawnImpl: typeof nodeSpawn;
  private readonly columns: number;
  private readonly rows: number;
  private readonly maxMirrors: number;
  private readonly idleMs: number;
  private readonly sweepIntervalMs: number;
  private readonly now: () => number;
  private sweepTimer: NodeJS.Timeout | undefined;
  private frameCount = 0;
  private byteCount = 0;
  private failureCount = 0;

  constructor(options: MirrorRuntimeOptions = {}) {
    this.binary = options.binary ?? process.env.BETTER_HERDR_BIN ?? 'herdr';
    this.socketPath = options.socketPath;
    this.spawnImpl = options.spawn ?? nodeSpawn;
    this.columns = options.columns ?? MIRROR_COLUMNS;
    this.rows = options.rows ?? MIRROR_ROWS;
    this.maxMirrors = Math.max(1, options.maxMirrors ?? 12);
    this.idleMs = options.idleMs ?? 10 * 60_000;
    this.sweepIntervalMs = options.sweepIntervalMs ?? 30_000;
    this.now = options.now ?? Date.now;
    this.pool = new TerminalMirrorPool({
      columns: this.columns,
      rows: this.rows,
      maxMirrors: this.maxMirrors,
      idleMs: this.idleMs,
      now: this.now,
    });
    if (this.sweepIntervalMs > 0) {
      this.sweepTimer = setInterval(() => this.sweep(), this.sweepIntervalMs);
      this.sweepTimer.unref?.();
    }
  }

  /** Start (or re-use) the read-only observe stream for one pane. */
  attach(paneId: string): void {
    if (!paneId) return;
    const existing = this.streams.get(paneId);
    if (existing) {
      existing.lastUsed = this.now();
      return;
    }
    this.sweep();
    while (this.streams.size >= this.maxMirrors) this.evictOldest();
    this.start(paneId);
  }

  /**
   * Reconcile the complete wanted set in one pass.
   *
   * A capped pool must not evict a pane that is still wanted just to mirror another one:
   * that would spawn and kill an observe child on every refresh. The caller passes the
   * wanted panes in priority order; only the first `maxMirrors` are kept. Panes outside
   * that prefix are detached, and missing panes in it are attached, so a newly blocked
   * pane replaces the lowest-priority stream once instead of starving.
   */
  sync(paneIds: string[]): void {
    const wanted = [...new Set((Array.isArray(paneIds) ? paneIds : []).filter(Boolean))]
      .slice(0, this.maxMirrors);
    const keep = new Set(wanted);
    for (const [paneId, stream] of [...this.streams]) {
      if (!keep.has(paneId)) this.drop(stream);
    }
    for (const paneId of wanted) {
      const existing = this.streams.get(paneId);
      if (existing) {
        existing.lastUsed = this.now();
        continue;
      }
      this.start(paneId);
    }
  }

  /** Stop observing a pane and discard its mirror. Safe when not attached. */
  detach(paneId: string): void {
    const stream = this.streams.get(paneId);
    if (!stream) {
      this.pool.drop(paneId);
      return;
    }
    this.drop(stream);
  }

  /** Current mirror text, or null when the pane is not attached (never creates a mirror). */
  async snapshot(paneId: string): Promise<string | null> {
    const stream = this.streams.get(paneId);
    if (!stream) return null;
    stream.lastUsed = this.now();
    return this.pool.snapshot(paneId);
  }

  /** Detach every stream idle longer than `idleMs`. Returns the detached pane ids. */
  sweep(at: number = this.now()): string[] {
    const dropped: string[] = [];
    for (const [paneId, stream] of this.streams) {
      if (at - stream.lastUsed > this.idleMs) {
        this.drop(stream);
        dropped.push(paneId);
      }
    }
    return dropped;
  }

  /** Observe processes currently running, least recently used first. */
  attachedPanes(): string[] {
    return [...this.streams.values()].sort((a, b) => a.lastUsed - b.lastUsed).map(stream => stream.paneId);
  }

  stats(): MirrorRuntimeStats {
    const pool = this.pool.stats();
    return {
      panes: pool.panes,
      max: pool.max,
      attached: this.streams.size,
      frames: this.frameCount,
      bytes: this.byteCount,
      failures: this.failureCount,
    };
  }

  /** Kill every observe process and dispose every mirror. */
  stopAll(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    for (const stream of this.streams.values()) this.kill(stream);
    this.streams.clear();
    this.pool.clear();
  }

  private start(paneId: string): void {
    const args = [
      'terminal', 'session', 'observe', paneId,
      '--cols', String(this.columns),
      '--rows', String(this.rows),
    ];
    let child: ObservedChild;
    try {
      child = this.spawnImpl(this.binary, args, {
        env: this.socketPath ? { ...process.env, HERDR_SOCKET_PATH: this.socketPath } : process.env,
        // stdin stays closed: observe is read-only and must never receive input.
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }) as unknown as ObservedChild;
    } catch {
      this.failureCount++;
      return;
    }

    const stream: ObserverStream = {
      paneId,
      child,
      decoder: new TextDecoder('utf-8'),
      stdoutBuffer: '',
      stderrTail: '',
      lastUsed: this.now(),
    };
    this.streams.set(paneId, stream);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => this.onStdout(stream, String(chunk)));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stream.stderrTail = (stream.stderrTail + String(chunk)).slice(-STDERR_TAIL_CHARS);
      // Observe writes pure NDJSON on stdout; anything on stderr means the
      // stream is not trustworthy, so the pane is detached and reattached later.
      this.failureCount++;
      this.drop(stream);
    });
    child.on('error', () => {
      this.failureCount++;
      this.drop(stream);
    });
    child.on('exit', code => {
      if (this.streams.get(paneId) !== stream) return;
      // A failed observe (bad pane, socket gone) shows up as a non-zero exit.
      if (code !== 0) this.failureCount++;
      this.drop(stream);
    });
  }

  private onStdout(stream: ObserverStream, chunk: string): void {
    stream.stdoutBuffer += chunk;
    for (;;) {
      const newline = stream.stdoutBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = stream.stdoutBuffer.slice(0, newline);
      stream.stdoutBuffer = stream.stdoutBuffer.slice(newline + 1);
      this.onLine(stream, line);
    }
    // Bound a runaway incomplete line; valid records are far smaller.
    if (stream.stdoutBuffer.length > STDOUT_BUFFER_LIMIT) {
      stream.stdoutBuffer = '';
      this.failureCount++;
    }
  }

  private onLine(stream: ObserverStream, line: string): void {
    if (!line.trim()) return;
    const record = parseObserveRecord(line);
    if (!record) {
      this.failureCount++;
      return;
    }
    if (this.streams.get(stream.paneId) !== stream) return;
    if (record.type === 'closed') {
      if (record.reason) this.failureCount++;
      this.drop(stream);
      return;
    }
    // TextDecoder keeps a codepoint split across two frames intact, and a frame
    // that only carries a partial one is not fed yet.
    const text = stream.decoder.decode(record.chunk, { stream: true });
    this.frameCount++;
    this.byteCount += record.bytes;
    stream.lastUsed = this.now();
    if (text) this.pool.feed(stream.paneId, text);
  }

  private evictOldest(): void {
    let oldest: ObserverStream | null = null;
    for (const stream of this.streams.values()) {
      if (!oldest || stream.lastUsed < oldest.lastUsed) oldest = stream;
    }
    if (oldest) this.drop(oldest);
  }

  private drop(stream: ObserverStream): void {
    if (this.streams.get(stream.paneId) === stream) {
      this.streams.delete(stream.paneId);
      this.pool.drop(stream.paneId);
    }
    this.kill(stream);
  }

  private kill(stream: ObserverStream): void {
    try {
      stream.child.kill();
    } catch {
      // The process is already gone.
    }
  }
}
