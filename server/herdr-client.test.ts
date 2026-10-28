import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HerdrClient } from './herdr-client.js';

type Request = { id: string; method: string; params: Record<string, unknown> };
const MAX_FRAME = 16 * 1024 * 1024;
const reply = (socket: Socket, id: string, result: unknown) => socket.end(JSON.stringify({ id, result }) + '\n');

async function fixture(t: TestContext, handler: (request: Request, socket: Socket) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'bh-rpc-'));
  const socketPath = join(dir, 's');
  const sockets = new Set<Socket>(), requests: Request[] = [];
  let connections = 0;
  const server = createServer(socket => {
    connections++; sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const request = JSON.parse(buffer.slice(0, newline)) as Request;
        buffer = buffer.slice(newline + 1);
        requests.push(request);
        server.emit('request', request, socket);
        handler(request, socket);
      }
    });
  });
  const listening = once(server, 'listening');
  server.listen(socketPath); await listening;
  const client = new HerdrClient({ socketPath, timeoutMs: 500 });
  t.after(async () => {
    client.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  return { server, client, requests, socketPath, get connections() { return connections; } };
}

test('construction is lazy and never sends an implicit subscription', async t => {
  const f = await fixture(t, () => {});
  await delay(5);
  assert.equal(f.connections, 0);
  assert.equal(f.client.connected, false);
  assert.deepEqual(f.requests, []);
});

test('sends UTF-8 JSONL with string IDs and returns result rather than the envelope', async t => {
  const f = await fixture(t, (request, socket) => {
    assert.equal(typeof request.id, 'string');
    assert.ok(request.id.length > 0);
    assert.equal(request.method, 'session.snapshot');
    assert.deepEqual(request.params, { label: '中文😀', literal: '\n$(not-a-command)' });
    reply(socket, request.id, { snapshot: { workspaces: [] } });
  });
  assert.deepEqual(await f.client.call('session.snapshot', { label: '中文😀', literal: '\n$(not-a-command)' }), { snapshot: { workspaces: [] } });
  assert.equal(f.requests.length, 1);
});

test('normal RPC EOF is expected and concurrent calls have independent response correlation', async t => {
  const waiting: { request: Request; socket: Socket }[] = [];
  const f = await fixture(t, (request, socket) => {
    waiting.push({ request, socket });
    if (waiting.length === 3) for (const item of waiting.toReversed()) reply(item.socket, item.request.id, item.request.params.value);
  });
  let disconnected = 0;
  f.client.on('disconnected', () => disconnected++);
  assert.deepEqual(await Promise.all([null, false, 0].map(value => f.client.call('ping', { value }))), [null, false, 0]);
  assert.equal(new Set(f.requests.map(request => request.id)).size, 3);
  assert.equal(f.connections, 3);
  assert.equal(disconnected, 0);
});

test('RPC errors preserve the remote code and message and do not retry', async t => {
  const f = await fixture(t, (request, socket) => socket.end(JSON.stringify({ id: request.id,
    error: { code: 'unknown_method', message: 'Fixture method is unavailable' } }) + '\n'));
  await assert.rejects(f.client.call('fixture.unknown', {}), { code: 'unknown_method', message: 'Fixture method is unavailable' });
  assert.equal(f.requests.length, 1);
});

test('explicit subscriptions keep a stream and forward metadata and subscription events as change data', async t => {
  const events: unknown[] = [];
  const payloads = [{ type: 'workspace_renamed', workspace_id: 'w1', label: 'Renamed' },
    { pane_id: 'w1:p1', agent_status: 'working' }, { future: true }];
  const f = await fixture(t, (request, socket) => {
    assert.deepEqual(request.params, { subscriptions: [{ type: 'workspace.renamed' }] });
    socket.write(JSON.stringify({ id: request.id, result: { type: 'subscription_started' } }) + '\n'
      + payloads.map((data, index) => JSON.stringify({ event: ['workspace_renamed', 'pane.agent_status_changed', 'future_event'][index], data })).join('\n') + '\n');
  });
  f.client.on('change', data => events.push(data));
  assert.deepEqual(await f.client.call('events.subscribe', { subscriptions: [{ type: 'workspace.renamed' }] }), { type: 'subscription_started' });
  assert.deepEqual(events, payloads);
  assert.equal(f.client.connected, true);
  assert.equal(f.requests.length, 1);
});

test('split UTF-8 characters and multiple JSONL frames preserve event text exactly', async t => {
  const events: unknown[] = [];
  const f = await fixture(t, (request, socket) => {
    const buffer = Buffer.from(JSON.stringify({ id: request.id, result: { type: 'subscription_started' } }) + '\r\n'
      + JSON.stringify({ event: 'workspace_renamed', data: { label: '中😀文' } }) + '\n'
      + JSON.stringify({ event: 'tab_closed', data: { tab_id: 't1' } }) + '\n');
    const start = buffer.indexOf(Buffer.from('中'));
    socket.write(buffer.subarray(0, start + 1));
    setTimeout(() => {
      socket.write(buffer.subarray(start + 1, start + 5));
      setTimeout(() => socket.write(buffer.subarray(start + 5)), 5);
    }, 5);
  });
  f.client.on('change', data => events.push(data));
  const changed = new Promise<void>(resolve => f.client.on('change', () => { if (events.length === 2) resolve(); }));
  await f.client.call('events.subscribe', { subscriptions: [] });
  await changed;
  assert.deepEqual(events, [{ label: '中😀文' }, { tab_id: 't1' }]);
});

test('disconnect rejects the pending call and the next call reconnects without replaying a mutation', async t => {
  const f = await fixture(t, (request, socket) => {
    if (request.method === 'fixture.mutate') socket.destroy();
    else reply(socket, request.id, { type: 'pong' });
  });
  let disconnected = 0;
  f.client.on('disconnected', () => disconnected++);
  await assert.rejects(f.client.call('fixture.mutate', {}), { code: 'disconnected' });
  assert.equal(f.client.connected, false);
  assert.equal(disconnected, 1);
  assert.deepEqual(await f.client.call('ping', {}), { type: 'pong' });
  assert.deepEqual(f.requests.map(request => request.method), ['fixture.mutate', 'ping']);
});

test('subscription disconnect is reported once and subscriptions are not automatically restored', async t => {
  let stream!: Socket;
  const f = await fixture(t, (request, socket) => {
    if (request.method === 'events.subscribe') { stream = socket; socket.write(JSON.stringify({ id: request.id, result: { type: 'subscription_started' } }) + '\n'); }
    else reply(socket, request.id, true);
  });
  await f.client.call('events.subscribe', { subscriptions: [] });
  assert.equal(f.client.connected, true);
  const lost = once(f.client, 'disconnected'); stream.destroy(); await lost;
  assert.equal(f.client.connected, false);
  await f.client.call('ping', {});
  assert.equal(f.requests.filter(request => request.method === 'events.subscribe').length, 1);
});

test('connect and disconnected context let the caller explicitly resubscribe after recovery without a subscription loop', async t => {
  let stream!: Socket;
  const f = await fixture(t, (request, socket) => {
    if (request.method === 'events.subscribe') {
      stream = socket;
      socket.write(JSON.stringify({ id: request.id, result: { type: 'subscription_started' } }) + '\n');
    } else reply(socket, request.id, true);
  });
  let subscription: Promise<unknown> | undefined;
  const methods: string[] = [];
  f.client.on('connect', ({ method }: { method: string }) => {
    assert.equal(f.client.connected, true);
    methods.push(method);
    if (method !== 'events.subscribe' && !subscription) subscription = f.client.call('events.subscribe', { subscriptions: [{ type: 'workspace.created' }] });
  });
  f.client.on('disconnected', (_error, context?: { method: string }) => {
    if (context?.method === 'events.subscribe') subscription = undefined;
  });
  await f.client.call('ping', {});
  assert.ok(subscription, 'the caller must receive connect before the response');
  await subscription;
  const lost = once(f.client, 'disconnected'); stream.destroy(); await lost;
  assert.equal(subscription, undefined);
  await f.client.call('ping', {});
  assert.ok(subscription);
  await subscription;
  assert.deepEqual(methods, ['ping', 'events.subscribe', 'ping', 'events.subscribe']);
  assert.equal(f.requests.filter(request => request.method === 'events.subscribe').length, 2);
  assert.equal(f.client.connected, true);
});

test('per-call timeout is explicit, bounds waiting and never retries the operation', async t => {
  const f = await fixture(t, (request, socket) => { if (request.method === 'ping') reply(socket, request.id, true); });
  await assert.rejects(f.client.call('fixture.mutate', { secret: 'PRIVATE_PARAMETER' }, 20), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { code: string }).code, 'timeout');
    assert.match(error.message, /fixture\.mutate.*20.*(?:unknown|未知)/i);
    assert.ok(!error.message.includes('PRIVATE_PARAMETER'));
    return true;
  });
  assert.equal(f.client.connected, false);
  await f.client.call('ping', {});
  assert.deepEqual(f.requests.map(request => request.method), ['fixture.mutate', 'ping']);
});

