import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HerdrClientError } from './herdr-client.js';
import { createApp } from './app.js';
import { PushService } from './push.js';
import { TerminalPaneSessions } from './terminal-sessions.js';
import { createTerminalScroll, DEFAULT_APPLICATION_CACHE_TTL_MS, parseTerminalScrollRequest, TerminalScrollError } from './terminal-scroll.js';
import { TERMINAL_SCROLL_MAX_LINES, type TerminalScrollRequest } from '../shared/terminal-scroll.js';
import type { HerdrTransport, NativeSnapshot } from './herdr-service.js';

type Scroll = { offset_from_bottom: number; max_offset_from_bottom: number; viewport_rows: number };
type Rpc = { method: string; params: Record<string, unknown> };

/** Herdr's pane.get/pane.scroll answers; every other RPC is a test failure. */
class FakeScrollTransport extends EventEmitter implements HerdrTransport {
  connected = true;
  calls: Rpc[] = [];
  scroll: Scroll | null = { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 };
  /** The live pane's agent label; Herdr reports it on pane.get, and the empty-history hint uses it. */
  paneAgent: string | null = null;
  getError: Error | null = null;
  scrollError: Error | null = null;
  /** Replaces the pane.scroll answer so a test can prove a missing confirmation is not success. */
  scrollAnswer: unknown = undefined;
  /** Replaces the pane.get pane object to prove malformed state is rejected. */
  paneAnswer: Record<string, unknown> | undefined = undefined;

  close() { this.connected = false; }
  methods() { return this.calls.map(call => call.method); }
  callsFor(method: string) { return this.calls.filter(call => call.method === method); }

  async call<T = any>(method: string, params: Record<string, unknown>): Promise<T> {
    this.assertAllowed(method);
    this.calls.push({ method, params: structuredClone(params) });
    if (method === 'pane.get') {
      if (this.getError) throw this.getError;
      const pane = this.paneAnswer ?? { pane_id: params.pane_id };
      return { type: 'pane_info', pane: { ...pane, pane_id: params.pane_id, ...(this.paneAgent ? { agent: this.paneAgent } : {}), ...(this.paneAnswer ? {} : { scroll: this.scroll ? { ...this.scroll } : null }) } } as T;
    }
    if (method === 'pane.scroll') {
      if (this.scrollError) throw this.scrollError;
      if (this.scrollAnswer !== undefined) return this.scrollAnswer as T;
      assert.ok(this.scroll, 'pane.scroll must only be called when Herdr reported history');
      this.scroll.offset_from_bottom = Number(params.offset_from_bottom);
      return { type: 'pane_info', pane: { pane_id: params.pane_id, scroll: { ...this.scroll } } } as T;
    }
    throw new Error(`Unexpected RPC in scroll tests: ${method}`);
  }

  private assertAllowed(method: string): void {
    if (method === 'pane.get' || method === 'pane.scroll') return;
    throw new Error(`A scroll must never send terminal input or run another RPC (${method})`);
  }
}

function controller(transport: FakeScrollTransport) {
  return createTerminalScroll(transport);
}

async function expectedError(promise: Promise<unknown>, statusCode: number): Promise<TerminalScrollError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  assert.ok(error instanceof TerminalScrollError, `expected TerminalScrollError, got ${String(error)}`);
  assert.equal(error.statusCode, statusCode, `expected HTTP ${statusCode}, got ${error.statusCode}: ${error.message}`);
  return error;
}

test('GET reports the position Herdr actually holds and sends no terminal input', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  const state = await controller(herdr).read('pane-1');
  assert.deepEqual(state, { mode: 'history', offsetFromBottom: 10, maxOffsetFromBottom: 100, viewportRows: 24 },
    'the GET answer must be Herdr\'s own scroll position');
  assert.deepEqual(herdr.methods(), ['pane.get'], 'reading state must not move the pane');
  assert.equal(state.applicationInput, undefined, 'native history needs no application input');
});

test('native history stays scrollable when the viewport already sits at the bottom', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await controller(herdr).read('pane-1');
  assert.equal(state.mode, 'history', 'history exists even at offset 0');
  assert.equal(state.offsetFromBottom, 0, 'offset 0 is the bottom');
});

