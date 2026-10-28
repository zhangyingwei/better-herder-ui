import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { BrowserService } from './browser.js';

const viewport = { width: 375, height: 812 };

test('rejects unsafe URLs before starting Chromium', async () => {
  const browser = new BrowserService();
  try {
    for (const url of [
      '', 'not a url', 'file:///etc/passwd', 'data:text/html,hello',
      'javascript:alert(1)', 'ftp://127.0.0.1/', 'https://example.com/',
      'http://192.168.1.1/', 'http://0.0.0.0/', 'http://[::]/',
      'http://169.254.169.254/latest/meta-data/', 'http://2852039166/',
      'http://metadata.google.internal/', 'http://[fe80::1]/',
      'http://[fd00:ec2::254]/',
      'http://[::ffff:169.254.169.254]/', 'http://127.0.0.1.example.com/',
      'http://127.0.0.1@evil.invalid/', 'http://user:secret@127.0.0.1/', 'http://@127.0.0.1/',
      'http://localhost./', 'http://127.0.0.1/\\@evil.invalid/',
    ]) {
      // The final case is ambiguous input and must not silently change meaning.
      await assert.rejects(browser.preview('unsafe', { url, viewport }), /URL|地址|origin|凭据/i, url);
    }
    await assert.rejects(browser.preview('unsafe', { url: 'file:///etc/passwd', viewport }), { statusCode: 400, expose: true });
  } finally { await browser.close(); }
});

test('origin configuration and blocked ports fail closed', async () => {
  for (const origin of ['*', 'file:///tmp', 'https://example.com/path', 'https://u:p@example.com',
    'http://169.254.169.254', 'http://metadata.google.internal', 'http://metadata.google.internal.', 'http://[fd00:ec2::254]']) {
    assert.throws(() => new BrowserService({ allowedOrigins: [origin] }), /origin|地址|凭据|URL/i);
  }
  const browser = new BrowserService({ allowedOrigins: ['http://127.0.0.1:43123'], blockedPorts: [43123] });
  await assert.rejects(browser.preview('blocked', { url: 'http://127.0.0.1:43123/', viewport }), /端口|port/i);
  await browser.close();
  const defaults = new BrowserService({ allowedOrigins: ['http://localhost:4310', 'http://127.0.0.1:5173'] });
  for (const url of ['http://localhost:4310/#token=secret', 'http://127.0.0.1:4310/api/state',
    'http://127.0.0.2:4310/', 'https://[::1]:4310/', 'http://127.0.0.1:5173/']) {
    await assert.rejects(defaults.preview('blocked', { url, viewport }), /端口|port/i);
  }
  await defaults.close();
});

