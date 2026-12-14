/**
 * End-to-end regression for the real Vite build: Worker + OffscreenCanvas
 * WebGL2, binary `0x01` output frames and WebSocket scrolling, against a fake
 * terminal backend that speaks the production protocol.
 *
 * The page is the production `TerminalPaneView` bundled by Vite (the same
 * pipeline as `npm run build`), so the worker chunk, the WASM fetch and the
 * worker URL rewriting are all exercised. Only the transport is faked.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'playwright';
import { WebSocketServer, type WebSocket } from 'ws';
import { encodeBinaryTerminalOutput } from '../shared/terminal-pane.js';
import type { TerminalHostController } from '../src/components/TerminalHost.js';

declare global {
  interface Window {
    __controller?: TerminalHostController;
    __errors: string[];
    __mountTerminal(paneId: string, mobile: boolean): void;
  }
}

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VIEWPORT_ROWS = 30;

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/** Build the production page once; every test reuses the emitted assets. */
let builtPage: Promise<string> | undefined;
function buildPage(): Promise<string> {
  builtPage ??= (async () => {
    const entryDir = await mkdtemp(join(ROOT, 'node_modules', '.weeco-worker-page-'));
    const outDir = await mkdtemp(join(tmpdir(), 'weeco-worker-dist-'));
    const entry = join(entryDir, 'entry.jsx');
    await writeFile(entry, `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TerminalPaneView } from ${JSON.stringify(join(ROOT, 'src/components/TerminalPaneView.tsx'))};

      window.__errors = [];
      window.addEventListener('error', event => window.__errors.push(String(event.message)));
      window.addEventListener('unhandledrejection', event => window.__errors.push(String(event.reason)));
      const root = createRoot(document.getElementById('root'));
      window.__mountTerminal = (paneId, mobile) => {
        root.render(React.createElement(TerminalPaneView, {
          pane: { id: paneId },
          mobile: Boolean(mobile),
          label: 'worker harness terminal',
          onReadyController: controller => { window.__controller = controller; },
        }));
      };
    `);
    try {
      await build({
        configFile: false,
        root: ROOT,
        base: '/',
        logLevel: 'silent',
        plugins: [react()],
        build: {
          outDir,
          emptyOutDir: true,
          minify: false,
          target: 'es2022',
          // A plain module entry (not lib mode) keeps Vite's worker emission:
          // `new Worker(new URL('./worker.ts', import.meta.url))` becomes an
          // `assets/worker-*.js` chunk.
          rollupOptions: { input: { page: entry } },
        },
      });
    } finally {
      await rm(entryDir, { recursive: true, force: true });
    }
    const assets = await readdir(join(outDir, 'assets'));
    if (!assets.some(name => name.startsWith('page-') && name.endsWith('.js'))) {
      throw new Error(`the Vite build did not emit the page entry: ${assets.join(', ')}`);
    }
    if (!assets.some(name => name.startsWith('worker-') && name.endsWith('.js'))) {
      throw new Error(`the Vite build did not emit a worker chunk: ${assets.join(', ')}`);
    }
    return outDir;
  })();
  return builtPage;
}

