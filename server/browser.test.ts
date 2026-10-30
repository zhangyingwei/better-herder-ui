import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import WebSocket, { WebSocketServer } from 'ws';
import { BrowserService, launchChromium } from './browser.js';
import type { BrowserCommand, BrowserEvent } from '../shared/browser.js';

const viewport = { width: 375, height: 812 };
type StateEvent = Extract<BrowserEvent, { type: 'state' }>;

test('rejects unsafe URLs before talking to Chromium', async () => {
  const browser = new BrowserService();
  try {
    for (const url of [
      '', 'not a url', 'file:///etc/passwd', 'data:text/html,hello',
      'javascript:alert(1)', 'ftp://127.0.0.1/', 'https://example.com/',
      'http://192.168.1.1/', 'http://0.0.0.0/', 'http://[::]/',
      'http://169.254.169.254/latest/meta-data/', 'http://2852039166/',
      'http://metadata.google.internal/', 'http://[fe80::1]/',
      'http://[fd00:ec2::254]/', 'http://[::ffff:169.254.169.254]/',
      'http://127.0.0.1.example.com/', 'http://127.0.0.1@evil.invalid/',
      'http://user:secret@127.0.0.1/', 'http://@127.0.0.1/',
      'http://localhost./', 'http://127.0.0.1/\\@evil.invalid/',
    ]) {
      const fake = fakeClient(browser);
      fake.send({ type: 'open', url, viewport });
      const event = await fake.waitFor(item => item.type === 'error', url);
      assert.ok(event.type === 'error' && event.message, url);
      fake.close();
    }
  } finally { await browser.close(); }
});

test('origin configuration and blocked ports fail closed', async () => {
  for (const origin of ['*', 'file:///tmp', 'https://example.com/path', 'https://u:p@example.com',
    'http://169.254.169.254', 'http://metadata.google.internal', 'http://metadata.google.internal.', 'http://[fd00:ec2::254]']) {
    assert.throws(() => new BrowserService({ allowedOrigins: [origin] }), /origin|地址|凭据|URL/i);
  }
  // Seeded origins go through the same validation as the settings page.
  assert.throws(() => new BrowserService({ allowedOrigins: ['http://127.0.0.1:43123'], blockedPorts: [43123] }), /端口|port/i);
  const browser = new BrowserService({ blockedPorts: [43123] });
  try {
    const fake = fakeClient(browser);
    fake.send({ type: 'open', url: 'http://127.0.0.1:43123/', viewport });
    const blocked = await fake.waitFor(item => item.type === 'error');
    assert.match(blocked.type === 'error' ? blocked.message : '', /端口|port/i);
    fake.close();
  } finally { await browser.close(); }
});

test('passthrough mode leaves network failures to Chromium', { timeout: 40_000 }, async () => {
  const browser = new BrowserService({ passthrough: true, blockedPorts: [43123] });
  try {
    const fake = fakeClient(browser);
    fake.send({ type: 'open', url: 'http://127.0.0.1:43123/', viewport });
    const event = await fake.waitFor(item => item.type === 'error' || (item.type === 'state' && item.status === 'error'), 'navigation error', 30_000);
    const message = event.type === 'error' ? event.message : event.type === 'state' ? event.message ?? '' : '';
    // The blocked-port policy is intentionally off: Chromium's own connection error is reported.
    assert.match(message, /端口没有服务|无法打开|连接超时/, message);
    assert.doesNotMatch(message, /这个端口不能用于项目预览|只支持本机地址/);
    fake.close();

    const scheme = fakeClient(browser);
    scheme.send({ type: 'open', url: 'file:///etc/passwd', viewport });
    const rejected = await scheme.waitFor(item => item.type === 'error', 'scheme error', 5_000);
    assert.match(rejected.type === 'error' ? rejected.message : '', /HTTP 或 HTTPS/);
    scheme.close();
  } finally { await browser.close(); }
});

