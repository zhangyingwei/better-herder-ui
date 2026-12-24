import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { TerminalCapabilities, TerminalClientFrame, TerminalGrid, TerminalServerFrame } from '../shared/terminal-pane.js';
import { encodeBinaryTerminalOutput, normalizeTerminalCapabilities, normalizeTerminalGrid } from '../shared/terminal-pane.js';
import { TERMINAL_SCROLL_MAX_LINES, type TerminalScrollRequest } from '../shared/terminal-scroll.js';
import { TerminalReplay } from './terminal-replay.js';
import { herdrSocketEnvPath } from './herdr-socket.js';

/**
 * One Herdr terminal stream, driven through `herdr terminal session control`.
 *
 * Herdr owns the terminal and hands us newline-delimited JSON records:
 * `terminal.frame` carries base64 ANSI bytes and `terminal.closed` ends the
 * stream. We answer on stdin with `terminal.input`, `terminal.resize`,
 * `terminal.scroll` and `terminal.release`, so no PTY or native module is needed.
 *
 * All browsers watching one pane share this single controller: only one
 * controller may own a terminal's input and size. A replay buffer lets a client
 * that joins later paint the screen without replaying a partial sequence.
 */

const MAX_REPLAY_BYTES = 4 * 1024 * 1024;
const STDERR_TAIL_CHARS = 4096;
/** A combined private-mode list (`ESC [ ? 25;1049 l`) can be long; keep enough tail to join any split. */
const MODE_TAIL_CHARS = 32;
/** Screen/mouse mode switches that invalidate a cached full-screen scroll mode. */
const MODE_SEQUENCE = /\x1b\[\?([0-9;]+)[hl]|\x1bc/g;
/** DEC private modes whose change alters how the terminal scrolls. */
const MODE_PARAMETERS: Record<string, true> = {
  '1049': true, '1047': true, '47': true, '1000': true, '1002': true, '1003': true, '1006': true,
};
const FIRST_FRAME_TIMEOUT_MS = 6000;
const RELEASE_GRACE_MS = 4000;
const RELEASE_CLOSE_MS = 1000;

export interface TerminalClient {
  send(frame: TerminalServerFrame): void;
  /** Sends one tagged binary output frame; only negotiated `binaryOutput` clients may receive it. */
  sendBinary?(frame: Uint8Array): void;
}

export type TerminalRecord =
  | { type: 'frame'; chunk: Buffer; bytes: number; full: boolean }
  | { type: 'closed'; reason?: string };

/** Decode one stdout line from the controller. Unknown records are ignored. */
export function parseTerminalRecord(line: string): TerminalRecord | undefined {
  if (!line.trim()) return undefined;
  let record: unknown;
  try { record = JSON.parse(line); }
  catch { return undefined; }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  const value = record as Record<string, unknown>;
  // The close reason is the only explanation Herdr gives: "already has an attached
  // client; retry with --takeover" tells us both why and how to recover.
  if (value.type === 'terminal.closed') return { type: 'closed', reason: typeof value.reason === 'string' ? value.reason : '' };
  if (value.type !== 'terminal.frame' || typeof value.bytes !== 'string') return undefined;
  // Herdr always sends base64. Rejecting malformed input here keeps a corrupt
  // frame from becoming garbage on the browser's canvas.
  if (value.bytes.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.bytes)) return undefined;
  const chunk = Buffer.from(value.bytes, 'base64');
  return { type: 'frame', chunk, bytes: chunk.length, full: value.full === true };
}

/**
 * Encode one browser input payload for the PTY.
 *
 * ghostty-vt-js hands us two shapes through `onData`: engine/key-encoder
 * payloads are latin1 byte-strings (one char per byte), while typed IME text
 * and clipboard paste are ordinary Unicode strings. ASCII is identical in
 * both; a codepoint above 0x7F is text in every case that matters (CJK, emoji,
 * accented keys), so encode UTF-8. Encoding those as latin1 truncated each
 * character to its low byte, which is why Chinese arrived as `-?K?`.
 */
