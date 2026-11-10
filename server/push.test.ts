import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { generateKeyPairSync } from 'node:crypto';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import webpush from 'web-push';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowedPushHosts, parsePushProxy, parsePushSubscription, pushHostAllowed, PushService, sendPushRequest,
  sendPushRequestThroughProxy,
  type PushPayload, type PushProxyTransport, type PushRequestDetails, type PushRequestFactory, type PushSend, type PushSubscriptionRecord,
} from './push.js';
import type { Agent, Message, Snapshot } from '../shared/types.js';

// The examples below use a placeholder provider host; the parser only accepts
// known browser push services plus explicitly configured suffixes.
process.env.BETTER_HERDR_PUSH_HOSTS = 'push.example.com';

const validP256dh = subscriptionKeys().p256dh;
const validAuth = subscriptionKeys().auth;
const validP256dh2 = subscriptionKeys().p256dh;
const validAuth2 = subscriptionKeys().auth;

/** Browser subscriptions always carry a real uncompressed P-256 point. */
function subscriptionKeys(): { p256dh: string; auth: string } {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  return {
    p256dh: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, 'base64url'),
      Buffer.from(jwk.y, 'base64url'),
    ]).toString('base64url'),
    auth: Buffer.alloc(16).toString('base64url'),
  };
}

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-push-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

function subscription(id = 'one', endpoint = `https://push.example.com/${id}`): PushSubscriptionRecord {
  return { endpoint, expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } };
}

function agent(overrides: Partial<Agent> & { id: string }): Agent {
  return { panelId: 'panel-1', parentAgentId: null, kind: 'claude', name: overrides.id, status: 'idle', model: '', reasoning: '', ...overrides };
}

function snapshot(agents: Agent[], messages: Message[] = []): Snapshot {
  return {
    projects: [], sessions: [], panels: [], agents, messages, runs: [], pending: [], backgroundTasks: [], browserPanes: [], terminalPanes: [], paneOrder: [], capabilities: [],
    ui: { collapsed: [], collapsedSessions: [], lastPanels: {}, panels: {}, drafts: {}, suggestionsDismissed: [], completionSeen: {}, attentionSeen: {}, archivedProjects: [] },
    runtime: { name: 'Herdr', version: 'fixture', status: 'ready', detail: '' }, seq: 0,
  };
}

function message(id: string, agentId: string, role: Message['role'], blocks: Message['blocks']): Message {
  return { id, panelId: 'panel-1', agentId, role, blocks, createdAt: '2026-10-30T00:00:00.000Z' };
}

function recorder() {
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  const send: PushSend = async (target, payload) => { sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) as PushPayload }); };
  return { sent, send };
}

function failure(statusCode: number): Error {
  return Object.assign(new Error(`push failed ${statusCode}`), { statusCode });
}

class FakeRequest extends EventEmitter {
  destroyed?: Error;
  writes: Buffer[] = [];
  ended = false;
  destroy(error?: Error): this { this.destroyed = error; return this; }
  write(chunk: Buffer): boolean { this.writes.push(chunk); return true; }
  end(): this { this.ended = true; return this; }
}

function fakeResponse(statusCode: number): EventEmitter & { statusCode: number; resume: () => void } {
  return Object.assign(new EventEmitter(), { statusCode, resume: () => undefined });
}

const requestDetails: PushRequestDetails = {
  endpoint: 'https://push.example.com/device',
  method: 'POST',
  headers: { TTL: '60' },
  body: Buffer.from('encrypted-payload'),
};

async function subscriptionsOnDisk(dir: string): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } }[]> {
  return JSON.parse(await readFile(join(dir, 'push-subscriptions.json'), 'utf8'));
}

