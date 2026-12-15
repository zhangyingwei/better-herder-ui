import { HerdrClientError } from './herdr-client.js';
import { TERMINAL_SCROLL_MAX_LINES, type TerminalScrollRequest, type TerminalScrollState } from '../shared/terminal-scroll.js';

/**
 * Moves Herdr-owned history by confirmed offsets. With no host history, the
 * existing terminal controller can send terminal.scroll: Herdr itself chooses
 * mouse reporting, alternate scrolling or host history from the live VT state.
 * Zero host rows are normal for full-screen Claude and do not imply that the
 * application cannot scroll. The mirror must never guess its mouse encoding.
 */
export interface TerminalScrollTransport {
  call<T = any>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

export interface TerminalScrollController {
  read(paneId: string): Promise<TerminalScrollState>;
  scroll(paneId: string, request: TerminalScrollRequest): Promise<TerminalScrollState>;
  /** Drop one pane's cached application mode; a VT mode switch or a closed session calls this. */
  invalidate(paneId: string): void;
}

/** How long a confirmed application mode may skip the extra `pane.get` read. */
export const DEFAULT_APPLICATION_CACHE_TTL_MS = 1500;

export interface TerminalScrollOptions {
  /** Overrides `DEFAULT_APPLICATION_CACHE_TTL_MS`; a negative or zero TTL disables the cache. */
  applicationCacheTtlMs?: number;
  /** Test seam for TTL expiry; production reads the wall clock. */
  now?: () => number;
}

interface CachedApplication {
  state: TerminalScrollState;
  at: number;
}

/** An API-level answer; `expose` lets the app error handler show the real reason. */
export class TerminalScrollError extends Error {
  readonly statusCode: number;
  readonly expose = true;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'TerminalScrollError';
    this.statusCode = statusCode;
  }
}

const NO_SCROLL_STATE = '暂时无法获取这个终端的滚动状态。';
const APPLICATION_NO_HOST_SCROLL = '这个应用的滚动通道尚未连接，请重新打开终端。';
const TERMINAL_HAS_NO_HISTORY = '终端暂时没有可滚动的内容。';

interface NativeScroll {
  offsetFromBottom: number;
  maxOffsetFromBottom: number;
  viewportRows: number;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Herdr's snake_case scroll facts; anything else is not a position worth acting on. */
function parseScroll(value: unknown): NativeScroll | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const offsetFromBottom = integer(record.offset_from_bottom);
  const maxOffsetFromBottom = integer(record.max_offset_from_bottom);
  const viewportRows = integer(record.viewport_rows);
  if (offsetFromBottom === undefined || maxOffsetFromBottom === undefined || viewportRows === undefined) return undefined;
  if (offsetFromBottom > maxOffsetFromBottom) return undefined;
  return { offsetFromBottom, maxOffsetFromBottom, viewportRows };
}

function stateFrom(scroll: NativeScroll, agent?: string, logicalScroll = false): TerminalScrollState {
  if (scroll.maxOffsetFromBottom === 0) {
    if (logicalScroll) return { mode: 'application', ...scroll, applicationInput: 'herdr' };
    return { mode: 'unavailable', ...scroll, message: agent ? APPLICATION_NO_HOST_SCROLL : TERMINAL_HAS_NO_HISTORY };
  }
  return { mode: 'history', ...scroll };
}

function unavailable(message: string): TerminalScrollState {
  return { mode: 'unavailable', offsetFromBottom: 0, maxOffsetFromBottom: 0, viewportRows: 0, message };
}

/** A vanished pane is a 404; everything else is an honest upstream failure. */
function rpcFailure(error: unknown, action: 'read' | 'write'): TerminalScrollError {
  if (error instanceof HerdrClientError) {
    if (['pane_not_found', 'pane_not_restored', 'no_terminal'].includes(error.code)) {
      return new TerminalScrollError(404, '终端不存在或已关闭。');
    }
    return new TerminalScrollError(502, action === 'read'
      ? `无法读取终端滚动状态（${error.code}）。`
      : `Herdr 未确认滚动结果（${error.code}）；请求没有重试。`);
  }
  return new TerminalScrollError(502, action === 'read'
    ? '无法读取终端滚动状态，请稍后重试。'
    : 'Herdr 未确认滚动结果，请稍后重试。');
}

function paneOf(result: unknown, action: 'read' | 'write'): Record<string, unknown> {
  const pane = (result as { pane?: unknown } | null | undefined)?.pane;
  if (!pane || typeof pane !== 'object' || Array.isArray(pane)) {
    throw new TerminalScrollError(502, action === 'read'
      ? 'Herdr 返回了无法识别的终端信息，未读取滚动状态。'
      : 'Herdr 没有返回滚动后的终端状态，无法确认结果；请刷新后再试。');
  }
  return pane as Record<string, unknown>;
}

/**
 * Validate one HTTP body against the shared protocol. `lines` is the only
 * required field and must be a whole number inside the request bound.
 */
export function parseTerminalScrollRequest(value: unknown): TerminalScrollRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TerminalScrollError(400, '滚动请求内容无效。');
  }
  const input = value as Record<string, unknown>;
  const lines = input.lines;
  if (typeof lines !== 'number' || !Number.isInteger(lines) || Math.abs(lines) > TERMINAL_SCROLL_MAX_LINES) {
    throw new TerminalScrollError(400, `滚动行数必须是 -${TERMINAL_SCROLL_MAX_LINES} 到 ${TERMINAL_SCROLL_MAX_LINES} 之间的整数。`);
  }
  const request: TerminalScrollRequest = { lines };
  for (const key of ['column', 'row'] as const) {
    const coordinate = input[key];
    if (coordinate === undefined) continue;
    if (typeof coordinate !== 'number' || !Number.isInteger(coordinate) || coordinate < 1 || coordinate > 100_000) {
      throw new TerminalScrollError(400, '终端行列坐标无效。');
    }
    request[key] = coordinate;
  }
  return request;
}

