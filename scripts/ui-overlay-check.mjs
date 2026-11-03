// Behavioural check for the src/ui overlay primitives.
// Usage: GALLERY_BASE=http://127.0.0.1:5177 node scripts/ui-overlay-check.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const base = process.env.GALLERY_BASE ?? 'http://127.0.0.1:5177';
const results = [];
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

async function waitOpen(page, selector) {
  const layer = page.locator(selector);
  await layer.waitFor({ state: 'visible', timeout: 5000 });
  return layer;
}

async function waitClosed(page, selector) {
  await page.locator(selector).waitFor({ state: 'detached', timeout: 5000 });
}

async function open(page, name, expected) {
  await page.locator(`[data-open="${name}"]`).first().click();
  return waitOpen(page, expected);
}

async function esc(page) {
  await page.keyboard.press('Escape');
}

/** Wait until a surface's spring entry has finished; dragging mid-entry is discarded. */
async function waitSettled(page, selector) {
  await page.waitForFunction(sel => {
    const node = document.querySelector(sel);
    if (!node) return false;
    const transform = getComputedStyle(node).transform;
    return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)';
  }, selector, { timeout: 5000 });
}

/** Real pointer drag from an element's centre; motion's drag starts on pointerdown. */
async function dragDown(page, locator, distance) {
  const box = await locator.boundingBox();
  assert.ok(box, 'drag origin must be laid out');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Move in frames so motion's drag values and velocity are updated before
  // the release; a single instant move can be coalesced into one sample.
  const steps = 8;
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x, y + (distance * step) / steps);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(60);
  await page.mouse.up();
}

