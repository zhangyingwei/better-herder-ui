/**
 * Real TerminalPaneView + real Ghostty WASM, with only the transport faked.
 *
 * The harness serves an ephemeral localhost page that mounts the production
 * `TerminalPaneView`. Below it sit the only three fakes a browser test needs:
 *
 * 1. `POST /api/panes/:id/terminal-ticket` — hands the component a ticket.
 * 2. `WS /api/panes/:id/terminal` — speaks the real shared/terminal-pane
 *    protocol: answers `attach` with a geometry decision and a small screen,
 *    and records every `input` frame the engine emits.
 * 3. `GET|POST /api/panes/:id/terminal-scroll` — the unified scroll contract
 *    from `.weeco/materials/terminal-scroll-diagnosis.md`: it returns the
 *    current TerminalScrollState and applies `lines` to the native offset.
 *
 * Nothing above the socket is mocked: the component, its gesture listeners,
 * the Ghostty renderer and the WASM are all the production code. Requests are
 * observed as HTTP/WS traffic, never as source strings.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Page } from 'playwright';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WASM_FILE = new URL('../../node_modules/@gkoreli/ghostty-vt-js/wasm/ghostty-vt.wasm', import.meta.url);
const PUBLIC_DIR = new URL('../../public/', import.meta.url);

/** The contract's viewport row count: the harness screen has this many rows. */
export const HARNESS_VIEWPORT_ROWS = 30;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

/** ES2023 lib on this project has no Promise.withResolvers; one seam, five callers. */
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export interface TerminalScrollState {
  mode: 'history' | 'application' | 'unavailable';
  offsetFromBottom: number;
  maxOffsetFromBottom: number;
  viewportRows: number;
  applicationInput?: 'mouse' | 'page';
  message?: string;
}

export interface ScrollPost {
  paneId: string;
  /** Integer lines from the request; negative = toward history/older output. */
  lines: number;
  at: number;
}

export interface TerminalInputFrame {
  paneId: string;
  data: string;
  at: number;
}

export interface TerminalAttach {
  paneId: string;
  viewport: { cols: number; rows: number } | null;
  at: number;
}

export interface HarnessBehaviour {
  /** Hold the next N scroll POST answers until `releaseHeldPosts()`. */
  holdNextPosts: number;
  /** Answer the next N scroll POSTs with HTTP 500. */
  failNextPosts: number;
  /** Answer the next N capability GETs with HTTP 500. */
  failNextGets: number;
}

/** Poll a Node-side predicate; a timeout is a test assertion failure, not a hang. */
export async function waitFor(predicate: () => boolean, message: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    const { promise, resolve } = deferred();
    setTimeout(resolve, 20);
    await promise;
  }
  throw new Error(message);
}

/** A screen with real scrollback: 40 lines in a 30-row grid, so the engine is not empty. */
function screenReplay(): string {
  const rows = Array.from({ length: 40 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0');
    return `\r\n\x1b[32m$ history ${number}\x1b[0m scroll regression row ${number}`;
  });
  return `\x1bc\r\n${rows.join('')}\r\n\x1b[32m$ \x1b[0m`;
}

function htmlShell(bundle: string, tokens: string, paneCss: string): string {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box}html,body{margin:0;height:100%}#root{height:100%;display:flex;min-height:0}${tokens}${paneCss}</style>
</head><body><div id="root"></div>
<script>${bundle.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}

/** Bundle once: the WASM-capable page is large, and every test reuses the same bytes. */
let pageHtml: Promise<string> | undefined;