test('negative lines move toward history by exactly the requested offset', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  const state = await controller(herdr).scroll('pane-1', { lines: -2 });
  const scrollCalls = herdr.callsFor('pane.scroll');
  assert.equal(scrollCalls.length, 1, 'one gesture is one pane.scroll call');
  assert.equal(scrollCalls[0]?.params.offset_from_bottom, 12, 'offset_from_bottom must increase by 2 lines');
  assert.equal(state.offsetFromBottom, 12, 'the answer must be the position Herdr confirmed');
  assert.equal(state.maxOffsetFromBottom, 100, 'the answer keeps the real maximum');
  assert.equal(state.mode, 'history', 'the native history path stays in history mode');
  assert.deepEqual(herdr.methods(), ['pane.get', 'pane.scroll'], 'exactly one read and one write, no input');
});

test('positive lines move toward newer output by exactly the requested offset', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  const state = await controller(herdr).scroll('pane-1', { lines: 3 });
  assert.equal(herdr.callsFor('pane.scroll')[0]?.params.offset_from_bottom, 7, 'offset_from_bottom must decrease by 3');
  assert.equal(state.offsetFromBottom, 7, 'the confirmed position comes back to the caller');
});

test('the target clamps at the bottom of history', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 2, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await controller(herdr).scroll('pane-1', { lines: 10 });
  assert.equal(herdr.callsFor('pane.scroll')[0]?.params.offset_from_bottom, 0, 'a long scroll toward newer output stops at offset 0');
  assert.equal(state.offsetFromBottom, 0, 'the answer is the clamped position');
});

test('a target equal to the current position does not write', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 100, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await controller(herdr).scroll('pane-1', { lines: -10 });
  assert.deepEqual(herdr.methods(), ['pane.get'], 'scrolling past maximum history is a read-only no-op');
  assert.equal(state.offsetFromBottom, 100, 'the unchanged position is reported');
  assert.equal(state.mode, 'history', 'the pane still has history');
});

test('zero lines reads state and never sends input', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  const state = await controller(herdr).scroll('pane-1', { lines: 0 });
  assert.deepEqual(herdr.methods(), ['pane.get'], 'zero lines must not write or send input');
  assert.equal(state.offsetFromBottom, 10, 'zero lines returns the current position');
  assert.equal(state.mode, 'history', 'the pane is still reported truthfully');
});

test('zero host history delegates to Herdr logical scrolling without assuming an Agent type', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const sent: { paneId: string; request: TerminalScrollRequest }[] = [];
  const scroll = createTerminalScroll(herdr, async (paneId: string, request: TerminalScrollRequest) => { sent.push({ paneId, request }); });
  const initial = await scroll.read('pane-1');
  assert.equal(initial.mode, 'application', 'zero host rows do not mean that a full-screen application cannot scroll');
  assert.equal(initial.applicationInput, 'herdr', 'Herdr chooses the runtime input encoding');
  assert.equal(initial.message, undefined, 'a supported logical scroll path must not show an unavailable notice');
  assert.equal(sent.length, 0, 'reading capability must not send a scroll command');
  const request = { lines: -5, column: 11, row: 6 };
  const state = await scroll.scroll('pane-1', request);
  assert.deepEqual(sent, [{ paneId: 'pane-1', request }], 'the existing controller receives the complete signed gesture');
  assert.equal(state.mode, 'application', 'application scrolling must not use native zero as its boundary');
  assert.deepEqual(herdr.methods(), ['pane.get'], 'a fresh application read is reused, so scrolling needs no second pane.get and no pane.scroll');
});

test('a fresh application mode scrolls without a second pane.get', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  let clock = 10_000;
  const sent: TerminalScrollRequest[] = [];
  const scroll = createTerminalScroll(herdr, async (_paneId, request) => { sent.push(request); },
    { applicationCacheTtlMs: 1000, now: () => clock });
  assert.equal((await scroll.read('pane-1')).mode, 'application', 'the read confirms a full-screen application');
  const state = await scroll.scroll('pane-1', { lines: -5, column: 3, row: 4 });
  assert.equal(state.mode, 'application', 'the cached answer is still the application mode');
  assert.deepEqual(sent, [{ lines: -5, column: 3, row: 4 }], 'the gesture reaches the logical controller intact');
  clock += 999;
  await scroll.scroll('pane-1', { lines: 1 });
  assert.deepEqual(herdr.methods(), ['pane.get'], 'inside the TTL no extra Herdr read is issued');
  assert.equal(sent.length, 2, 'both gestures are delivered');
});

