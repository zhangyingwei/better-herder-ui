import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright';
import type { BrowserPane } from '../shared/types.js';
import { INITIAL_MIRROR_STATE, mirrorAfterClose, mirrorAfterEvent, mirrorNotice } from '../src/browser-pane-live.js';

const filename = fileURLToPath(new URL('../src/components/BrowserPaneView.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

const pane: BrowserPane = {
  id: 'w1Z:p16', panelId: 'w1Z:t6', title: '团队空间',
  url: 'http://127.0.0.1:5175/groups/376348fa', cdpPort: 9222, order: 2,
};

function render(mobile = false, patch: Partial<BrowserPane> = {}) {
  assert.equal(typeof compiled.exports.BrowserPaneView, 'function', 'BrowserPaneView must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.BrowserPaneView, { pane: { ...pane, ...patch }, panelId: 'w1Z:t6', mobile }));
}

test('the desktop mirror renders its read-only bar and the pending notice', () => {
  const html = render();
  assert.match(html, /class="browser-mirror"/);
  assert.match(html, /ui-icon browser-mirror-globe/);
  assert.match(html, /<strong title="团队空间">团队空间<\/strong>/);
  assert.match(html, /127\.0\.0\.1:5175\/groups\/376348fa/);
  assert.match(html, /只读镜像/);
  assert.match(html, /在终端中查看/);
  assert.match(html, /正在连接浏览器分屏…/);
  assert.match(html, /role="img" aria-label="团队空间 的只读镜像"/);
  assert.match(html, /notice-inline is-progress/, 'the pending state is an in-place loading notice');
});

test('the mirror never renders an input surface', () => {
  const html = render();
  assert.doesNotMatch(html, /<input/i);
  assert.doesNotMatch(html, /<textarea/i);
  assert.doesNotMatch(html, /contenteditable/i);
  assert.doesNotMatch(html, /on(?:click|pointer|key|touch|wheel)=/, 'no inline input handlers are emitted');
});

test('an empty title still has a readable label', () => {
  const html = render(false, { title: '' });
  assert.match(html, /浏览器分屏/);
});

test('the phone bar keeps the title and read-only chip but drops URL and focus action', () => {
  const html = render(true);
  assert.match(html, /class="browser-mirror-pill">只读<\/span>/);
  assert.doesNotMatch(html, /browser-mirror-pill">只读镜像/);
  assert.match(html, /团队空间/);
  assert.doesNotMatch(html, /127\.0\.0\.1:5175\/groups/);
  assert.doesNotMatch(html, /在终端中查看/);
});

test('ready, live, dropped and failed events map to honest mirror states', () => {
  assert.equal(INITIAL_MIRROR_STATE.status, 'connecting');
  const ready = mirrorAfterEvent(INITIAL_MIRROR_STATE, { type: 'ready', pane, viewport: { width: 944, height: 1000 } });
  assert.equal(ready.status, 'live');
  assert.deepEqual(ready.viewport, { width: 944, height: 1000 });
  const dropped = mirrorAfterEvent(ready, { type: 'state', live: false, message: '浏览器分屏已断开' });
  assert.equal(dropped.status, 'disconnected');
  assert.equal(dropped.message, '浏览器分屏已断开');
  assert.equal(mirrorAfterEvent(ready, { type: 'state', live: true }).status, 'live');
  const cursor = mirrorAfterEvent(ready, { type: 'cursor', action: 'move', x: 0.5, y: 0.5 });
  assert.equal(cursor.status, 'live', 'a cursor observation never changes the mirror state');
  const failed = mirrorAfterEvent(ready, { type: 'error', message: '无法连接 CDP' });
  assert.equal(failed.status, 'error');
  assert.equal(failed.message, '无法连接 CDP');
});

test('a silent socket close is a drop, and never overwrites a real error', () => {
  const closed = mirrorAfterClose({ status: 'loading', message: '' });
  assert.equal(closed.status, 'disconnected');
  assert.equal(closed.message, '镜像连接已断开');
  const failed = mirrorAfterClose({ status: 'error', message: '无法连接 CDP' });
  assert.equal(failed.status, 'error');
  assert.equal(failed.message, '无法连接 CDP');
});

test('the notice is in place for loading, disconnected and error, and retry only for failures', () => {
  assert.deepEqual(mirrorNotice('connecting', '', false), { text: '正在连接浏览器分屏…', loading: true, retry: false });
  assert.deepEqual(mirrorNotice('loading', '', false), { text: '正在读取首帧…', loading: true, retry: false });
  assert.deepEqual(mirrorNotice('live', '', false), { text: '正在读取画面…', loading: true, retry: false });
  assert.equal(mirrorNotice('live', '', true), undefined);
  assert.deepEqual(mirrorNotice('disconnected', '', true), { text: '镜像连接已断开', loading: false, retry: true });
  assert.deepEqual(mirrorNotice('error', '无法连接 CDP', true), { text: '无法连接 CDP', loading: false, retry: true });
});

// An 8x8 JPEG; only its decodability matters, not its pixels.
const TINY_JPEG = '/9j/4AAQSkZJRgABAQAASABIAAD/4QBARXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/+IB2ElDQ19QUk9GSUxFAAEBAAAByAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkclhZWgAAARQAAAAUZ1hZWgAAASgAAAAUYlhZWgAAATwAAAAUd3RwdAAAAVAAAAAUclRSQwAAAWQAAAAoZ1RSQwAAAWQAAAAoYlRSQwAAAWQAAAAoY3BydAAAAYwAAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCWFlaIAAAAAAAAG+iAAA49QAAA5BYWVogAAAAAAAAYpkAALeFAAAY2lhZWiAAAAAAAAAkoAAAD4QAALbPWFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAEAAAAAmZmAADypwAADVkAABPQAAAKWwAAAAAAAAAAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAgAAAAHABHAG8AbwBnAGwAZQAgAEkAbgBjAC4AIAAyADAAMQA2/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A/eK6Sa/ja2jmmtWkBIki4K/RmRlB4rF/4RXUP+g/qX/f2H/4xXW23+oSp6AP/9k=';

test('a new CDP port on the same pane resubscribes and drops the old frame', { timeout: 30_000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { BrowserPaneView } from './src/components/BrowserPaneView';
        window.__tickets = [];
        window.__sockets = [];
        window.fetch = async url => {
          window.__tickets.push(String(url));
          return new Response(JSON.stringify({ ticket: 't' + window.__tickets.length }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
        class MockSocket {
          static OPEN = 1;
          readyState = 0;
          binaryType = 'blob';
          constructor(url) { this.url = url; window.__sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0); }
          close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000 }); }
          emit(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
          emitBinary(base64) {
            const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
            this.onmessage?.({ data: bytes.buffer });
          }
        }
        window.WebSocket = MockSocket;
        const pane = { id: 'w1Z:p16', panelId: 'w1Z:t6', title: '团队空间', url: 'http://127.0.0.1:5175/', cdpPort: 9222, order: 1 };
        const root = createRoot(document.getElementById('root'));
        window.__render = port => root.render(<BrowserPaneView pane={{ ...pane, cdpPort: port }} panelId="w1Z:t6" mobile={false} />);
        window.__render(9222);
      `,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<div id="root"></div><script>' + bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await page.goto(`http://127.0.0.1:${address.port}`);

    await page.waitForFunction('window.__tickets.length === 1 && window.__sockets.length === 1');
    assert.match(await page.evaluate('window.__tickets[0]'), /\/api\/browser-panes\/w1Z%3Ap16\/ticket$/, 'the ticket request names the pane');
    assert.match(await page.evaluate('window.__sockets[0].url'), /\/api\/browser-panes\/w1Z%3Ap16\/live\?ticket=t1$/, 'the first socket uses the first ticket');

    // The first connection paints a frame, so `hasFrame` is observably true.
    await page.evaluate(`window.__sockets[0].emit({ type: 'ready', pane: { id: 'w1Z:p16' }, viewport: { width: 8, height: 8 } })`);
    await page.evaluate(`window.__sockets[0].emitBinary('${TINY_JPEG}')`);
    await page.waitForFunction(`!document.querySelector('.browser-mirror-frame').classList.contains('is-pending')`);
    assert.ok(await page.evaluate(`document.querySelector('.browser-mirror-frame').getContext('2d').getImageData(0, 0, 1, 1).data[3] > 0`), 'the first frame is drawn');

    // The page reports a mouse event; the workbench draws its own cursor over
    // the frame. Clicking the same page must add the ripple without touching
    // the canvas contents.
    await page.evaluate(`window.__sockets[0].emit({ type: 'cursor', action: 'move', x: 0.25, y: 0.5 })`);
    await page.waitForSelector('.browser-mirror-cursor', { state: 'attached' });
    const cursorStyle = await page.locator('.browser-mirror-cursor').evaluate(element => ({ left: element.style.left, top: element.style.top }));
    assert.match(cursorStyle.left, /px$/, 'the cursor is positioned horizontally');
    assert.match(cursorStyle.top, /px$/, 'the cursor is positioned vertically');
    await page.evaluate(`window.__sockets[0].emit({ type: 'cursor', action: 'click', x: 0.25, y: 0.5 })`);
    await page.waitForSelector('.browser-mirror-click', { state: 'attached' });
    assert.equal(await page.locator('.browser-mirror-click').count(), 1, 'a click gets one ripple');

    // Same pane id, new CDP port: a fresh ticket, a fresh socket, no stale pixels.
    await page.evaluate('window.__render(9333)');
    await page.waitForFunction('window.__tickets.length === 2 && window.__sockets.length === 2');
    assert.match(await page.evaluate('window.__sockets[1].url'), /live\?ticket=t2$/, 'the reconnection takes a new ticket');
    assert.equal(await page.evaluate('window.__sockets[0].readyState'), 3, 'the old socket is closed');
    assert.equal(await page.evaluate(`document.querySelector('.browser-mirror-frame').classList.contains('is-pending')`), true, 'the old frame is hidden while reconnecting');
    assert.equal(await page.evaluate(`document.querySelector('.browser-mirror-frame').getContext('2d').getImageData(0, 0, 1, 1).data[3]`), 0, 'the old frame is cleared from the canvas');
    assert.match(await page.locator('.browser-mirror-notice').innerText(), /正在连接浏览器分屏…|正在读取首帧…/);

    // The new port never produces a frame: the pending notice stays and the old
    // image must not be mistaken for the new connection.
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(`document.querySelector('.browser-mirror-frame').classList.contains('is-pending')`), true);
    assert.match(await page.locator('.browser-mirror-notice').innerText(), /正在连接浏览器分屏…|正在读取首帧…/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