export function terminalInputBytes(data: string): Buffer {
  return Buffer.from(data, 'utf8');
}

/** The controller's input command; bytes keep control keys and pasted text intact. */
export function terminalInputCommand(data: string): string {
  return JSON.stringify({ type: 'terminal.input', bytes: terminalInputBytes(data).toString('base64') }) + '\n';
}

export function terminalResizeCommand(grid: TerminalGrid): string {
  return JSON.stringify({ type: 'terminal.resize', cols: grid.cols, rows: grid.rows }) + '\n';
}

export function terminalReleaseCommand(): string {
  return JSON.stringify({ type: 'terminal.release' }) + '\n';
}

export function sameTerminalGrid(left: TerminalGrid, right: TerminalGrid): boolean {
  return left.cols === right.cols && left.rows === right.rows;
}

/**
 * The grid a shared controller uses. One viewer decides it; with several, the
 * smallest wins so every viewer can show the whole screen (tmux's default).
 */
export function decideTerminalGeometry(proposals: readonly TerminalGrid[], current: TerminalGrid): TerminalGrid {
  if (proposals.length === 0) return current;
  if (proposals.length === 1) return normalizeTerminalGrid(proposals[0]) ?? current;
  return normalizeTerminalGrid({
    cols: Math.min(...proposals.map(value => value.cols)),
    rows: Math.min(...proposals.map(value => value.rows)),
  }) ?? current;
}

export type SpawnTerminal = typeof nodeSpawn;

export interface TerminalSessionOptions {
  paneId: string;
  socketPath: string;
  /** Injectable for tests; selects how `socketPath` is passed to Herdr. */
  platform?: NodeJS.Platform;
  initialGrid: TerminalGrid;
  binary?: string;
  spawn?: SpawnTerminal;
  /** Live VT screen/mouse mode switches; the app drops its scroll-mode cache here. */
  onModeTransition?: (paneId: string) => void;
  firstFrameTimeoutMs?: number;
  releaseGraceMs?: number;
  releaseCloseMs?: number;
  maxReplayBytes?: number;
  readScreen?: (paneId: string) => Promise<string>;
  snapshotTimeoutMs?: number;
}

type ReadyResult = { ok: true } | { ok: false; message: string };

const DEFAULT_SNAPSHOT_TIMEOUT_MS = 1500;
const MAX_SNAPSHOT_CHARS = 1024 * 1024;

/**
 * One controller can own a terminal at a time. Herdr refuses a second one with
 * `terminal attach failed: … already has an attached client; retry with --takeover`.
 * Keep the person's readable diagnosis instead of the generic "cannot connect".
 */
function closedMessage(reason: string): string {
  if (/already has an attached client/i.test(reason)) return '终端正被其他窗口占用，请关闭占用它的窗口后重试。';
  if (/detached/i.test(reason)) return '终端被其他窗口接管了，请重新打开终端分屏。';
  return '终端无法连接。';
}

