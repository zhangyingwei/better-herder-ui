// Temporary visual check for the tools rail tab order.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'tools-tab-order');
mkdirSync(outDir, { recursive: true });
const token = readFileSync(join(root, '.better-herdr', 'access-token'), 'utf8').trim();
const base = process.env.BETTER_HERDR_BASE ?? 'http://127.0.0.1:5173';

const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  async function shot(name, viewport, { mobile = false } = {}) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, ignoreHTTPSErrors: true });
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
    await page.addInitScript(value => localStorage.setItem('better-herdr-token', value), token);
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('.topbar h1').waitFor({ timeout: 20000 });
    if (!(await page.locator('[aria-label="打开工具面板"], [aria-label="关闭工具面板"]').count())) {
      await page.locator('.panel-row').first().click({ force: true });
      await page.waitForTimeout(600);
    }
    await page.locator('[aria-label="打开工具面板"], [aria-label="关闭工具面板"]').click();
    await page.locator('.tools-tabs').waitFor();
    await page.waitForTimeout(400);
    const labels = await page.locator('.tools-tab').allInnerTexts();
    console.log(name, JSON.stringify(labels));
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    await page.close();
  }

  await shot('desktop', { width: 1180, height: 760 });
  await shot('phone', { width: 390, height: 844 }, { mobile: true });
  console.log('shots:', outDir);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
}