test('close rejects every pending call, closes streams and prevents later reconnects', async t => {
  const f = await fixture(t, () => {});
  const received = once(f.server, 'request');
  const pending = [assert.rejects(f.client.call('ping', {}), { code: 'closed' }), assert.rejects(f.client.call('session.snapshot', {}), { code: 'closed' })];
  await received;
  assert.equal(f.client.connected, true);
  f.client.close(); f.client.close();
  await Promise.all(pending);
  assert.equal(f.client.connected, false);
  await assert.rejects(f.client.call('ping', {}), { code: 'closed' });
});

test('missing socket errors are safe and a later call can reach the started server', async t => {
  const f = await fixture(t, (request, socket) => reply(socket, request.id, true));
  await new Promise<void>((resolve, reject) => f.server.close(error => error ? reject(error) : resolve()));
  await assert.rejects(f.client.call('ping', {}), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { code: string }).code, 'connection_failed');
    assert.ok(!error.message.includes(f.socketPath));
    assert.equal((error as NodeJS.ErrnoException).path, undefined);
    return true;
  });
  const listening = once(f.server, 'listening');
  f.server.listen(f.socketPath); await listening;
  assert.equal(await f.client.call('ping', {}), true);
});

test('unknown response IDs are ignored until the matching response arrives', async t => {
  const f = await fixture(t, (request, socket) => socket.end(JSON.stringify({ id: 'other-request', result: 'wrong' }) + '\n'
    + JSON.stringify({ id: request.id, result: 'right' }) + '\n'));
  assert.equal(await f.client.call('ping', {}), 'right');
});