test('runtime settings validate and replace browser origins without restarting', async () => {
  const browser = new BrowserService();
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

test('validates viewport, scroll and session ID without launching Chromium', async () => {
  const browser = new BrowserService();
  const input = { url: 'http://127.0.0.1:43124/', viewport };
  for (const size of [{ width: 0, height: 812 }, { width: 2561, height: 812 },
    { width: 375, height: 2161 }, { width: 375.5, height: 812 }, { width: NaN, height: 812 }]) {
    await assert.rejects(browser.preview('s', { ...input, viewport: size }), /viewport|视口/i);
  }
  for (const scrollY of [-1, NaN, Infinity, 10_000_001]) {
    await assert.rejects(browser.preview('s', { ...input, scrollY }), /scroll|滚动/i);
  }
  await assert.rejects(browser.preview('s', { ...input, viewport: { width: 1, height: 1 } }), { statusCode: 400, expose: true });
  await assert.rejects(browser.preview('', input), /session|会话/i);
  await browser.close();
  await browser.close();
  await browser.closeSession('unknown');
  await assert.rejects(browser.preview('s', input), /关闭|closed/i);
});

test('missing Chromium produces a user-facing error and shuts its proxy down', { timeout: 15_000 }, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { BrowserService } from './server/browser.ts';
    const browser = new BrowserService();
    try {
      await browser.preview('missing', { url: 'http://127.0.0.1:43124', viewport: { width: 375, height: 812 } });
      process.exitCode = 1;
    } catch (error) { console.log(JSON.stringify({ message: error.message, statusCode: error.statusCode, expose: error.expose })); }
    finally { await browser.close(); }
  `], {
    cwd: new URL('..', import.meta.url), timeout: 10_000,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(tmpdir(), `better-herdr-no-chromium-${randomUUID()}`) },
  });
  const error = JSON.parse(stdout);
  assert.match(error.message, /页面预览组件不可用/);
  assert.doesNotMatch(error.message, /npx playwright|Chromium/);
  assert.equal(error.statusCode, 503);
  assert.equal(error.expose, true);
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

let chromiumUnavailable = '';
try {
  const probe = await chromium.launch({ headless: true });
  await probe.close();
} catch (error) {
  chromiumUnavailable = `Chromium unavailable: ${String(error)}`;
}

test('real Chromium screenshots, scrolling, viewports and cookie isolation', {
  skip: chromiumUnavailable || false, timeout: 60_000,
}, async t => {
  const fixture = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/set') res.setHeader('set-cookie', 'preview=private; Path=/; HttpOnly');
    const title = req.url === '/cookie' ? (req.headers.cookie || 'empty') : 'Local fixture';
    res.end(`<!doctype html><title>${title}</title><style>html{scroll-behavior:smooth}body{margin:0}
      .top{height:1000px;background:#e23}.bottom{height:2200px;background:#25c}</style>
      <div class="top">Top</div><div class="bottom">Bottom</div>`);
  });
  const origin = await listen(fixture);
  const browser = new BrowserService();
  t.after(async () => { await browser.close(); await stop(fixture); });
  const first = await browser.preview('a', { url: `${origin}/`, viewport });
  assert.equal(first.url, `${origin}/`);
  assert.equal(first.title, 'Local fixture');
  assert.deepEqual(first.viewport, viewport);
  assert.equal(first.scrollY, 0);
  assert.equal(first.scrollHeight, 3200);
  assert.match(first.image, /^data:image\/png;base64,/);
  const png = Buffer.from(first.image.split(',')[1], 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), viewport.width);
  assert.equal(png.readUInt32BE(20), viewport.height);
  const scrolled = await browser.preview('a', { url: `${origin}/`, viewport, scrollY: 1300 });
  assert.equal(scrolled.scrollY, 1300);
  assert.notEqual(scrolled.image, first.image);
  const clamped = await browser.preview('a', { url: `${origin}/`, viewport, scrollY: 1_000_000 });
  assert.equal(clamped.scrollY, 3200 - viewport.height);
  for (const size of [{ width: 768, height: 1024 }, { width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    const shot = await browser.preview('a', { url: `${origin}/`, viewport: size });
    const bytes = Buffer.from(shot.image.split(',')[1], 'base64');
    assert.equal(bytes.readUInt32BE(16), size.width);
    assert.equal(bytes.readUInt32BE(20), size.height);
  }
  await browser.preview('a', { url: `${origin}/set`, viewport });
  assert.match((await browser.preview('a', { url: `${origin}/cookie`, viewport })).title, /preview=private/);
  assert.equal((await browser.preview('b', { url: `${origin}/cookie`, viewport })).title, 'empty');
  await browser.closeSession('a');
  assert.equal((await browser.preview('a', { url: `${origin}/cookie`, viewport })).title, 'empty');
  const explicitOrigin = origin.replace('127.0.0.1', 'localhost.');
  const explicit = new BrowserService({ allowedOrigins: [explicitOrigin] });
  t.after(() => explicit.close());
  const granted = await explicit.preview('explicit', { url: explicitOrigin, viewport });
  assert.equal(granted.title, 'Local fixture');
  assert.equal(granted.url, `${explicitOrigin}/`);
});

test('evicts least recently used sessions, serializes callers and can recover after a failed navigation', {
  skip: chromiumUnavailable || false, timeout: 60_000,
}, async t => {
  const fixture = createServer((req, res) => {
    if (req.url === '/set') res.setHeader('set-cookie', 'id=old; Path=/');
    res.end(`<title>${req.headers.cookie || 'empty'}</title>`);
  });
  const origin = await listen(fixture);
  const browser = new BrowserService();
  t.after(async () => { await browser.close(); await stop(fixture); });
  await browser.preview('old', { url: `${origin}/set`, viewport });
  await Promise.all(['b', 'c', 'd'].map(id => browser.preview(id, { url: `${origin}/set`, viewport })));
  assert.match((await browser.preview('old', { url: origin, viewport })).title, /id=old/);
  await browser.preview('e', { url: origin, viewport });
  assert.equal((await browser.preview('b', { url: origin, viewport })).title, 'empty');
  assert.match((await browser.preview('old', { url: origin, viewport })).title, /id=old/);
  await assert.rejects(browser.preview('old', { url: 'http://127.0.0.1:1/', viewport }), { statusCode: 502, expose: true });
  assert.equal((await browser.preview('old', { url: origin, viewport })).title, 'empty');
});

test('blocks redirects and subresources to blocked ports, including HTTPS, plus POST and WebSocket', {
  skip: chromiumUnavailable || false, timeout: 60_000,
}, async t => {
  let blockedHits = 0;
  let mutationHits = 0;
  let upgradeHits = 0;
  let workerHits = 0;
  let credentialHits = 0;
  const blocked = createServer((_req, res) => { blockedHits++; res.end('private workbench'); });
  const blockedOrigin = await listen(blocked);
  const blockedPort = Number(new URL(blockedOrigin).port);
  const fixture = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') mutationHits++;
    if (req.url === '/worker.js' || req.url === '/sw.js') workerHits++;
    if (req.url === '/secret') credentialHits++;
    if (req.url === '/credentials') {
      res.writeHead(302, { location: `http://user:secret@127.0.0.1:${(fixture.address() as { port: number }).port}/secret` });
      res.end(); return;
    }
    if (req.url === '/chain') { res.writeHead(307, { location: '/redirect' }); res.end(); return; }
    if (req.url?.startsWith('/redirect')) {
      res.writeHead(302, { location: req.url === '/redirect-https' ? blockedOrigin.replace('http:', 'https:') : blockedOrigin });
      res.end(); return;
    }
    if (req.url === '/allowed-redirect') { res.writeHead(302, { location: '/ok' }); res.end(); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Safe fixture</title><img src="${blockedOrigin}/image">
      <img src="/redirect-resource"><iframe src="${blockedOrigin}/frame"></iframe>
      <script>fetch('/mutate',{method:'POST',body:'no'}).catch(()=>{});
      fetch('${blockedOrigin}/api/state').catch(()=>{});fetch('/redirect-fetch').catch(()=>{});
      try{new Worker('/worker.js')}catch{};try{new SharedWorker('/worker.js')}catch{};
      navigator.serviceWorker?.register('/sw.js').catch(()=>{});
      new WebSocket('ws://'+location.host+'/socket');</script>`);
  });
  fixture.on('upgrade', (_req, socket) => { upgradeHits++; socket.destroy(); });
  const origin = await listen(fixture);
  const browser = new BrowserService({ blockedPorts: [blockedPort] });
  t.after(async () => { await browser.close(); await stop(fixture); await stop(blocked); });
  for (const path of ['/redirect', '/redirect-https', '/chain', '/credentials']) {
    await assert.rejects(browser.preview('guard', { url: `${origin}${path}`, viewport }), /预览|页面|端口|port/i);
  }
  const shot = await browser.preview('guard', { url: `${origin}/allowed-redirect`, viewport });
  assert.equal(shot.url, `${origin}/ok`);
  assert.equal(shot.title, 'Safe fixture');
  assert.equal(blockedHits, 0, 'no blocked request or redirected subresource may reach the server');
  assert.equal(mutationHits, 0, 'read-only pages cannot POST');
  assert.equal(upgradeHits, 0, 'WebSockets cannot reach the server');
  assert.equal(workerHits, 0, 'workers cannot create independent network targets');
  assert.equal(credentialHits, 0, 'userinfo in redirect targets must be rejected before the next hop');
});