test('create generates the VAPID key file once with private permissions and reuses it', async t => {
  const dir = await temp(t);
  const first = await PushService.create({ dataDir: dir });
  assert.equal(first.available, true, first.reason);
  assert.match(first.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(first.reason, '');

  const keyPath = join(dir, 'push-vapid.json');
  const facts = await stat(keyPath);
  assert.equal(facts.mode & 0o777, 0o600, 'the VAPID file contains a private key and must stay 0600');
  const dirFacts = await stat(dir);
  assert.equal(dirFacts.mode & 0o777, 0o700, 'the data directory holding the key must stay 0700');
  const saved = JSON.parse(await readFile(keyPath, 'utf8'));
  assert.equal(typeof saved.privateKey, 'string');
  assert.ok(saved.privateKey.length > 0);

  const before = await readFile(keyPath, 'utf8');
  const second = await PushService.create({ dataDir: dir });
  assert.equal(second.available, true, second.reason);
  assert.equal(second.publicKey, first.publicKey);
  assert.equal(await readFile(keyPath, 'utf8'), before, 'a second start must not rotate the key');
});

test('an existing wide data directory is tightened to 0700 at startup', async t => {
  const root = await temp(t);
  const dir = join(root, 'data');
  await mkdir(dir, { mode: 0o755 });
  const service = await PushService.create({ dataDir: dir, log: () => {} });
  assert.equal(service.available, true, service.reason);
  assert.equal((await stat(dir)).mode & 0o777, 0o700, 'the directory holding VAPID keys must not stay group/world-readable');
});

test('a corrupt VAPID file disables push with a readable Chinese reason and never throws', async t => {
  const dir = await temp(t);
  await writeFile(join(dir, 'push-vapid.json'), '{ this is not json', { mode: 0o600 });
  const logs: { event: string; detail?: string }[] = [];
  const service = await PushService.create({ dataDir: dir, log: (event, detail) => { logs.push({ event, detail }); } });
  assert.equal(service.available, false);
  assert.equal(service.publicKey, '');
  assert.match(service.reason, /推送密钥文件格式无效/);
  assert.deepEqual(logs.map(entry => entry.event), ['push-disabled']);
  assert.match(logs[0].detail ?? '', /密钥/);
  assert.doesNotMatch(JSON.stringify(logs), /privateKey/);

  await assert.rejects(() => service.add(subscription()), /推送暂不可用/);
  await assert.rejects(() => service.remove('https://push.example.com/one'), /推送暂不可用/);
  // observe is safe to call even when the service is disabled.
  assert.equal(service.observe(snapshot([agent({ id: 'agent-1', attentionSeq: 1 })])), undefined);
  await service.flush();
});

test('an invalid VAPID subject disables push before the first send', async t => {
  const dir = await temp(t);
  const logs: string[] = [];
  const service = await PushService.create({ dataDir: dir, subject: 'not-a-valid-subject', log: event => { logs.push(event); } });
  assert.equal(service.available, false);
  assert.equal(service.publicKey, '', 'no browser may receive a key that cannot sign pushes');
  assert.ok(service.reason.length > 0, 'the UI needs a readable reason');
  assert.ok(logs.includes('push-disabled'));
});

test('parsePushSubscription accepts browser output and rejects unsafe records', () => {
  assert.deepEqual(parsePushSubscription(subscription('ok')), subscription('ok'));
  assert.deepEqual(parsePushSubscription({ endpoint: 'https://push.example.com/a', keys: { p256dh: validP256dh, auth: validAuth } }), {
    endpoint: 'https://push.example.com/a', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth },
  });
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'http://push.example.com/plain' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'not a url' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: '' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'https://user:pass@push.example.com/a' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'https://push.example.com:8443/a' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'https://attacker.example.net/a' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), endpoint: 'https://push.example.com.evil.test/a' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: '', auth: validAuth } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: validP256dh, auth: '   ' } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: 'not-a-key', auth: validAuth } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: Buffer.alloc(65).toString('base64url'), auth: validAuth } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'), auth: validAuth } }), null, 'the point must be on P-256');
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: Buffer.alloc(64, 4).toString('base64url'), auth: validAuth } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: { p256dh: validP256dh, auth: Buffer.alloc(15).toString('base64url') } }), null);
  assert.equal(parsePushSubscription({ ...subscription(), keys: null }), null);
  assert.equal(parsePushSubscription({ ...subscription(), expirationTime: 'soon' }), null);
  assert.equal(parsePushSubscription({ ...subscription(), expirationTime: Number.NaN }), null);
  assert.equal(parsePushSubscription(null), null);
  assert.equal(parsePushSubscription([]), null);
});