function renderPage(): Promise<string> {
  pageHtml ??= (async () => {
    const bundle = await build({
      stdin: {
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { TerminalPaneView } from './src/components/TerminalPaneView';

          window.__errors = [];
          window.addEventListener('error', event => window.__errors.push(String(event.message)));
          window.addEventListener('unhandledrejection', event => window.__errors.push(String(event.reason)));

          const root = createRoot(document.getElementById('root'));
          window.__mountTerminal = (paneId, mobile) => {
            root.render(React.createElement(TerminalPaneView, {
              pane: { id: paneId },
              mobile: Boolean(mobile),
              label: 'harness terminal',
            }));
          };
        `,
        resolveDir: ROOT,
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      absWorkingDir: ROOT,
      plugins: [{
        name: 'ghostty-wasm-url',
        setup(builder) {
          builder.onResolve({ filter: /^@gkoreli\/ghostty-vt-js\/wasm\?url$/ }, () => ({
            path: 'ghostty-vt.wasm',
            namespace: 'ghostty-wasm-url',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'ghostty-wasm-url' }, () => ({
            contents: "export default '/ghostty-vt.wasm';",
            loader: 'js',
          }));
        },
      }],
      // The page never uses Vite HMR; silence the iife/import.meta notice.
      logOverride: { 'empty-import-meta': 'silent' },
    });
    const [tokens, paneCss] = await Promise.all([
      readFile(new URL('../../src/ui/tokens.css', import.meta.url), 'utf8'),
      readFile(new URL('../../src/components/terminal-pane.css', import.meta.url), 'utf8'),
    ]);
    return htmlShell(bundle.outputFiles[0]!.text, tokens, paneCss);
  })();
  return pageHtml;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  const { promise, resolve, reject } = deferred<string>();
  const chunks: Buffer[] = [];
  request.on('data', chunk => chunks.push(Buffer.from(chunk)));
  request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  request.on('error', reject);
  return promise;
}

/** The page bundle's mount hook, installed by `renderPage()` above. */
interface HarnessWindow extends Window {
  __mountTerminal(paneId: string, mobile: boolean): void;
}

export class TerminalScrollHarness {
  readonly state: TerminalScrollState = {
    mode: 'history',
    offsetFromBottom: 0,
    maxOffsetFromBottom: 500,
    viewportRows: HARNESS_VIEWPORT_ROWS,
  };
  readonly behaviour: HarnessBehaviour = { holdNextPosts: 0, failNextPosts: 0, failNextGets: 0 };
  readonly posts: ScrollPost[] = [];
  readonly gets: { paneId: string; at: number }[] = [];
  readonly inputs: TerminalInputFrame[] = [];
  readonly attaches: TerminalAttach[] = [];
  /** Highest number of scroll POSTs that overlapped in the fake server. */
  maxConcurrentPosts = 0;
  inFlightPosts = 0;
  /** Scroll POSTs currently parked on the hold gate. */
  heldPosts = 0;
  private readonly heldGates: Array<() => void> = [];
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;
  private readonly wss: WebSocketServer;
  url = '';

  constructor() {
    this.server = createServer((request, response) => { void this.handle(request, response); });
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('connection', socket => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server.on('upgrade', (request, socket, head) => {
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const match = /^\/api\/panes\/([^/]+)\/terminal$/.exec(pathname);
      if (!match) { socket.destroy(); return; }
      let paneId = '';
      try { paneId = decodeURIComponent(match[1]!); } catch { socket.destroy(); return; }
      this.wss.handleUpgrade(request, socket, head, ws => this.attachSocket(ws, paneId));
    });
  }

  static async start(): Promise<TerminalScrollHarness> {
    const harness = new TerminalScrollHarness();
    const { promise, resolve } = deferred();
    harness.server.listen(0, '127.0.0.1', resolve);
    await promise;
    const address = harness.server.address() as AddressInfo;
    harness.url = `http://127.0.0.1:${address.port}`;
    return harness;
  }

  /** Lines requested toward history (positive number) across one pane. */
  historyLines(paneId?: string): number {
    return this.posts
      .filter(post => paneId === undefined || post.paneId === paneId)
      .reduce((total, post) => total + (post.lines < 0 ? -post.lines : 0), 0);
  }

  /** Signed sum of requested lines across one pane. */
  totalLines(paneId?: string): number {
    return this.posts
      .filter(post => paneId === undefined || post.paneId === paneId)
      .reduce((total, post) => total + post.lines, 0);
  }

  /** Let every held POST answer; a test controls exactly when a reply lands. */
  releaseHeldPosts(): void {
    for (const release of this.heldGates.splice(0)) release();
    this.heldPosts = 0;
  }

  /** Drop recorded traffic between assertions without changing the fake state. */
  reset(): void {
    this.releaseHeldPosts();
    this.posts.length = 0;
    this.gets.length = 0;
    this.inputs.length = 0;
    this.attaches.length = 0;
    this.maxConcurrentPosts = 0;
    this.inFlightPosts = 0;
  }

  async mount(page: Page, paneId: string, options: { height?: number; mobile?: boolean } = {}): Promise<void> {
    await page.goto(this.url, { waitUntil: 'domcontentloaded' });
    if (options.height !== undefined) {
      await page.evaluate(height => {
        const root = document.getElementById('root');
        if (root) root.style.height = `${height}px`;
      }, options.height);
    }
    await this.render(page, paneId, options.mobile ?? false);
  }

  async render(page: Page, paneId: string, mobile = false): Promise<void> {
    await page.evaluate(({ id, isMobile }) => {
      const harnessWindow = window as unknown as HarnessWindow; // the page bundle installs this hook
      harnessWindow.__mountTerminal(id, isMobile);
    }, { id: paneId, isMobile: mobile });
  }

  /**
   * Wait until the component has read the scroll capability, then yield two
   * frames so the GET's `.then` has set its ready flag. A gesture before that
   * is dropped by design, and that is a readiness fact, not a scroll failure.
   */
  async waitForScrollCapability(page: Page, paneId: string, minimumGets = 1): Promise<void> {
    await waitFor(
      () => this.gets.filter(entry => entry.paneId === paneId).length >= minimumGets,
      `the component never read the scroll capability for ${paneId} (GET ${this.gets.filter(entry => entry.paneId === paneId).length}/${minimumGets})`,
      10_000,
    );
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  }

  /** Wait for the component's real attach and for Ghostty to paint a canvas. */
  async waitForTerminal(page: Page, paneId: string): Promise<void> {
    await waitFor(
      () => this.attaches.some(entry => entry.paneId === paneId),
      `the terminal never attached for ${paneId}; the harness would otherwise test an unready pane`,
      15_000,
    );
    await page.locator('.terminal-pane-host canvas').first().waitFor({ state: 'attached', timeout: 15_000 });
    // The screen is drawn to canvas, so a 404 font would silently change metrics.
    const fontLoaded = await page.waitForFunction(
      () => document.fonts.check('14px "Maple Mono Terminal"'),
      undefined,
      { timeout: 15_000 },
    ).then(() => true, () => false);
    if (!fontLoaded) {
      throw new Error('the harness page painted with a fallback font; /fonts/* must serve public/fonts/*');
    }
  }

  async close(): Promise<void> {
    this.releaseHeldPosts();
    for (const ws of this.wss.clients) ws.terminate();
    const { promise: socketsClosed, resolve: resolveSockets } = deferred();
    this.wss.close(() => resolveSockets());
    await socketsClosed;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    const { promise: serverClosed, resolve: resolveServer } = deferred();
    this.server.close(() => resolveServer());
    await serverClosed;
  }

  private attachSocket(ws: WebSocket, paneId: string): void {
    ws.on('error', () => undefined);
    ws.on('message', raw => {
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(String(raw)) as Record<string, unknown>; }
      catch { return; }
      if (frame.kind === 'attach') {
        const viewport = frame.viewport as { cols?: unknown; rows?: unknown } | undefined;
        this.attaches.push({
          paneId,
          viewport: viewport && typeof viewport.cols === 'number' && typeof viewport.rows === 'number'
            ? { cols: viewport.cols, rows: viewport.rows }
            : null,
          at: Date.now(),
        });
        ws.send(JSON.stringify({
          kind: 'attached',
          sessionId: paneId,
          geometry: { cols: 100, rows: HARNESS_VIEWPORT_ROWS },
          replay: screenReplay(),
        }));
        return;
      }
      if (frame.kind === 'viewport') {
        // One viewer decides the grid: the fake server keeps the contract's rows.
        ws.send(JSON.stringify({ kind: 'geometry', geometry: { cols: 100, rows: HARNESS_VIEWPORT_ROWS } }));
        return;
      }
      if (frame.kind === 'input') {
        this.inputs.push({ paneId, data: String(frame.data ?? ''), at: Date.now() });
      }
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // A pane switch can close the client while a delayed reply is pending.
    response.on('error', () => undefined);
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    try {
      if (request.method === 'GET' && pathname === '/') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(await renderPage());
        return;
      }
      if (request.method === 'GET' && pathname === '/ghostty-vt.wasm') {
        const wasm = await readFile(WASM_FILE);
        response.setHeader('Content-Type', 'application/wasm');
        response.end(wasm);
        return;
      }
      if (request.method === 'GET' && pathname.startsWith('/fonts/')) {
        // Keep the `fonts/` prefix: PUBLIC_DIR is public/, the files live in public/fonts/.
        const relative = decodeURIComponent(pathname.slice(1));
        if (relative.includes('..')) { sendJson(response, 404, { error: 'not found' }); return; }
        try {
          const font = await readFile(new URL(relative, PUBLIC_DIR));
          response.setHeader('Content-Type', relative.endsWith('.woff2') ? 'font/woff2' : 'font/ttf');
          response.end(font);
        } catch { sendJson(response, 404, { error: 'not found' }); }
        return;
      }
      const ticket = /^\/api\/panes\/([^/]+)\/terminal-ticket$/.exec(pathname);
      if (request.method === 'POST' && ticket) {
        let paneId = '';
        try { paneId = decodeURIComponent(ticket[1]!); } catch { sendJson(response, 400, { error: 'bad pane' }); return; }
        sendJson(response, 200, { ticket: `harness-${paneId}` });
        return;
      }
      const scroll = /^\/api\/panes\/([^/]+)\/terminal-scroll$/.exec(pathname);
      if (scroll && (request.method === 'GET' || request.method === 'POST')) {
        let paneId = '';
        try { paneId = decodeURIComponent(scroll[1]!); } catch { sendJson(response, 400, { error: 'bad pane' }); return; }
        if (request.method === 'GET') {
          this.gets.push({ paneId, at: Date.now() });
          if (this.behaviour.failNextGets > 0) {
            this.behaviour.failNextGets -= 1;
            sendJson(response, 500, { error: 'harness: capability read failed' });
            return;
          }
          sendJson(response, 200, { ...this.state });
          return;
        }
        await this.handleScrollPost(request, response, paneId);
        return;
      }
      sendJson(response, 404, { error: 'not found' });
    } catch (error) {
      if (!response.headersSent) sendJson(response, 500, { error: error instanceof Error ? error.message : 'harness failure' });
    }
  }

  private async handleScrollPost(request: IncomingMessage, response: ServerResponse, paneId: string): Promise<void> {
    const raw = await readBody(request);
    let body: { lines?: unknown } = {};
    try { body = JSON.parse(raw || '{}') as { lines?: unknown }; }
    catch { sendJson(response, 400, { error: 'harness: request body is not JSON' }); return; }
    if (typeof body.lines !== 'number' || !Number.isInteger(body.lines)) {
      sendJson(response, 400, { error: 'harness: lines must be an integer' });
      return;
    }
    const lines = body.lines;
    this.posts.push({ paneId, lines, at: Date.now() });
    this.inFlightPosts += 1;
    this.maxConcurrentPosts = Math.max(this.maxConcurrentPosts, this.inFlightPosts);
    try {
      if (this.behaviour.holdNextPosts > 0) {
        this.behaviour.holdNextPosts -= 1;
        const { promise, resolve } = deferred();
        this.heldGates.push(resolve);
        this.heldPosts = this.heldGates.length;
        await promise;
        this.heldPosts = this.heldGates.length;
      }
      if (this.behaviour.failNextPosts > 0) {
        this.behaviour.failNextPosts -= 1;
        sendJson(response, 500, { error: 'harness: scroll failed' });
        return;
      }
      this.state.offsetFromBottom = Math.min(
        this.state.maxOffsetFromBottom,
        Math.max(0, this.state.offsetFromBottom - lines),
      );
      sendJson(response, 200, { ...this.state });
    } finally {
      this.inFlightPosts -= 1;
    }
  }
}

/** Launch the harness and fail with a readable message if the port never binds. */
export async function startScrollHarness(): Promise<TerminalScrollHarness> {
  const harness = await TerminalScrollHarness.start();
  if (!harness.url) throw new Error('the scroll harness did not bind a localhost port');
  return harness;
}