// `buildPage` writes one temp output tree per test process; remove it when the
// runner is done so repeated runs do not accumulate hundreds of asset copies.
after(async () => {
  const outDir = await builtPage?.catch(() => undefined);
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

interface BackendState {
  mode: 'history' | 'application' | 'unavailable';
  offsetFromBottom: number;
  maxOffsetFromBottom: number;
  viewportRows: number;
}

/** A fake Herdr backend: one terminal WS per pane plus the HTTP scroll contract. */
class TerminalBackend {
  readonly scrollFrames: Array<Record<string, unknown>> = [];
  readonly inputs: string[] = [];
  readonly attaches: Array<{ paneId: string; viewport: unknown }> = [];
  /** GET + POST /api/panes/:id/terminal-scroll requests. */
  httpScrollRequests = 0;
  /** Unique MiSans Terminal WOFF2 slices requested from `/fonts/misans-4.009/`. */
  readonly miSansSlices = new Set<string>();
  /** Total MiSans WOFF2 HTTP requests (verifies each slice is fetched at most once). */
  miSansRequestCount = 0;
  ticketRequests = 0;
  rejectedUpgrades = 0;
  requireFreshTicket = false;
  private ticketSeq = 0;
  private readonly validTickets = new Set<string>();
  initialStates = 0;
  readonly errorsSeen: string[] = [];
  private readonly sockets = new Set<WebSocket>();
  private readonly server: Server;
  private readonly wss = new WebSocketServer({ noServer: true });
  private state: BackendState = { mode: 'history', offsetFromBottom: 0, maxOffsetFromBottom: 200, viewportRows: VIEWPORT_ROWS };
  url = '';

  constructor(readonly outDir: string, readonly html: string) {
    this.server = createServer((request, response) => { void this.handleHttp(request, response); });
    this.server.on('upgrade', (request, socket, head) => {
      const parsed = new URL(request.url ?? '/', 'http://127.0.0.1');
      const match = /^\/api\/panes\/([^/]+)\/terminal$/.exec(parsed.pathname);
      if (!match) { socket.destroy(); return; }
      if (this.requireFreshTicket) {
        const ticket = parsed.searchParams.get('ticket') ?? '';
        if (!this.validTickets.has(ticket)) {
          this.rejectedUpgrades += 1;
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }
      let paneId = '';
      try { paneId = decodeURIComponent(match[1]!); } catch { socket.destroy(); return; }
      this.wss.handleUpgrade(request, socket, head, ws => this.attachSocket(ws, paneId));
    });
  }

  /** Expire all previously minted tickets and drop active sockets to simulate a 10-minute idle drop. */
  expireTicketsAndDropSockets(): void {
    this.validTickets.clear();
    for (const socket of this.sockets) socket.close(1012, 'ticket expired');
  }

  static async start(): Promise<TerminalBackend> {
    const outDir = await buildPage();
    const [tokens, paneCss] = await Promise.all([
      readFile(new URL('../src/ui/tokens.css', import.meta.url), 'utf8'),
      readFile(new URL('../src/components/terminal-pane.css', import.meta.url), 'utf8'),
    ]);
    const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/fonts/misans-4.009/misans-terminal.css">
<style>*{box-sizing:border-box}html,body,#root{height:100%;margin:0}
body{font-family:system-ui,-apple-system,sans-serif}
#root{display:flex;min-height:0}
.terminal-pane{display:flex;flex-direction:column;flex:1;min-height:0}
.terminal-pane-stage{position:relative;flex:1;min-height:240px;background:#fafaf7}
.terminal-pane-host{position:absolute;inset:0}
${tokens}${paneCss}</style></head><body><div id="root"></div></body></html>`;
    const backend = new TerminalBackend(outDir, html);
    backend.server.listen(0, '127.0.0.1');
    await once(backend.server, 'listening');
    const address = backend.server.address();
    if (!address || typeof address === 'string') throw new Error('the fake backend must listen on a TCP port');
    backend.url = `http://127.0.0.1:${address.port}`;
    return backend;
  }

  /** The page entry chunk the HTML shell loads. */
  async entryScript(): Promise<string> {
    const assets = await readdir(join(this.outDir, 'assets'));
    const entry = assets.find(name => name.startsWith('page-') && name.endsWith('.js'));
    if (!entry) throw new Error('the page entry chunk disappeared');
    return `/assets/${entry}`;
  }

  sendJson(frame: Record<string, unknown>): void {
    const text = JSON.stringify(frame);
    for (const socket of this.sockets) {
      if (socket.readyState === socket.OPEN) socket.send(text);
    }
  }

  /** Send real binary terminal output (`0x01` + UTF-8) to every viewer. */
  sendBinary(text: string): void {
    const frame = encodeBinaryTerminalOutput(new TextEncoder().encode(text));
    for (const socket of this.sockets) {
      if (socket.readyState === socket.OPEN) socket.send(Buffer.from(frame));
    }
  }

  pump(frames: number): void {
    for (let index = 0; index < frames; index += 1) this.sendBinary(`\x1b[2K\r$ frame ${index}\r\n`);
  }

  async waitForAttach(timeoutMs = 30_000): Promise<void> {
    await waitFor(() => this.attaches.length > 0, 'the page never attached its terminal socket', timeoutMs);
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.terminate();
    this.sockets.clear();
    this.wss.close();
    this.server.close();
    await once(this.server, 'close');
  }

  private attachSocket(ws: WebSocket, paneId: string): void {
    this.sockets.add(ws);
    ws.on('close', () => this.sockets.delete(ws));
    ws.on('error', () => undefined);
    ws.on('message', raw => {
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(String(raw)) as Record<string, unknown>; } catch { return; }
      switch (frame.kind) {
        case 'attach':
          this.attaches.push({ paneId, viewport: frame.viewport });
          ws.send(JSON.stringify({
            kind: 'attached',
            sessionId: paneId,
            geometry: { cols: 100, rows: VIEWPORT_ROWS },
            replay: '\x1bc\x1b[32m$ worker bridge ready\x1b[0m\r\n$ ',
            capabilities: { wsScroll: true, binaryOutput: true },
          }));
          this.sendBinary('\x1b[2K\r$ binary frame arrived\r\n$ ');
          // Straight after `attached`: this is what flips the pane's scroll
          // channel to ready without an HTTP probe.
          this.initialStates += 1;
          ws.send(JSON.stringify({ kind: 'scroll_state', state: { ...this.state } }));
          return;
        case 'scroll': {
          this.scrollFrames.push(frame);
          const lines = typeof frame.lines === 'number' ? frame.lines : 0;
          this.state.offsetFromBottom = Math.min(
            this.state.maxOffsetFromBottom,
            Math.max(0, this.state.offsetFromBottom - lines),
          );
          ws.send(JSON.stringify({ kind: 'scroll_state', id: frame.id, state: { ...this.state } }));
          return;
        }
        case 'scroll_sync':
          ws.send(JSON.stringify({ kind: 'scroll_state', id: frame.id, state: { ...this.state } }));
          return;
        case 'input':
          this.inputs.push(String(frame.data ?? ''));
          return;
        default:
          return;
      }
    });
  }

  private async handleHttp(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): Promise<void> {
    response.on('error', () => undefined);
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(this.html.replace('</body>', `<script type="module" src="${await this.entryScript()}"></script></body>`));
      return;
    }
    if (request.method === 'POST' && /^\/api\/panes\/[^/]+\/terminal-ticket$/.test(pathname)) {
      this.ticketRequests += 1;
      const ticket = this.requireFreshTicket ? `worker-ticket-${++this.ticketSeq}` : 'worker-harness';
      this.validTickets.add(ticket);
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ ticket }));
      return;
    }
    if ((request.method === 'GET' || request.method === 'POST') && /^\/api\/panes\/[^/]+\/terminal-scroll$/.test(pathname)) {
      this.httpScrollRequests += 1;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ ...this.state }));
      return;
    }
    // Static assets: the emitted Vite output plus the copied public/ tree.
    let relative = '';
    try { relative = decodeURIComponent(pathname); } catch { response.statusCode = 400; response.end('bad path'); return; }
    if (/^\/fonts\/misans-4\.009\/MiSans\.[^/]+\.woff2$/.test(relative)) {
      this.miSansSlices.add(relative);
      this.miSansRequestCount += 1;
    }
    const file = join(this.outDir, relative);
    if (!file.startsWith(this.outDir)) { response.statusCode = 404; response.end('not found'); return; }
    try {
      const bytes = await readFile(file);
      response.setHeader('Content-Type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream');
      response.end(bytes);
    } catch {
      response.statusCode = 404;
      response.end('not found');
    }
  }
}