test('the push host allowlist covers real providers and stays configurable', () => {
  assert.equal(pushHostAllowed('fcm.googleapis.com', ''), true);
  assert.equal(pushHostAllowed('xxx.push.apple.com', ''), true);
  assert.equal(pushHostAllowed('updates.push.services.mozilla.com', ''), true);
  assert.equal(pushHostAllowed('example.net', ''), false);
  assert.equal(pushHostAllowed('push.example.com', ''), false);
  assert.equal(pushHostAllowed('push.example.com', 'push.example.com'), true);
  assert.ok(allowedPushHosts('').includes('fcm.googleapis.com'));
  assert.ok(allowedPushHosts('push.example.com').includes('push.example.com'));
});

test('subscriptions upsert by endpoint, persist as 0600 and remove', async t => {
  const dir = await temp(t);
  const service = await PushService.create({ dataDir: dir });
  await service.add(subscription('one'));
  const path = join(dir, 'push-subscriptions.json');
  assert.equal((await stat(path)).mode & 0o777, 0o600);

  let saved = await subscriptionsOnDisk(dir);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].endpoint, 'https://push.example.com/one');

  await service.add({ ...subscription('one'), keys: { p256dh: validP256dh2, auth: validAuth2 } });
  saved = await subscriptionsOnDisk(dir);
  assert.equal(saved.length, 1, 'the same endpoint must update instead of appending');
  assert.equal(saved[0].keys.p256dh, validP256dh2);

  await assert.rejects(() => service.add({ ...subscription(), endpoint: 'http://insecure.example.com' }), /推送订阅无效/);
  await service.remove('https://push.example.com/one');
  assert.deepEqual(await subscriptionsOnDisk(dir), []);
  await service.remove('https://push.example.com/unknown');
});

test('subscription storage keeps only the 20 most recently added entries', async t => {
  const dir = await temp(t);
  const service = await PushService.create({ dataDir: dir });
  for (let index = 1; index <= 22; index += 1) await service.add(subscription(String(index)));
  let saved = await subscriptionsOnDisk(dir);
  assert.equal(saved.length, 20);
  assert.equal(saved[0].endpoint, 'https://push.example.com/3');
  assert.equal(saved.at(-1)?.endpoint, 'https://push.example.com/22');

  // Reloading must preserve the newest 20, not the first 20 in the file.
  const reloaded = await PushService.create({ dataDir: dir });
  await reloaded.add(subscription('23'));
  saved = await subscriptionsOnDisk(dir);
  assert.equal(saved.length, 20);
  assert.equal(saved[0].endpoint, 'https://push.example.com/4');
  assert.equal(saved.at(-1)?.endpoint, 'https://push.example.com/23');
});

test('sendPushRequest writes the encrypted body and accepts a 2xx response', async () => {
  let captured: Parameters<PushRequestFactory>[0] | undefined;
  let request!: FakeRequest;
  const response = fakeResponse(201);
  const factory: PushRequestFactory = (options, callback) => {
    captured = options;
    request = new FakeRequest();
    queueMicrotask(() => { callback(response as unknown as IncomingMessage); response.emit('end'); });
    return request as unknown as ClientRequest;
  };

  await sendPushRequest(requestDetails, 100, factory);

  assert.equal(captured?.hostname, 'push.example.com');
  assert.equal(captured?.path, '/device');
  assert.equal(captured?.method, 'POST');
  assert.deepEqual(request.writes, [requestDetails.body]);
  assert.equal(request.ended, true);
  assert.equal(request.destroyed, undefined, 'a completed request must not be destroyed');
});

test('sendPushRequest preserves the push service status for expired subscriptions', async () => {
  const response = fakeResponse(410);
  const factory: PushRequestFactory = (_options, callback) => {
    queueMicrotask(() => {
      callback(response as unknown as IncomingMessage);
      response.emit('data', Buffer.from('{"reason":"BadJwtToken"}'));
      response.emit('end');
    });
    return new FakeRequest() as unknown as ClientRequest;
  };

  await assert.rejects(
    () => sendPushRequest(requestDetails, 100, factory),
    error => (error as { statusCode?: number }).statusCode === 410
      && /BadJwtToken/.test(error instanceof Error ? error.message : String(error)),
  );
});

