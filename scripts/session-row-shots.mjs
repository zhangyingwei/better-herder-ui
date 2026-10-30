// Temporary visual check for the two-line desktop session rows.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'session-rows-two-line');
mkdirSync(outDir, { recursive: true });
const token = readFileSync(join(root, '.better-herdr', 'access-token'), 'utf8').trim();
const base = process.env.BETTER_HERDR_BASE ?? 'http://127.0.0.1:5173';

const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  async function shot(name, viewport, { mobile = false, beforeShot } = {}) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, ignoreHTTPSErrors: true });
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
    await page.addInitScript(value => localStorage.setItem('better-herdr-token', value), token);
    await page.route('**/api/state', async route => {
      const response = await route.fetch();
      const body = await response.json();
      const branches = ['feat/session-rows-two-line', 'main', 'fix/streaming-render', null];
      (body.panels ?? []).forEach((panel, index) => { panel.branch = branches[index % branches.length]; panel.title = index % 2 === 0 ? panel.title : `${panel.title} 一段比较长的会话标题用来验证两行布局的截断`; });
      await route.fulfill({ status: response.status(), contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('.topbar h1').waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    if (beforeShot) await beforeShot(page);
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    await page.close();
  }

  await shot('desktop-1180', { width: 1180, height: 760 });
  await shot('desktop-980', { width: 980, height: 760 });
  await shot('phone-list', { width: 390, height: 844 }, {
    mobile: true,
    beforeShot: async page => {
      await page.locator('.mobile-list-page').waitFor();
      await page.waitForTimeout(400);
    },
  });
  await shot('phone-conversation', { width: 390, height: 844 }, {
    mobile: true,
    beforeShot: async page => {
      await page.locator('.mobile-list-page .panel-row').first().click();
      await page.locator('.workbench.is-conversation').waitFor();
      await page.waitForTimeout(500);
    },
  });
  console.log('shots:', outDir);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
}