test('the application cache expires after its TTL and re-reads Herdr', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  let clock = 0;
  const scroll = createTerminalScroll(herdr, async () => undefined, { applicationCacheTtlMs: DEFAULT_APPLICATION_CACHE_TTL_MS, now: () => clock });
  await scroll.read('pane-1');
  clock += DEFAULT_APPLICATION_CACHE_TTL_MS;
  const state = await scroll.scroll('pane-1', { lines: -1 });
  assert.equal(state.mode, 'application', 'the mode is reconfirmed');
  assert.deepEqual(herdr.methods(), ['pane.get', 'pane.get'], 'an expired mode costs one fresh read');
});

test('invalidate forces the next scroll to re-read Herdr and use native offsets', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const logical: TerminalScrollRequest[] = [];
  const scroll = createTerminalScroll(herdr, async (_paneId, request) => { logical.push(request); },
    { applicationCacheTtlMs: 10_000, now: () => 0 });
  await scroll.read('pane-1');
  // The application exited and the shell now has history: only a fresh read can tell.
  herdr.scroll = { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 };
  scroll.invalidate('pane-1');
  const state = await scroll.scroll('pane-1', { lines: -2 });
  assert.equal(state.mode, 'history', 'the invalidated cache falls back to the real history path');
  assert.equal(state.offsetFromBottom, 12, 'history keeps its exact confirmed offset');
  assert.deepEqual(logical, [], 'stale application scrolling must never receive the gesture');
  assert.deepEqual(herdr.methods(), ['pane.get', 'pane.get', 'pane.scroll'], 'invalidation costs one read before the native write');
});

test('a failed logical scroll drops the cache instead of repeating the stale mode', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  let calls = 0;
  const scroll = createTerminalScroll(herdr, async () => { calls++; throw new Error('终端滚动连接已断开'); },
    { applicationCacheTtlMs: 10_000, now: () => 0 });
  await scroll.read('pane-1');
  const error = await expectedError(scroll.scroll('pane-1', { lines: -2 }), 502);
  assert.match(error.message, /终端滚动连接已断开/, 'the failure stays diagnosable');
  // Herdr now reports a real history pane; without invalidation the stale cache
  // would keep feeding gestures to the dead controller.
  herdr.scroll = { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await scroll.scroll('pane-1', { lines: -2 });
  assert.equal(state.mode, 'history', 'the next gesture re-reads the pane');
  assert.equal(calls, 1, 'the failed logical write is never retried');
});

test('a failed pane.get clears the application cache', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const logical: TerminalScrollRequest[] = [];
  const scroll = createTerminalScroll(herdr, async (_paneId, request) => { logical.push(request); },
    { applicationCacheTtlMs: 10_000, now: () => 0 });
  await scroll.read('pane-1');
  herdr.getError = new HerdrClientError('timeout', 'Herdr pane.get timed out');
  await expectedError(scroll.read('pane-1'), 502);
  herdr.getError = null;
  herdr.scroll = { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await scroll.scroll('pane-1', { lines: -2 });
  assert.equal(state.mode, 'history', 'after the failed read the next scroll trusts Herdr again');
  assert.equal(state.offsetFromBottom, 12, 'the confirmed history offset is exact');
  assert.deepEqual(logical, [], 'no stale application gesture is delivered');
});

test('an unavailable read clears the application cache', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const scroll = createTerminalScroll(herdr, async () => undefined, { applicationCacheTtlMs: 10_000, now: () => 0 });
  await scroll.read('pane-1');
  herdr.scroll = null;
  assert.equal((await scroll.read('pane-1')).mode, 'unavailable', 'a missing scroll field is not an application mode');
  herdr.scroll = { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 };
  const state = await scroll.scroll('pane-1', { lines: -2 });
  assert.equal(state.mode, 'history', 'the cleared cache cannot keep claiming the application mode');
  assert.equal(state.offsetFromBottom, 12, 'history still moves by confirmed offsets');
});