export class TerminalSession {
  readonly paneId: string;
  private child!: ChildProcessWithoutNullStreams;
  private readonly binary: string;
  private readonly socketPath: string;
  private readonly platform: NodeJS.Platform;
  private readonly spawn: SpawnTerminal;
  /** Ignore stdout/exit events from a controller that was replaced by the takeover retry. */
  private generation = 0;
  private tookOver = false;
  private readonly clients = new Map<TerminalClient, TerminalGrid>();
  /** Clients that negotiated binary live output, so no JSON escaping is needed for them. */
  private readonly binaryClients = new Set<TerminalClient>();
  /** Trailing decoded text, so a mode sequence split across frames still matches. */
  private modeTail = '';
  private readonly onModeTransition: ((paneId: string) => void) | undefined;
  private readonly replay: TerminalReplay;
  /** Incremented by a non-empty full frame, which is a complete screen baseline. */
  private replayGeneration = 0;
  private readonly readScreen: ((paneId: string) => Promise<string>) | undefined;
  private readonly snapshotTimeoutMs: number;
  /** Concurrent attaches share one Herdr read. */
  private snapshotRead: Promise<string | undefined> | undefined;
  /** UTF-8 may split a character across controller frames; decode the byte stream, not each frame. */
  private readonly decoder = new TextDecoder('utf-8');
  private readonly firstFrameTimeoutMs: number;
  private readonly releaseGraceMs: number;
  private readonly releaseCloseMs: number;
  private geometryValue: TerminalGrid;
  private stderrTail = '';
  private stdoutBuffer = '';
  private settled = false;
  private closed = false;
  private released = false;
  private exitCode: number | null = null;
  private firstFrameTimer: NodeJS.Timeout | undefined;
  private releaseTimer: NodeJS.Timeout | undefined;
  private releaseCloseTimer: NodeJS.Timeout | undefined;
  private readonly ready: Promise<ReadyResult>;
  private settleReady!: (result: ReadyResult) => void;
  /** Called once the process is gone and no client can reuse this session. */
  onExit: (() => void) | undefined;

  constructor(options: TerminalSessionOptions) {
    this.paneId = options.paneId;
    this.geometryValue = normalizeTerminalGrid(options.initialGrid) ?? { cols: 80, rows: 24 };
    this.firstFrameTimeoutMs = options.firstFrameTimeoutMs ?? FIRST_FRAME_TIMEOUT_MS;
    this.releaseGraceMs = options.releaseGraceMs ?? RELEASE_GRACE_MS;
    this.releaseCloseMs = options.releaseCloseMs ?? RELEASE_CLOSE_MS;
    this.replay = new TerminalReplay(options.maxReplayBytes ?? MAX_REPLAY_BYTES);
    this.readScreen = options.readScreen;
    this.snapshotTimeoutMs = options.snapshotTimeoutMs ?? DEFAULT_SNAPSHOT_TIMEOUT_MS;
    this.onModeTransition = options.onModeTransition;
    this.ready = new Promise<ReadyResult>(resolve => { this.settleReady = resolve; });
    this.binary = options.binary ?? process.env.BETTER_HERDR_BIN ?? 'herdr';
    this.socketPath = options.socketPath;
    this.platform = options.platform ?? process.platform;
    this.spawn = options.spawn ?? nodeSpawn;
    this.spawnController();
  }

  /** Start the controller; the takeover retry re-enters here with an exclusive claim. */
  private spawnController(takeover = false): void {
    const generation = ++this.generation;
    this.stdoutBuffer = '';
    this.firstFrameTimer = setTimeout(() => this.fail('终端连接超时，请稍后重试。'), this.firstFrameTimeoutMs);
    this.firstFrameTimer.unref?.();
    const args = [
      'terminal', 'session', 'control', this.paneId,
      '--cols', String(this.geometryValue.cols),
      '--rows', String(this.geometryValue.rows),
      ...(takeover ? ['--takeover'] : []),
    ];
    this.child = this.spawn(this.binary, args, {
      env: { ...process.env, HERDR_SOCKET_PATH: herdrSocketEnvPath(this.socketPath, this.platform) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => { if (generation === this.generation) this.onStdout(String(chunk)); });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => {
      if (generation !== this.generation) return;
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-STDERR_TAIL_CHARS);
    });
    this.child.on('error', error => {
      if (generation !== this.generation) return;
      this.fail(`无法启动终端：${error.message}`);
    });
    this.child.on('exit', code => { if (generation === this.generation) this.onProcessExit(code); });
  }

  get geometry(): TerminalGrid { return { ...this.geometryValue }; }

  /** False once the controller is exiting or has been released; a new viewer needs a new session. */
  get usable(): boolean { return !this.closed && !this.released; }

