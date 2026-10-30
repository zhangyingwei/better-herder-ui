// Visual check for the workbench branch chip (desktop + phone).
// Run with: node scripts/branch-chip-shots.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'branch-chip');
mkdirSync(outDir, { recursive: true });
const token = readFileSync(join(root, '.better-herdr', 'access-token'), 'utf8').trim();
const base = 'http://127.0.0.1:5173';

const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  async function shot(name, viewport, { mobile = false, workBranch = false, beforeShot, clipHeight = 220 } = {}) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
    await page.addInitScript(value => localStorage.setItem('better-herdr-token', value), token);
    if (workBranch) {
      // Only the branch is rewritten; everything else stays the live workbench.
      await page.route('**/api/state', async route => {
        const response = await route.fetch();
        const body = await response.json();
        for (const panel of body.panels ?? []) panel.branch = 'feat/branch-visibility';
        await route.fulfill({ status: response.status(), contentType: 'application/json', body: JSON.stringify(body) });
      });
    }
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('.topbar h1').waitFor({ timeout: 20000 });
    // Running indicators animate forever, so settle the frame instead of awaiting all animations.
    await page.waitForTimeout(400);
    if (beforeShot) await beforeShot(page);
    await page.screenshot({ path: join(outDir, `${name}.png`), clip: { x: 0, y: 0, width: viewport.width, height: clipHeight } });
    await page.close();
  }

  await shot('desktop-main', { width: 1180, height: 760 });
  await shot('desktop-work-branch', { width: 1180, height: 760 }, { workBranch: true });
  await shot('phone-main', { width: 390, height: 844 }, { mobile: true });
  await shot('phone-work-branch', { width: 390, height: 844 }, { mobile: true, workBranch: true });
  await shot('phone-sidebar', { width: 390, height: 844 }, {
    mobile: true,
    workBranch: true,
    clipHeight: 420,
    beforeShot: async page => {
      await page.locator('.topbar .mobile-only').click();
      await page.locator('.sidebar.is-open').waitFor();
      await page.waitForTimeout(350);
    },
  });
  console.log('shots:', outDir);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
}