test('a zero TTL disables the application fast path', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const scroll = createTerminalScroll(herdr, async () => undefined, { applicationCacheTtlMs: 0 });
  await scroll.read('pane-1');
  await scroll.scroll('pane-1', { lines: -1 });
  assert.deepEqual(herdr.methods(), ['pane.get', 'pane.get'], 'a disabled cache always re-reads before scrolling');
});

test('native history still uses confirmed offsets when logical scrolling is available', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  let logicalCalls = 0;
  const scroll = createTerminalScroll(herdr, async () => { logicalCalls++; });
  const state = await scroll.scroll('pane-1', { lines: -2 });
  assert.equal(state.offsetFromBottom, 12, 'native history retains its confirmed offset and edge handling');
  assert.equal(logicalCalls, 0, 'one gesture must not reach both scroll paths');
});

test('zero application movement never writes and a failed controller is not retried', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  let calls = 0;
  const scroll = createTerminalScroll(herdr, async () => { calls++; throw new Error('终端滚动连接已断开'); });
  assert.equal((await scroll.scroll('pane-1', { lines: 0 })).mode, 'application', 'zero movement still reports the logical capability');
  assert.equal(calls, 0, 'zero movement must not reach the controller');
  const error = await expectedError(scroll.scroll('pane-1', { lines: -2 }), 502);
  assert.match(error.message, /终端滚动连接已断开/, 'a controller failure must be visible');
  assert.equal(calls, 1, 'an uncertain application scroll must never be replayed');
});

test('a pane without native history is reported unavailable, not as a silent success', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const state = await controller(herdr).scroll('pane-1', { lines: -5 });
  assert.equal(state.mode, 'unavailable', 'zero native history cannot claim a history scroll');
  assert.ok(state.message && state.message.length > 0, 'unavailable state must explain why');
  assert.deepEqual(herdr.methods(), ['pane.get'], 'no pane.scroll and no application input are sent');
  assert.equal(state.applicationInput, undefined, 'no unverified application capability may be advertised');
});

test('without a logical controller an Agent gets a short connection hint, not guessed keys', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  herdr.paneAgent = 'claude';
  const state = await controller(herdr).read('pane-1');
  assert.equal(state.mode, 'unavailable', 'a live Agent pane without host history stays unavailable');
  assert.match(state.message ?? '', /应用/, 'the hint should name the application, not the server internals');
  assert.ok(!/Herdr|全屏|未经验证|风险/.test(state.message ?? ''), 'user text must not carry implementation terms or risk prose');
  assert.ok((state.message ?? '').length <= 32, `the hint must stay short, got ${state.message?.length}`);
});

test('a zero-history plain terminal says there is nothing to scroll yet', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const state = await controller(herdr).read('pane-1');
  assert.equal(state.mode, 'unavailable', 'an empty shell has no history');
  assert.match(state.message ?? '', /终端/, 'a plain terminal should be called a terminal');
  assert.ok(!/应用/.test(state.message ?? ''), 'an empty shell is not an application with its own scroll keys');
});

test('zero lines on a pane without history still sends nothing', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
  const state = await controller(herdr).scroll('pane-1', { lines: 0 });
  assert.equal(state.mode, 'unavailable', 'a zero-history pane remains unavailable');
  assert.deepEqual(herdr.methods(), ['pane.get'], 'zero lines must never reach the PTY');
});

test('a missing Herdr scroll field is an explicit unavailable state', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.paneAnswer = { pane_id: 'pane-1' };
  const state = await controller(herdr).read('pane-1');
  assert.equal(state.mode, 'unavailable', 'no scroll information means no claim about history');
  assert.ok(state.message && state.message.length > 0, 'the reason must be displayable');
});

test('malformed scroll numbers are rejected instead of reported as a position', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.paneAnswer = { pane_id: 'pane-1', scroll: { offset_from_bottom: 0, max_offset_from_bottom: '100', viewport_rows: 24 } };
  const error = await expectedError(controller(herdr).read('pane-1'), 502);
  assert.match(error.message, /滚动状态/, 'the message must name the failed read');
});

test('an inconsistent offset above the maximum is not trusted', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.paneAnswer = { pane_id: 'pane-1', scroll: { offset_from_bottom: 20, max_offset_from_bottom: 10, viewport_rows: 24 } };
  await expectedError(controller(herdr).read('pane-1'), 502);
});