test('the proxy sender preserves the push service status for expired subscriptions', async () => {
  let connect!: FakeRequest;
  const secure = Object.assign(new EventEmitter(), {
    destroyed: false,
    writes: [] as Buffer[],
    write(chunk: Buffer): boolean { this.writes.push(chunk); return true; },
    destroy(): unknown { this.destroyed = true; return this; },
  });
  const transport: PushProxyTransport = {
    request: () => {
      connect = new FakeRequest();
      queueMicrotask(() => {
        // The CONNECT tunnel opens first; the TLS socket carries the response.
        connect.emit('connect', { statusCode: 200 }, Object.assign(new EventEmitter(), {
          destroy(): unknown { return this; },
        }) as unknown as Socket);
      });
      return connect as unknown as ClientRequest;
    },
    tls: () => {
      queueMicrotask(() => {
        secure.emit('data', Buffer.from('HTTP/1.1 410 Gone\r\nContent-Length: 25\r\n\r\n{"reason":"Unregistered"}'));
      });
      return secure as unknown as ReturnType<PushProxyTransport['tls']>;
    },
  };

  await assert.rejects(
    () => sendPushRequestThroughProxy(requestDetails, 100, { host: '127.0.0.1', port: 8080 }, transport),
    // Without statusCode here the 410 looks like a generic outage and the
    // subscription is retried forever, which is exactly the bug this guards.
    error => (error as { statusCode?: number }).statusCode === 410
      && /Unregistered/.test(error instanceof Error ? error.message : String(error)),
  );
  assert.equal(connect.ended, true);
  assert.match(String(secure.writes[0]), /^POST \/device HTTP\/1\.1/);
  assert.deepEqual(secure.writes[1], requestDetails.body);
});

test('sendPushRequest cancels a request at an absolute deadline even while bytes arrive', async () => {
  let request!: FakeRequest;
  const response = fakeResponse(200);
  const factory: PushRequestFactory = (_options, callback) => {
    request = new FakeRequest();
    queueMicrotask(() => callback(response as unknown as IncomingMessage));
    return request as unknown as ClientRequest;
  };
  const activity = setInterval(() => response.emit('data', Buffer.from('slow')), 5);
  const started = Date.now();

  try {
    await assert.rejects(() => sendPushRequest(requestDetails, 30, factory), /push send timeout/);
  } finally {
    clearInterval(activity);
  }

  assert.ok(Date.now() - started >= 20, 'the deadline must be an absolute wait');
  assert.ok(request.destroyed instanceof Error, 'the underlying request must be destroyed, not just abandoned');
});

test('web-push request details work with the cancellable sender', async t => {
  const dir = await temp(t);
  await PushService.create({ dataDir: dir });
  const details = webpush.generateRequestDetails(subscription('device'), JSON.stringify({ title: 'Better Herdr' }));
  assert.equal(details.method, 'POST');
  assert.match(String(details.headers.Authorization), /^vapid /);
  assert.match(String(details.headers['Content-Encoding']), /aes/);
  assert.ok(details.body && details.body.length > 0);

  const response = fakeResponse(202);
  const factory: PushRequestFactory = (_options, callback) => {
    queueMicrotask(() => { callback(response as unknown as IncomingMessage); response.emit('end'); });
    return new FakeRequest() as unknown as ClientRequest;
  };
  await sendPushRequest(details, 100, factory);
});

test('the default VAPID subject avoids localhost, which Apple rejects', async t => {
  const dir = await temp(t);
  await PushService.create({ dataDir: dir });
  const details = webpush.generateRequestDetails(subscription('default-subject'), 'x');
  const token = String(details.headers.Authorization).match(/t=([^,]+)/)?.[1];
  assert.ok(token, 'the request must carry a VAPID JWT');
  const claims = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()) as { sub?: string };
  assert.equal(claims.sub, 'mailto:better-herdr@example.com');
  assert.doesNotMatch(claims.sub ?? '', /@localhost$/);
});