async function mount(page: Page, paneId: string, mobile = false): Promise<void> {
  await page.evaluate(({ id, isMobile }) => { window.__mountTerminal(id, isMobile); }, { id: paneId, isMobile: mobile });
  await page.waitForFunction(() => Boolean(window.__controller), undefined, { timeout: 30_000 });
}

async function stageCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator('.terminal-pane-stage').boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'the terminal stage must be laid out before gestures');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A touch drag until the socket sees a scroll frame; pre-ready drags are dropped by design. */
async function touchUntilScrollFrame(page: Page, backend: TerminalBackend): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const point = await stageCenter(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y - 60 }] });
      for (let step = 1; step <= 8; step += 1) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: point.x, y: point.y - 60 + step * 10 }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      if (backend.scrollFrames.length > 0) return;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('a touch drag over the terminal never produced a WebSocket scroll frame');
  } finally {
    await cdp.detach();
  }
}

/**
 * Wheel until the socket sees a scroll frame. A gesture that lands before the
 * initial `scroll_state` is dropped by design, so the loop retries the real
 * input instead of sleeping for a guessed interval.
 */
async function wheelUntilScrollFrame(page: Page, backend: TerminalBackend, deltaY: number): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const point = await stageCenter(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, deltaY);
    if (backend.scrollFrames.length > 0) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('a wheel over the terminal never produced a WebSocket scroll frame');
}

