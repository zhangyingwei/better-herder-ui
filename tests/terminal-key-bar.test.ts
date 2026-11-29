import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const tokens = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
const paneCss = readFileSync(new URL('../src/components/terminal-pane.css', import.meta.url), 'utf8');

/** Bundle the real component plus a textarea the bar can dispatch into. */
async function serveHarness(): Promise<{ server: ReturnType<typeof createServer>; url: string }> {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { TerminalKeyBar } from './src/components/TerminalKeyBar';
        import { dispatchTerminalKey } from './src/terminal-keys';
        window.__keys = [];
        document.getElementById('term-input').addEventListener('keydown', event => {
          window.__keys.push({
            key: event.key, code: event.code,
            ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey,
            focused: document.activeElement === event.target,
          });
        });
        createRoot(document.getElementById('bar')).render(
          React.createElement(TerminalKeyBar, {
            disabled: false,
            onKey: (spec, modifiers) => dispatchTerminalKey(document, spec, modifiers),
          }),
        );
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>*{box-sizing:border-box}html,body{margin:0}${tokens}${paneCss}</style></head><body>
    <div class="terminal-pane" style="height:420px;display:flex;flex-direction:column">
      <div class="terminal-pane-stage" style="height:300px"></div>
      <div class="terminal-pane-host" style="position:relative;height:76px">
        <textarea id="term-input" style="position:absolute;left:0;top:0"></textarea>
      </div>
      <div id="bar"></div>
    </div>
    <script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'the harness must bind a port');
  return { server, url: `http://127.0.0.1:${address.port}` };
}

const key = (page: import('playwright').Page, name: string) => page.getByRole('button', { name, exact: true });

test('the phone key bar sends real terminal keydowns and keeps the keyboard focus', { timeout: 30_000 }, async () => {
  const harness = await serveHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(harness.url);
    await page.getByRole('toolbar', { name: '终端快捷键' }).waitFor();

    const toolbarBox = await page.getByRole('toolbar', { name: '终端快捷键' }).boundingBox();
    assert.ok(toolbarBox, 'the phone bar must be laid out');
    assert.ok(toolbarBox.height >= 42 && toolbarBox.height <= 50, `the collapsed bar stays one touch row (${toolbarBox.height}px)`);
    const keyBox = await key(page, '上方向键').boundingBox();
    assert.ok(keyBox && keyBox.height === 38, 'each keycap is 38 high inside the 44px row');

    await page.locator('textarea').focus();
    await key(page, '上方向键').tap();
    await page.waitForFunction('window.__keys.length === 1');
    assert.deepEqual(await page.evaluate('window.__keys[0]'), { key: 'ArrowUp', code: 'ArrowUp', ctrl: false, alt: false, shift: false, focused: true },
      'an arrow sends its physical code and leaves focus in the terminal');
    assert.equal(await page.evaluate('document.activeElement.id'), 'term-input', 'tapping a key must not close the software keyboard');

    await key(page, 'Control 组合键，点按后再按一个键').tap();
    assert.equal(await key(page, 'Control 组合键，点按后再按一个键').getAttribute('aria-pressed'), 'true', 'Ctrl latches');
    await key(page, 'Tab 键').tap();
    await page.waitForFunction('window.__keys.length === 2');
    assert.deepEqual(await page.evaluate('window.__keys[1]'), { key: 'Tab', code: 'Tab', ctrl: true, alt: false, shift: false, focused: true },
      'the latched Control merges into the next key');
    assert.equal(await key(page, 'Control 组合键，点按后再按一个键').getAttribute('aria-pressed'), 'false', 'the latch clears after one key');

    await page.getByRole('button', { name: '展开更多按键' }).tap();
    await page.getByRole('group', { name: '终端组合键' }).waitFor();
    await page.getByRole('button', { name: 'Ctrl+C，中断当前命令' }).tap();
    await page.waitForFunction('window.__keys.length === 3');
    assert.deepEqual(await page.evaluate('window.__keys[2]'), { key: 'c', code: 'KeyC', ctrl: true, alt: false, shift: false, focused: true },
      'the combo row sends the whole chord in one tap');

    await key(page, '空格键').tap();
    await page.waitForFunction('window.__keys.length === 4');
    assert.deepEqual(await page.evaluate('window.__keys[3]'), { key: ' ', code: 'Space', ctrl: false, alt: false, shift: false, focused: true },
      'the space bar sends a space');

    const arrow = await key(page, '下方向键').boundingBox();
    assert.ok(arrow);
    await page.mouse.move(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(560);
    await page.mouse.up();
    const repeats = Number(await page.evaluate('window.__keys.filter(item => item.key === "ArrowDown").length'));
    assert.ok(repeats >= 3, `holding an arrow repeats it (${repeats} presses)`);
    assert.ok(errors.length === 0, `the bar renders without page errors: ${errors.join('; ')}`);
    await context.close();

    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await desktop.goto(harness.url);
    assert.equal(await desktop.getByRole('toolbar', { name: '终端快捷键' }).isHidden(), true,
      'the desktop layout keeps the bar out of the terminal');
    await desktop.close();
  } finally {
    await browser.close();
    await new Promise<void>(resolve => harness.server.close(() => resolve()));
  }
});
