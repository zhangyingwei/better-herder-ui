import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const BASE = 'http://127.0.0.1:4400/docs/prototypes/team-display';
const V = { a: { dir: 'a-collapsible-card', entry: '.tc-toggle', row: '.tc-row', search: '.tc-search input' }, b: { dir: 'b-rail-team', entry: '.tb-entry', row: '.tb-row', search: '[data-tb-search]' }, c: { dir: 'c-pill-overlay', entry: '.c-pill', row: '.c-row', search: '[data-c-search]' } };
const OUT = 'docs/prototypes/team-display/verification/shots';
const browser = await chromium.launch();
const out = {};
async function pageFor(v, q, w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/${V[v].dir}/index.html${q}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  return { ctx, page };
}
async function open(page, v) { await page.click(V[v].entry); await page.waitForTimeout(400); }

// screenshots: 40 members at 1440 default + 390 default
for (const v of ['a', 'b', 'c']) {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const { ctx, page } = await pageFor(v, '?clean=1&members=40', w, h);
    await open(page, v);
    await page.screenshot({ path: `${OUT}/${v}/${w}-40-open.png` });
    await ctx.close();
  }
}

// C overlay text/labels + closed send state
{
  const { ctx, page } = await pageFor('c', '?clean=1', 1440, 900);
  await open(page, 'c');
  out.c14 = await page.evaluate(() => {
    const ov = document.querySelector('#c-overlay');
    const text = ov.innerText.replace(/\s+/g, ' ');
    return {
      hasComplete: /完成/.test(text),
      hasSubmittedLong: text.includes('已提交（等待验收）'),
      rows: [...ov.querySelectorAll('[data-member]')].map((el) => ({ key: el.dataset.member, state: el.dataset.state, label: el.getAttribute('aria-label'), hidden: !!el.closest('[hidden]') })),
      text: text.slice(0, 1000),
      headSizes: [...ov.querySelectorAll('.c-head-meta, .c-group-head, .c-row-name, .c-row-status, .c-row-meta')].slice(0, 6).map((el) => ({ cls: el.className, fs: getComputedStyle(el).fontSize, fw: getComputedStyle(el).fontWeight })),
    };
  });
  await ctx.close();
}
{
  const { ctx, page } = await pageFor('c', '?clean=1&closed=1', 1440, 900);
  await open(page, 'c');
  if (await page.locator('[data-c-ended][aria-expanded="false"]').count()) {
    await page.locator('[data-c-ended]').first().click({ force: true });
    await page.waitForTimeout(350);
  }
  await page.locator('.c-row[data-member="backend"]').click();
  await page.waitForTimeout(350);
  out.cClosedSend = await page.evaluate(() => ({
    textareaDisabled: document.querySelector('.pt-side textarea')?.disabled,
    sendDisabled: document.querySelector('.pt-side .pt-send')?.disabled,
    attachDisabled: document.querySelector('.pt-side .pt-attach')?.disabled,
    leadSend: document.querySelector('.pt-conversation .pt-send')?.disabled,
    leadTextarea: document.querySelector('.pt-conversation textarea')?.disabled,
    sideTitle: document.querySelector('.pt-side-titles strong')?.textContent,
  }));
  await ctx.close();
}

// B back-to-team behavior + unbound side title
{
  const { ctx, page } = await pageFor('b', '?clean=1', 1440, 900);
  await open(page, 'b');
  await page.locator('.tb-row[data-member="backend"]').click();
  await page.waitForTimeout(350);
  out.bMemberTitle = await page.evaluate(() => document.querySelector('.pt-side-titles strong')?.textContent);
  await page.click('.pt-side-back');
  await page.waitForTimeout(400);
  out.bBack = await page.evaluate(() => ({
    sideHidden: document.querySelector('.pt-side')?.hidden,
    title: document.querySelector('.pt-side-titles strong')?.textContent,
    activeKey: document.activeElement?.dataset?.member || null,
    activeLabel: document.activeElement?.getAttribute('aria-label') || '',
    entryExpanded: document.querySelector('.tb-entry')?.getAttribute('aria-expanded'),
  }));
  await page.locator('.tb-row[data-member="contract"]').click();
  await page.waitForTimeout(350);
  out.bUnbound = await page.evaluate(() => ({
    title: document.querySelector('.pt-side-titles strong')?.textContent || '',
    toast: document.querySelector('.pt-toast.show')?.textContent || '',
    memberLayer: !!document.querySelector('.pt-member'),
  }));
  await ctx.close();
}

// C outside click + focus restore, and C unbound row reason text
{
  const { ctx, page } = await pageFor('c', '?clean=1', 1440, 900);
  await open(page, 'c');
  await page.mouse.click(100, 300);
  await page.waitForTimeout(350);
  out.cOutside = await page.evaluate(() => ({
    overlayHidden: document.querySelector('#c-overlay')?.hidden,
    active: document.activeElement?.className?.toString().slice(0, 40),
    isPill: document.activeElement === document.querySelector('.c-pill'),
  }));
  await open(page, 'c');
  out.cUnboundRow = await page.evaluate(() => {
    const row = document.querySelector('.c-row[data-member="contract"]');
    return { text: row?.innerText.replace(/\s+/g, ' '), label: row?.getAttribute('aria-label') };
  });
  await ctx.close();
}

// A metric: tc-result visibility at 390/320 and row status font sizes
for (const [w, h] of [[390, 844], [320, 568]]) {
  const { ctx, page } = await pageFor('a', '?clean=1', w, h);
  await open(page, 'a');
  out[`aResult${w}`] = await page.evaluate(() => {
    const res = document.querySelector('.tc-result');
    const card = document.querySelector('[data-team-ui]');
    return {
      result: { text: res?.textContent, sw: res?.scrollWidth, cw: res?.clientWidth, rect: res && res.getBoundingClientRect().width, visible: res && res.getBoundingClientRect().width > 4 },
      cardH: card?.getBoundingClientRect().height,
      sizes: [...card.querySelectorAll('.tc-name, .tc-role, .tc-state, .tc-summary, .tc-title')].slice(0, 4).map((el) => ({ cls: el.className, fs: getComputedStyle(el).fontSize })),
    };
  });
  await ctx.close();
}

await browser.close();
await mkdir('docs/prototypes/team-display/verification/scripts', { recursive: true });
const fs = await import('node:fs/promises');
await fs.writeFile('docs/prototypes/team-display/verification/scripts/probe2.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
