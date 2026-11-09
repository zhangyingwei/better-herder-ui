import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { BrowserPaneMirror, chooseTarget, jpegSize, parseCursorPayload, trustedCdpTargetUrl, viewportFromMetrics } from './browser-pane-mirror.js';
import type { BrowserPane } from '../shared/types.js';

const FIRST = Buffer.from('first-jpeg-frame');
const SECOND = Buffer.from('second-jpeg-frame');
const pane: BrowserPane = { id: 'w1:p16', panelId: 'w1:t6', title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 0, order: 1 };

interface CdpCall { id?: number; method: string; params: Record<string, unknown> }

interface CdpFixture {
  port: number;
  calls: CdpCall[];
  /** Resolves when the mirror sends Page.stopScreencast. */
  stopped: Promise<void>;
  /** Push an event as if the page emitted it. */
  emit: (method: string, params: unknown) => void;
  drop: () => void;
  close: () => Promise<void>;
}

async function cdpServer(t: TestContext, options: { answerScreenshot?: boolean; metrics?: boolean; targetUrl?: (port: number) => string } = {}): Promise<CdpFixture> {
  const calls: CdpCall[] = [];
  const sockets = new Set<WebSocket>();
  let port = 0;
  let resolveStop!: () => void;
  const stopped = new Promise<void>(resolve => { resolveStop = resolve; });
  const server: Server = createServer((request, response) => {
    if (request.url === '/json/list') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify([
        { id: 'other', type: 'background_page', title: 'workers', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/other` },
        { id: 'page', type: 'page', title: '团队空间', url: 'http://127.0.0.1:5175/', webSocketDebuggerUrl: options.targetUrl?.(port) ?? `ws://127.0.0.1:${port}/devtools/page/page` },
      ]));
      return;
    }
    response.statusCode = 404; response.end();
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString()) as CdpCall;
      calls.push(message);
      const reply = (result: unknown) => socket.send(JSON.stringify({ id: message.id, result }));
      switch (message.method) {
        case 'Page.enable': reply({}); break;
        case 'Page.getLayoutMetrics': reply(options.metrics === false ? {} : { cssVisualViewport: { clientWidth: 944, clientHeight: 1000 } }); break;
        case 'Page.captureScreenshot':
          if (options.answerScreenshot !== false) reply({ data: FIRST.toString('base64') });
          break;
        case 'Page.startScreencast':
          reply({});
          socket.send(JSON.stringify({ method: 'Page.screencastFrame', params: { data: SECOND.toString('base64'), sessionId: 7, metadata: {} } }));
          break;
        case 'Page.screencastFrameAck': reply({}); break;
        case 'Page.stopScreencast': reply({}); resolveStop(); break;
        default: reply({});
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  const close = async () => {
    for (const socket of sockets) socket.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
  t.after(close);
  return { port, calls, stopped, emit: (method, params) => { for (const socket of sockets) socket.send(JSON.stringify({ method, params })); }, drop: () => { for (const socket of sockets) socket.terminate(); }, close };
}

type Received = { type: 'json'; value: Record<string, unknown> } | { type: 'binary'; value: Buffer };

async function mirrorClient(t: TestContext, cdp: CdpFixture, options: { firstFrameTimeoutMs?: number; maxFrameBytes?: number } = {}) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const mirrors: BrowserPaneMirror[] = [];
  server.on('connection', socket => {
    const mirror = new BrowserPaneMirror({ ...pane, cdpPort: cdp.port }, socket, {
      firstFrameTimeoutMs: options.firstFrameTimeoutMs ?? 2000,
      ...(options.maxFrameBytes === undefined ? {} : { maxFrameBytes: options.maxFrameBytes }),
    });
    mirrors.push(mirror);
    void mirror.start();
  });
  const port = (server.address() as AddressInfo).port;
  const client = new WebSocket(`ws://127.0.0.1:${port}/live`);
  const received: Received[] = [];
  client.on('message', (data, isBinary) => {
    received.push(isBinary ? { type: 'binary', value: Buffer.from(data as Buffer) } : { type: 'json', value: JSON.parse(data.toString()) });
  });
  const closed = new Promise<boolean>(resolve => { client.once('close', () => resolve(true)); });
  client.on('error', () => undefined);
  await once(client, 'open');
  t.after(async () => {
    for (const mirror of mirrors) mirror.stop();
    client.terminate();
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return { received, closed, client };
}

async function waitFor<T>(predicate: () => T | undefined, label: string, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const found = predicate();
    if (found !== undefined) return found;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const jsonEvents = (received: Received[]) => received.flatMap(item => item.type === 'json' ? [item.value] : []);
const binaryEvents = (received: Received[]) => received.flatMap(item => item.type === 'binary' ? [item.value] : []);

test('mirrors a first JPEG frame and then screencast frames, acknowledging each one', async t => {
  const cdp = await cdpServer(t);
  const client = await mirrorClient(t, cdp);
  const ready = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'ready'), 'ready');
  assert.deepEqual(ready.pane, { ...pane, cdpPort: cdp.port }, 'ready names the mirrored pane');
  assert.deepEqual(ready.viewport, { width: 944, height: 1000 }, 'ready reports the first frame viewport');

  const frames = await waitFor(() => binaryEvents(client.received).length >= 2 ? binaryEvents(client.received) : undefined, 'two frames');
  assert.deepEqual(frames[0], FIRST, 'the screenshot is the first binary message after ready');
  assert.deepEqual(frames[1], SECOND, 'a screencast frame follows');

  const acknowledged = await waitFor(() => cdp.calls.find(call => call.method === 'Page.screencastFrameAck'), 'frame ack');
  assert.equal(acknowledged.params.sessionId, 7, 'the ack carries the frame session id');

  const start = cdp.calls.find(call => call.method === 'Page.startScreencast');
  assert.ok(start, 'screencast started');
  assert.deepEqual(start.params, { format: 'jpeg', quality: 80, maxWidth: 944, maxHeight: 1000, everyNthFrame: 2 });
  assert.equal(cdp.calls.find(call => call.method === 'Page.captureScreenshot')?.params.quality, 80);
  assert.deepEqual(cdp.calls.filter(call => call.method.startsWith('Input.')), [], 'the mirror never injects input');
  assert.deepEqual(cdp.calls.filter(call => !['Page.enable', 'Runtime.enable', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate', 'Page.getLayoutMetrics', 'Page.captureScreenshot', 'Page.startScreencast', 'Page.screencastFrameAck', 'Page.stopScreencast'].includes(call.method)), [], 'the mirror only speaks Page and cursor-observation Runtime commands');
  assert.equal(cdp.calls.filter(call => call.method.startsWith('Input.')).length, 0, 'no input injection');
});

test('closing the client stops the screencast', async t => {
  const cdp = await cdpServer(t);
  const client = await mirrorClient(t, cdp);
  await waitFor(() => binaryEvents(client.received).length >= 1 ? true : undefined, 'first frame');
  client.client.close();
  await cdp.stopped;
  assert.equal(cdp.calls.filter(call => call.method.startsWith('Input.')).length, 0, 'no input injection');
});

test('a dropped CDP connection tells the client the mirror is no longer live', async t => {
  const cdp = await cdpServer(t);
  const client = await mirrorClient(t, cdp);
  await waitFor(() => binaryEvents(client.received).length >= 1 ? true : undefined, 'first frame');
  cdp.drop();
  const state = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'state'), 'state live false');
  assert.equal(state.live, false, 'the client can retry with a fresh ticket');
  assert.equal(await client.closed, true, 'the mirror closes the client socket');
});

test('the first frame times out into an error instead of hanging', async t => {
  const cdp = await cdpServer(t, { answerScreenshot: false });
  const client = await mirrorClient(t, cdp, { firstFrameTimeoutMs: 150 });
  const error = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'error'), 'error event');
  assert.match(String(error.message), /首帧超时/);
  assert.equal(await client.closed, true);
});

test('oversized frames are dropped but still acknowledged', async t => {
  const cdp = await cdpServer(t);
  const client = await mirrorClient(t, cdp, { maxFrameBytes: FIRST.length });
  await waitFor(() => binaryEvents(client.received).length >= 1 ? true : undefined, 'first frame');
  await waitFor(() => cdp.calls.find(call => call.method === 'Page.screencastFrameAck'), 'frame ack');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(binaryEvents(client.received), [FIRST], 'the larger screencast frame never reaches the client');
});

test('a CDP page list pointing off the pane loopback port is rejected without connecting', async t => {
  const cdp = await cdpServer(t, { targetUrl: port => `ws://evil.example:${port}/devtools/page/page` });
  const client = await mirrorClient(t, cdp);
  const error = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'error'), 'error event');
  assert.match(String(error.message), /目标地址不可信/);
  assert.equal(await client.closed, true);
  assert.deepEqual(cdp.calls, [], 'nothing is sent to an untrusted socket');
});