async function desktopSuite(browser) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`${base}/ui-gallery.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gallery').waitFor({ timeout: 30000 });

  await check('desktop: no console/pageerror on load', () => assert.deepEqual(errors, [], 'gallery load must not log errors'));

  await open(page, 'dialog', '.ui-overlay--dialog');
  await check('desktop dialog: role, aria-modal, labelledby', async () => {
    const dialog = page.locator('.ui-overlay--dialog');
    assert.equal(await dialog.getAttribute('role'), 'dialog', 'dialog role');
    assert.equal(await dialog.getAttribute('aria-modal'), 'true', 'dialog aria-modal');
    assert.ok(await dialog.getAttribute('aria-labelledby'), 'dialog must be labelled');
  });
  await check('desktop dialog: data-* passthrough reaches the surface root', async () => {
    const root = page.locator('[data-testid="gallery-dialog-surface"]');
    assert.equal(await root.count(), 1, 'data-testid must land on exactly the overlay surface');
    assert.equal(await root.getAttribute('role'), 'dialog', 'the passthrough root is the dialog itself');
  });
  await check('desktop dialog: initial focus is the input', async () => {
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'focus should start in the input');
  });
  await check('desktop dialog: Tab stays inside', async () => {
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => !!document.activeElement?.closest('.ui-overlay'));
      assert.equal(inside, true, `Tab #${i + 1} escaped the dialog`);
    }
  });
  await esc(page);
  await waitClosed(page, '.ui-overlay');
  await check('desktop dialog: Esc closes and focus returns to trigger', async () => {
    const active = await page.evaluate(() => document.activeElement?.getAttribute('data-open'));
    assert.equal(active, 'dialog', 'focus should return to the dialog trigger');
  });

  await open(page, 'sheet', '.ui-overlay--sheet');
  await check('desktop sheet: grabber is visible and the nav action renders', async () => {
    const grabber = page.locator('.ui-overlay-grabber');
    assert.equal(await grabber.count(), 1, 'sheet grabber');
    assert.equal(await grabber.isVisible(), true, 'the desktop grabber must be visible to be a drag origin');
    assert.ok(await page.locator('.ui-overlay-nav').count(), 'sheet nav action');
  });
  await check('desktop sheet: dragging the grabber 120px closes it', async () => {
    await waitSettled(page, '.ui-overlay--sheet');
    await dragDown(page, page.locator('.ui-overlay-grabber'), 120);
    await waitClosed(page, '.ui-overlay--sheet');
  });

  await open(page, 'fullscreen', '.ui-overlay--fullscreen');
  await check('desktop fullscreen: sized card', async () => {
    const box = await page.locator('.ui-overlay--fullscreen').boundingBox();
    assert.ok(box && box.width < 1180 && box.height < 760, 'desktop fullscreen is a card, not the viewport');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await open(page, 'alert', '.ui-overlay--alert');
  await check('desktop alert: alertdialog, focus cancel, no close X', async () => {
    const alert = page.locator('.ui-overlay--alert');
    assert.equal(await alert.getAttribute('role'), 'alertdialog', 'alert role');
    assert.equal(await alert.locator('.ui-overlay-nav').count(), 0, 'alert must not render a close X');
    const text = await page.evaluate(() => document.activeElement?.textContent ?? '');
    assert.equal(text.trim(), '取消', 'focus should start on cancel');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="popover"]').click();
  await waitOpen(page, '.ui-overlay--popover');
  await check('desktop popover: not aria-modal and anchored inside viewport', async () => {
    const pop = page.locator('.ui-overlay--popover');
    assert.equal(await pop.getAttribute('aria-modal'), null, 'desktop popover is not modal');
    const box = await pop.boundingBox();
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1180 && box.y + box.height <= 760, 'popover must stay in the viewport');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="nested"]').click();
  await waitOpen(page, '.ui-overlay--dialog');
  await page.locator('[data-open="nested-popover"]').click();
  await waitOpen(page, '.ui-overlay--popover');
  await page.locator('.ui-overlay--popover [data-open="nested-alert"]').click();
  await waitOpen(page, '.ui-overlay--alert');
  await check('desktop nested: alert is on top', async () => {
    const top = await page.evaluate(() => {
      const alert = document.querySelector('.ui-overlay--alert');
      const rect = alert.getBoundingClientRect();
      const el = document.elementFromPoint(rect.x + rect.width / 2, rect.y + 20);
      return !!el?.closest('.ui-overlay--alert');
    });
    assert.equal(top, true, 'alert must be the topmost surface');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--alert');
  await check('desktop nested: Esc #1 leaves popover and dialog', async () => {
    assert.equal(await page.locator('.ui-overlay--popover').count(), 1, 'popover should remain');
    assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--popover');
  await check('desktop nested: Esc #2 leaves dialog', async () => assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain'));
  await esc(page); await waitClosed(page, '.ui-overlay--dialog');

  // Same-commit open: dialog → popover → alert are opened by one setState and
  // mounted child-first. The stack must still order parent below child.
  await page.locator('[data-open="nested-same-frame"]').click();
  await waitOpen(page, '.ui-overlay--alert');
  await check('desktop same-frame: three layers are open', async () => {
    assert.equal(await page.locator('.ui-overlay').count(), 3, 'dialog, popover and alert should all be open');
  });
  await check('desktop same-frame: alert is on top and above the dialog', async () => {
    const z = await page.evaluate(() => {
      // The scrim owns the stacking order; the surface itself stays `auto`.
      const value = selector => Number(getComputedStyle(document.querySelector(selector).closest('.ui-overlay-scrim')).zIndex);
      return {
        dialog: value('.ui-overlay--dialog'),
        popover: value('.ui-overlay--popover'),
        alert: value('.ui-overlay--alert'),
      };
    });
    assert.ok(z.dialog < z.popover, 'dialog must sit below the popover');
    assert.ok(z.popover < z.alert, 'popover must sit below the alert');
  });
  await check('desktop same-frame: initial focus is in the alert', async () => {
    const inside = await page.evaluate(() => !!document.activeElement?.closest('.ui-overlay--alert'));
    assert.equal(inside, true, 'the innermost layer owns focus');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--alert');
  await check('desktop same-frame: Esc #1 leaves popover and dialog', async () => {
    assert.equal(await page.locator('.ui-overlay--popover').count(), 1, 'popover should remain');
    assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--popover');
  await check('desktop same-frame: Esc #2 leaves dialog', async () => assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain'));
  await esc(page); await waitClosed(page, '.ui-overlay--dialog');

  // header=false + no focusable children: Tab must not escape to the page.
  await page.locator('[data-open="empty"]').click();
  await waitOpen(page, '.ui-overlay--dialog');
  await check('desktop empty trap: focus starts on the container', async () => {
    const held = await page.evaluate(() => document.activeElement?.classList.contains('ui-overlay'));
    assert.equal(held, true, 'an empty dialog must focus its own container');
  });
  await check('desktop empty trap: Tab stays on the container', async () => {
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Tab');
      const held = await page.evaluate(() => document.activeElement?.classList.contains('ui-overlay'));
      assert.equal(held, true, `Tab #${i + 1} escaped the empty dialog`);
    }
  });
  await check('desktop empty trap: aria-label replaces the missing title reference', async () => {
    const dialog = page.locator('.ui-overlay--dialog');
    assert.equal(await dialog.getAttribute('aria-labelledby'), null, 'no dangling labelledby');
    assert.equal(await dialog.getAttribute('aria-label'), '空焦点陷阱', 'the title becomes the accessible name');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--dialog');

  // Live prop updates must not re-register (which would move the bottom layer
  // above its sibling and make Esc target the wrong layer).
  await page.locator('[data-open="lifetime-order"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--dialog').length === 2);
  const dialogLayers = () => page.evaluate(() => [...document.querySelectorAll('.ui-overlay--dialog')].map(node => ({
    title: node.querySelector('.ui-overlay-title')?.textContent ?? '',
    z: Number(getComputedStyle(node.closest('.ui-overlay-scrim')).zIndex),
  })));
  await check('desktop lifetime: the second sibling starts on top', async () => {
    const layers = await dialogLayers();
    const bottom = layers.find(layer => layer.title.includes('底层'));
    const top = layers.find(layer => layer.title.includes('顶层'));
    assert.ok(bottom && top && bottom.z < top.z, 'bottom must start below the top layer');
  });
  await page.locator('[data-toggle-bottom]').click();
  await page.waitForTimeout(150);
  await check('desktop lifetime: toggling dismissible keeps the bottom layer below', async () => {
    const layers = await dialogLayers();
    const bottom = layers.find(layer => layer.title.includes('底层'));
    const top = layers.find(layer => layer.title.includes('顶层'));
    assert.ok(bottom && top && bottom.z < top.z, 'the live update must not reorder the stack');
  });
  await esc(page);
  await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--dialog').length === 1);
  await check('desktop lifetime: Esc still closes the top layer after the update', async () => {
    const title = await page.locator('.ui-overlay--dialog .ui-overlay-title').textContent();
    assert.match(title ?? '', /底层/, 'Esc must have closed the top layer, not the bottom one');
  });
  await page.locator('.ui-overlay--dialog .ui-overlay-close').click();
  await waitClosed(page, '.ui-overlay--dialog');

  await check('desktop: no console/pageerror after interactions', () => assert.deepEqual(errors, [], 'no errors after interactions'));
  await page.close();
}

async function mobileSuite(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`${base}/ui-gallery.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gallery').waitFor({ timeout: 30000 });

  await open(page, 'dialog', '.ui-overlay--sheet');
  await check('mobile dialog: resolves to bottom sheet with cancel', async () => {
    assert.equal(await page.locator('.ui-overlay--dialog').count(), 0, 'dialog should not exist on phone');
    assert.equal(await page.locator('.ui-overlay-grabber').count(), 1, 'sheet grabber');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.ui-overlay') !== null), true, 'focus stays in the sheet');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await open(page, 'sheet', '.ui-overlay--sheet');
  await check('mobile sheet: grabber is visible', async () => {
    const grabber = page.locator('.ui-overlay-grabber');
    assert.equal(await grabber.count(), 1, 'sheet grabber');
    assert.equal(await grabber.isVisible(), true, 'the phone grabber must be visible to be a drag origin');
  });
  await check('mobile sheet: dragging the grabber 120px closes it', async () => {
    await waitSettled(page, '.ui-overlay--sheet');
    await dragDown(page, page.locator('.ui-overlay-grabber'), 120);
    await waitClosed(page, '.ui-overlay--sheet');
  });

  await open(page, 'fullscreen', '.ui-overlay--fullscreen');
  await check('mobile fullscreen: fills viewport', async () => {
    const box = await page.locator('.ui-overlay--fullscreen').boundingBox();
    assert.ok(box && Math.abs(box.width - 390) < 1 && Math.abs(box.height - 844) < 1, 'fullscreen should fill the viewport');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await open(page, 'fullscreen-settings', '.ui-overlay--fullscreen');
  await check('mobile settings fullscreen: still fills viewport', async () => {
    const box = await page.locator('.ui-overlay--fullscreen').boundingBox();
    assert.ok(box && Math.abs(box.width - 390) < 1 && Math.abs(box.height - 844) < 1, 'settings size must not shrink the phone page');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="empty"]').click();
  await waitOpen(page, '.ui-overlay');
  await check('mobile empty trap: Tab stays on the container', async () => {
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Tab');
      const held = await page.evaluate(() => document.activeElement?.classList.contains('ui-overlay'));
      assert.equal(held, true, `Tab #${i + 1} escaped the empty sheet`);
    }
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="nested-same-frame"]').click();
  await waitOpen(page, '.ui-overlay--alert');
  await check('mobile same-frame: three layers open child-first', async () => {
    assert.equal(await page.locator('.ui-overlay').count(), 3, 'sheet, sheet and alert should all be open');
  });
  await esc(page); await waitClosed(page, '.ui-overlay--alert');
  await esc(page);
  await page.waitForFunction(() => document.querySelectorAll('.ui-overlay').length === 1);
  await check('mobile same-frame: Esc #2 closes one more level', async () => {
    assert.equal(await page.locator('.ui-overlay').count(), 1, 'only the outer dialog sheet should remain');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="lifetime-order"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--sheet').length === 2);
  const mobileLayers = () => page.evaluate(() => [...document.querySelectorAll('.ui-overlay--sheet')].map(node => ({
    title: node.querySelector('.ui-overlay-title')?.textContent ?? '',
    z: Number(getComputedStyle(node.closest('.ui-overlay-scrim')).zIndex),
  })));
  await page.locator('[data-toggle-bottom]').click();
  await page.waitForTimeout(150);
  await check('mobile lifetime: toggling dismissible keeps the bottom sheet below', async () => {
    const layers = await mobileLayers();
    const bottom = layers.find(layer => layer.title.includes('底层'));
    const top = layers.find(layer => layer.title.includes('顶层'));
    assert.ok(bottom && top && bottom.z < top.z, 'the live update must not reorder the sheets');
  });
  await esc(page);
  await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--sheet').length === 1);
  await check('mobile lifetime: Esc still closes the top sheet after the update', async () => {
    const title = await page.locator('.ui-overlay--sheet .ui-overlay-title').textContent();
    assert.match(title ?? '', /底层/, 'Esc must have closed the top sheet');
  });
  await page.locator('.ui-overlay--sheet .ui-overlay-nav-action.is-leading').click();
  await waitClosed(page, '.ui-overlay');

  await page.locator('[data-open="popover"]').click();
  await waitOpen(page, '.ui-overlay--sheet');
  await check('mobile popover: resolves to sheet', async () => {
    assert.equal(await page.locator('.ui-overlay--popover').count(), 0, 'popover should not exist on phone');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');

  await check('mobile: no horizontal overflow', async () => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, 'phone gallery must not scroll horizontally');
  });
  await check('mobile: no console/pageerror', () => assert.deepEqual(errors, [], 'no phone errors'));
  await page.close();
}

async function reducedMotionSuite(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await page.goto(`${base}/ui-gallery.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gallery').waitFor({ timeout: 30000 });
  await open(page, 'sheet', '.ui-overlay--sheet');
  await check('reduced motion: sheet has no grabber and cannot drag', async () => {
    assert.equal(await page.locator('.ui-overlay-grabber').count(), 0, 'grabber should be hidden under reduced motion');
  });
  await esc(page); await waitClosed(page, '.ui-overlay');
  await page.close();
}

async function historySuite(browser) {
  const openGallery = async (options, initScript) => {
    const page = await browser.newPage(options);
    page.on('pageerror', e => console.log(`pageerror (history): ${e.message}`));
    if (initScript) await page.addInitScript(initScript);
    await page.goto(`${base}/ui-gallery.html`, { waitUntil: 'domcontentloaded' });
    await page.locator('.gallery').waitFor({ timeout: 30000 });
    return page;
  };
  // Records every overlay token pushed into browser history, in push order.
  const recordOverlayPushes = () => {
    window.__overlayPushes = [];
    const original = window.history.pushState.bind(window.history);
    window.history.pushState = function pushState(state, title, url) {
      const result = original(state, title, url);
      if (state && typeof state === 'object' && typeof state.bhOverlay === 'string') {
        window.__overlayPushes.push(state.bhOverlay);
      }
      return result;
    };
  };
  const back = async (page, predicate) => {
    await page.evaluate(() => history.back());
    await page.waitForFunction(predicate, null, { timeout: 5000 });
  };
  const noStaleEntry = page => page.evaluate(() => Boolean(window.history.state?.bhOverlay));

  {
    const page = await openGallery({ viewport: { width: 1180, height: 760 } });
    await page.locator('[data-open="nested"]').click();
    await waitOpen(page, '.ui-overlay--dialog');
    await page.locator('[data-open="nested-popover"]').click();
    await waitOpen(page, '.ui-overlay--popover');
    await page.locator('.ui-overlay--popover [data-open="nested-alert"]').click();
    await waitOpen(page, '.ui-overlay--alert');
    await check('desktop history (sequential): Back #1 closes only the alert', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--alert').length === 0);
      assert.equal(await page.locator('.ui-overlay--popover').count(), 1, 'popover should remain');
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
    });
    await check('desktop history (sequential): Back #2 closes only the popover', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--popover').length === 0);
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
    });
    await check('desktop history (sequential): Back #3 closes the dialog', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });

    await page.locator('[data-open="nested-same-frame"]').click();
    await waitOpen(page, '.ui-overlay--alert');
    await check('desktop history (same-frame): Back #1 closes only the alert', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--alert').length === 0);
      assert.equal(await page.locator('.ui-overlay--popover').count(), 1, 'popover should remain');
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
    });
    await check('desktop history (same-frame): Back #2 closes only the popover', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--popover').length === 0);
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'dialog should remain');
    });
    await check('desktop history (same-frame): Back #3 closes the dialog and leaves no entry', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });

    await page.locator('[data-open="blocked"]').click();
    await waitOpen(page, '.ui-overlay--dialog');
    await check('desktop blocked layer: no history entry and Esc is swallowed', async () => {
      assert.equal(await noStaleEntry(page), false, 'a blocked overlay must not create a back entry');
      await esc(page);
      await page.waitForTimeout(250);
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'Esc must not close a blocked overlay');
    });
    await page.locator('.ui-overlay--dialog .ui-overlay-close').click();
    await waitClosed(page, '.ui-overlay--dialog');
    await page.close();
  }

  {
    const page = await openGallery({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.locator('[data-open="nested"]').click();
    await waitOpen(page, '.ui-overlay--sheet');
    await page.locator('[data-open="nested-popover"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--sheet').length === 2);
    // The nested alert trigger lives in the popover sheet, which is the last
    // matching button in the DOM on phones (the dialog has its own trigger).
    await page.locator('[data-open="nested-alert"]').last().click();
    await waitOpen(page, '.ui-overlay--alert');
    await check('mobile history (sequential): Back #1 closes only the alert', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--alert').length === 0);
      assert.equal(await page.locator('.ui-overlay--sheet').count(), 2, 'both sheets should remain');
    });
    await check('mobile history (sequential): Back #2 closes only the popover sheet', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--sheet').length === 1);
    });
    await check('mobile history (sequential): Back #3 closes the dialog sheet', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });

    await page.locator('[data-open="nested-same-frame"]').click();
    await waitOpen(page, '.ui-overlay--alert');
    await check('mobile history (same-frame): Back #1 closes only the alert', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--alert').length === 0);
      assert.equal(await page.locator('.ui-overlay--sheet').count(), 2, 'both sheets should remain');
    });
    await check('mobile history (same-frame): Back #2 closes only the popover sheet', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--sheet').length === 1);
    });
    await check('mobile history (same-frame): Back #3 closes the dialog sheet and leaves no entry', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });
    await page.close();
  }

  // A blocked top layer owns no history entry, so the layers under it release
  // theirs. Closing it restores both in one commit; the pushes must run
  // parent-first (dialog before popover), not child-first.
  {
    const page = await openGallery({ viewport: { width: 1180, height: 760 } }, recordOverlayPushes);
    await page.locator('[data-open="nested"]').click();
    await waitOpen(page, '.ui-overlay--dialog');
    await page.locator('[data-open="nested-popover"]').click();
    await waitOpen(page, '.ui-overlay--popover');
    await page.locator('[data-open="nested-blocked"]').click();
    // Match by exact title: the popover's trigger label also contains "阻断层".
    const blocked = page.locator('.ui-overlay:has(.ui-overlay-title:text-is("阻断层"))');
    await blocked.waitFor({ state: 'visible' });
    await check('desktop blocked-restore: restored pushes are parent-first', async () => {
      await page.locator('[data-close="blocked"]').click();
      // Let the blocked layer finish its exit before counting surfaces.
      await blocked.waitFor({ state: 'detached' });
      await page.waitForFunction(() => window.__overlayPushes.length >= 4);
      const pushes = await page.evaluate(() => window.__overlayPushes);
      assert.equal(pushes.length, 4, 'dialog and popover each push exactly once after the blocked layer closes');
      assert.equal(pushes[2], pushes[0], 'the dialog entry is restored first');
      assert.equal(pushes[3], pushes[1], 'the popover entry is restored second');
    });
    await check('desktop blocked-restore: Back #1 closes only the popover', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--popover').length === 0);
      assert.equal(await page.locator('.ui-overlay--dialog').count(), 1, 'the dialog should remain');
    });
    await check('desktop blocked-restore: Back #2 closes the dialog and leaves no entry', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });
    await page.close();
  }

  {
    const page = await openGallery({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, recordOverlayPushes);
    await page.locator('[data-open="nested"]').click();
    await waitOpen(page, '.ui-overlay--sheet');
    await page.locator('[data-open="nested-popover"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.ui-overlay--sheet').length === 2);
    await page.locator('[data-open="nested-blocked"]').click();
    const blocked = page.locator('.ui-overlay:has(.ui-overlay-title:text-is("阻断层"))');
    await blocked.waitFor({ state: 'visible' });
    await check('mobile blocked-restore: restored pushes are parent-first', async () => {
      await page.locator('[data-close="blocked"]').click();
      await blocked.waitFor({ state: 'detached' });
      await page.waitForFunction(() => window.__overlayPushes.length >= 4);
      const pushes = await page.evaluate(() => window.__overlayPushes);
      assert.equal(pushes.length, 4, 'dialog and popover sheets each push once after the blocked layer closes');
      assert.equal(pushes[2], pushes[0], 'the dialog sheet entry is restored first');
      assert.equal(pushes[3], pushes[1], 'the popover sheet entry is restored second');
    });
    await check('mobile blocked-restore: Back #1 closes only the popover sheet', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay--sheet').length === 1);
    });
    await check('mobile blocked-restore: Back #2 closes the dialog sheet and leaves no entry', async () => {
      await back(page, () => document.querySelectorAll('.ui-overlay').length === 0);
      assert.equal(await noStaleEntry(page), false, 'no stale overlay entry remains');
    });
    await page.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await desktopSuite(browser);
  await mobileSuite(browser);
  await reducedMotionSuite(browser);
  await historySuite(browser);
} finally {
  await browser.close();
}

console.log(JSON.stringify({ failures, results }, null, 2));
if (failures > 0) process.exitCode = 1;