test('invalid JSON, UTF-8 and response shapes fail without exposing raw frame data', async t => {
  for (const [name, frame] of [['json', Buffer.from('{PRIVATE_FRAME\n')], ['utf8', Buffer.from([0xff, 10])],
    ['null', Buffer.from('null\n')], ['array', Buffer.from('[]\n')]] as const) {
    await t.test(name, async t => {
      const f = await fixture(t, (_request, socket) => socket.end(frame));
      await assert.rejects(f.client.call('ping', {}), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as Error & { code: string }).code, 'protocol_error');
        assert.ok(!error.message.includes('PRIVATE_FRAME'));
        return true;
      });
    });
  }
});

test('an incomplete final JSONL frame rejects the call', async t => {
  const f = await fixture(t, (request, socket) => socket.end(JSON.stringify({ id: request.id, result: true })));
  await assert.rejects(f.client.call('ping', {}), { code: 'protocol_error' });
});

test('accepts exactly a 16 MiB response frame', async t => {
  let length = 0;
  const f = await fixture(t, (request, socket) => {
    length = MAX_FRAME - Buffer.byteLength(JSON.stringify({ id: request.id, result: '' }));
    reply(socket, request.id, 'x'.repeat(length));
  });
  const result = await f.client.call<string>('ping', {}, 3000);
  assert.equal(result.length, length);
});

test('rejects oversized response frames with or without a terminating newline', async t => {
  for (const terminated of [false, true]) await t.test(String(terminated), async t => {
    const f = await fixture(t, (_request, socket) => socket.end(Buffer.concat([Buffer.alloc(MAX_FRAME + 1, 120), Buffer.from(terminated ? '\n' : '')])));
    await assert.rejects(f.client.call('ping', {}, 3000), { code: 'frame_too_large' });
  });
});

test('outbound frame limits and invalid inputs fail before connecting', async t => {
  const f = await fixture(t, () => {});
  await assert.rejects(f.client.call('fixture.mutate', { body: 'x'.repeat(MAX_FRAME) }), { code: 'frame_too_large' });
  const circular: Record<string, unknown> = {}; circular.self = circular;
  await assert.rejects(f.client.call('ping', circular), { code: 'invalid_request' });
  for (const timeout of [0, -1, NaN, Infinity]) await assert.rejects(f.client.call('ping', {}, timeout), { code: 'invalid_request' });
  await assert.rejects(f.client.call('', {}), { code: 'invalid_request' });
  await delay(5);
  assert.equal(f.connections, 0);
});