async function openHarness(browser: Browser, mobile = false): Promise<{ page: Page; errors: string[]; consoleErrors: string[] }> {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  return { page, errors, consoleErrors };
}

test('worker engine: a real Worker paints binary 0x01 frames and the fps meter follows real output', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  const browser = await chromium.launch();
  try {
    const { page, errors, consoleErrors } = await openHarness(browser);
    await page.goto(backend.url);
    await mount(page, 'worker-pane');
    await page.waitForFunction(() => window.__controller?.backend === 'worker-webgl2', undefined, { timeout: 30_000 });
    await backend.waitForAttach();
    await page.waitForSelector('.terminal-pane-host .terminal-worker-root canvas', { state: 'attached', timeout: 30_000 });
    const box = await page.locator('.terminal-worker-root canvas').boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100, `the worker canvas must be laid out; got ${JSON.stringify(box)}`);

    // Real output frames raise the readout; silence returns it to zero.
    backend.pump(6);
    await page.waitForFunction(
      () => /out [1-9]\d* fps/.test(document.querySelector('.terminal-pane-fps')?.textContent ?? ''),
      undefined,
      { timeout: 10_000 },
    );
    await page.waitForFunction(
      () => document.querySelector('.terminal-pane-fps')?.textContent === 'out 0 fps',
      undefined,
      { timeout: 10_000 },
    );

    assert.deepEqual(errors, [], `the worker page must not raise page errors: ${errors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `the worker page must not log console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(await page.evaluate(() => window.__controller?.wsScrollSupported), true, 'binary/ws-scroll capabilities were negotiated');
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});

