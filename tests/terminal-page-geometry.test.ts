import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { HARNESS_VIEWPORT_ROWS, startScrollHarness, waitFor } from './helpers/terminal-scroll-harness.js';

test('page wheels use the live negotiated grid when the initial HTTP viewport is stale', { timeout: 60000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.viewportRows = 90; // The pre-attach pane was taller than this viewer.
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await harness.mount(page, 'pane-resized', { height: 650 });
    await harness.waitForTerminal(page, 'pane-resized');
    await harness.waitForScrollCapability(page, 'pane-resized');
    await page.locator('.terminal-pane-host').dispatchEvent('wheel', { deltaY: -1, deltaMode: 2, bubbles: true, cancelable: true });
    await waitFor(() => harness.posts.length === 1, 'one page wheel must send one scroll request');
    assert.equal(harness.posts[0]?.lines, -HARNESS_VIEWPORT_ROWS, 'the negotiated 30-row grid must override the stale 90-row HTTP snapshot');
  } finally {
    await browser.close();
    await harness.close();
  }
});