test('only loopback CDP targets on the pane port are trusted', () => {
  assert.equal(trustedCdpTargetUrl('ws://127.0.0.1:61058/devtools/page/p', 61058), 'ws://127.0.0.1:61058/devtools/page/p');
  assert.ok(trustedCdpTargetUrl('ws://localhost:61058/devtools/page/p', 61058));
  assert.ok(trustedCdpTargetUrl('ws://[::1]:61058/devtools/page/p', 61058));
  assert.equal(trustedCdpTargetUrl('ws://evil.example:61058/devtools/page/p', 61058), undefined, 'external hosts are refused');
  assert.equal(trustedCdpTargetUrl('ws://192.168.1.5:61058/devtools/page/p', 61058), undefined, 'non-loopback IPs are refused');
  assert.equal(trustedCdpTargetUrl('ws://127.0.0.1:61059/devtools/page/p', 61058), undefined, 'another port is refused');
  assert.equal(trustedCdpTargetUrl('ws://127.0.0.1/devtools/page/p', 61058), undefined, 'an implicit port is refused');
  assert.equal(trustedCdpTargetUrl('wss://127.0.0.1:61058/devtools/page/p', 61058), undefined, 'only ws: is allowed');
  assert.equal(trustedCdpTargetUrl('http://127.0.0.1:61058/devtools/page/p', 61058), undefined);
  assert.equal(trustedCdpTargetUrl('not a url', 61058), undefined);
  assert.equal(trustedCdpTargetUrl(undefined, 61058), undefined);
  assert.equal(trustedCdpTargetUrl('ws://127.0.0.1:61058/devtools/page/p', 0), undefined);
});

