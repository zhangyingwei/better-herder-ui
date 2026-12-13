import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { CDPSession, Page } from 'playwright';

declare global {
  interface Window {
    __swipes: number;
    __last?: string;
    __mounts: number;
    __unmounts: number;
  }
}

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * A6: a horizontal flick over the terminal must not switch conversations.
 * B8: crossing the phone breakpoint must not re-initialise the terminal.
 *
 * Both run against the real components; Ghostty is stubbed so the test owns
 * mount/connection behaviour instead of a WASM canvas.
 */
async function serveHarness(): Promise<{ server: ReturnType<typeof createServer>; url: string; close: () => Promise<void> }> {
  const bundle = await build({
    stdin: {
      contents: `
        import React, { useEffect, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TerminalPaneView } from './src/components/TerminalPaneView';
        import { SplitStack } from './src/components/SplitStack';
        import { useTabSwipe } from './src/use-tab-swipe';

        globalThis.fetch = async url => {
          const path = String(url);
          const body = path.includes('terminal-ticket') ? { ticket: 'ticket' }
            : path.includes('terminal-scroll') ? { mode: 'unavailable', message: '', viewportRows: 24, offsetFromBottom: 0, maxOffsetFromBottom: 0 }
            : {};
          return { ok: true, status: 200, json: async () => body };
        };
        window.__swipes = 0;
        window.__mounts = 0;
        window.__unmounts = 0;

        const card = {
          panel: { id: 'panel', projectId: 'project', title: '会话', branch: '', createdAt: '', updatedAt: '' },
          entries: [{ kind: 'terminal', id: 'term', terminal: { id: 'term', panelId: 'panel', title: 'bash', cwd: '/', order: 0 } }],
          activePaneId: 'term', facepile: [], overflow: 0, activity: {}, tone: 'idle', unread: 0, attention: false,
        };

        function SwipeHarness() {
          const [tab, setTab] = useState(0);
          useTabSwipe({ enabled: true, onSwipe: direction => { window.__swipes += 1; window.__last = direction; setTab(value => value + 1); } });
          return React.createElement('div', { style: { height: '800px', display: 'flex', flexDirection: 'column' } },
            React.createElement('div', { 'data-testid': 'conversation', style: { height: '120px', background: '#dfe' } }, 'conversation ' + tab),
            React.createElement(TerminalPaneView, { pane: { id: 'term' }, mobile: true, back: { label: '返回对话', onBack: () => {} } }),
            React.createElement(SplitStack, {
              card, tablet: false, completionSeen: {}, attentionSeen: {},
              onSelectPane: () => {}, onCreateSplit: () => {}, onCloseAgent: () => {}, onClosePane: () => {},
            }),
          );
        }

        function BreakpointHarness() {
          const [mobile, setMobile] = useState(false);
          return React.createElement('div', { style: { height: '800px', display: 'flex', flexDirection: 'column' } },
            React.createElement('button', { id: 'flip', onClick: () => setMobile(value => !value) }, 'flip'),
            React.createElement(TerminalPaneView, { pane: { id: 'term' }, mobile }),
          );
        }

        const mode = new URLSearchParams(location.search).get('mode');
        createRoot(document.getElementById('root')).render(React.createElement(mode === 'breakpoint' ? BreakpointHarness : SwipeHarness));
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.css': 'empty' },
    plugins: [{
      name: 'stub-ghostty',
      setup(builder) {
        builder.onResolve({ filter: /^@gkoreli\/ghostty-vt-js\/react$/ }, () => ({ path: 'ghostty-react', namespace: 'ghostty-stub' }));
        builder.onResolve({ filter: /^@gkoreli\/ghostty-vt-js\/browser-terminal$/ }, () => ({ path: 'ghostty-browser', namespace: 'ghostty-stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'ghostty-stub' }, args => ({
          contents: args.path === 'ghostty-react'
            ? `import React, { useEffect } from 'react';
               export function GhosttyTerminal(props) {
                 useEffect(() => { window.__mounts += 1; return () => { window.__unmounts += 1; }; }, []);
                 return React.createElement('div', { className: props.className, 'data-stub': '1' });
               }`
            : `export class Terminal { open() {} }
               export async function init() {}`,
          loader: 'js',
          resolveDir: root,
        }));
      },
    }],
  });

  const css = ['src/ui/tokens.css', 'src/components/terminal-pane.css']
    .map(path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    :root{--ui-text-scale:1}html,body,#root{height:100%;margin:0}${css}
    .terminal-pane{display:flex;flex-direction:column;flex:1;min-height:0}
    .terminal-pane-stage{position:relative;flex:1;min-height:240px;background:#fafaf7}
    .terminal-pane-host{position:absolute;inset:0}
  </style></head><body><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('the test server must listen on a TCP port');
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    close: async () => { server.close(); await once(server, 'close'); },
  };
}

async function touchSwipe(cdp: CDPSession, page: Page, x: number, y: number, dx: number) {
  const point = (px: number, py: number) => [{ x: px, y: py, radiusX: 4, radiusY: 4, force: 1, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x, y) });
  for (let step = 1; step <= 6; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x + (dx * step) / 6, y) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(80);
}

test('A6: terminal, key bar and split stack keep the tab swipe; the conversation still switches', { timeout: 45_000 }, async () => {
  const harness = await serveHarness();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.goto(`${harness.url}?mode=swipe`);
    await page.waitForSelector('.terminal-pane-stage');
    assert.equal(await page.locator('.terminal-pane').getAttribute('data-tab-swipe'), 'ignore');
    assert.equal(await page.locator('.terminal-pane').getAttribute('data-edge-swipe'), 'ignore');
    assert.equal(await page.locator('.terminal-pane-keys').getAttribute('data-tab-swipe'), 'ignore');
    assert.equal(await page.locator('.terminal-pane-keys').getAttribute('data-edge-swipe'), 'ignore');
    assert.equal(await page.locator('.split-stack').getAttribute('data-tab-swipe'), 'ignore');
    const backTarget = await page.locator('.terminal-pane-back').evaluate(element => ({
      face: getComputedStyle(element).height,
      band: getComputedStyle(element, '::after').height,
    }));
    assert.equal(backTarget.face, '24px', 'the visible back pill stays 24 high');
    assert.equal(backTarget.band, '44px', 'an invisible 44px band is the touch target');

    const cdp = await page.context().newCDPSession(page);
    const conversation = await page.locator('[data-testid="conversation"]').boundingBox();
    assert.ok(conversation);
    await touchSwipe(cdp, page, conversation.x + conversation.width / 2, conversation.y + conversation.height / 2, -120);
    assert.equal(await page.evaluate(() => window.__swipes), 1, 'the transcript still switches conversations');

    const stage = await page.locator('.terminal-pane-stage').boundingBox();
    assert.ok(stage);
    await touchSwipe(cdp, page, stage.x + stage.width / 2, stage.y + Math.min(120, stage.height / 2), -120);
    assert.equal(await page.evaluate(() => window.__swipes), 1, 'a flick on the terminal is not a tab switch');
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('B8: crossing 959px keeps the terminal mounted and connected', { timeout: 45_000 }, async () => {
  const harness = await serveHarness();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    await page.goto(`${harness.url}?mode=breakpoint`);
    await page.waitForSelector('.terminal-pane-host[data-stub]');
    assert.equal(await page.evaluate(() => window.__mounts), 1);
    assert.equal(await page.getByText('正在加载 Ghostty 终端…').count(), 0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#flip').click();
    await page.waitForTimeout(350);

    assert.equal(await page.evaluate(() => window.__mounts), 1, 'the engine is not re-initialised');
    assert.equal(await page.evaluate(() => window.__unmounts), 0, 'the WebSocket host is never unmounted');
    assert.equal(await page.getByText('正在加载 Ghostty 终端…').count(), 0, 'no loading screen replaces a live terminal');
    assert.equal(await page.locator('.terminal-pane-host[data-stub]').count(), 1);

    // Rotating a phone keeps `mobile` true, so nothing may restart either.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.__mounts), 1, 'phone rotation does not restart the engine');
    assert.equal(await page.evaluate(() => window.__unmounts), 0);
  } finally {
    await browser.close();
    await harness.close();
  }
});
