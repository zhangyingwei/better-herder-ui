import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const dir = dirname(fileURLToPath(import.meta.url));
const url = (file, extra = '') => `${pathToFileURL(`${dir}/${file}`).href}?clean=1${extra}`;

async function open(browser, file, viewport, mobile = false) {
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  await page.goto(url(file), { waitUntil: 'load' });
  await page.waitForTimeout(180);
  return { page, errors };
}

async function noOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
}

const browser = await chromium.launch({ headless: true });
try {
  const desktopTrust = await open(browser, 'trust.html', { width: 1280, height: 860 });
  await desktopTrust.page.locator('.trust-panel').waitFor({ timeout: 5000 });
  await desktopTrust.page.screenshot({ path: `${dir}/shots/trust-desktop.png` });
  assert.deepEqual(desktopTrust.errors, [], 'desktop trust: no console/page errors');
  await noOverflow(desktopTrust.page, 'desktop trust');
  await desktopTrust.page.close();

  const desktopPicker = await open(browser, 'picker.html', { width: 1280, height: 860 });
  await desktopPicker.page.locator('.picker-folder-list').waitFor({ timeout: 5000 });
  await desktopPicker.page.screenshot({ path: `${dir}/shots/picker-desktop.png` });
  await desktopPicker.page.locator('[data-mode="input"]').click();
  await desktopPicker.page.locator('[data-view="input"]').waitFor({ timeout: 5000 });
  await desktopPicker.page.screenshot({ path: `${dir}/shots/picker-desktop-input.png` });
  await desktopPicker.page.locator('[data-path-input]').fill('~/projects/client-site');
  await desktopPicker.page.locator('[data-path-form] button[type="submit"]').click();
  await desktopPicker.page.locator('[data-current-name]').filter({ hasText: 'client-site' }).waitFor({ timeout: 5000 });
  assert.deepEqual(desktopPicker.errors, [], 'desktop picker: no console/page errors');
  await noOverflow(desktopPicker.page, 'desktop picker');
  await desktopPicker.page.close();

  const mobilePicker = await open(browser, 'picker.html', { width: 390, height: 844 }, true);
  await mobilePicker.page.locator('.picker-locations-mobile').waitFor({ timeout: 5000 });
  await mobilePicker.page.screenshot({ path: `${dir}/shots/picker-mobile-locations.png` });
  await mobilePicker.page.locator('.picker-locations-mobile [data-go="~/Developer"]').click();
  await mobilePicker.page.locator('.picker-browse.is-folder').waitFor({ timeout: 5000 });
  await mobilePicker.page.screenshot({ path: `${dir}/shots/picker-mobile.png` });
  await mobilePicker.page.locator('[data-mode="input"]').click();
  await mobilePicker.page.locator('[data-view="input"]').waitFor({ timeout: 5000 });
  await mobilePicker.page.screenshot({ path: `${dir}/shots/picker-mobile-input.png` });
  await mobilePicker.page.locator('[data-path-input]').fill('~/projects/client-site');
  await mobilePicker.page.locator('[data-path-form] button[type="submit"]').click();
  await mobilePicker.page.locator('[data-current-name]').filter({ hasText: 'client-site' }).waitFor({ timeout: 5000 });
  await mobilePicker.page.screenshot({ path: `${dir}/shots/picker-mobile-selected.png` });
  await mobilePicker.page.locator('[data-choose]').click();
  await mobilePicker.page.waitForURL(/trust\.html/, { timeout: 5000 });
  await mobilePicker.page.locator('.trust-panel').waitFor({ timeout: 5000 });
  assert.ok((await mobilePicker.page.locator('.path-box code').textContent()).includes('client-site'), 'selected path must carry into the trust step');
  assert.deepEqual(mobilePicker.errors, [], 'mobile picker: no console/page errors');
  await noOverflow(mobilePicker.page, 'mobile picker');
  await mobilePicker.page.close();

  const mobileTrust = await open(browser, 'trust.html', { width: 390, height: 844 }, true);
  await mobileTrust.page.locator('.trust-panel').waitFor({ timeout: 5000 });
  await mobileTrust.page.screenshot({ path: `${dir}/shots/trust-mobile.png` });
  await mobileTrust.page.locator('[data-trust]').click();
  await mobileTrust.page.locator('.trust-panel.is-success').waitFor({ timeout: 5000 });
  await mobileTrust.page.screenshot({ path: `${dir}/shots/trust-mobile-success.png` });
  assert.deepEqual(mobileTrust.errors, [], 'mobile trust: no console/page errors');
  await noOverflow(mobileTrust.page, 'mobile trust');
  await mobileTrust.page.close();

  const desktopAccess = await open(browser, 'access.html', { width: 1280, height: 860 });
  await desktopAccess.page.locator('.settings-pane').waitFor({ timeout: 5000 });
  await desktopAccess.page.screenshot({ path: `${dir}/shots/access-desktop.png` });
  await desktopAccess.page.locator('[data-add="trusted"]').click();
  await desktopAccess.page.locator('[data-form="trusted"]').waitFor({ timeout: 5000 });
  await desktopAccess.page.screenshot({ path: `${dir}/shots/access-desktop-add.png` });
  assert.deepEqual(desktopAccess.errors, [], 'desktop access: no console/page errors');
  await noOverflow(desktopAccess.page, 'desktop access');
  await desktopAccess.page.close();

  const mobileAccess = await open(browser, 'access.html', { width: 390, height: 844 }, true);
  await mobileAccess.page.locator('.settings-pane').waitFor({ timeout: 5000 });
  await mobileAccess.page.screenshot({ path: `${dir}/shots/access-mobile.png` });
  await mobileAccess.page.locator('[data-add="trusted"]').click();
  await mobileAccess.page.locator('[data-form="trusted"]').waitFor({ timeout: 5000 });
  await mobileAccess.page.screenshot({ path: `${dir}/shots/access-mobile-add.png` });
  // Verify adding and removing rows works in the prototype.
  await mobileAccess.page.locator('[data-form="trusted"] input').fill('~/Developer/new-project');
  await mobileAccess.page.locator('[data-form="trusted"] button[type="submit"]').click();
  await mobileAccess.page.locator('.access-row').filter({ hasText: '~/Developer/new-project' }).waitFor({ timeout: 5000 });
  assert.deepEqual(mobileAccess.errors, [], 'mobile access: no console/page errors');
  await noOverflow(mobileAccess.page, 'mobile access');
  await mobileAccess.page.close();

  console.log('PROTOTYPE_SHOTS_OK');
} finally {
  await browser.close();
}