  async attach(client: TerminalClient, viewport: TerminalGrid, capabilities?: TerminalCapabilities): Promise<void> {
    const ready = await this.ready;
    if (!ready.ok) { client.send({ kind: 'error', message: ready.message }); return; }
    if (this.closed || this.released) {
      client.send({ kind: 'exit', code: this.exitCode });
      return;
    }
    // A joining viewer must not register before its replay is ready: otherwise
    // an output frame could arrive before `attached` and interleave the screen.
    this.cancelRelease();
    // Read the snapshot before registering the client: output frames must never
    // arrive before `attached`, and a late viewer should start from one screen.
    let replay: string;
    if (this.replay.truncated) {
      const generation = this.replayGeneration;
      const snapshot = await this.readScreenSnapshot();
      // A non-empty full frame during the read is a fresher complete screen;
      // the older snapshot must not overwrite it. This is the only frame that
      // can arrive while the client is unregistered and still be missing from
      // the snapshot.
      if (generation !== this.replayGeneration && !this.replay.truncated && this.replay.text().length > 0) {
        replay = this.replay.text();
      } else {
        replay = snapshot === undefined ? this.replay.fallbackText() : this.replay.snapshotText(snapshot);
      }
    } else {
      replay = this.replay.text();
    }
    if (this.closed || this.released) {
      client.send({ kind: 'exit', code: this.exitCode });
      return;
    }
    this.clients.set(client, normalizeTerminalGrid(viewport) ?? this.geometryValue);
    // The server supports both optional channels; echoing a flag back is the
    // negotiated promise. `binaryOutput` is only real when this client has a
    // binary sink, otherwise the server would promise a channel it cannot use.
    const negotiated = normalizeTerminalCapabilities(capabilities);
    const binary = Boolean(negotiated?.binaryOutput && client.sendBinary);
    if (binary) this.binaryClients.add(client);
    else this.binaryClients.delete(client);
    let advertised: TerminalCapabilities | undefined;
    if (negotiated) {
      advertised = {};
      if (negotiated.wsScroll) advertised.wsScroll = true;
      if (binary) advertised.binaryOutput = true;
      if (!advertised.wsScroll && !advertised.binaryOutput) advertised = undefined;
    }
    const geometry = decideTerminalGeometry([...this.clients.values()], this.geometryValue);
    const changed = !sameTerminalGrid(geometry, this.geometryValue);
    if (changed) this.resize(geometry);
    client.send({ kind: 'attached', sessionId: this.paneId, geometry: this.geometryValue, replay, ...(advertised ? { capabilities: advertised } : {}) });
    if (changed) this.broadcastGeometry(client);
  }

  detach(client: TerminalClient): void {
    this.binaryClients.delete(client);
    if (!this.clients.delete(client) || this.closed) return;
    if (this.clients.size > 0) {
      const geometry = decideTerminalGeometry([...this.clients.values()], this.geometryValue);
      if (!sameTerminalGrid(geometry, this.geometryValue)) { this.resize(geometry); this.broadcastGeometry(); }
      return;
    }
    this.releaseTimer = setTimeout(() => this.release(), this.releaseGraceMs);
    this.releaseTimer.unref?.();
  }

  handle(client: TerminalClient, frame: TerminalClientFrame): void {
    if (this.closed || !this.clients.has(client)) return;
    if (frame.kind === 'input') this.write(terminalInputCommand(frame.data));
    else if (frame.kind === 'viewport') {
      this.clients.set(client, frame.viewport);
      const geometry = decideTerminalGeometry([...this.clients.values()], this.geometryValue);
      if (!sameTerminalGrid(geometry, this.geometryValue)) { this.resize(geometry); this.broadcastGeometry(); }
    } else if (frame.kind === 'kill') this.release();
  }

