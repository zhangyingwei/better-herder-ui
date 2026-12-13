import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Page } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * B9: the subagent sheet is a real overlay.
 *
 * It must disable the conversation gestures underneath, own Escape without
 * closing twice, and track the finger 1:1 so a slow 90px pull dismisses it.
 */
async function serveHarness() {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { SubagentSwitcher } from './src/components/SubagentSwitcher';
        import { useOverlayOpen } from './src/ui';

        const project = { id: 'project', name: 'Project', path: '/tmp/project', createdAt: '' };
        const parent = { id: 'parent', panelId: 'panel', parentAgentId: null, kind: 'claude', name: 'Parent', status: 'running', model: '', reasoning: '' };
        const child = { ...parent, id: 'child', parentAgentId: 'parent', name: 'Explore', status: 'running' };

        function Probe() {
          const open = useOverlayOpen();
          return React.createElement('span', { 'data-testid': 'overlay-open', 'data-open': open ? '1' : '0' });
        }

        createRoot(document.getElementById('root')).render(
          React.createElement(React.Fragment, null,
            React.createElement(Probe),
            React.createElement(SubagentSwitcher, {
              subagents: [child], messages: [], runs: [], project, onOpenFile: () => {},
            }),
          ),
        );
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.css': 'empty' },
  });
  const css = ['src/ui/tokens.css', 'src/components/subagents.css', 'src/components/tools.css']
    .map(path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    :root{--ui-text-scale:1}html,body,#root{height:100%;margin:0;background:#fafaf7}${css}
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
    url: `http://127.0.0.1:${address.port}`,
    close: async () => { server.close(); await once(server, 'close'); },
  };
}

const overlayOpen = (page: Page) => page.getByTestId('overlay-open').getAttribute('data-open');

async function openSheet(page: Page) {
  await page.locator('.subagent-stack').click();
  await page.locator('.subagent-sheet').waitFor();
  await page.waitForTimeout(900);
}

test('B9: the subagent sheet owns the overlay stack, Escape and its drag', { timeout: 45_000 }, async () => {
  const harness = await serveHarness();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(harness.url);
    await page.locator('.subagent-stack').waitFor();
    assert.equal(await overlayOpen(page), '0', 'nothing is open yet');

    await openSheet(page);
    assert.equal(await overlayOpen(page), '1', 'the sheet registers as an overlay, so tab/back swipes are inert');
    for (let press = 0; press < 5; press += 1) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.subagent-sheet'))), true, 'Tab stays inside the sheet');
    }

    // Escape from the list closes the sheet once.
    await page.keyboard.press('Escape');
    await page.locator('.subagent-sheet').waitFor({ state: 'detached' });
    assert.equal(await overlayOpen(page), '0');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('subagent-stack')), true, 'closing returns focus to the trigger');

    // Escape from a detail returns to the list, then closes.
    await openSheet(page);
    await page.locator('.subagent-list-row').first().click();
    await page.locator('.subagent-sheet.is-detail').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.subagent-sheet.is-detail').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.subagent-sheet').count(), 1, 'the first Escape only leaves the detail');
    await page.keyboard.press('Escape');
    await page.locator('.subagent-sheet').waitFor({ state: 'detached' });

    // A slow 130px pull clears the 90px threshold; 0.35 damping would not.
    await openSheet(page);
    const grab = await page.locator('.subagent-sheet-grab').boundingBox();
    assert.ok(grab);
    const x = grab.x + grab.width / 2;
    const y = grab.y + grab.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 13; step += 1) {
      await page.mouse.move(x, y + step * 10);
      await page.waitForTimeout(35);
    }
    await page.mouse.up();
    await page.locator('.subagent-sheet').waitFor({ state: 'detached' });
    assert.equal(await overlayOpen(page), '0');
  } finally {
    await browser.close();
    await harness.close();
  }
});