test('a pane that disappeared during the read maps to not found', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.getError = new HerdrClientError('pane_not_found', 'pane not found');
  const error = await expectedError(controller(herdr).read('pane-1'), 404);
  assert.ok(error.message.length > 0, 'a not-found answer must have a displayable message');
});

test('an unexpected RPC failure while reading is a 502 with no retry', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.getError = new HerdrClientError('timeout', 'Herdr pane.get timed out');
  const error = await expectedError(controller(herdr).read('pane-1'), 502);
  assert.match(error.message, /timeout|读取/, 'the error must stay diagnosable');
  assert.deepEqual(herdr.methods(), ['pane.get'], 'a failed read is not retried implicitly');
});

test('a failed write reports an unconfirmed result and sends no input', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scrollError = new HerdrClientError('timeout', 'Herdr pane.scroll timed out');
  const error = await expectedError(controller(herdr).scroll('pane-1', { lines: -2 }), 502);
  assert.match(error.message, /未确认|未重试/, 'the caller must know the write was not confirmed');
  assert.deepEqual(herdr.methods(), ['pane.get', 'pane.scroll'], 'the write is attempted once and never repeated');
});

test('a write answer without a confirmed position is not reported as success', { timeout: 5000 }, async () => {
  const herdr = new FakeScrollTransport();
  herdr.scrollAnswer = { type: 'pane_info', pane: { pane_id: 'pane-1' } };
  const error = await expectedError(controller(herdr).scroll('pane-1', { lines: -2 }), 502);
  assert.ok(error.message.length > 0, 'an unconfirmed write must explain itself');
});

test('parseTerminalScrollRequest accepts the integer protocol range', { timeout: 5000 }, () => {
  assert.deepEqual(parseTerminalScrollRequest({ lines: 0 }), { lines: 0 }, 'zero is a valid read-only request');
  assert.deepEqual(parseTerminalScrollRequest({ lines: -TERMINAL_SCROLL_MAX_LINES }), { lines: -TERMINAL_SCROLL_MAX_LINES }, 'the negative bound is inclusive');
  assert.deepEqual(parseTerminalScrollRequest({ lines: TERMINAL_SCROLL_MAX_LINES, column: 1, row: 2 }), { lines: TERMINAL_SCROLL_MAX_LINES, column: 1, row: 2 }, 'coordinates pass through when valid');
});

test('parseTerminalScrollRequest rejects non-integer and out-of-range lines', { timeout: 5000 }, () => {
  for (const lines of [TERMINAL_SCROLL_MAX_LINES + 1, -TERMINAL_SCROLL_MAX_LINES - 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null, undefined]) {
    assert.throws(() => parseTerminalScrollRequest({ lines }), (error: unknown) => error instanceof TerminalScrollError && error.statusCode === 400,
      `lines=${String(lines)} must be rejected with 400`);
  }
});

test('parseTerminalScrollRequest rejects an unusable body or coordinates', { timeout: 5000 }, () => {
  for (const body of [undefined, null, 'lines', [], 3]) {
    assert.throws(() => parseTerminalScrollRequest(body), (error: unknown) => error instanceof TerminalScrollError && error.statusCode === 400,
      'a non-object body must be rejected');
  }
  for (const extra of [{ column: 0 }, { column: 1.5 }, { row: -1 }, { row: '2' }]) {
    assert.throws(() => parseTerminalScrollRequest({ lines: 1, ...extra }), (error: unknown) => error instanceof TerminalScrollError && error.statusCode === 400,
      `invalid coordinate ${JSON.stringify(extra)} must be rejected`);
  }
});

// The HTTP layer is a separate contract: auth, pane lookup, validation and error status.

class FakeRouteHerdr extends EventEmitter implements HerdrTransport {
  connected = true;
  calls: Rpc[] = [];
  scroll = new Map<string, Scroll | null>();
  getError = new Map<string, Error>();
  scrollError = new Map<string, Error>();

  constructor(readonly native: NativeSnapshot) { super(); }
  close() { this.connected = false; }
  callsFor(method: string) { return this.calls.filter(call => call.method === method); }
  sentInput() { return this.calls.filter(call => /send_(?:input|keys|text)|terminal\.input/.test(call.method)); }