test('chooses the page target and reads dimensions from layout metrics or the JPEG header', () => {
  assert.equal(chooseTarget([
    { type: 'background_page', title: 'worker', webSocketDebuggerUrl: 'ws://x/worker' },
    { type: 'page', title: 'Other', webSocketDebuggerUrl: 'ws://x/other' },
    { type: 'page', title: '团队空间', webSocketDebuggerUrl: 'ws://x/page' },
  ], pane)?.webSocketDebuggerUrl, 'ws://x/page', 'the pane title picks the page');
  assert.equal(chooseTarget([{ type: 'page', title: 'A', webSocketDebuggerUrl: 'ws://x/a' }], { ...pane, title: 'Missing' })?.webSocketDebuggerUrl, 'ws://x/a', 'a title miss falls back to the first page');
  assert.equal(chooseTarget([{ type: 'background_page', webSocketDebuggerUrl: 'ws://x/worker' }], pane), undefined, 'non-page targets are never mirrored');

  assert.deepEqual(viewportFromMetrics({ visualViewport: { clientWidth: 944, clientHeight: 1000 }, cssVisualViewport: { clientWidth: 105, clientHeight: 111 } }), { width: 944, height: 1000 }, 'a zoomed page keeps the screenshot pixel size');
  assert.deepEqual(viewportFromMetrics({ cssVisualViewport: { clientWidth: 944, clientHeight: 1000 } }), { width: 944, height: 1000 });
  assert.deepEqual(viewportFromMetrics({ visualViewport: { clientWidth: 0, clientHeight: 812 } }), undefined);
  assert.deepEqual(viewportFromMetrics(undefined), undefined);

  const jpeg = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0xe8, 0x03, 0xb0, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, // SOF0, 1000x944
    0xff, 0xd9, // EOI
  ]);
  assert.deepEqual(jpegSize(jpeg), { width: 944, height: 1000 });
  assert.equal(jpegSize(Buffer.from('not a jpeg')), undefined);
});

test('cursor payloads are validated, mapped and clamped', () => {
  assert.deepEqual(parseCursorPayload(JSON.stringify({ action: 'mousemove', x: 0.25, y: 0.5 })), { action: 'move', x: 0.25, y: 0.5 });
  assert.deepEqual(parseCursorPayload(JSON.stringify({ action: 'mousedown', x: 1.4, y: -0.2 })), { action: 'down', x: 1, y: 0 }, 'coordinates are clamped');
  assert.deepEqual(parseCursorPayload(JSON.stringify({ action: 'click', x: 0, y: 1 })), { action: 'click', x: 0, y: 1 });
  assert.equal(parseCursorPayload('not json'), undefined);
  assert.equal(parseCursorPayload(JSON.stringify({ action: 'keydown', x: 0.5, y: 0.5 })), undefined, 'only mouse actions are accepted');
  assert.equal(parseCursorPayload(JSON.stringify({ action: 'mousemove', x: 'bad', y: 0.5 })), undefined);
  assert.equal(parseCursorPayload(42), undefined);
});

test('forwards observed page mouse events as normalized cursor updates', async t => {
  const cdp = await cdpServer(t);
  const client = await mirrorClient(t, cdp);
  await waitFor(() => binaryEvents(client.received).length >= 1 ? true : undefined, 'first frame');

  cdp.emit('Runtime.bindingCalled', { name: '__betterHerdrCursor', payload: JSON.stringify({ action: 'mousemove', x: 0.25, y: 0.5 }) });
  const move = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'cursor'), 'cursor move');
  assert.deepEqual(move, { type: 'cursor', action: 'move', x: 0.25, y: 0.5 }, 'page coordinates are normalized and forwarded');

  cdp.emit('Runtime.bindingCalled', { name: '__betterHerdrCursor', payload: JSON.stringify({ action: 'click', x: 0.4, y: 0.6 }) });
  const click = await waitFor(() => jsonEvents(client.received).find(event => event.type === 'cursor' && event.action === 'click'), 'cursor click');
  assert.deepEqual(click, { type: 'cursor', action: 'click', x: 0.4, y: 0.6 });

  cdp.emit('Runtime.bindingCalled', { name: '__betterHerdrCursor', payload: JSON.stringify({ action: 'mousemove', x: 'bad', y: 0.5 }) });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(jsonEvents(client.received).filter(event => event.type === 'cursor').length, 2, 'a malformed payload is ignored');
  assert.equal(jsonEvents(client.received).filter(event => event.type === 'error').length, 0, 'a malformed payload is not a mirror failure');
});
