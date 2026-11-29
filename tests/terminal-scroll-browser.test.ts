/**
 * Behavioural regression for terminal scrolling in a real browser.
 *
 * The page mounts the production `TerminalPaneView` over the real Ghostty WASM;
 * only the transport is faked (see tests/helpers/terminal-scroll-harness.ts).
 * Every assertion is about observable traffic or DOM state — a scroll request,
 * a WS input frame, focus — never about source text.
 *
 * Direction follows the browser and the approved contract:
 * - wheel `deltaY < 0` (wheel up) and a finger dragged *down* look at older
 *   output: request `lines < 0`.
 * - wheel `deltaY > 0` (wheel down) and a finger dragged *up* look at newer
 *   output: request `lines > 0`.
 * Tests that probe a positive direction start from a mid-history offset so an
 * honest client is not deciding "already at the bottom".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import {
  HARNESS_VIEWPORT_ROWS,
  startScrollHarness,
  waitFor,
  type TerminalScrollHarness,
} from './helpers/terminal-scroll-harness.js';

/** PageUp/PageDown and arrow-up/down, in both CSI and SS3 forms. */
const PAGE_OR_ARROW_KEY = /[\u001b\u009b]\[(?:5|6)~|[\u001b\u009b]\[[AB]|[\u001b\u009b]O[AB]/;

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function openPage(
  browser: Browser,
  viewport: { width: number; height: number },
  mobile = false,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  return { context, page: await context.newPage() };
}

async function stageCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator('.terminal-pane-stage').boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'the terminal stage must be laid out before gestures');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A real CDP wheel at the middle of the terminal stage. */
async function wheelOverStage(page: Page, deltaY: number): Promise<void> {
  const point = await stageCenter(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, deltaY);
}

/** Synthetic WheelEvent so deltaMode LINE/PAGE can be exercised as a DOM unit. */
async function wheelWithMode(page: Page, deltaY: number, deltaMode: number): Promise<void> {
  await page.evaluate(({ deltaY: y, deltaMode: mode }) => {
    const stage = document.querySelector('.terminal-pane-stage');
    if (!stage) throw new Error('the harness page has no terminal stage');
    stage.dispatchEvent(new WheelEvent('wheel', {
      deltaY: y,
      deltaMode: mode,
      bubbles: true,
      cancelable: true,
      clientX: 320,
      clientY: 240,
    }));
  }, { deltaY, deltaMode });
}

/**
 * Real CDP touch drag. A finger dragged down (`up: false`, the default) looks
 * at older output; `up: true` drags toward newer output.
 */
async function touchDrag(
  context: BrowserContext,
  page: Page,
  distance: number,
  options: { steps?: number; cancel?: boolean; up?: boolean } = {},
): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const point = await stageCenter(page);
  const anchor = Math.min(120, distance);
  const startY = options.up ? point.y + anchor : point.y - anchor;
  const direction = options.up ? -1 : 1;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: startY }] });
  const steps = options.steps ?? 12;
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: point.x, y: startY + (direction * distance * step) / steps }],
    });
  }
  if (options.cancel) await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  else await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** A fast finger-up flick that leaves enough velocity for the inertia path. */
async function flickUp(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const point = await stageCenter(page);
  const startY = point.y + 80;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: startY }] });
  // Few, large steps keep the measured velocity well above the 0.35 px/ms floor
  // even when a CDP round trip is slow.
  for (let step = 1; step <= 5; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY - step * 30 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Visibility with an assertion message instead of a bare Playwright timeout. */
async function assertVisible(locator: Locator, message: string): Promise<void> {
  const visible = await locator.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false);
  assert.equal(visible, true, message);
}

async function activeTag(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.tagName ?? '');
}

async function expectFocused(page: Page): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (await activeTag(page) === 'TEXTAREA') return true;
    await page.waitForTimeout(50);
  }
  return false;
}

/** Wait for Ghostty's first paint with the real font; gestures never run against an unready pane. */
async function openTerminal(
  harness: TerminalScrollHarness,
  page: Page,
  paneId: string,
  options: { height?: number; mobile?: boolean } = {},
): Promise<void> {
  await harness.mount(page, paneId, options);
  await harness.waitForTerminal(page, paneId);
  // The capability GET is required before wheel/touch is accepted.
  await harness.waitForScrollCapability(page, paneId);
}