test('worker engine: MiSans slices load per glyph, never at startup', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openHarness(browser);
    await page.goto(backend.url);
    await mount(page, 'misans-pane');
    await backend.waitForAttach();
    await page.waitForSelector('.terminal-pane-host .terminal-worker-root canvas', { state: 'attached', timeout: 30_000 });

    // ASCII output proves the renderer is live without touching the CJK family.
    backend.sendBinary('\x1b[2J\x1b[Hascii only');
    await page.waitForFunction(
      () => /out [1-9]\d* fps/.test(document.querySelector('.terminal-pane-fps')?.textContent ?? ''),
      undefined,
      { timeout: 10_000 },
    );
    assert.equal(
      backend.miSansSlices.size,
      0,
      `ASCII-only output must not download MiSans slices; saw ${[...backend.miSansSlices].join(', ')}`,
    );
    assert.deepEqual(errors, [], `the MiSans page must not raise page errors: ${errors.join(' | ')}`);

    // CJK output pulls exactly the unicode-range slices those glyphs hit, and
    // renders bold CJK visibly heavier than normal via slice-scoped MiSans weights.
    backend.sendBinary('\x1b[?25l\x1b[2J\x1b[1;1H中\x1b[1;20H\x1b[1m中\x1b[0m');
    await waitFor(() => backend.miSansSlices.size > 0, 'CJK output never loaded a MiSans slice', 15_000);
    assert.ok(
      backend.miSansSlices.size < 10,
      `CJK output must load only the hit slices, not the 196-slice set; loaded ${backend.miSansSlices.size}: ${[...backend.miSansSlices].join(', ')}`,
    );
    // Allow the slice-loaded repaint frame to commit to the OffscreenCanvas.
    await page.waitForTimeout(300);
    assert.equal(
      backend.miSansRequestCount,
      backend.miSansSlices.size,
      `each hit MiSans slice must be fetched once (got ${backend.miSansRequestCount} requests for ${backend.miSansSlices.size} slices)`,
    );
    const canvasPng = await page.locator('.terminal-worker-root canvas').screenshot();
    const clusters = await page.evaluate(async (pngBase64: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${pngBase64}`;
      await img.decode();
      const probe = document.createElement('canvas');
      probe.width = img.width;
      probe.height = img.height;
      const ctx = probe.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
      // Scan the left half of the canvas so the top-right `out X fps` badge overlay
      // is excluded from the two isolated glyphs at columns 1 and 20.
      const scanWidth = Math.floor(probe.width * 0.5);
      const colInk = new Float64Array(scanWidth);
      for (let y = 0; y < probe.height; y++) {
        for (let x = 0; x < scanWidth; x++) {
          const offset = (y * probe.width + x) * 4;
          const lum = Math.min(data[offset]!, data[offset + 1]!, data[offset + 2]!);
          if (lum < 220) colInk[x] = colInk[x]! + (250 - lum);
        }
      }
      const result: number[] = [];
      let sum = 0;
      let gap = 0;
      for (let x = 0; x < scanWidth; x++) {
        if (colInk[x]! > 0) {
          sum += colInk[x]!;
          gap = 0;
        } else if (sum > 0) {
          gap += 1;
          if (gap >= 8) {
            result.push(sum);
            sum = 0;
            gap = 0;
          }
        }
      }
      if (sum > 0) result.push(sum);
      return result;
    }, canvasPng.toString('base64'));
    assert.equal(
      clusters.length,
      2,
      `expected exactly two isolated CJK glyphs (normal and bold 中); found ${clusters.length} ink clusters (${JSON.stringify(clusters)})`,
    );
    const [normalInk, boldInk] = clusters;
    assert.ok(
      boldInk! > normalInk! * 1.25,
      `bold CJK glyph must render visibly heavier than normal (MiSans 450 vs 250); normal=${normalInk}, bold=${boldInk}, ratio=${(boldInk! / normalInk!).toFixed(3)}`,
    );
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});

test('worker engine: reconnect mints a fresh terminal ticket after expiry', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  backend.requireFreshTicket = true;
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openHarness(browser);
    await page.goto(backend.url);
    await mount(page, 'ticket-rotate-pane');
    await backend.waitForAttach();
    assert.equal(backend.ticketRequests, 1, 'initial mount requests one terminal ticket');

    // Expire the first ticket and drop the WebSocket: reconnect must request a
    // second ticket instead of looping with 401 on the expired one.
    backend.expireTicketsAndDropSockets();
    await waitFor(
      () => backend.attaches.length >= 2,
      `worker did not re-attach with a fresh ticket (tickets=${backend.ticketRequests}, rejected=${backend.rejectedUpgrades})`,
      15_000,
    );
    assert.ok(backend.ticketRequests >= 2, `reconnect must mint a fresh ticket; saw ${backend.ticketRequests}`);
    assert.equal(backend.rejectedUpgrades, 0, 'worker must never retry the expired ticket after receiving reconnect_needed');

    await waitFor(() => backend.initialStates >= 2, 'reconnected socket never pushed fresh scroll_state', 10_000);
    await wheelUntilScrollFrame(page, backend, -48);
    assert.equal(backend.httpScrollRequests, 0, 'scrolling stays on WS after ticket-rotated reconnect');
    assert.deepEqual(errors, [], `ticket-rotation reconnect must not raise page errors: ${errors.join(' | ')}`);
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});

test('worker engine: wheel scrolling rides the terminal WebSocket with zero HTTP scroll requests', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  const browser = await chromium.launch();
  try {
    const { page } = await openHarness(browser);
    await page.goto(backend.url);
    await mount(page, 'worker-pane-scroll');
    await backend.waitForAttach();
    await waitFor(() => backend.initialStates > 0, 'the backend never pushed the initial scroll state', 10_000);
    await wheelUntilScrollFrame(page, backend, -48);
    const frame = backend.scrollFrames[0]!;
    assert.equal(typeof frame.id, 'number', 'a WS scroll frame carries a request id');
    assert.ok(typeof frame.lines === 'number' && frame.lines < 0, `wheel up must request history over the socket; got ${String(frame.lines)}`);
    assert.equal(backend.httpScrollRequests, 0, 'a negotiated wsScroll pane must not touch /terminal-scroll over HTTP');
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});

test('worker engine: keyboard and the phone key bar send real input frames', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  const browser = await chromium.launch();
  try {
    const { page } = await openHarness(browser, true);
    await page.goto(backend.url);
    await mount(page, 'worker-pane-keys', true);
    await backend.waitForAttach();
    await page.waitForSelector('.terminal-pane-host .terminal-worker-root canvas', { state: 'attached', timeout: 30_000 });

    await page.locator('.terminal-worker-root canvas').click();
    await page.keyboard.press('a');
    await waitFor(() => backend.inputs.includes('a'), `a typed key did not reach the socket (saw ${JSON.stringify(backend.inputs)})`);

    const key = page.getByRole('button', { name: '上方向键', exact: true });
    assert.equal(await key.isEnabled(), true, 'the phone key bar must be usable on the worker engine');
    await key.click();
    await waitFor(
      () => backend.inputs.some(data => data === '\x1b[A' || data === '\x1bOA'),
      `the key bar did not send an arrow key (saw ${JSON.stringify(backend.inputs)})`,
    );

    // A finger drag is a scroll gesture too; it must ride the same socket.
    await waitFor(() => backend.initialStates > 0, 'the backend never pushed the initial scroll state', 10_000);
    await touchUntilScrollFrame(page, backend);
    const touchFrame = backend.scrollFrames.at(-1)!;
    assert.ok(typeof touchFrame.lines === 'number' && touchFrame.lines < 0, `a finger drag down must request history; got ${String(touchFrame.lines)}`);
    assert.equal(backend.httpScrollRequests, 0, 'touch scrolling must not fall back to HTTP on a wsScroll connection');
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});

test('worker failure falls back to the main-thread engine and keeps input and scrolling alive', { timeout: 120_000 }, async () => {
  const backend = await TerminalBackend.start();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openHarness(browser);
    // Startup failure, not a GPU one: the constructor throws before any frame.
    await page.addInitScript(() => {
      window.Worker = class {
        constructor() { throw new Error('worker disabled by the fallback test'); }
      } as unknown as typeof Worker;
    });
    await page.goto(backend.url);
    await mount(page, 'fallback-pane');
    await page.waitForFunction(() => window.__controller?.attached === true, undefined, { timeout: 30_000 });
    const backendName = await page.evaluate(() => window.__controller?.backend);
    assert.notEqual(backendName, 'worker-webgl2', `a failed Worker must fall back to the main thread; got ${String(backendName)}`);
    assert.equal(await page.locator('.terminal-pane-host .terminal-worker-root').count(), 0, 'no worker host may remain after the fallback');
    await page.locator('.terminal-pane-host canvas').first().waitFor({ state: 'attached', timeout: 30_000 });

    await page.locator('.terminal-pane-host canvas').first().click();
    await page.keyboard.press('b');
    await waitFor(() => backend.inputs.includes('b'), `the fallback engine sent no input (saw ${JSON.stringify(backend.inputs)})`);

    await waitFor(() => backend.initialStates > 0, 'the fallback engine never received the initial scroll state', 10_000);
    await wheelUntilScrollFrame(page, backend, -48);
    assert.equal(backend.httpScrollRequests, 0, 'the fallback engine still negotiates wsScroll and never probes HTTP');

    assert.deepEqual(errors, [], `the fallback page must not raise page errors: ${errors.join(' | ')}`);
    await page.context().close();
  } finally {
    await browser.close();
    await backend.close();
  }
});