test('runtime settings validate and replace browser origins without restarting', async () => {
  const browser = new BrowserService({ blockedPorts: [4310] });
  try {
    assert.deepEqual(browser.allowedOrigins, []);
    assert.deepEqual(browser.validateOrigins(['https://example.com/', 'https://example.com']), ['https://example.com']);
    browser.applyOrigins(['https://example.com']);
    assert.deepEqual(browser.allowedOrigins, ['https://example.com']);
    for (const invalid of [['*'], ['https://example.com/path'], ['https://example.com?q=1'], ['http://127.0.0.1:4310'], ['ftp://example.com'], ['not a url'], ['http://169.254.169.254']]) {
      assert.throws(() => browser.validateOrigins(invalid), /允许地址|地址|origin|端口|URL|凭据/i, String(invalid));
    }
    assert.throws(() => browser.validateOrigins(Array.from({ length: 33 }, (_, index) => `https://example-${index}.com`)), /32/);
    assert.throws(() => browser.validateOrigins('https://example.com'), /数组/);
    assert.throws(() => browser.validateOrigins([42]), /文本/);
    browser.applyOrigins([]);
    assert.deepEqual(browser.allowedOrigins, []);
  } finally { await browser.close(); }
});

test('a command without a session closes the socket so the client can reconnect', async () => {
  const browser = new BrowserService();
  try {
    const fake = fakeClient(browser);
    fake.send({ type: 'navigate', url: 'http://127.0.0.1:43124/' });
    await fake.waitForClose(1011);
  } finally { await browser.close(); }
});

test('invalid viewports and commands are rejected without a page', async () => {
  const browser = new BrowserService();
  try {
    for (const size of [{ width: 0, height: 812 }, { width: 2561, height: 812 },
      { width: 375, height: 2161 }, { width: 375.5, height: 812 }, { width: NaN, height: 812 }]) {
      const fake = fakeClient(browser);
      fake.send({ type: 'open', url: 'http://127.0.0.1:43124/', viewport: size });
      const invalid = await fake.waitFor(item => item.type === 'error');
      assert.match(invalid.type === 'error' ? invalid.message : '', /视口|viewport/i);
      fake.close();
    }
  } finally { await browser.close(); }
});