test('loading subscriptions ignores corrupt entries and a corrupt file', async t => {
  const dir = await temp(t);
  const valid = { ...subscription('valid'), updatedAt: 1 };
  await writeFile(join(dir, 'push-subscriptions.json'), JSON.stringify([
    valid,
    { endpoint: 'http://insecure.example.com', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } },
    { endpoint: 'https://attacker.example.net/a', expirationTime: null, keys: { p256dh: validP256dh, auth: validAuth } },
    { endpoint: 'https://push.example.com/no-keys', expirationTime: null, keys: {} },
    null,
    'not a subscription',
  ]));
  const logs: string[] = [];
  const service = await PushService.create({ dataDir: dir, log: event => { logs.push(event); } });
  assert.equal(service.available, true, 'corrupt entries must not disable push');
  assert.ok(logs.includes('push-subscriptions-ignored'));
  assert.equal((await stat(join(dir, 'push-subscriptions.json'))).mode & 0o777, 0o600, 'a restored file must be tightened to 0600');
  await service.add(subscription('new'));
  const saved = await subscriptionsOnDisk(dir);
  assert.deepEqual(saved.map(entry => entry.endpoint).sort(), ['https://push.example.com/new', 'https://push.example.com/valid']);

  const broken = await temp(t);
  await writeFile(join(broken, 'push-subscriptions.json'), 'not json at all');
  const recovered = await PushService.create({ dataDir: broken, log: () => {} });
  assert.equal(recovered.available, true);
  await recovered.add(subscription('fresh'));
  assert.deepEqual((await subscriptionsOnDisk(broken)).map(entry => entry.endpoint), ['https://push.example.com/fresh']);
});

test('observe establishes a silent baseline, then sends once per sequence increase', async t => {
  const dir = await temp(t);
  const { sent, send } = recorder();
  const service = await PushService.create({ dataDir: dir, send });
  const watch = agent({ id: 'agent-1', panelId: 'panel-9', name: '重构', attentionSeq: 3, completedSeq: 1 });

  service.observe(snapshot([watch]));
  await service.flush();
  assert.equal(sent.length, 0, 'the first snapshot only establishes the baseline');

  // A subscription can arrive later; it still receives subsequent transitions.
  await service.add(subscription('device'));

  service.observe(snapshot([watch]));
  await service.flush();
  assert.equal(sent.length, 0, 'an unchanged snapshot must not notify');

  service.observe(snapshot([{ ...watch, attentionSeq: 4 }]));
  await service.flush();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].payload, {
    title: '重构 · 等待你的处理',
    body: '需要你的确认或回答',
    tag: 'attention:agent-1',
    agentId: 'agent-1',
    panelId: 'panel-9',
    url: '/?agent=agent-1',
  });

  // The same sequence again is a duplicate, even after a different snapshot.
  service.observe(snapshot([{ ...watch, attentionSeq: 4 }]));
  await service.flush();
  assert.equal(sent.length, 1);

  service.observe(snapshot([{ ...watch, attentionSeq: 4, completedSeq: 2 }]));
  await service.flush();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].payload, {
    title: '重构 · 已完成',
    body: '回复已完成，点开查看',
    tag: 'done:agent-1',
    agentId: 'agent-1',
    panelId: 'panel-9',
    url: '/?agent=agent-1',
  });

  service.observe(snapshot([{ ...watch, attentionSeq: 5, completedSeq: 3 }]));
  await service.flush();
  assert.equal(sent.length, 3, 'attention and completion in one snapshot produce one notification');
  assert.equal(sent[2].payload.tag, 'attention:agent-1');
  service.observe(snapshot([{ ...watch, attentionSeq: 5, completedSeq: 3 }]));
  await service.flush();
  assert.equal(sent.length, 3, 'the suppressed completion must not surface later');
});

test('the notification shows the Agent name and the start of its newest reply', async t => {
  const dir = await temp(t);
  const { sent, send } = recorder();
  const service = await PushService.create({ dataDir: dir, send });
  await service.add(subscription('device'));
  const watch = agent({ id: 'agent-1', name: '重构', attentionSeq: 1, completedSeq: 1 });
  const history = [
    message('old', 'agent-1', 'assistant', [{ type: 'text', text: '上一条回复' }]),
    message('other-agent', 'agent-2', 'assistant', [{ type: 'text', text: '别的会话的回复' }]),
    message('prompt', 'agent-1', 'user', [{ type: 'text', text: '用户的问题' }]),
    message('newest', 'agent-1', 'assistant', [
      { type: 'tool', name: 'Bash', target: 'npm test' },
      { type: 'text', text: '  已修复\n\n  全部测试通过。  ' },
    ]),
  ];

  service.observe(snapshot([watch], history));
  await service.flush();

  service.observe(snapshot([{ ...watch, completedSeq: 2 }], history));
  await service.flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.title, '重构 · 已完成');
  assert.equal(sent[0].payload.body, '已修复 全部测试通过。', 'only the newest assistant text reaches the body');

  // A reply longer than a notification banner is cut at a readable length.
  const long = '甲'.repeat(200);
  const extended = [...history, message('long', 'agent-1', 'assistant', [{ type: 'text', text: long }])];
  service.observe(snapshot([{ ...watch, attentionSeq: 2 }], extended));
  await service.flush();
  assert.equal(sent[1].payload.body, `${'甲'.repeat(120)}…`, 'the preview keeps the opening 120 characters');
  assert.equal(sent[1].payload.title, '重构 · 等待你的处理', 'attention keeps its status in the title');
});

