import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const BASE = 'http://127.0.0.1:4400/docs/prototypes/team-display';
const V = { a: { dir: 'a-collapsible-card', entry: '.tc-toggle', row: '.tc-row', search: '.tc-search input' }, b: { dir: 'b-rail-team', entry: '.tb-entry', row: '.tb-row', search: '[data-tb-search]' }, c: { dir: 'c-pill-overlay', entry: '.c-pill', row: '.c-row', search: '[data-c-search]' } };
const browser = await chromium.launch();
const out = {};
async function pageFor(v, q, w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/${V[v].dir}/index.html${q}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(350);
  return { ctx, page };
}
async function open(page, v) { await page.click(V[v].entry); await page.waitForTimeout(400); }

// 1. C pill pseudo hit area
{
  const { ctx, page } = await pageFor('c', '?clean=1', 390, 844);
  out.pillHit = await page.evaluate(() => {
    const p = document.querySelector('.c-pill');
    const r = p.getBoundingClientRect();
    const at = (x, y) => { const el = document.elementFromPoint(x, y); return { tag: el?.tagName, cls: el?.className?.toString().slice(0, 50), text: (el?.textContent || '').trim().slice(0, 20) }; };
    const cs = getComputedStyle(p, '::after');
    return {
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      atTop: at(r.left + 20, r.top + 2),
      above2: at(r.left + 20, r.top - 2),
      above4: at(r.left + 20, r.top - 4),
      below2: at(r.left + 20, r.bottom + 2),
      below4: at(r.left + 20, r.bottom + 4),
      after: { content: cs.content, inset: cs.inset, top: cs.top, bottom: cs.bottom, pointerEvents: cs.pointerEvents, position: cs.position, zIndex: cs.zIndex },
      parents: [p.parentElement.className, p.parentElement.parentElement.className, p.parentElement.parentElement.parentElement.className],
      z: { pill: getComputedStyle(p).zIndex, wrap: getComputedStyle(p.parentElement).zIndex, slot: getComputedStyle(p.parentElement.parentElement).zIndex },
    };
  });
  // actual click 4px above center-left of pill: does overlay open?
  const r = await page.locator('.c-pill').boundingBox();
  await page.mouse.click(r.x + 20, r.y - 4);
  await page.waitForTimeout(300);
  out.pillAboveClickOpens = await page.evaluate(() => document.querySelector('#c-overlay')?.hidden === false);
  await ctx.close();
}

// 2. mobile member panel back/close sizes
out.mobileShell = {};
for (const v of ['a', 'b', 'c']) {
  const { ctx, page } = await pageFor(v, '?clean=1', 390, 844);
  await open(page, v);
  await page.locator(`${V[v].row}[data-member="backend"]`).click();
  await page.waitForTimeout(400);
  out.mobileShell[v] = await page.evaluate(() => [...document.querySelectorAll('.pt-side-back, .pt-side-close')].map((el) => { const r = el.getBoundingClientRect(); return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 0 && getComputedStyle(el).display !== 'none' }; }));
  // click back and record layer
  await page.click('.pt-side-back');
  await page.waitForTimeout(350);
  out.mobileShell[v].afterBack = await page.evaluate((v) => ({
    sideHidden: document.querySelector('.pt-side')?.hidden,
    sideTitle: document.querySelector('.pt-side-titles strong')?.textContent || '',
    active: document.activeElement?.className?.toString().slice(0, 50),
    overlayHidden: v === 'c' ? document.querySelector('#c-overlay')?.hidden : null,
  }), v);
  await ctx.close();
}