test('desktop: a 24px wheel up requests history immediately, and 20 × 2px accumulate into lines', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-wheel', { height: 650 });

    await wheelOverStage(page, -24);
    await waitFor(
      () => harness.posts.length >= 1,
      'a -24px wheel sent no /terminal-scroll request; the gesture still waits for a half-screen step',
      2_000,
    );
    const first = harness.posts[0]!;
    assert.equal(first.paneId, 'pane-wheel', 'the scroll request must name the terminal pane');
    assert.ok(first.lines < 0, `a wheel up must request history (negative lines); got ${first.lines}`);
    assert.ok(first.lines >= -2, `24px at a ~18px row is at most two lines; got ${first.lines}`);

    for (let index = 0; index < 20; index += 1) await page.mouse.wheel(0, -2);
    await waitFor(
      () => harness.historyLines() >= 2,
      `20 × 2px did not accumulate into history lines (requested ${harness.historyLines()} lines)`,
      3_000,
    );
    assert.ok(
      harness.historyLines() <= 6,
      `tiny deltas accumulated ${harness.historyLines()} lines for 64px of travel; the remainder is being over-applied`,
    );
    assert.ok(harness.maxConcurrentPosts <= 1, `wheel events issued overlapping scroll requests (${harness.maxConcurrentPosts})`);
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: wheel down and line/page deltaModes keep the browser direction and their own units', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  // Mid-history: downward gestures are a real move, not a clamped no-op.
  harness.state.offsetFromBottom = 250;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-units', { height: 650 });

    await wheelOverStage(page, 24);
    await waitFor(
      () => harness.posts.length >= 1,
      'a +24px wheel down sent no /terminal-scroll request',
      2_000,
    );
    const down = harness.posts[0]!;
    assert.ok(down.lines > 0, `a wheel down must request newer output (positive lines); got ${down.lines}`);
    assert.ok(down.lines <= 2, `24px at a ~18px row is at most two lines; got ${down.lines}`);

    harness.reset();
    await wheelWithMode(page, -3, 1);
    await waitFor(
      () => harness.posts.length >= 1,
      'a deltaMode=LINE wheel of -3 lines sent no /terminal-scroll request',
      2_000,
    );
    assert.equal(harness.posts[0]!.lines, -3, 'line-mode deltaY is already a row count, and its sign is the scroll direction');

    harness.reset();
    await wheelWithMode(page, 3, 1);
    await waitFor(
      () => harness.posts.length >= 1,
      'a deltaMode=LINE wheel of +3 lines sent no /terminal-scroll request',
      2_000,
    );
    assert.equal(harness.posts[0]!.lines, 3, 'a positive line delta must stay positive (newer output)');

    harness.reset();
    await wheelWithMode(page, 1, 2);
    await waitFor(
      () => harness.posts.length >= 1,
      'a deltaMode=PAGE wheel of one page sent no /terminal-scroll request',
      2_000,
    );
    const pageLines = harness.posts[0]!.lines;
    assert.ok(
      pageLines >= 20 && pageLines <= 2 * HARNESS_VIEWPORT_ROWS,
      `one page down should be about +${HARNESS_VIEWPORT_ROWS} rows, not ${pageLines} lines`,
    );

    harness.reset();
    await wheelWithMode(page, -1, 2);
    await waitFor(
      () => harness.posts.length >= 1,
      'a deltaMode=PAGE wheel of one page up sent no /terminal-scroll request',
      2_000,
    );
    const pageUpLines = harness.posts[0]!.lines;
    assert.ok(
      pageUpLines <= -20 && pageUpLines >= -2 * HARNESS_VIEWPORT_ROWS,
      `one page up should be about -${HARNESS_VIEWPORT_ROWS} rows, not ${pageUpLines} lines`,
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: native history scrolling never presses PageUp or arrows', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.mode = 'history';
  harness.state.offsetFromBottom = 100;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-native', { height: 650 });

    await wheelOverStage(page, -80);
    await waitFor(
      () => harness.posts.length >= 1,
      'a native-history wheel sent no /terminal-scroll request',
      2_000,
    );
    assert.ok(harness.totalLines() < 0, `one wheel up must move toward history; got ${harness.totalLines()} lines`);
    await page.waitForTimeout(200);
    const keyInputs = harness.inputs.filter(frame => PAGE_OR_ARROW_KEY.test(frame.data));
    assert.deepEqual(
      keyInputs,
      [],
      `native history must move through pane.scroll, not by pressing keys; saw ${JSON.stringify(keyInputs.map(item => item.data))}`,
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('phone 390x844: drag down looks at history, release keeps the keyboard shut, a tap still focuses', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.mode = 'history';
  harness.state.offsetFromBottom = 300;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, PHONE, true);
    await openTerminal(harness, page, 'pane-phone', { mobile: true });
    assert.equal(
      await page.getByRole('toolbar', { name: '终端快捷键' }).isVisible(),
      true,
      'the harness must render the phone layout with its key bar',
    );

    await touchDrag(context, page, 90);
    await waitFor(
      () => harness.historyLines() >= 2,
      `a 90px finger-down drag requested ${harness.historyLines()} history lines`,
      3_000,
    );
    assert.ok(harness.totalLines() < 0, `finger down must look at older output; got ${harness.totalLines()} lines`);
    assert.notEqual(
      await activeTag(page),
      'TEXTAREA',
      'lifting a scrolling drag must not focus the hidden textarea and raise the keyboard',
    );
    assert.deepEqual(
      harness.inputs.filter(frame => PAGE_OR_ARROW_KEY.test(frame.data)),
      [],
      'phone history scrolling must not press PageUp/arrow keys',
    );

    harness.reset();
    await touchDrag(context, page, 90, { up: true });
    await waitFor(
      () => harness.posts.length >= 1,
      'a finger-up drag toward newer output sent no /terminal-scroll request',
      3_000,
    );
    assert.ok(harness.totalLines() > 0, `finger up must look at newer output (positive lines); got ${harness.totalLines()}`);

    const point = await stageCenter(page);
    await page.touchscreen.tap(point.x, point.y);
    assert.equal(await expectFocused(page), true, 'a tap must still focus the terminal so typing works');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('phone: after the vertical axis is claimed, 1px moves keep accumulating', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.offsetFromBottom = 300;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, PHONE, true);
    await openTerminal(harness, page, 'pane-sliver', { mobile: true });
    const cdp = await context.newCDPSession(page);
    const point = await stageCenter(page);
    const startY = point.y - 60;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: startY }] });
    // 12px claims the vertical axis; the following slivers are 1px each.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + 12 }] });
    for (let step = 1; step <= 12; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + 12 + step }] });
    }
    await page.waitForTimeout(150);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();

    await waitFor(
      () => harness.posts.length >= 1,
      `1px moves after the axis was claimed produced no history request (total ${harness.totalLines()} lines)`,
      3_000,
    );
    assert.ok(harness.totalLines() < 0, `the slivers must accumulate toward history; got ${harness.totalLines()} lines`);
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: rapid deltas merge into a single in-flight scroll request', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.holdNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-queue', { height: 650 });

    await wheelOverStage(page, -24);
    await waitFor(
      () => harness.posts.length === 1 && harness.heldPosts === 1,
      'the first rapid wheel event did not reach /terminal-scroll',
      2_000,
    );
    for (let index = 0; index < 4; index += 1) await page.mouse.wheel(0, -10);
    assert.equal(
      harness.posts.length,
      1,
      'more than one scroll request was sent while the first was still in flight',
    );
    harness.releaseHeldPosts();
    await waitFor(
      () => harness.inFlightPosts === 0 && harness.posts.length >= 2,
      `the queued deltas were never flushed after the first response (posts=${harness.posts.length})`,
      4_000,
    );
    assert.equal(
      harness.maxConcurrentPosts,
      1,
      `more than one scroll request may not be in flight (saw ${harness.maxConcurrentPosts})`,
    );
    assert.ok(
      harness.posts.every(post => post.lines !== 0),
      'a queued request with zero lines must not be sent',
    );
    assert.ok(
      harness.posts.length <= 3,
      `64px of travel turned into ${harness.posts.length} requests instead of merging`,
    );
    const total = harness.totalLines();
    assert.ok(
      total <= -2 && total >= -6,
      `64px of travel merged into ${total} requested lines; the pending remainder was lost or double-counted`,
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: a failed scroll shows InlineNotice and its retry only refreshes capability', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.failNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-error', { height: 650 });

    await wheelOverStage(page, -40);
    await waitFor(() => harness.posts.length === 1, 'the failing wheel sent no /terminal-scroll request', 2_000);
    await assertVisible(page.getByRole('alert'), 'a failed scroll must show an in-place error (role="alert")');
    await page.waitForTimeout(600);
    assert.equal(
      harness.posts.length,
      1,
      'a failed scroll request was replayed automatically; the pending input must be cleared',
    );

    const retry = page.getByRole('button', { name: '重试', exact: true });
    await assertVisible(retry, 'a failed scroll must offer an in-place 重试 entry');
    const getsBeforeRetry = harness.gets.length;
    await retry.click();
    await harness.waitForScrollCapability(page, 'pane-error', getsBeforeRetry + 1);
    assert.equal(
      harness.posts.length,
      1,
      'the retry replayed the failed scroll input; it may only re-read the capability',
    );

    await page.mouse.wheel(0, -40);
    await waitFor(
      () => harness.posts.length === 2,
      `a gesture after the retry sent no new request (posts=${harness.posts.length}); scrolling stayed disabled`,
      2_000,
    );
    assert.ok(harness.posts[1]!.lines < 0, 'the new request must be the fresh gesture, not a replayed old one');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: a failed capability GET is retryable and never sends scroll input', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.failNextGets = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-get', { height: 650 });
    await waitFor(() => harness.gets.length >= 1, 'the component never read the scroll capability', 3_000);
    await assertVisible(page.getByRole('alert'), 'a failed capability GET must show an in-place error (role="alert")');

    const retry = page.getByRole('button', { name: '重试', exact: true });
    await assertVisible(retry, 'a failed capability GET must offer an in-place 重试 entry');
    await retry.click();
    await harness.waitForScrollCapability(page, 'pane-get', 2);
    assert.equal(
      harness.posts.length,
      0,
      'the capability retry must not send scroll lines; there was no user gesture to replay',
    );

    await wheelOverStage(page, -30);
    await waitFor(
      () => harness.posts.length === 1,
      'after a successful capability retry, the next wheel sent no request',
      2_000,
    );
    assert.ok(harness.posts[0]!.lines < 0, 'the recovered wheel must request history');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('phone: touchcancel clears travel queued behind a held request', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.holdNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, PHONE, true);
    await openTerminal(harness, page, 'pane-cancel', { mobile: true });
    const cdp = await context.newCDPSession(page);
    const point = await stageCenter(page);
    const startY = point.y - 80;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: startY }] });
    for (let step = 1; step <= 4; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + step * 10 }] });
    }
    await waitFor(
      () => harness.posts.length === 1 && harness.heldPosts === 1,
      'the first scroll request was never held; the cancel window could not be controlled',
      3_000,
    );
    // Keep dragging while the reply is held, so a real pending remainder exists.
    for (let step = 5; step <= 9; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + step * 10 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await cdp.detach();

    harness.releaseHeldPosts();
    await waitFor(() => harness.inFlightPosts === 0, 'the held reply never completed', 2_000);
    await page.waitForTimeout(400);
    assert.equal(
      harness.posts.length,
      1,
      'touchcancel must clear the pending travel; the released reply flushed it instead',
    );
    assert.notEqual(await activeTag(page), 'TEXTAREA', 'touchcancel must not focus the hidden textarea');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: a late response from the previous pane cannot pollute the new pane', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.holdNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-a', { height: 650 });
    await wheelOverStage(page, -20);
    await wheelOverStage(page, -20);
    await wheelOverStage(page, -20);
    await waitFor(
      () => harness.posts.some(post => post.paneId === 'pane-a') && harness.heldPosts === 1,
      'pane A sent no held scroll request',
      2_000,
    );

    const switchedAt = Date.now();
    await harness.render(page, 'pane-b');
    await harness.waitForTerminal(page, 'pane-b');
    await harness.waitForScrollCapability(page, 'pane-b');
    await wheelOverStage(page, -36);
    await waitFor(() => harness.posts.some(post => post.paneId === 'pane-b'), 'pane B sent no scroll request', 2_000);

    harness.releaseHeldPosts();
    await waitFor(() => harness.inFlightPosts === 0, 'the held pane-A reply never completed', 2_000);
    await page.waitForTimeout(400);
    assert.equal(
      harness.posts.filter(post => post.paneId === 'pane-a').length,
      1,
      'pane A kept sending queued scroll lines after the switch',
    );
    assert.equal(
      harness.posts.filter(post => post.paneId === 'pane-b').length,
      1,
      'a stale response from the previous pane triggered another request on the new pane',
    );
    assert.deepEqual(
      harness.posts.filter(post => post.paneId === 'pane-a' && post.at >= switchedAt),
      [],
      'a switched-away pane kept sending scroll requests',
    );

    await wheelOverStage(page, -20);
    await waitFor(
      () => harness.posts.filter(post => post.paneId === 'pane-b').length === 2,
      'the new pane stopped scrolling after the stale response',
      2_000,
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: at either edge 24px outward leaves no backlog and a 24px reverse scrolls', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.maxOffsetFromBottom = 500;
  harness.state.offsetFromBottom = 500;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-edge', { height: 650 });

    // Already at the oldest row: outward wheels may be clamped, but no stale travel.
    for (let index = 0; index < 3; index += 1) await wheelOverStage(page, -24);
    await waitFor(() => harness.posts.length >= 1, 'history-edge wheels sent no scroll request at all', 2_000);
    await page.waitForTimeout(400);
    const settled = harness.posts.length;
    await page.waitForTimeout(300);
    assert.equal(harness.posts.length, settled, 'history-edge wheels kept queueing requests after the gesture stopped');

    await wheelOverStage(page, 24);
    await waitFor(
      () => harness.posts.some(post => post.lines > 0),
      'a 24px reverse at the history edge did not request newer output',
      2_000,
    );
    const afterReverse = harness.posts.length;
    await page.waitForTimeout(300);
    assert.equal(harness.posts.length, afterReverse, 'stale history-edge travel fired after the reverse gesture');

    // Newest edge is symmetric.
    harness.state.offsetFromBottom = 0;
    await wheelOverStage(page, 24);
    await page.waitForTimeout(300);
    const beforeBack = harness.posts.length;
    await wheelOverStage(page, -24);
    await waitFor(
      () => harness.posts.length > beforeBack && harness.posts.at(-1)!.lines < 0,
      'after reaching the newest edge, a 24px wheel-up did not request history',
      2_000,
    );
    await page.waitForTimeout(300);
    assert.equal(harness.posts.length, beforeBack + 1, 'the newest edge left a queued burst after the reverse gesture');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('phone: an unavailable capability shows an in-place notice but keeps the key bar usable', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.mode = 'unavailable';
  harness.state.maxOffsetFromBottom = 0;
  harness.state.offsetFromBottom = 0;
  harness.state.message = '这个终端没有可滚动的 Herdr 历史（harness）';
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, PHONE, true);
    await openTerminal(harness, page, 'pane-unavailable', { mobile: true });

    await assertVisible(
      page.locator('.terminal-pane [role="status"], .terminal-pane [role="alert"]').first(),
      'an unavailable capability must show an in-place notice, not pretend scrolling works',
    );
    const key = page.getByRole('button', { name: '上方向键', exact: true });
    assert.equal(await key.isEnabled(), true, 'an unavailable scroll capability must not disable terminal keys');

    await touchDrag(context, page, 90);
    await page.waitForTimeout(400);
    assert.deepEqual(
      harness.inputs.filter(frame => PAGE_OR_ARROW_KEY.test(frame.data)),
      [],
      'an unavailable capability must not fall back to PageUp/arrow input',
    );
    await assertVisible(
      page.locator('.terminal-pane [role="status"], .terminal-pane [role="alert"]').first(),
      'the unavailable notice must remain after a gesture, not claim the scroll succeeded',
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: hiding the page clears pending scroll travel (synthetic visibilitychange)', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.behaviour.holdNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-visible', { height: 650 });

    await wheelOverStage(page, -24);
    await waitFor(
      () => harness.posts.length === 1 && harness.heldPosts === 1,
      'the first wheel did not reach /terminal-scroll',
      2_000,
    );
    for (let index = 0; index < 3; index += 1) await page.mouse.wheel(0, -10);

    // Playwright cannot background a page; patch the two read-only fields and
    // dispatch the event the component listens to.
    await page.evaluate(`(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    })()`);
    harness.releaseHeldPosts();
    await waitFor(() => harness.inFlightPosts === 0, 'the held reply never completed', 2_000);
    await page.waitForTimeout(400);
    assert.equal(
      harness.posts.length,
      1,
      'pending scroll travel was flushed after the page was hidden',
    );

    await page.evaluate(`(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    })()`);
    await page.mouse.wheel(0, -24);
    await waitFor(
      () => harness.posts.length === 2,
      `a gesture after the page became visible again sent no request (posts=${harness.posts.length})`,
      2_000,
    );
    assert.ok(harness.posts[1]!.lines < 0, 'the post-visibility gesture must be the new one, with its own direction');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('phone: a new touch and a keypress stop inertia', { timeout: 90_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.offsetFromBottom = 300;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, PHONE, true);
    await openTerminal(harness, page, 'pane-inertia', { mobile: true });

    // Phase 1: a new touch must stop the flick's coasting requests.
    await flickUp(context, page);
    await waitFor(() => harness.posts.length >= 1, 'the finger flick produced no scroll request', 2_000);
    const afterRelease = harness.posts.length;
    await waitFor(
      () => harness.posts.length > afterRelease,
      'the flick produced no inertia requests to stop',
      1_500,
    );
    const cdp = await context.newCDPSession(page);
    const point = await stageCenter(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    // A request already on the wire may land after the touch; drain it first,
    // then any further request proves inertia survived the stop.
    await waitFor(() => harness.inFlightPosts === 0, 'the in-flight momentum request never completed', 1_500);
    const afterTouchStop = harness.posts.length;
    await page.waitForTimeout(350);
    assert.equal(
      harness.posts.length,
      afterTouchStop,
      'a new touch did not stop the inertia requests',
    );

    // Phase 2: focus the terminal, flick again, then a keypress must stop it.
    const tapPoint = await stageCenter(page);
    await page.touchscreen.tap(tapPoint.x, tapPoint.y);
    assert.equal(await expectFocused(page), true, 'the terminal must be focused before the keypress phase');
    harness.reset();
    await flickUp(context, page);
    await waitFor(() => harness.posts.length >= 1, 'the second flick produced no scroll request', 2_000);
    const secondRelease = harness.posts.length;
    await waitFor(
      () => harness.posts.length > secondRelease,
      'the second flick produced no inertia requests to stop',
      1_500,
    );
    await page.keyboard.press('a');
    await waitFor(() => harness.inFlightPosts === 0, 'the in-flight momentum request never completed', 1_500);
    const afterKeyStop = harness.posts.length;
    await page.waitForTimeout(350);
    assert.equal(
      harness.posts.length,
      afterKeyStop,
      'a keypress did not stop the inertia requests',
    );
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: ctrl+wheel, horizontal wheel and pinch never reach the terminal', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-ignore', { height: 650 });
    await page.waitForTimeout(250);
    const baselineInputs = harness.inputs.length;
    const cdp = await context.newCDPSession(page);
    const point = await stageCenter(page);

    // ctrl+wheel is the trackpad pinch-zoom gesture; dispatching at the canvas
    // exercises both the gesture guard and Ghostty's own canvas listener.
    await page.evaluate(`(() => {
      const canvas = document.querySelector('.terminal-pane-host canvas');
      const target = canvas || document.querySelector('.terminal-pane-host');
      if (!target) throw new Error('no terminal host');
      target.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true, clientX: 320, clientY: 240,
      }));
    })()`);
    await page.waitForTimeout(200);
    assert.equal(harness.posts.length, 0, 'ctrl+wheel must not request scroll lines');
    assert.equal(harness.inputs.length, baselineInputs, 'ctrl+wheel must not send terminal input');

    // Horizontal trackpad wheel: deltaX dominates deltaY.
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: 120, deltaY: 3 });
    await page.waitForTimeout(200);
    assert.equal(harness.posts.length, 0, 'a horizontal wheel must not request scroll lines');
    assert.equal(harness.inputs.length, baselineInputs, 'a horizontal wheel must not send terminal input');

    // Real two-finger pinch.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: point.x - 30, y: point.y, id: 0 }, { x: point.x + 30, y: point.y, id: 1 }],
    });
    for (let step = 1; step <= 4; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: point.x - 30 - step * 10, y: point.y, id: 0 },
          { x: point.x + 30 + step * 10, y: point.y, id: 1 },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.waitForTimeout(250);
    assert.equal(harness.posts.length, 0, 'a two-finger pinch must not request scroll lines');
    assert.equal(harness.inputs.length, baselineInputs, 'a two-finger pinch must not send terminal input');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('desktop: a held boundary reply keeps a reverse gesture (delay before the edge is confirmed)', { timeout: 60_000 }, async () => {
  const harness = await startScrollHarness();
  harness.state.maxOffsetFromBottom = 500;
  harness.state.offsetFromBottom = 500;
  harness.behaviour.holdNextPosts = 1;
  const browser = await chromium.launch({ headless: true });
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-delayed-edge', { height: 650 });
    const cdp = await context.newCDPSession(page);
    const point = await stageCenter(page);
    const startY = point.y - 40;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: startY }] });
    // Outward at the top edge = negative lines = finger dragged down.
    for (let step = 1; step <= 4; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + step * 10 }] });
    }
    await waitFor(
      () => harness.posts.length === 1 && harness.heldPosts === 1,
      'the first outward scroll request was never held',
      3_000,
    );
    // Keep moving outward while the boundary reply is delayed.
    for (let step = 5; step <= 10; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + step * 10 }] });
    }
    // Reverse within the same gesture: finger up = positive/newer travel.
    for (let step = 1; step <= 6; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: startY + 100 - step * 20 }] });
    }
    await page.waitForTimeout(150);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();

    harness.releaseHeldPosts();
    await waitFor(
      () => harness.posts.length >= 2,
      'the reverse travel was discarded when the delayed boundary state arrived',
      3_000,
    );
    const reverse = harness.posts[1]!;
    assert.ok(reverse.lines > 0, `the reverse travel must survive the boundary reply; got ${reverse.lines}`);
    await page.waitForTimeout(300);
    assert.equal(harness.posts.length, 2, 'the delayed boundary reply also flushed stale outward travel');
    await context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});