test('the payload URL encodes the Agent ID and child Agents never notify', async t => {
  const dir = await temp(t);
  const { sent, send } = recorder();
  const service = await PushService.create({ dataDir: dir, send });
  await service.add(subscription('device'));
  const parent = agent({ id: 'agent one/子', name: '主 Agent', attentionSeq: 1 });
  const child = agent({ id: 'child-1', name: '子 Agent', parentAgentId: parent.id, attentionSeq: 1 });
  service.observe(snapshot([parent, child]));
  await service.flush();
  assert.equal(sent.length, 0, 'the child is present from the baseline');

  service.observe(snapshot([{ ...parent, attentionSeq: 2 }, { ...child, attentionSeq: 9 }]));
  await service.flush();
  assert.equal(sent.length, 1, 'only top-level Agents notify');
  assert.equal(sent[0].payload.agentId, parent.id);
  assert.equal(sent[0].payload.url, `/?agent=${encodeURIComponent(parent.id)}`);
  assert.notEqual(sent[0].payload.url, `/?agent=${parent.id}`);

  // Subagent-only transitions stay silent.
  service.observe(snapshot([{ ...parent, attentionSeq: 2 }, { ...child, attentionSeq: 10, completedSeq: 4 }]));
  await service.flush();
  assert.equal(sent.length, 1);
});

test('disappearing Agents are dropped from the baseline without errors', async t => {
  const dir = await temp(t);
  const { sent, send } = recorder();
  const service = await PushService.create({ dataDir: dir, send });
  await service.add(subscription('device'));
  const watched = agent({ id: 'agent-1', attentionSeq: 3, completedSeq: 2 });
  service.observe(snapshot([watched]));
  await service.flush();

  service.observe(snapshot([]));
  await service.flush();
  // A revived Agent is a new baseline, so its old counters are not replayed.
  service.observe(snapshot([{ ...watched, attentionSeq: 4, completedSeq: 3 }]));
  await service.flush();
  assert.equal(sent.length, 0);

  // A genuinely new Agent also starts at baseline.
  service.observe(snapshot([{ ...watched, attentionSeq: 4, completedSeq: 3 }, agent({ id: 'agent-2', attentionSeq: 7 })]));
  await service.flush();
  assert.equal(sent.length, 0);

  service.observe(snapshot([{ ...watched, attentionSeq: 4, completedSeq: 3 }, agent({ id: 'agent-2', attentionSeq: 8 })]));
  await service.flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.tag, 'attention:agent-2');
});

test('404 and 410 responses drop exactly that subscription; other failures keep it', async t => {
  const dir = await temp(t);
  const logs: { event: string; detail?: string }[] = [];
  const delivered: string[] = [];
  const send: PushSend = async target => {
    switch (target.endpoint) {
      case 'https://push.example.com/gone': throw failure(410);
      case 'https://push.example.com/missing': throw failure(404);
      case 'https://push.example.com/flaky': throw failure(500);
      default: delivered.push(target.endpoint);
    }
  };
  const service = await PushService.create({ dataDir: dir, send, log: (event, detail) => { logs.push({ event, detail }); } });
  for (const id of ['gone', 'missing', 'flaky', 'healthy']) await service.add(subscription(id));
  const watched = agent({ id: 'agent-1', attentionSeq: 1 });
  service.observe(snapshot([watched]));
  await service.flush();

  service.observe(snapshot([{ ...watched, attentionSeq: 2 }]));
  await service.flush();

  assert.deepEqual(delivered, ['https://push.example.com/healthy'], 'one failing endpoint must not stop the others');
  const saved = (await subscriptionsOnDisk(dir)).map(entry => entry.endpoint).sort();
  assert.deepEqual(saved, ['https://push.example.com/flaky', 'https://push.example.com/healthy']);
  assert.equal(logs.filter(entry => entry.event === 'push-subscription-expired').length, 2);
  assert.equal(logs.filter(entry => entry.event === 'push-send-failed').length, 1);
});