// 3. 14-member default/expanded state visibility for B/C
out.states14 = {};
for (const v of ['a', 'b', 'c']) {
  const { ctx, page } = await pageFor(v, '?clean=1', 1440, 900);
  await open(page, v);
  const before = await page.evaluate(() => ({
    statesVisible: [...new Set([...document.querySelectorAll('[data-member]')].filter((el) => !el.closest('[hidden]') && el.getClientRects().length).map((el) => el.dataset.state))].sort(),
    statesAll: [...new Set([...document.querySelectorAll('[data-member]')].map((el) => el.dataset.state))].sort(),
    toggles: [...document.querySelectorAll('[aria-expanded]')].filter((el) => /已结束/.test(el.textContent || '')).map((el) => ({ text: el.textContent.trim().slice(0, 8), expanded: el.getAttribute('aria-expanded') })),
  }));
  const toggle = { a: '.tc-group-toggle', b: '[data-tb-group="closed"]', c: '[data-c-ended]' }[v];
  if (await page.locator(toggle).count()) { await page.locator(toggle).first().click({ force: true }); await page.waitForTimeout(350); }
  const after = await page.evaluate(() => ({
    statesVisible: [...new Set([...document.querySelectorAll('[data-member]')].filter((el) => !el.closest('[hidden]') && el.getClientRects().length).map((el) => el.dataset.state))].sort(),
    visibleCount: [...document.querySelectorAll('[data-member]')].filter((el) => !el.closest('[hidden]') && el.getClientRects().length).length,
  }));
  out.states14[v] = { before, after };
  await ctx.close();
}

// 4. closed C overlay text + all closed texts
out.closedText = {};
for (const v of ['a', 'b', 'c']) {
  const { ctx, page } = await pageFor(v, '?clean=1&closed=1', 1440, 900);
  await open(page, v);
  out.closedText[v] = await page.evaluate(() => {
    const roots = [...document.querySelectorAll('[data-team-ui]')];
    const root = roots.find((el) => el.getClientRects().length > 0) || roots[0];
    return {
      roots: roots.length,
      text: roots.map((el) => el.innerText.replace(/\s+/g, ' ').slice(0, 900)),
      hasRunning: roots.some((el) => el.innerText.includes('运行中')),
      hasDone: roots.some((el) => el.innerText.includes('完成')),
      leadDisabled: document.querySelector('.pt-conversation .pt-composer textarea')?.disabled,
    };
  });
  await ctx.close();
}

// 5. A overflow geometry + broad text clipping audit
out.clipAudit = {};
for (const v of ['a', 'b', 'c']) {
  for (const vp of [[1440, 900], [390, 844], [320, 568]]) {
    const { ctx, page } = await pageFor(v, '?clean=1', ...vp);
    await open(page, v);
    const data = await page.evaluate(() => {
      const root = [...document.querySelectorAll('[data-team-ui]')].find((el) => el.getClientRects().length > 0);
      const clipped = [];
      root.querySelectorAll('*').forEach((el) => {
        if (!el.getClientRects().length) return;
        if (el.children.length) return;
        if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
          clipped.push({ tag: el.tagName, cls: el.className?.toString().slice(0, 40), text: (el.textContent || '').trim().slice(0, 30), sw: el.scrollWidth, cw: el.clientWidth, overflow: getComputedStyle(el).overflowX, ellipsis: getComputedStyle(el).textOverflow });
        }
      });
      const g = root.querySelector('.tc-group');
      const rows = root.querySelector('.tc-rows');
      const list = root.querySelector('.tc-list');
      const card = root.querySelector('.tc-card, .tc-body');
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), sw: el.scrollWidth, cw: el.clientWidth }; };
      return { clipped: clipped.slice(0, 20), clippedCount: clipped.length, group: box(g), rows: box(rows), list: box(list), card: box(card) };
    });
    out.clipAudit[`${v}-${vp[0]}`] = data;
    await ctx.close();
  }
}

// 6. counts & duration sanity from visible text
out.dataSanity = {};
for (const v of ['a', 'b', 'c']) {
  const { ctx, page } = await pageFor(v, '?clean=1', 1440, 900);
  await open(page, v);
  out.dataSanity[v] = await page.evaluate(() => {
    const root = [...document.querySelectorAll('[data-team-ui]')].find((el) => el.getClientRects().length > 0);
    const text = root.innerText.replace(/\s+/g, ' ');
    const labels = [...root.querySelectorAll('[data-member]')].map((el) => ({ key: el.dataset.member, label: el.getAttribute('aria-label'), state: el.dataset.state }));
    return { text: text.slice(0, 1200), labels, hasComplete: /完成/.test(text), hasFakeDuration: /已运行 0|用时 0 分钟/.test(text) };
  });
  await ctx.close();
}

await browser.close();
await mkdir('docs/prototypes/team-display/verification/scripts', { recursive: true });
const fs = await import('node:fs/promises');
await fs.writeFile('docs/prototypes/team-display/verification/scripts/probe.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2).slice(0, 12000));