  async call<T = any>(method: string, params: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, params: structuredClone(params) });
    switch (method) {
      case 'session.snapshot': return { snapshot: structuredClone(this.native) } as T;
      case 'pane.list': return { panes: this.native.panes.map(pane => ({ pane_id: pane.pane_id })) } as T;
      case 'pane.get': {
        const paneId = String(params.pane_id);
        const failure = this.getError.get(paneId);
        if (failure) throw failure;
        const scroll = this.scroll.get(paneId);
        const agent = this.native.panes.find(pane => pane.pane_id === paneId)?.agent;
        return { type: 'pane_info', pane: { pane_id: paneId, ...(agent ? { agent } : {}), scroll: scroll ? { ...scroll } : null } } as T;
      }
      case 'pane.scroll': {
        const paneId = String(params.pane_id);
        const failure = this.scrollError.get(paneId);
        if (failure) throw failure;
        const scroll = this.scroll.get(paneId);
        assert.ok(scroll, `pane.scroll must only address a pane with history (${paneId})`);
        scroll.offset_from_bottom = Number(params.offset_from_bottom);
        return { type: 'pane_info', pane: { pane_id: paneId, scroll: { ...scroll } } } as T;
      }
      case 'agent.read': return { read: { text: '' } } as T;
      default: throw new Error(`Unexpected RPC in scroll route tests: ${method}`);
    }
  }
}

async function setupRoute(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'bh-scroll-route-'));
  const dataDir = join(root, 'data');
  await mkdir(dataDir);
  const native: NativeSnapshot = {
    version: 'fixture-herdr-scroll', protocol: 1, focused_tab_id: 'tab-1',
    workspaces: [{ workspace_id: 'ws-1', label: 'one', active_tab_id: 'tab-1' }],
    tabs: [{ tab_id: 'tab-1', workspace_id: 'ws-1', label: '1', number: 1 }],
    panes: [
      { pane_id: 'pane-terminal', workspace_id: 'ws-1', tab_id: 'tab-1', cwd: root, agent_status: 'idle' },
      { pane_id: 'pane-agent', workspace_id: 'ws-1', tab_id: 'tab-1', cwd: root, agent: 'claude', agent_status: 'idle', interactive_ready: true, agent_session: { agent: 'claude', kind: 'id', source: 'fixture', value: 'scroll-session' } },
    ],
    agents: [],
  };
  const herdr = new FakeRouteHerdr(native);
  herdr.scroll.set('pane-terminal', { offset_from_bottom: 10, max_offset_from_bottom: 100, viewport_rows: 24 });
  herdr.scroll.set('pane-agent', { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 });
  const push = await PushService.create({ dataDir, send: async () => undefined });
  let server: Awaited<ReturnType<typeof createApp>>;
  try {
    server = await createApp({ dataDir, trustedRoots: [root], previewRoots: [root], token: 'scroll-route-token', herdr, capabilities: [], browserPaneDiscovery: async () => [], push });
  } catch (error) {
    herdr.close(); await rm(root, { recursive: true, force: true }); throw error;
  }
  t.after(async () => { try { await server.app.close(); } finally { await rm(root, { recursive: true, force: true }); } });
  const call = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, headers: Record<string, string> = {}) =>
    server.app.inject({ method, url, payload, headers: { authorization: `Bearer ${server.token}`, 'x-csrf-token': server.csrf, ...headers } });
  return { herdr, call, server };
}

test('GET route returns Herdr state for a terminal pane', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('GET', '/api/panes/pane-terminal/terminal-scroll');
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { mode: 'history', offsetFromBottom: 10, maxOffsetFromBottom: 100, viewportRows: 24 }, 'the route must return the shared state shape');
  assert.equal(f.herdr.callsFor('pane.scroll').length, 0, 'GET must not move the pane');
});

test('GET route resolves an Agent pane through the same pane lookup', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('GET', '/api/panes/pane-agent/terminal-scroll');
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().mode, 'application', 'zero host history must not disable the existing logical scroll path');
  assert.equal(response.json().applicationInput, 'herdr', 'the runtime chooses the application encoding');
});