test('missing Chromium produces a user-facing error', { timeout: 15_000 }, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import WebSocket, { WebSocketServer } from 'ws';
    import { BrowserService } from './server/browser.ts';
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(resolve => server.once('listening', resolve));
    const browser = new BrowserService({ launch: async () => { throw new Error('no browser installed'); } });
    server.on('connection', socket => browser.attach('missing', socket));
    const client = new WebSocket('ws://127.0.0.1:' + server.address().port);
    client.on('open', () => client.send(JSON.stringify({ type: 'open', url: 'http://127.0.0.1:43124/', viewport: { width: 375, height: 812 } })));
    client.on('message', data => { console.log(String(data)); client.close(); });
    await new Promise(resolve => client.once('close', resolve));
    await browser.close(); server.close();
  `], {
    cwd: new URL('..', import.meta.url), timeout: 10_000,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(tmpdir(), `better-herdr-no-chromium-${randomUUID()}`) },
  });
  const event = JSON.parse(stdout.trim().split('\n').at(-1)!);
  assert.equal(event.type, 'error');
  assert.match(event.message, /页面预览组件不可用/);
  assert.doesNotMatch(event.message, /npx playwright|Chromium/);
});

test('live session streams frames, forwards input, touch, history and WebSocket traffic', { timeout: 60_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  const frames: Buffer[] = [];
  let again: WebSocket | undefined;
  client.on('message', (data, isBinary) => { if (isBinary) frames.push(Buffer.from(data as Buffer)); else events.push(JSON.parse(String(data))); });
  try {
    await new Promise(resolve => client.once('open', resolve));
    const send = (command: BrowserCommand) => client.send(JSON.stringify(command));
    send({ type: 'open', url: `http://127.0.0.1:${fixture.port}/`, viewport });
    await waitFor(() => events.some(event => event.type === 'ready'), 'ready');
    await waitFor(() => events.some(event => event.type === 'state' && event.status === 'idle'), 'idle');
    await waitFor(() => frames.length > 0, 'screencast frame');
    assert.equal(frames[0].subarray(0, 2).toString('hex'), 'ffd8', 'frames are JPEG images');
    assert.ok(frames[0].length > 500);

    const firstIdle = events.filter((event): event is StateEvent => event.type === 'state' && event.status === 'idle').at(-1)!;
    assert.equal(firstIdle.canGoBack, false, 'about:blank is not a history entry');

    send({ type: 'pointer', action: 'down', x: 95, y: 50, button: 'left', clickCount: 1, buttons: 1 });
    send({ type: 'pointer', action: 'up', x: 95, y: 50, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => fixture.reports.get('click') === '1', 'click');

    send({ type: 'pointer', action: 'down', x: 50, y: 300, button: 'left', clickCount: 1, buttons: 1, modifiers: 8 });
    send({ type: 'pointer', action: 'move', x: 250, y: 300, button: 'left', clickCount: 0, buttons: 1, modifiers: 8 });
    send({ type: 'pointer', action: 'up', x: 250, y: 300, button: 'left', clickCount: 1, buttons: 0, modifiers: 8 });
    await waitFor(() => fixture.reports.get('moveButtons') === '1' && fixture.reports.get('dragShift') === '1', 'dragging forwards buttons and modifiers');

    send({ type: 'pointer', action: 'down', x: 30, y: 250, button: 'left', clickCount: 1, buttons: 1 });
    for (let x = 40; x <= 330; x += 10) send({ type: 'pointer', action: 'move', x, y: 250, button: 'left', clickCount: 0, buttons: 1 });
    send({ type: 'pointer', action: 'up', x: 330, y: 250, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => (fixture.reports.get('selection') ?? '').length > 0, 'drag selects text');

    send({ type: 'pointer', action: 'down', x: 150, y: 120, button: 'left', clickCount: 1, buttons: 1 });
    send({ type: 'pointer', action: 'up', x: 150, y: 120, button: 'left', clickCount: 1, buttons: 0 });
    for (const letter of 'hello') send({ type: 'key', action: 'down', key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), location: 0, text: letter, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false });
    for (const letter of 'hello') send({ type: 'key', action: 'up', key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), location: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false });
    await waitFor(() => fixture.reports.get('value') === 'hello', 'keyboard input');

    send({ type: 'wheel', x: 200, y: 400, deltaX: 0, deltaY: 400 });
    await waitFor(() => Number(fixture.reports.get('scroll') ?? 0) > 0, 'wheel scroll');
    send({ type: 'touch', action: 'start', points: [{ x: 200, y: 700 }] });
    send({ type: 'touch', action: 'move', points: [{ x: 200, y: 300 }] });
    send({ type: 'touch', action: 'end', points: [{ x: 200, y: 300 }] });
    await waitFor(() => fixture.reports.get('touch') === '1', 'touch input');

    await waitFor(() => fixture.reports.get('ws') === 'pong', 'WebSocket through the proxy');
    await waitFor(() => fixture.reports.get('worker') === 'worker-ok', 'dedicated Worker');

    const beforeInterrupt = events.length;
    send({ type: 'navigate', url: `http://127.0.0.1:${fixture.port}/slow` });
    await waitFor(() => events.slice(beforeInterrupt).some(event => event.type === 'state' && event.status === 'loading'), 'slow navigation');
    send({ type: 'navigate', url: `http://127.0.0.1:${fixture.port}/` });
    await waitFor(() => events.slice(beforeInterrupt).some(event => event.type === 'state' && event.status === 'idle' && event.url === `http://127.0.0.1:${fixture.port}/`), 'navigation after interruption');
    assert.equal(events.slice(beforeInterrupt).some(event => event.type === 'state' && event.status === 'error'), false, 'an interrupted navigation is not an error');

    send({ type: 'resize', viewport: { width: 768, height: 1024 } });
    await waitFor(() => events.some(event => event.type === 'meta' && event.viewport.width === 768), 'resize meta');

    send({ type: 'navigate', url: `http://127.0.0.1:${fixture.port}/second` });
    await waitFor(() => events.some(event => event.type === 'state' && event.status === 'idle' && /\/second$/.test(event.url ?? '')), 'navigate');
    const secondIdle = events.filter((event): event is StateEvent => event.type === 'state' && event.status === 'idle' && /\/second$/.test(event.url ?? '')).at(-1)!;
    assert.equal(secondIdle.canGoBack, true);
    assert.equal(secondIdle.title, 'Second');

    const beforeBack = events.length;
    send({ type: 'history', action: 'back' });
    await waitFor(() => events.slice(beforeBack).some(event => event.type === 'state' && event.status === 'idle' && event.url === `http://127.0.0.1:${fixture.port}/`), 'history back');

    // A reconnect reuses the live page instead of reloading the saved address.
    const closed = new Promise<void>(resolve => client.once('close', resolve));
    client.close();
    await closed;
    again = new WebSocket(`ws://127.0.0.1:${address.port}`);
    const againEvents: BrowserEvent[] = [];
    again.on('message', (data, isBinary) => { if (!isBinary) againEvents.push(JSON.parse(String(data))); });
    await new Promise(resolve => again!.once('open', resolve));
    again.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${fixture.port}/second`, viewport }));
    let ready: BrowserEvent;
    try { ready = await waitEvent(againEvents, event => event.type === 'ready'); }
    catch (error) { console.error('reconnect events', JSON.stringify(againEvents)); throw error; }
    assert.equal(ready.type === 'ready' ? ready.url : '', `http://127.0.0.1:${fixture.port}/`);
    again.close();
  } catch (error) {
    console.error('live browser test failed:', error);
    throw error;
  } finally {
    client.close();
    again?.terminate();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('input sent while Chromium starts is replayed after the initial navigation', { timeout: 60_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  let closed: number | undefined;
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  client.on('close', code => { closed = code; });
  try {
    await new Promise(resolve => client.once('open', resolve));
    // Both frames are written before Chromium can finish launching. The navigate must
    // wait for the open instead of tripping the "no session" reconnect path.
    client.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${fixture.port}/`, viewport }));
    client.send(JSON.stringify({ type: 'navigate', url: `http://127.0.0.1:${fixture.port}/second` }));
    await waitFor(() => events.some(event => event.type === 'state' && event.status === 'idle' && /\/second$/.test(event.url ?? '')), 'queued navigation replayed');
    assert.equal(closed, undefined, 'the socket is not closed while the session is starting');
    assert.equal(events.some(event => event.type === 'error'), false);
  } catch (error) {
    console.error('startup replay test failed:', error);
    throw error;
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('input arriving after ready queues behind earlier startup input', { timeout: 60_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  const base = `http://127.0.0.1:${fixture.port}`;
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `${base}/slow`, viewport }));
    // Typed while Chromium was starting, so it waits behind the initial navigation.
    client.send(JSON.stringify({ type: 'navigate', url: `${base}/second` }));
    await waitEvent(events, event => event.type === 'ready');
    // Typed after ready but while /slow is still loading; the newest intent must win.
    client.send(JSON.stringify({ type: 'navigate', url: `${base}/` }));
    await waitFor(() => {
      const states = events.filter((event): event is StateEvent => event.type === 'state');
      return states.some(event => event.status === 'loading' && event.url === `${base}/second`)
        && states.some(event => event.status === 'idle' && event.url === `${base}/`);
    }, 'newest navigation wins');
    // /second is aborted by the newer navigation before it can reach `load`, so
    // order is asserted on navigation starts and the final idle URL.
    const loads = events.filter((event): event is StateEvent => event.type === 'state' && event.status === 'loading').map(event => event.url);
    const second = loads.indexOf(`${base}/second`);
    assert.ok(second > -1, 'the queued navigation ran');
    assert.ok(loads.lastIndexOf(`${base}/`) > second, 'queued input runs before input that arrived later');
    const idles = events.filter((event): event is StateEvent => event.type === 'state' && event.status === 'idle');
    assert.equal(idles.at(-1)?.url, `${base}/`, 'the newest navigation is the final one');
  } catch (error) {
    console.error('startup ordering test failed:', error, JSON.stringify(events));
    throw error;
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('target=_blank links open a switchable window', { timeout: 60_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  const base = `http://127.0.0.1:${fixture.port}`;
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `${base}/`, viewport }));
    await waitFor(() => events.some(event => event.type === 'state' && event.status === 'idle'), 'idle');
    const page = (service as any).sessions.get('panel')?.page;
    assert.ok(page);
    // The fixture places both links at the same spot; move the plain one so the
    // forwarded pointer hits it instead of the overlapping target=_blank link.
    await page.evaluate(() => { (document.querySelector('#normal') as HTMLElement).style.top = '400px'; });
    const normal = await page.evaluate(() => {
      const box = document.querySelector('#normal')!.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    client.send(JSON.stringify({ type: 'pointer', action: 'down', x: normal.x, y: normal.y, button: 'left', clickCount: 1, buttons: 1 }));
    client.send(JSON.stringify({ type: 'pointer', action: 'up', x: normal.x, y: normal.y, button: 'left', clickCount: 1, buttons: 0 }));
    await waitFor(() => page.url() === `${base}/second`, 'link click navigates', 10_000);
    await page.goBack({ waitUntil: 'commit' });
    await waitFor(() => page.url() === `${base}/`, 'back to fixture', 10_000);
    // target=_blank keeps its window; the viewer switches to it and can come back.
    await page.click('#popup');
    const session = () => (service as any).sessions.get('panel');
    await waitFor(() => session()?.pages.size === 2, 'popup kept open', 10_000);
    await waitFor(() => session()?.pages.get(session()?.activeId)?.page.url() === `${base}/second`, 'popup active', 10_000);
    assert.equal(page.context().pages().length, 2, 'the popup stays open');
    await waitFor(() => events.some(event => event.type === 'pages' && event.pages.length === 2), 'client sees both windows', 10_000);
    const popupId = [...session().pages.keys()].find((id: string) => id !== 'main');
    assert.ok(popupId, 'the popup has a window id');
    client.send(JSON.stringify({ type: 'page', action: 'switch', id: 'main' }));
    await waitFor(() => session()?.activeId === 'main' && page.url() === `${base}/`, 'switch back to main', 10_000);
    client.send(JSON.stringify({ type: 'page', action: 'close', id: popupId }));
    await waitFor(() => session()?.pages.size === 1, 'popup closed', 10_000);
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('JavaScript dialogs are held for the client to answer', { timeout: 30_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${fixture.port}/`, viewport }));
    await waitEvent(events, event => event.type === 'state' && event.status === 'idle');
    const page = (service as any).sessions.get('panel')?.page;
    assert.ok(page);
    await page.evaluate(() => { setTimeout(() => (document.querySelector('#prompt') as HTMLElement).click(), 0); });
    const dialog = await waitEvent<Extract<BrowserEvent, { type: 'dialog' }>>(events, event => event.type === 'dialog');
    assert.equal(dialog.dialogType, 'prompt');
    assert.equal(dialog.defaultValue, 'guest');
    client.send(JSON.stringify({ type: 'dialog', id: dialog.id, accept: true, text: 'Ada' }));
    await waitFor(() => fixture.reports.get('prompt') === 'Ada', 'prompt answered');
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('file inputs ask the client for an upload', { timeout: 30_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${fixture.port}/`, viewport }));
    await waitEvent(events, event => event.type === 'state' && event.status === 'idle');
    const page = (service as any).sessions.get('panel')?.page;
    assert.ok(page);
    await page.evaluate(() => { setTimeout(() => (document.querySelector('#file') as HTMLElement).click(), 0); });
    const chooser = await waitEvent<Extract<BrowserEvent, { type: 'filechooser' }>>(events, event => event.type === 'filechooser');
    assert.equal(chooser.multiple, false);
    const staged = service.stageFiles('panel', [{ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
    client.send(JSON.stringify({ type: 'files', ids: staged.map(file => file.id) }));
    await waitFor(() => fixture.reports.get('file') === 'hello.txt', 'file handed to the chooser');
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('downloads are staged for the client to fetch', { timeout: 30_000 }, async () => {
  const fixture = await startFixture();
  const service = new BrowserService();
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('panel', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${fixture.port}/`, viewport }));
    await waitEvent(events, event => event.type === 'state' && event.status === 'idle');
    const page = (service as any).sessions.get('panel')?.page;
    assert.ok(page);
    await page.click('#download');
    const event = await waitEvent<Extract<BrowserEvent, { type: 'download' }>>(events, item => item.type === 'download');
    assert.equal(event.name, 'hello.txt');
    const file = service.download('panel', event.id);
    assert.equal(readFileSync(file.path, 'utf8'), 'hello download');
  } finally {
    client.close();
    for (const socket of bridge.clients) socket.terminate();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await fixture.close();
  }
});

test('interactive browsing still blocks redirected destinations on forbidden ports', { timeout: 60_000 }, async () => {
  const blocked = await startFixture();
  const source = await startFixture();
  const service = new BrowserService({ blockedPorts: [blocked.port] });
  const bridge = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(resolve => bridge.once('listening', resolve));
  bridge.on('connection', socket => service.attach('redirect', socket));
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const events: BrowserEvent[] = [];
  client.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(String(data))); });
  try {
    await new Promise(resolve => client.once('open', resolve));
    client.send(JSON.stringify({ type: 'open', url: `http://127.0.0.1:${source.port}/redirect?to=${encodeURIComponent(`http://127.0.0.1:${blocked.port}/`)}`, viewport }));
    await waitEvent(events, event => event.type === 'state' && event.status === 'error');
    assert.equal(blocked.hits, 0, 'the forbidden destination must never be contacted');
  } finally {
    client.close();
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await service.close();
    await source.close();
    await blocked.close();
  }
});

function fakeClient(service: BrowserService) {
  const emitter = new EventEmitter();
  const sent: BrowserEvent[] = [];
  const closes: number[] = [];
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send(data: unknown) { if (typeof data === 'string') sent.push(JSON.parse(data)); },
    close(code = 1000) { this.readyState = 3; closes.push(code); emitter.emit('close'); },
    on(event: string, listener: (...args: unknown[]) => void) { emitter.on(event, listener); return this; },
  };
  service.attach(`fake-${randomUUID()}`, socket as never);
  return {
    send(command: BrowserCommand) { emitter.emit('message', Buffer.from(JSON.stringify(command)), false); },
    close() { (socket as { close: (code?: number) => void }).close(); },
    async waitForClose(code: number, timeout = 2000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (closes.includes(code)) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error(`timed out waiting for close ${code}; got ${JSON.stringify(closes)}`);
    },
    async waitFor(predicate: (event: BrowserEvent) => boolean, label = 'event', timeout = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const match = sent.find(predicate);
        if (match) return match;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error(`timed out waiting for ${label}; got ${JSON.stringify(sent)}`);
    },
  };
}

async function waitFor(predicate: () => boolean, label: string, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function waitEvent<T extends BrowserEvent>(events: BrowserEvent[], predicate: (event: BrowserEvent) => boolean, timeout = 20_000): Promise<T> {
  await waitFor(() => events.some(predicate), 'browser event', timeout);
  return events.find(predicate) as T;
}

async function startFixture() {
  const reports = new Map<string, string>();
  let hits = 0;
  const server = createServer((request, response) => {
    hits++;
    const url = new URL(request.url ?? '/', 'http://fixture');
    if (url.pathname === '/report') { for (const [key, value] of url.searchParams) reports.set(key, value); response.end('ok'); return; }
    if (url.pathname === '/post') { reports.set('post', request.method ?? ''); response.end('ok'); return; }
    if (url.pathname === '/download') {
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Content-Disposition', 'attachment; filename="hello.txt"');
      response.end('hello download');
      return;
    }
    if (url.pathname === '/redirect') { response.writeHead(302, { location: url.searchParams.get('to') ?? '/second' }); response.end(); return; }
    if (url.pathname === '/slow') {
      setTimeout(() => { if (!response.destroyed) { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(page('Slow', '<h1>slow</h1>')); } }, 800);
      return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/second') { response.end(page('Second', '<h1>second page</h1>')); return; }
    response.end(page('Fixture', '<button id="btn">CLICK</button><input id="field" placeholder="type here"><a id="normal" href="/second">second</a><a id="popup" href="/second" target="_blank">popup</a><a id="download" href="/download" style="top:420px">download</a><button id="prompt" style="top:300px">PROMPT</button><input id="file" type="file" style="top:360px">'));
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', socket => socket.on('message', data => socket.send(String(data) === 'ping' ? 'pong' : `echo:${data}`)));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    reports,
    get hits() { return hits; },
    port: address.port,
    async close() {
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function page(title: string, body: string) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
  <style>body{margin:0;height:2000px;font:16px sans-serif}button{position:absolute;left:20px;top:20px;width:150px;height:60px}input{position:absolute;left:20px;top:100px;width:300px;height:40px}a{position:absolute;left:20px;top:160px}</style>
  ${body}
  <p style="position:absolute;left:20px;top:240px;width:330px;line-height:1.6">AAA BBBB CCCC DDDD EEEE FFFF GGGG HHHH IIII JJJJ</p>
  <script>
    document.querySelector('button')?.addEventListener('click', () => fetch('/report?click=1'));
    document.querySelector('input')?.addEventListener('input', event => fetch('/report?value=' + encodeURIComponent(event.target.value)));
    document.querySelector('#prompt')?.addEventListener('click', () => { const value = prompt('Name?', 'guest'); if (value !== null) fetch('/report?prompt=' + encodeURIComponent(value)); });
    document.querySelector('#file')?.addEventListener('change', event => fetch('/report?file=' + encodeURIComponent(Array.from(event.target.files || []).map(file => file.name).join(','))));
    addEventListener('scroll', () => fetch('/report?scroll=' + Math.round(scrollY)));
    addEventListener('touchmove', () => fetch('/report?touch=1'));
    addEventListener('mousedown', event => fetch('/report?down=' + event.buttons + (event.shiftKey ? '&dragShift=1' : '')));
    addEventListener('mousemove', event => { if (event.buttons) fetch('/report?moveButtons=' + event.buttons); });
    addEventListener('mouseup', () => fetch('/report?selection=' + encodeURIComponent(String(getSelection() || ''))));
    fetch('/post', { method: 'POST' }).then(() => fetch('/report?post=1')).catch(() => {});
    const worker = new Worker(URL.createObjectURL(new Blob(['self.onmessage = () => self.postMessage("worker-ok")'], { type: 'text/javascript' })));
    worker.onmessage = event => fetch('/report?worker=' + encodeURIComponent(event.data));
    worker.postMessage('go');
    const ws = new WebSocket('ws://' + location.host + '/ws');
    ws.onopen = () => ws.send('ping');
    ws.onmessage = event => fetch('/report?ws=' + encodeURIComponent(event.data));
  </script>`;
}

test('launchChromium falls back to the system Chrome when bundled Chromium is missing', async () => {
  const calls: string[] = [];
  const fake = async (options: { channel?: string }) => {
    calls.push(options.channel ?? '');
    if (options.channel === 'chromium') throw new Error('missing chromium');
    return { ok: true } as never;
  };
  const browser = await launchChromium(fake as never, { headless: true });
  assert.deepEqual(calls, ['chromium', 'chrome']);
  assert.deepEqual(browser, { ok: true });
});

test('launchChromium reports the original error when both channels fail', async () => {
  const fake = async (options: { channel?: string }) => {
    throw new Error(`no ${options.channel}`);
  };
  await assert.rejects(launchChromium(fake as never, { headless: true }), /no chromium/);
});