test('WebKit: a real wheel requests history; the phone drag is a documented synthetic-event proxy', { timeout: 90_000 }, async (t) => {
  let browser: Browser;
  try {
    browser = await webkit.launch({ headless: true });
  } catch (error) {
    t.skip(`WebKit is not installed for this Playwright build: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const harness = await startScrollHarness();
  try {
    const { context, page } = await openPage(browser, DESKTOP);
    await openTerminal(harness, page, 'pane-webkit', { height: 650 });
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -48);
    await waitFor(
      () => harness.posts.length >= 1,
      'WebKit: a -48px wheel sent no /terminal-scroll request',
      3_000,
    );
    assert.ok(harness.posts[0]!.lines <= -1, `WebKit: the wheel must request history; got ${harness.posts[0]!.lines}`);
    await context.close();

    // Playwright WebKit has no CDP touch channel, `new Touch()` throws
    // "Illegal constructor" and TouchEvent construction with document.createTouch
    // throws a TypeError. So the WebKit phone drag is a shaped Event (touches
    // defined) dispatched at the stage: it proves the gesture listener path,
    // not WebKit's native touch tuning. Chromium covers the real CDP drag.
    harness.reset();
    const phone = await openPage(browser, PHONE, true);
    await openTerminal(harness, phone.page, 'pane-webkit-phone', { mobile: true });
    const synthetic = await phone.page.evaluate(`(() => {
      const stage = document.querySelector('.terminal-pane-stage');
      if (!stage) return 'no-stage';
      const box = stage.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const startY = box.top + box.height * 0.3;
      const point = clientY => ({
        identifier: 1, target: stage, clientX: x, clientY,
        pageX: x, pageY: clientY, screenX: x, screenY: clientY,
        radiusX: 1, radiusY: 1, rotationAngle: 0, force: 1,
      });
      const send = (type, clientY, active) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const touches = active ? [point(clientY)] : [];
        Object.defineProperty(event, 'touches', { value: touches });
        Object.defineProperty(event, 'targetTouches', { value: touches });
        Object.defineProperty(event, 'changedTouches', { value: [point(clientY)] });
        stage.dispatchEvent(event);
      };
      // Finger dragged down: older output, so the request must be negative.
      send('touchstart', startY, true);
      for (let step = 1; step <= 8; step += 1) send('touchmove', startY + 48 * step, true);
      send('touchend', startY + 384, false);
      return 'dispatched';
    })()`);
    assert.equal(
      synthetic,
      'dispatched',
      `WebKit: the synthetic phone drag did not run (result: ${synthetic})`,
    );
    await waitFor(
      () => harness.historyLines('pane-webkit-phone') >= 1,
      `WebKit synthetic drag requested ${harness.historyLines('pane-webkit-phone')} history lines`,
      3_000,
    );
    assert.notEqual(await activeTag(phone.page), 'TEXTAREA', 'WebKit: a scrolling drag must not focus the hidden textarea');
    await phone.context.close();
  } finally {
    await browser.close();
    await harness.close();
  }
});