test('GET route requires auth and a live pane', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const anonymous = await f.server.app.inject({ url: '/api/panes/pane-terminal/terminal-scroll' });
  assert.equal(anonymous.statusCode, 401, 'the scroll route must keep the Bearer boundary');
  const missing = await f.call('GET', '/api/panes/pane-missing/terminal-scroll');
  assert.equal(missing.statusCode, 404, missing.body);
  assert.ok(missing.json().error, 'not found must be displayable');
});

test('POST route moves native history and never sends terminal input', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines: -2 });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().offsetFromBottom, 12, 'the route returns the confirmed position');
  assert.equal(f.herdr.callsFor('pane.scroll').length, 1, 'one request is one viewport move');
  assert.deepEqual(f.herdr.sentInput(), [], 'native history must never be scrolled with keys');
});

test('POST route with zero lines reads without writing', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines: 0 });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(f.herdr.callsFor('pane.scroll').length, 0, 'zero lines is a read-only request');
  assert.deepEqual(f.herdr.sentInput(), [], 'zero lines never reaches the PTY');
});

test('POST route rejects invalid lines before touching Herdr', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  for (const lines of [TERMINAL_SCROLL_MAX_LINES + 1, 1.5, '2', null]) {
    const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines });
    assert.equal(response.statusCode, 400, `lines=${String(lines)}: ${response.body}`);
    assert.ok(response.json().error, 'the validation error must be displayable');
  }
  const missing = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', {});
  assert.equal(missing.statusCode, 400, 'a missing lines field is invalid');
  assert.equal(f.herdr.callsFor('pane.get').length, 0, 'invalid input must not read or move the pane');
});

test('POST route keeps CSRF protection', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines: -1 }, { 'x-csrf-token': '' });
  assert.equal(response.statusCode, 403, 'a cross-site write must stay rejected');
  assert.equal(f.herdr.callsFor('pane.get').length, 0, 'a rejected request must not reach Herdr');
});

test('POST route delegates zero-history scrolling to the existing terminal controller', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const send = t.mock.method(TerminalPaneSessions.prototype, 'scroll', async () => undefined);
  const request = { lines: -5, column: 11, row: 6 };
  const response = await f.call('POST', '/api/panes/pane-agent/terminal-scroll', request);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().mode, 'application', 'a full-screen Agent keeps its application scroll capability');
  assert.equal(response.json().message, undefined, 'a connected path must not display the unsupported hint');
  assert.deepEqual(send.mock.calls.map(call => call.arguments), [['pane-agent', request]], 'the route must reuse the correct pane controller exactly once');
  assert.equal(f.herdr.callsFor('pane.scroll').length, 0, 'zero host history must not use the no-op native offset API');
  assert.deepEqual(f.herdr.sentInput(), [], 'the route must not guess PageUp or mouse bytes');
});

test('POST route cannot pretend application scrolling worked without a connected controller', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  const response = await f.call('POST', '/api/panes/pane-agent/terminal-scroll', { lines: -5 });
  assert.equal(response.statusCode, 502, response.body);
  assert.match(response.json().error, /终端尚未连接/, 'the caller must know that no controller accepted its gesture');
  assert.deepEqual(f.herdr.sentInput(), [], 'a disconnected pane must never receive fallback keys');
});

test('POST route surfaces a Herdr write failure without retrying', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  f.herdr.scrollError.set('pane-terminal', new HerdrClientError('timeout', 'Herdr pane.scroll timed out'));
  const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines: -2 });
  assert.equal(response.statusCode, 502, response.body);
  assert.match(response.json().error, /未确认|未重试/, 'the caller must know the move was not confirmed');
  assert.equal(f.herdr.callsFor('pane.scroll').length, 1, 'the write must not be retried');
});

test('POST route maps a vanished pane to 404', { timeout: 15000 }, async t => {
  const f = await setupRoute(t);
  f.herdr.scrollError.set('pane-terminal', new HerdrClientError('pane_not_found', 'pane not found'));
  const response = await f.call('POST', '/api/panes/pane-terminal/terminal-scroll', { lines: -2 });
  assert.equal(response.statusCode, 404, response.body);
  assert.ok(response.json().error, 'the missing pane needs a displayable message');
});