export function createTerminalScroll(
  transport: TerminalScrollTransport,
  logicalScroll?: (paneId: string, request: TerminalScrollRequest) => Promise<void>,
  options: TerminalScrollOptions = {},
): TerminalScrollController {
  const cacheTtlMs = options.applicationCacheTtlMs ?? DEFAULT_APPLICATION_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const applications = new Map<string, CachedApplication>();

  function invalidate(paneId: string): void {
    applications.delete(paneId);
  }

  function remember(paneId: string, state: TerminalScrollState): void {
    if (logicalScroll && cacheTtlMs > 0 && state.mode === 'application') applications.set(paneId, { state, at: now() });
    else applications.delete(paneId);
  }

  /** A fresh application mode is the only cacheable answer: it skips the read before a scroll. */
  function cachedApplication(paneId: string): TerminalScrollState | undefined {
    const cached = applications.get(paneId);
    if (!cached) return undefined;
    if (now() - cached.at >= cacheTtlMs) {
      applications.delete(paneId);
      return undefined;
    }
    return cached.state;
  }

  /** Read the pane's position and agent label; a missing scroll means Herdr reports none. */
  async function paneFacts(paneId: string): Promise<{ scroll: unknown; agent?: string }> {
    let result: unknown;
    try {
      result = await transport.call('pane.get', { pane_id: paneId });
    } catch (error) {
      throw rpcFailure(error, 'read');
    }
    const pane = paneOf(result, 'read');
    return {
      scroll: pane.scroll,
      ...(typeof pane.agent === 'string' && pane.agent ? { agent: pane.agent } : {}),
    };
  }

  async function read(paneId: string): Promise<TerminalScrollState> {
    let facts: { scroll: unknown; agent?: string };
    try {
      facts = await paneFacts(paneId);
    } catch (error) {
      invalidate(paneId);
      throw error;
    }
    if (facts.scroll == null) {
      invalidate(paneId);
      return unavailable(NO_SCROLL_STATE);
    }
    const scroll = parseScroll(facts.scroll);
    if (!scroll) {
      invalidate(paneId);
      throw new TerminalScrollError(502, 'Herdr 返回的滚动状态无法识别，未执行滚动。');
    }
    const state = stateFrom(scroll, facts.agent, Boolean(logicalScroll));
    remember(paneId, state);
    return state;
  }

  async function scroll(paneId: string, request: TerminalScrollRequest): Promise<TerminalScrollState> {
    // A confirmed full-screen application has no host history to read: the
    // logical wheel is the only truthful path and needs no extra IPC round-trip.
    const cached = logicalScroll ? cachedApplication(paneId) : undefined;
    if (cached && logicalScroll) {
      if (request.lines !== 0) {
        try { await logicalScroll(paneId, request); }
        catch (error) {
          // The cached mode may be stale; a failed write must not keep steering
          // later gestures into a controller that no longer accepts them.
          invalidate(paneId);
          throw new TerminalScrollError(502, error instanceof Error ? `终端滚动未确认：${error.message}` : '终端滚动未确认，请重新连接后重试。');
        }
        // A confirmed gesture extends the sliding TTL so long scrolls keep the
        // fast path without re-reading the pane between every gesture.
        remember(paneId, cached);
      }
      return { ...cached };
    }

    let facts: { scroll: unknown; agent?: string };
    try {
      facts = await paneFacts(paneId);
    } catch (error) {
      invalidate(paneId);
      throw error;
    }
    if (facts.scroll == null) {
      invalidate(paneId);
      return unavailable(NO_SCROLL_STATE);
    }
    const current = parseScroll(facts.scroll);
    if (!current) {
      invalidate(paneId);
      throw new TerminalScrollError(502, 'Herdr 返回的滚动状态无法识别，未执行滚动。');
    }
    const before = stateFrom(current, facts.agent, Boolean(logicalScroll));
    if (before.mode === 'application' && logicalScroll) {
      remember(paneId, before);
      if (request.lines !== 0) {
        try { await logicalScroll(paneId, request); }
        catch (error) {
          invalidate(paneId);
          throw new TerminalScrollError(502, error instanceof Error ? `终端滚动未确认：${error.message}` : '终端滚动未确认，请重新连接后重试。');
        }
      }
      // Application offsets are not exposed by Herdr. This confirms delivery to
      // the controller, never a claimed application position or movement amount.
      return before;
    }
    if (before.mode !== 'history') {
      invalidate(paneId);
      return before;
    }
    const target = Math.max(0, Math.min(current.maxOffsetFromBottom, current.offsetFromBottom - request.lines));
    if (request.lines === 0 || target === current.offsetFromBottom) return before;

    let result: unknown;
    try {
      result = await transport.call('pane.scroll', { pane_id: paneId, offset_from_bottom: target });
    } catch (error) {
      invalidate(paneId);
      throw rpcFailure(error, 'write');
    }
    const afterRaw = paneOf(result, 'write').scroll;
    if (afterRaw == null) {
      invalidate(paneId);
      throw new TerminalScrollError(502, 'Herdr 没有确认滚动后的位置，无法确认结果；请刷新后再试。');
    }
    const after = parseScroll(afterRaw);
    if (!after) {
      invalidate(paneId);
      throw new TerminalScrollError(502, 'Herdr 返回的滚动后位置无法识别，无法确认结果；请刷新后再试。');
    }
    const state = stateFrom(after, facts.agent, Boolean(logicalScroll));
    remember(paneId, state);
    return state;
  }

  return { read, scroll, invalidate };
}