test('a resubscribe during delivery survives the 410 cleanup', async t => {
  const dir = await temp(t);
  let service!: PushService;
  const send: PushSend = async target => {
    if (target.endpoint === 'https://push.example.com/gone') {
      // Same endpoint, new keys and a new revision while the old send is in flight.
      await service.add(subscription('gone'));
      throw failure(410);
    }
  };
  service = await PushService.create({ dataDir: dir, send, log: () => {} });
  await service.add(subscription('gone'));
  const watched = agent({ id: 'agent-1', attentionSeq: 1 });
  service.observe(snapshot([watched]));
  await service.flush();

  service.observe(snapshot([{ ...watched, attentionSeq: 2 }]));
  await service.flush();

  assert.deepEqual(
    (await subscriptionsOnDisk(dir)).map(entry => entry.endpoint),
    ['https://push.example.com/gone'],
    'the replacement written during delivery must not be removed',
  );
});

test('sendTest notifies every stored device without changing the Agent baseline', async t => {
  const dir = await temp(t);
  const { sent, send } = recorder();
  const service = await PushService.create({ dataDir: dir, send });
  await service.add(subscription('one'));
  await service.add(subscription('two'));

  assert.deepEqual(await service.sendTest(), { devices: 2, failed: 0, error: '', removed: 0 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].payload.title, '推送测试');
  assert.equal(sent[0].payload.body, '推送链路正常，点开回到工作台');
  assert.match(sent[0].payload.tag, /^test:/);
  assert.equal(sent[0].payload.agentId, '');
  assert.equal(sent[0].payload.url, '/');
  // The person clicking the test is looking at the workbench, so the worker
  // must show it instead of suppressing it as a duplicate of a visible tab.
  assert.equal(sent[0].payload.force, true);

  // A test notification must not make the next real snapshot look like history.
  service.observe(snapshot([agent({ id: 'agent-1', attentionSeq: 5 })]));
  await service.flush();
  assert.equal(sent.length, 2);
});

test('sendTest reports zero when no device has enabled notifications', async t => {
  const dir = await temp(t);
  const service = await PushService.create({ dataDir: dir, send: async () => undefined });
  assert.deepEqual(await service.sendTest(), { devices: 0, failed: 0, error: '', removed: 0 });
});

test('sendTest names the unreachable push service instead of claiming success', async t => {
  const dir = await temp(t);
  const logs: { event: string; detail?: string }[] = [];
  const send: PushSend = async () => { throw new Error('push send timeout'); };
  const service = await PushService.create({ dataDir: dir, send, log: (event, detail) => logs.push({ event, detail }) });
  await service.add(subscription('windows', 'https://fcm.googleapis.com/fcm/send/one'));

  const outcome = await service.sendTest();

  assert.deepEqual(outcome, { devices: 1, failed: 1, error: 'fcm.googleapis.com 连接超时', removed: 0 }, '失败要写进设置页的返回值');
  assert.equal(logs.filter(entry => entry.event === 'push-send-failed').length, 1);
  assert.match(logs.find(entry => entry.event === 'push-send-failed')?.detail ?? '', /fcm\.googleapis\.com/, '日志带上推送主机名');
});

test('sendTest reports cleaned stale devices instead of counting them as sent', async t => {
  const dir = await temp(t);
  const logs: { event: string; detail?: string }[] = [];
  const send: PushSend = async () => { throw failure(410); };
  const service = await PushService.create({ dataDir: dir, send, log: (event, detail) => logs.push({ event, detail }) });
  await service.add(subscription('stale'));

  assert.deepEqual(
    await service.sendTest(),
    { devices: 1, failed: 0, error: '', removed: 1 },
    '清理失效订阅不能伪装成送达成功',
  );
  assert.deepEqual(await subscriptionsOnDisk(dir), [], '失效订阅必须从磁盘移除');
  assert.equal(logs.filter(entry => entry.event === 'push-subscription-expired').length, 1);
});