  /** Route logical wheels through Herdr's current VT mode, never guessed PTY bytes. */
  async scroll(request: TerminalScrollRequest): Promise<void> {
    if (!Number.isSafeInteger(request.lines) || Math.abs(request.lines) > TERMINAL_SCROLL_MAX_LINES) throw new Error('滚动行数无效。');
    if (request.lines === 0) return;
    const ready = await this.ready;
    if (!ready.ok) throw new Error(ready.message);
    if (this.closed || this.released || this.clients.size === 0) throw new Error('终端连接已关闭，请重新打开终端。');
    const { cols, rows } = this.geometryValue;
    const command = JSON.stringify({
      type: 'terminal.scroll', source: 'wheel',
      direction: request.lines < 0 ? 'up' : 'down', lines: 1,
      column: Math.max(0, Math.min(cols - 1, (request.column ?? Math.ceil(cols / 2)) - 1)),
      row: Math.max(0, Math.min(rows - 1, (request.row ?? Math.ceil(rows / 2)) - 1)),
    }) + '\n';
    // Herdr 0.9.3 applies `lines` only to host history. Mouse-reporting apps get
    // one wheel per command, so preserving merged gesture steps requires this
    // bounded batch of unit commands. Await the pipe write; never retry it.
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(command.repeat(Math.abs(request.lines)), error => error ? reject(error) : resolve());
    });
  }

  /** Stop the controller now; used by the server on shutdown. */
  dispose(): void {
    this.released = true;
    this.closed = true;
    this.clearTimers();
    try { this.child.stdin.end(); } catch { /* already closed */ }
    try { this.child.kill(); } catch { /* already gone */ }
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.stdoutBuffer.slice(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      this.onRecord(line);
    }
    // Keep a runaway incomplete line bounded; valid records are far smaller.
    if (this.stdoutBuffer.length > 2 * 1024 * 1024) this.stdoutBuffer = '';
  }

  private onRecord(line: string): void {
    const record = parseTerminalRecord(line);
    if (!record || this.closed) return;
    if (record.type === 'closed') { this.onControllerClosed(record.reason ?? ''); return; }
    if (!this.settled) {
      this.settled = true;
      if (this.firstFrameTimer) clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = undefined;
      this.settleReady({ ok: true });
    }
    // The Ghostty browser terminal's write() encodes strings as UTF-8, so the
    // controller's bytes must become text here. A streaming decoder keeps a
    // character split across two terminal.frame records intact.
    const data = this.decoder.decode(record.chunk, { stream: true });
    if (record.full && record.chunk.length > 0) this.replayGeneration++;
    // The bounded replay only serves a joining viewer; live output is never
    // dropped. A truncated replay is replaced by a screen snapshot on attach.
    this.replay.append({ data, bytes: record.bytes, full: record.full });
    this.noteOutputModes(data);
    this.broadcastOutput(record.chunk, data);
  }

  /**
   * Watch live VT bytes for a screen/mouse mode switch. The window keeps the
   * longest sequence minus one so a switch split across frames still matches,
   * and a match wholly inside the previous tail is not reported twice.
   */
  private noteOutputModes(data: string): void {
    if (!this.onModeTransition || data.length === 0) return;
    const window = this.modeTail + data;
    const tailLength = this.modeTail.length;
    this.modeTail = window.slice(-MODE_TAIL_CHARS);
    MODE_SEQUENCE.lastIndex = 0;
    for (let match = MODE_SEQUENCE.exec(window); match; match = MODE_SEQUENCE.exec(window)) {
      // A match wholly inside the previous tail was already judged last time.
      if (match.index + match[0].length <= tailLength) continue;
      const parameters = match[1];
      if (parameters === undefined || parameters.split(';').some(value => MODE_PARAMETERS[value] === true)) {
        this.onModeTransition(this.paneId);
        return;
      }
    }
  }

  /** Binary clients get the raw UTF-8 chunk; JSON clients keep an escaped string. */
  private broadcastOutput(chunk: Buffer, data: string): void {
    if (this.binaryClients.size === 0) {
      this.broadcast({ kind: 'output', data });
      return;
    }
    // One frame for every binary viewer: the raw chunk never depends on the client.
    const frame = encodeBinaryTerminalOutput(chunk);
    for (const client of this.clients.keys()) {
      try {
        if (this.binaryClients.has(client) && client.sendBinary) client.sendBinary(frame);
        else client.send({ kind: 'output', data });
      } catch { this.dropClient(client); }
    }
  }

  /** One screen is all a mirror can show; the replay exists only to paint a joining viewer. */
  private readScreenSnapshot(): Promise<string | undefined> {
    // Concurrent attaches should share one Herdr read, not stampede it.
    if (this.snapshotRead) return this.snapshotRead;
    const pending = this.performSnapshotRead().finally(() => {
      if (this.snapshotRead === pending) this.snapshotRead = undefined;
    });
    this.snapshotRead = pending;
    return pending;
  }

  private async performSnapshotRead(): Promise<string | undefined> {
    if (!this.readScreen) return undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), this.snapshotTimeoutMs);
      timer.unref?.();
    });
    try {
      const pending = this.readScreen(this.paneId);
      // The timeout may win; a rejection after that must not become unhandled.
      pending.catch(() => undefined);
      const snapshot = await Promise.race([pending, timeout]);
      if (typeof snapshot !== 'string' || snapshot.length === 0) return undefined;
      if (snapshot.length > MAX_SNAPSHOT_CHARS) return undefined;
      return snapshot;
    } catch {
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private resize(grid: TerminalGrid): void {
    this.geometryValue = grid;
    this.write(terminalResizeCommand(grid));
  }

  private write(command: string): void {
    if (this.closed) return;
    try { this.child.stdin.write(command); }
    catch { /* the exit handler reports the broken stream */ }
  }

  private broadcast(frame: TerminalServerFrame): void {
    for (const client of this.clients.keys()) {
      try { client.send(frame); }
      catch { this.dropClient(client); }
    }
  }

  private broadcastGeometry(exclude?: TerminalClient): void {
    for (const client of this.clients.keys()) if (client !== exclude) {
      try { client.send({ kind: 'geometry', geometry: this.geometryValue }); }
      catch { this.dropClient(client); }
    }
  }

  private dropClient(client: TerminalClient): void {
    this.binaryClients.delete(client);
    this.clients.delete(client);
  }

  /**
   * A pane another client already controls is the common, recoverable close: Herdr
   * answers "already has an attached client; retry with --takeover", and a stream that
   * is detached before its first frame is the same contention seen from the other side.
   * Retry once with that claim, before the first frame only, so a terminal that later
   * loses its stream is still reported as an exit instead of reopening in the background.
   */
  private onControllerClosed(reason: string): void {
    if (this.closed) return;
    if (!this.settled && !this.tookOver && /already has an attached client|detached/i.test(reason)) {
      this.tookOver = true;
      this.clearTimers();
      this.stderrTail = '';
      this.discardChild();
      this.spawnController(true);
      return;
    }
    this.finish(null, reason);
  }

  private fail(message: string): void {
    if (!this.settled) {
      this.settled = true;
      if (this.firstFrameTimer) clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = undefined;
      this.settleReady({ ok: false, message });
    } else if (!this.closed) {
      this.broadcast({ kind: 'error', message });
    }
    this.finish(null);
  }

  private onProcessExit(code: number | null): void {
    this.finish(code);
  }

  /** A replaced controller must not keep its claim on the terminal. */
  private discardChild(): void {
    try { this.child.stdin.end(); } catch { /* already closed */ }
    try { this.child.kill(); } catch { /* already gone */ }
  }

  private finish(code: number | null, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.exitCode = code;
    this.clearTimers();
    if (!this.settled) {
      this.settled = true;
      this.settleReady({ ok: false, message: this.stderrTail.trim() || closedMessage(reason) });
    } else if (!this.released) {
      this.broadcast({ kind: 'exit', code });
      const message = this.stderrTail.trim();
      if (message && code !== 0) this.broadcast({ kind: 'error', message });
    }
    this.clients.clear();
    this.binaryClients.clear();
    this.onExit?.();
  }

  private release(): void {
    if (this.closed || this.released) return;
    this.released = true;
    this.cancelRelease();
    this.write(terminalReleaseCommand());
    this.releaseCloseTimer = setTimeout(() => {
      try { this.child.stdin.end(); } catch { /* already closed */ }
      try { this.child.kill(); } catch { /* already gone */ }
    }, this.releaseCloseMs);
    this.releaseCloseTimer.unref?.();
  }

  private cancelRelease(): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    if (this.releaseCloseTimer) clearTimeout(this.releaseCloseTimer);
    this.releaseTimer = undefined;
    this.releaseCloseTimer = undefined;
  }

  private clearTimers(): void {
    if (this.firstFrameTimer) clearTimeout(this.firstFrameTimer);
    this.firstFrameTimer = undefined;
    this.cancelRelease();
  }
}

