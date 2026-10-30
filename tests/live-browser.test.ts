import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright';
import type { LiveBrowserProps } from '../src/components/LiveBrowser.js';

const filename = fileURLToPath(new URL('../src/components/LiveBrowser.tsx', import.meta.url));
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

function props(patch: Partial<LiveBrowserProps> = {}): LiveBrowserProps {
  return {
    project: { id: 'p', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' },
    panel: { id: 'panel', projectId: 'p', title: 'Panel', branch: '', createdAt: '', updatedAt: '' },
    ui: { toolOpen: true, toolTab: 'browser', toolWidth: 420, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 50 },
    onUi: () => {}, mobile: false, ...patch,
  };
}

function render(patch: Partial<LiveBrowserProps> = {}) {
  assert.equal(typeof compiled.exports.LiveBrowser, 'function', 'LiveBrowser must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.LiveBrowser, props(patch)));
}

function key(overrides: Record<string, unknown> = {}) {
  return { key: 'a', code: 'KeyA', keyCode: 65, location: 0, repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, ...overrides };
}

test('viewport parsing falls back to the default preset', () => {
  const parse = compiled.exports.parseViewport;
  assert.deepEqual(parse('375x812'), { width: 375, height: 812 });
  assert.deepEqual(parse('1440x900'), { width: 1440, height: 900 });
  assert.deepEqual(parse('nonsense'), { width: 375, height: 812 });
  assert.deepEqual(parse('0x0'), { width: 375, height: 812 });
});

test('wheel deltas normalize pixels, lines and pages', () => {
  const normalize = compiled.exports.normalizeWheel;
  assert.equal(normalize(120, 0, 812), 120);
  assert.equal(normalize(3, 1, 812), 48);
  assert.equal(normalize(1, 2, 812), 812);
  assert.equal(normalize(Number.NaN, 0, 812), 0);
});

test('pointer coordinates map from the rendered device to page CSS pixels', () => {
  const map = compiled.exports.mapPointer;
  const rect = { left: 10, top: 20, width: 375, height: 812 };
  const viewport = { width: 375, height: 812 };
  assert.deepEqual(map(197.5, 426, rect, viewport), { x: 187.5, y: 406 });
  assert.deepEqual(map(-100, -100, rect, viewport), { x: 0, y: 0 });
  assert.deepEqual(map(10_000, 10_000, rect, viewport), { x: 374, y: 811 });
  assert.deepEqual(map(50, 50, { left: 0, top: 0, width: 0, height: 0 }, viewport), { x: 0, y: 0 });
});

test('keyboard commands distinguish text, special keys and composition', () => {
  const command = compiled.exports.keyCommand;
  const down = command(key(), 'down');
  assert.equal(down.type, 'key');
  assert.equal(down.key, 'a');
  assert.equal(down.text, 'a');
  assert.equal(down.action, 'down');
  assert.ok(!('text' in command(key(), 'up')), 'key up never carries text');
  assert.ok(!('text' in command(key({ key: 'Enter', code: 'Enter', keyCode: 13 }), 'down')), 'Enter is not a text key');
  assert.ok(!('text' in command(key({ key: 'a', ctrlKey: true }), 'down')), 'shortcuts do not insert text');
  assert.equal(command(key({ isComposing: true }), 'down'), null);
  assert.equal(command(key({ keyCode: 229 }), 'down'), null);
  assert.equal(command(key({ key: 'Unidentified' }), 'down'), null);
});

test('the empty state asks for an address and the live state renders controls', () => {
  const empty = render();
  assert.match(empty, /aria-label="项目预览地址"/);
  assert.match(empty, /输入项目地址后按 Enter/);
  assert.match(empty, /未连接/);
  assert.doesNotMatch(empty, /tools-browser-canvas-el/);

  const live = render({ ui: { ...props().ui, browserUrl: 'http://127.0.0.1:3000/' } });
  assert.match(live, /value="http:\/\/127\.0\.0\.1:3000\/"/);
  assert.match(live, /class="tools-browser-canvas-el"/);
  assert.match(live, /aria-label="后退"/);
  assert.match(live, /aria-label="前进"/);
  assert.match(live, /aria-label="刷新"/);
  assert.match(live, /aria-label="停止加载"/);
  assert.match(live, /正在连接…/);
  assert.match(live, /远程浏览器 · 可直接点击、输入和滚动/);
});

test('the live browser opens a socket, forwards input and follows server navigation', { timeout: 30_000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { LiveBrowser } from './src/components/LiveBrowser';
        const project = { id: 'p', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' };
        const panel = { id: 'panel', projectId: 'p', title: 'Panel', branch: '', createdAt: '', updatedAt: '' };
        window.__sent = [];
        window.__sockets = [];
        window.fetch = async () => new Response(JSON.stringify({ ticket: 'ticket-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        class MockSocket {
          static OPEN = 1;
          readyState = 0;
          binaryType = 'blob';
          constructor(url) {
            this.url = url;
            window.__sockets.push(this);
            setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0);
          }
          send(data) { window.__sent.push(JSON.parse(data)); }
          close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000 }); }
          emit(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
        }
        window.WebSocket = MockSocket;
        const ui = { toolOpen: true, toolTab: 'browser', toolWidth: 420, selectedFile: '', browserUrl: 'http://127.0.0.1:3000/', viewport: '375x812', zoom: 50 };
        const root = createRoot(document.getElementById('root'));
        root.render(<LiveBrowser project={project} panel={panel} ui={ui} onUi={() => {}} mobile={false} />);
      `,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const css = readFileSync(new URL('../src/components/tools.css', import.meta.url), 'utf8');
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 760 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.waitForFunction('window.__sent.some(message => message.type === "open")');
    assert.deepEqual(await page.evaluate('window.__sent[0]'), {
      type: 'open', url: 'http://127.0.0.1:3000/', viewport: { width: 375, height: 812 },
    });
    assert.match(await page.evaluate('window.__sockets[0].url'), /\/api\/browser\/panel\/live\?ticket=ticket-1$/);

    await page.evaluate(`window.__sockets[0].emit({ type: 'ready', url: 'http://127.0.0.1:3000/', title: 'Fixture', viewport: { width: 375, height: 812 }, canGoBack: false, canGoForward: true })`);
    await page.getByText('Fixture').waitFor();
    assert.equal(await page.locator('.tools-browser-status').count(), 0, 'an idle connection keeps the toolbar quiet');
    assert.equal(await page.getByRole('button', { name: '后退' }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '前进' }).isDisabled(), false);

    await page.evaluate(`window.__sockets[0].emit({ type: 'state', status: 'loading' })`);
    assert.equal(await page.locator('.tools-browser-status').innerText(), '正在加载…');
    assert.equal(await page.getByRole('button', { name: '停止加载' }).isDisabled(), false);

    await page.evaluate(`window.__sockets[0].emit({ type: 'state', status: 'idle', url: 'http://127.0.0.1:3000/next', title: 'Next', canGoBack: true, canGoForward: false })`);
    await page.waitForFunction(`document.querySelector('input[aria-label="项目预览地址"]').value === 'http://127.0.0.1:3000/next'`);
    assert.equal(await page.getByRole('button', { name: '后退' }).isDisabled(), false);
    assert.equal(await page.getByRole('button', { name: '前进' }).isDisabled(), true);

    await page.locator('canvas').click({ position: { x: 100, y: 100 } });
    await page.waitForFunction('window.__sent.some(message => message.type === "pointer" && message.action === "up")');
    const pointer = await page.evaluate(`window.__sent.filter(message => message.type === 'pointer')`) as { action: string; button?: string }[];
    assert.ok(pointer.some(message => message.action === 'down' && message.button === 'left'));
    assert.ok(pointer.some(message => message.action === 'up'));

    // The keyboard proxy must cover the visible device and hold focus; a 1x1 offscreen
    // input lets mobile browsers open and immediately dismiss the keyboard.
    const keys = await page.locator('.tools-browser-keys').evaluate(element => {
      const box = element.getBoundingClientRect();
      const device = element.closest('.tools-device')!.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { width: box.width, height: box.height, deviceWidth: device.width, deviceHeight: device.height, opacity: style.opacity, pointerEvents: style.pointerEvents, focused: document.activeElement === element };
    });
    assert.ok(keys.width > 100 && Math.abs(keys.width - keys.deviceWidth) <= 2, JSON.stringify(keys));
    assert.ok(keys.height > 100 && Math.abs(keys.height - keys.deviceHeight) <= 2, JSON.stringify(keys));
    assert.equal(keys.opacity, '1');
    assert.equal(keys.pointerEvents, 'none');
    assert.equal(keys.focused, true);

    await page.keyboard.press('a');
    await page.waitForFunction('window.__sent.some(message => message.type === "key" && message.action === "down" && message.text === "a")');
    assert.ok(await page.evaluate(`window.__sent.some(message => message.type === 'key' && message.action === 'up' && message.key === 'a' && !('text' in message))`));

    await page.mouse.wheel(0, 120);
    await page.waitForFunction('window.__sent.some(message => message.type === "wheel" && message.deltaY > 0)');

    await page.evaluate(`window.__sockets[0].emit({ type: 'error', message: '地址被安全策略拦截' })`);
    await page.getByText('地址被安全策略拦截').waitFor();
    assert.equal(await page.locator('.tools-browser-status').innerText(), '加载失败');

    // Chromium's error page is reported as chrome-error://. It must not replace the
    // canvas (the page is still visible) or overwrite the address the user typed.
    await page.evaluate(`window.__sockets[0].emit({ type: 'state', status: 'error', url: 'chrome-error://chromewebdata/', message: '目标端口没有服务在监听，请先启动项目。' })`);
    await page.getByText('目标端口没有服务在监听，请先启动项目。').waitFor();
    assert.equal(await page.locator('.tools-browser-status').innerText(), '加载失败');
    assert.equal(await page.locator('.tools-browser-error-row').count(), 1);
    assert.equal(await page.locator('canvas').count(), 1, 'the canvas stays mounted on failure');
    assert.equal(await page.locator('input[aria-label="项目预览地址"]').inputValue(), 'http://127.0.0.1:3000/next');

    // JavaScript dialogs render inside the panel and are answered over the socket.
    await page.evaluate(`window.__sockets[0].emit({ type: 'dialog', id: 7, dialogType: 'prompt', message: 'Name?', defaultValue: 'guest' })`);
    await page.locator('.tools-browser-dialog').waitFor();
    assert.equal(await page.locator('.tools-browser-dialog input').inputValue(), 'guest');
    await page.locator('.tools-browser-dialog input').fill('Ada');
    await page.getByRole('button', { name: '确定' }).click();
    await page.waitForFunction(`window.__sent.some(message => message.type === 'dialog' && message.accept === true && message.text === 'Ada')`);

    // File chooser requests surface a row; cancelling answers with an empty list.
    await page.evaluate(`window.__sockets[0].emit({ type: 'filechooser', multiple: false })`);
    await page.locator('.tools-browser-chooser').waitFor();
    await page.getByRole('button', { name: '取消' }).click();
    await page.waitForFunction(`window.__sent.some(message => message.type === 'files' && message.ids.length === 0)`);

    // target=_blank windows become switchable instead of replacing the page.
    await page.evaluate(`window.__sockets[0].emit({ type: 'pages', pages: [{ id: 'main', title: 'Main', url: 'http://127.0.0.1:3000/' }, { id: 'w1', title: 'Popup', url: 'http://127.0.0.1:3000/second' }], activeId: 'w1' })`);
    await page.locator('select[aria-label="预览窗口"]').waitFor();
    assert.equal(await page.locator('select[aria-label="预览窗口"]').inputValue(), 'w1');
    await page.locator('select[aria-label="预览窗口"]').selectOption('main');
    await page.waitForFunction(`window.__sent.some(message => message.type === 'page' && message.action === 'switch' && message.id === 'main')`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('policy failures point at the browser allowlist', () => {
  const explain = compiled.exports.browserErrorMessage;
  assert.match(explain('目标地址被网络策略拦截，或代理连接失败。'), /设置 → 浏览器预览/);
  assert.match(explain('项目预览只支持本机地址或已在设置中允许的网站'), /跳转后的地址/);
  assert.equal(explain('页面已崩溃，请重新打开。'), '页面已崩溃，请重新打开。');
  assert.equal(explain('这个地址不允许用于项目预览'), '这个地址不允许用于项目预览');
});