test('a blocked push host is the failure the proxy exists for', () => {
  assert.deepEqual(parsePushProxy('http://127.0.0.1:6152'), { host: '127.0.0.1', port: 6152 });
  assert.deepEqual(parsePushProxy('http://user:p%40ss@proxy.local:8080'), {
    host: 'proxy.local', port: 8080, auth: `Basic ${Buffer.from('user:p@ss').toString('base64')}`,
  });
  assert.equal(parsePushProxy('http://proxy.local')?.port, 80, '默认端口可用');
  assert.equal(parsePushProxy('socks5://127.0.0.1:6153'), null, 'SOCKS 需要额外依赖，明确拒绝');
  assert.equal(parsePushProxy(''), null, '空值表示不启用代理');
  assert.equal(parsePushProxy('not a url'), null);
});

test('observing does not wait for a slow push service', async t => {
  const dir = await temp(t);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const send: PushSend = async () => { calls += 1; await gate; };
  const service = await PushService.create({ dataDir: dir, send });
  await service.add(subscription('device'));
  const watched = agent({ id: 'agent-1', attentionSeq: 1 });
  service.observe(snapshot([watched]));
  await service.flush();

  const started = Date.now();
  service.observe(snapshot([{ ...watched, attentionSeq: 2 }]));
  assert.ok(Date.now() - started < 500, 'observe must return without awaiting the network');
  release();
  await service.flush();
  assert.equal(calls, 1);
});

test('a hung push service times out and keeps the subscription for recovery', async t => {
  const dir = await temp(t);
  const logs: { event: string; detail?: string }[] = [];
  const healthy: PushPayload[] = [];
  const send: PushSend = async (target, payload) => {
    if (target.endpoint.endsWith('/healthy')) { healthy.push(JSON.parse(payload) as PushPayload); return; }
    return new Promise(() => undefined);
  };
  const service = await PushService.create({
    dataDir: dir,
    send,
    sendTimeoutMs: 20,
    log: (event, detail) => { logs.push({ event, detail }); },
  });
  await service.add(subscription('stuck'));
  await service.add(subscription('healthy'));
  const watched = agent({ id: 'agent-1', attentionSeq: 1 });
  service.observe(snapshot([watched]));
  await service.flush();

  const started = Date.now();
  service.observe(snapshot([{ ...watched, attentionSeq: 2 }]));
  await service.flush();
  service.observe(snapshot([{ ...watched, attentionSeq: 3 }]));
  await service.flush();

  assert.ok(Date.now() - started < 1_000, 'later notifications must not queue behind the hung endpoint forever');
  assert.equal(logs.filter(entry => entry.event === 'push-send-failed').length, 2, 'each notification reports the timeout');
  assert.match(logs.find(entry => entry.event === 'push-send-failed')?.detail ?? '', /timeout/);
  assert.equal(healthy.length, 2, 'a healthy device still receives every later transition');
  assert.deepEqual((await subscriptionsOnDisk(dir)).map(entry => entry.endpoint).sort(), ['https://push.example.com/healthy', 'https://push.example.com/stuck'], 'a timeout is not a 404/410 and must not delete the subscription');
});

test('a stuck delivery drops excess notifications instead of growing the queue', async t => {
  const dir = await temp(t);
  const logs: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const send: PushSend = async () => { calls += 1; await gate; };
  const service = await PushService.create({
    dataDir: dir,
    send,
    maxQueue: 1,
    sendTimeoutMs: 5_000,
    log: event => { logs.push(event); },
  });
  await service.add(subscription('device'));
  const watched = agent({ id: 'agent-1', attentionSeq: 1 });
  service.observe(snapshot([watched]));
  await service.flush();

  service.observe(snapshot([{ ...watched, attentionSeq: 2 }]));
  for (let i = 0; i < 50 && calls === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls, 1, 'the first notification must reach the sender');

  service.observe(snapshot([{ ...watched, attentionSeq: 3 }]));
  assert.ok(logs.includes('push-queue-full'), 'the bounded queue must report the drop');
  assert.equal(calls, 1, 'the excess notification must not start another send');

  release();
  await service.flush();
  assert.equal(calls, 1);
});