export interface TerminalPaneSessionsOptions {
  socketPath: string;
  binary?: string;
  spawn?: SpawnTerminal;
  firstFrameTimeoutMs?: number;
  releaseGraceMs?: number;
  readScreen?: (paneId: string) => Promise<string>;
  snapshotTimeoutMs?: number;
  /** A live VT mode switch, forwarded from every pane's controller. */
  onModeTransition?: (paneId: string) => void;
  /** A session exited or was closed; its scroll-mode cache is no longer valid. */
  onSessionClosed?: (paneId: string) => void;
}

/** One shared controller per Herdr pane, across every browser client. */
export class TerminalPaneSessions {
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly options: TerminalPaneSessionsOptions;

  constructor(options: TerminalPaneSessionsOptions) { this.options = options; }

  async attach(paneId: string, client: TerminalClient, viewport: TerminalGrid, capabilities?: TerminalCapabilities): Promise<TerminalSession> {
    let session = this.sessions.get(paneId);
    if (session && !session.usable) {
      session.dispose();
      this.sessions.delete(paneId);
      this.options.onSessionClosed?.(paneId);
      session = undefined;
    }
    if (!session) {
      session = new TerminalSession({
        paneId,
        socketPath: this.options.socketPath,
        binary: this.options.binary,
        spawn: this.options.spawn,
        initialGrid: viewport,
        firstFrameTimeoutMs: this.options.firstFrameTimeoutMs,
        releaseGraceMs: this.options.releaseGraceMs,
        readScreen: this.options.readScreen,
        snapshotTimeoutMs: this.options.snapshotTimeoutMs,
        onModeTransition: this.options.onModeTransition,
      });
      this.sessions.set(paneId, session);
      session.onExit = () => {
        if (this.sessions.get(paneId) !== session) return;
        this.sessions.delete(paneId);
        this.options.onSessionClosed?.(paneId);
      };
    }
    await session.attach(client, viewport, capabilities);
    return session;
  }

  detach(paneId: string, client: TerminalClient): void {
    this.sessions.get(paneId)?.detach(client);
  }

  /** Reuse the connected view's controller; scrolling must never take over a pane. */
  async scroll(paneId: string, request: TerminalScrollRequest): Promise<void> {
    const session = this.sessions.get(paneId);
    if (!session?.usable) throw new Error('终端尚未连接，请等待画面出现后重试。');
    await session.scroll(request);
  }

  /** Drop one pane's controller immediately; the pane itself is going away. */
  close(paneId: string): void {
    const session = this.sessions.get(paneId);
    if (!session) return;
    this.sessions.delete(paneId);
    session.dispose();
    this.options.onSessionClosed?.(paneId);
  }

  closeAll(): void {
    for (const [paneId, session] of this.sessions) {
      session.dispose();
      this.options.onSessionClosed?.(paneId);
    }
    this.sessions.clear();
  }
}
