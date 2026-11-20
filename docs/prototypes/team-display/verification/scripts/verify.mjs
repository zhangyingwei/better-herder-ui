// Independent verification harness for team-display prototypes.
// Read-only against prototype files; writes screenshots + results.json under verification/.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');

const BASE = 'http://127.0.0.1:4400/docs/prototypes/team-display';
const OUT = path.resolve(process.cwd(), 'docs/prototypes/team-display/verification');
const VARIANTS = {
  a: { dir: 'a-collapsible-card', entry: '.tc-toggle', row: '.tc-row', search: '.tc-search input', teamRoot: '[data-team-ui]' },
  b: { dir: 'b-rail-team', entry: '.tb-entry', row: '.tb-row', search: '[data-tb-search]', teamRoot: '[data-team-ui]' },
  c: { dir: 'c-pill-overlay', entry: '.c-pill', row: '.c-row', search: '[data-c-search]', teamRoot: '[data-team-ui]' },
};
const VIEWPORTS = {
  '1440': { width: 1440, height: 900 },
  '1100': { width: 1100, height: 800 },
  '390': { width: 390, height: 844 },
  '320': { width: 320, height: 568 },
};

const results = { base: BASE, generatedAt: new Date().toISOString(), variants: {} };

async function newPage(browser, variant, query, vp, label) {
  const ctx = await browser.newContext({ viewport: VIEWPORTS[vp], deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = { console: [], pageerror: [], requestfailed: [] };
  page.on('console', (msg) => { if (msg.type() === 'error') errors.console.push(msg.text()); });
  page.on('pageerror', (err) => errors.pageerror.push(String(err)));
  page.on('requestfailed', (req) => errors.requestfailed.push(`${req.url()} ${req.failure()?.errorText || ''}`));
  await page.goto(`${BASE}/${VARIANTS[variant].dir}/index.html${query}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(350);
  return { ctx, page, errors, label };
}

async function measurePage(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el || el.closest('[hidden]')) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const rows = [...document.querySelectorAll('[data-member]')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        key: el.dataset.member,
        state: el.dataset.state,
        visible: vis(el),
        h: Math.round(r.height),
        w: Math.round(r.width),
        clippedX: el.scrollWidth > el.clientWidth + 1,
        clippedY: el.scrollHeight > el.clientHeight + 1,
      };
    });
    const clip = [];
    document.querySelectorAll('[data-team-ui] *').forEach((el) => {
      if (!vis(el) || el.children.length > 2) return;
      const cs = getComputedStyle(el);
      if (['auto', 'scroll', 'hidden', 'clip'].includes(cs.overflowX)) return;
      if (cs.whiteSpace === 'nowrap' && cs.textOverflow === 'ellipsis') return;
      if (el.scrollWidth > el.clientWidth + 2) {
        clip.push({ tag: el.tagName, cls: el.className?.toString().slice(0, 60), text: (el.textContent || '').trim().slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth });
      }
    });
    const scrollers = [...document.querySelectorAll('[data-team-ui] *')].filter((el) => {
      const cs = getComputedStyle(el);
      return ['auto', 'scroll'].includes(cs.overflowY) && el.scrollHeight > el.clientHeight + 2;
    }).map((el) => ({ cls: el.className?.toString().slice(0, 60), sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth }));
    return {
      innerWidth: innerWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
      hScroll: document.documentElement.scrollWidth > innerWidth + 1,
      teamUiCount: document.querySelectorAll('[data-team-ui]').length,
      teamUiVisible: [...document.querySelectorAll('[data-team-ui]')].some(vis),
      rows,
      rowCount: rows.length,
      visibleRowCount: rows.filter((r) => r.visible).length,
      statesAll: [...new Set(rows.map((r) => r.state))].sort(),
      statesVisible: [...new Set(rows.filter((r) => r.visible).map((r) => r.state))].sort(),
      clip,
      scrollers,
      toast: document.querySelector('.pt-toast.show')?.textContent || '',
      sideOpen: (() => { const s = document.querySelector('.pt-side'); return s ? !s.hidden : false; })(),
      sideTitle: document.querySelector('.pt-side-titles strong')?.textContent || '',
      sideSubtitle: document.querySelector('.pt-side-titles span')?.textContent || '',
      leadComposerDisabled: document.querySelector('.pt-conversation .pt-composer textarea')?.disabled ?? null,
      entry: (() => {
        const sel = { a: '.tc-toggle', b: '.tb-entry', c: '.c-pill' }[document.querySelector('[data-team-ui]')?.closest('.c-pill-wrap') ? 'c' : 'a'];
        return null;
      })(),
    };
  });
}

async function expectedStates(page) {
  return page.evaluate(() => window.PrototypeShell.getState().members.map((m) => ({ key: m.key, state: window.PrototypeShell.status(m).key })));
}

async function openTeam(page, variant) {
  await page.click(VARIANTS[variant].entry);
  await page.waitForTimeout(400);
}

async function ensureTeamOpen(page, variant) {
  if (variant === 'a') {
    if ((await page.getAttribute('.tc-toggle', 'aria-expanded')) !== 'true') await page.click('.tc-toggle');
  } else if (variant === 'b') {
    if ((await page.getAttribute('.tb-entry', 'aria-expanded')) !== 'true') await page.click('.tb-entry');
  } else {
    const hidden = await page.evaluate(() => document.querySelector('#c-overlay')?.hidden !== false);
    if (hidden) await page.click('.c-pill');
  }
  await page.waitForTimeout(400);
}

async function expandClosedGroup(page, variant) {
  const toggle = {
    a: '.tc-group-toggle[aria-expanded="false"]',
    b: '[data-tb-group="closed"][aria-expanded="false"]',
    c: '[data-c-ended][aria-expanded="false"]',
  }[variant];
  if (await page.locator(toggle).count()) {
    await page.locator(toggle).first().click({ force: true });
    await page.waitForTimeout(350);
  }
}

async function closeTeam(page, variant) {
  for (let i = 0; i < 2; i += 1) {
    const isOpen = await page.evaluate((v) => {
      if (v === 'a') return document.querySelector('.tc-toggle')?.getAttribute('aria-expanded') === 'true';
      if (v === 'b') return document.querySelector('.tb-entry')?.getAttribute('aria-expanded') === 'true';
      return document.querySelector('#c-overlay')?.hidden === false;
    }, variant);
    if (!isOpen) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  // last resort: click the entry (A/B toggle closed; C falls back to Esc)
  const stillOpen = await page.evaluate((v) => {
    if (v === 'a') return document.querySelector('.tc-toggle')?.getAttribute('aria-expanded') === 'true';
    if (v === 'b') return document.querySelector('.tb-entry')?.getAttribute('aria-expanded') === 'true';
    return document.querySelector('#c-overlay')?.hidden === false;
  }, variant);
  if (stillOpen && variant !== 'c') {
    await page.click(VARIANTS[variant].entry);
    await page.waitForTimeout(350);
  }
}

async function closeSide(page) {
  if (await page.locator('.pt-side').isVisible()) {
    await page.click('.pt-side-close');
    await page.waitForTimeout(300);
  }
}

async function shot(page, variant, name) {
  const dir = path.join(OUT, 'shots', variant);
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
  return `docs/prototypes/team-display/verification/shots/${variant}/${name}.png`;
}

async function viewportPass(browser, variant, vp) {
  const { ctx, page, errors } = await newPage(browser, variant, '?clean=1', vp, `${variant}-${vp}`);
  const load = await measurePage(page);
  const expected = await expectedStates(page);
  const defaultShot = await shot(page, variant, `${vp}-default`);
  await openTeam(page, variant);
  const open = await measurePage(page);
  const openShot = await shot(page, variant, `${vp}-open`);
  const statesMismatch = open.rows
    .map((r) => {
      const exp = expected.find((e) => e.key === r.key);
      return exp && exp.state !== r.state ? { key: r.key, expected: exp.state, actual: r.state } : null;
    }).filter(Boolean);
  let memberShot = null;
  let memberMeasure = null;
  if (vp === '1100' || vp === '390') {
    await page.locator(`${VARIANTS[variant].row}[data-member="backend"]`).click();
    await page.waitForTimeout(400);
    memberMeasure = await measurePage(page);
    memberShot = await shot(page, variant, `${vp}-member-backend`);
  }
  await ctx.close();
  return { vp, load, open, statesMismatch, errors, shots: { defaultShot, openShot, memberShot }, memberMeasure };
}

async function interactionPass(browser, variant) {
  const out = { variant };
  const { ctx, page, errors } = await newPage(browser, variant, '?clean=1', '1440', `${variant}-interact`);
  // default screenshot collapsed
  out.shots = [];
  out.shots.push(await shot(page, variant, '1440-default'));
  await openTeam(page, variant);
  out.shots.push(await shot(page, variant, '1440-open'));

  const before = await measurePage(page);
  out.teamText = await page.evaluate(() => document.querySelector('[data-team-ui]')?.innerText.replace(/\s+/g, ' ').slice(0, 500));
  out.groupLabels = await page.evaluate(() => [...document.querySelectorAll('[data-team-ui] [data-group], [data-team-ui] section')].map((el) => ({ group: el.dataset.group, text: (el.innerText || '').split('\n')[0] })));

  // backend row + member session
  const backendRow = page.locator(`${VARIANTS[variant].row}[data-member="backend"]`);
  out.backendRowBox = await backendRow.boundingBox();
  await backendRow.click();
  await page.waitForTimeout(450);
  out.member = await measurePage(page);
  out.memberTitle = out.member.sideTitle;
  out.composer = await page.evaluate(() => {
    const ta = document.querySelector('.pt-side textarea');
    return ta ? { exists: true, disabled: ta.disabled, placeholder: ta.placeholder } : { exists: false };
  });
  out.shots.push(await shot(page, variant, '1440-member-backend'));

  // close whole side; focus should return to the row that opened it
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  out.afterEscSide = await page.evaluate(() => ({
    sideOpen: (() => { const s = document.querySelector('.pt-side'); return s ? !s.hidden : false; })(),
    active: document.activeElement?.getAttribute('data-member') || document.activeElement?.className || document.activeElement?.tagName,
    activeLabel: document.activeElement?.getAttribute('aria-label') || '',
  }));

  // reopen team layer (A may have collapsed, B closed rail, C closed overlay on row click)
  await ensureTeamOpen(page, variant);

  // unbound contract
  const contract = page.locator(`${VARIANTS[variant].row}[data-member="contract"]`);
  await contract.scrollIntoViewIfNeeded();
  await contract.click();
  await page.waitForTimeout(400);
  out.unbound = await page.evaluate(() => ({
    sideOpen: (() => { const s = document.querySelector('.pt-side'); return s ? !s.hidden : false; })(),
    toast: document.querySelector('.pt-toast.show')?.textContent || '',
  }));
  out.unbound.rowAria = await page.evaluate(() => document.querySelector('[data-member="contract"]')?.getAttribute('aria-label'));

  // keyboard: start from a closed team, focus the entry, Enter opens, Esc closes.
  await closeTeam(page, variant);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.focus(VARIANTS[variant].entry);
  out.keyboardFocusable = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), VARIANTS[variant].entry);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  out.keyboardOpened = await page.evaluate(() => {
    const s = document.querySelector('[data-team-ui]');
    if (!s) return false;
    const cs = getComputedStyle(s);
    if (cs.display === 'none' || s.hidden) return false;
    const r = s.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  });
  // For B/C, check that overlay/rail really opened via aria-expanded on entry.
  out.keyboardAriaExpanded = await page.getAttribute(VARIANTS[variant].entry, 'aria-expanded');
  if (variant === 'c') out.focusInOverlay = await page.evaluate(() => document.activeElement?.getAttribute('data-c-search') !== null || document.activeElement?.className);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  out.escClosed = await page.evaluate(() => ({
    active: document.activeElement?.className || document.activeElement?.tagName,
    activeIsEntry: document.activeElement === document.querySelector('[data-team-ui] .tc-toggle, [data-team-ui] .c-pill, .tb-entry'),
    ariaExpanded: document.querySelector('.c-pill, .tc-toggle, .tb-entry')?.getAttribute('aria-expanded'),
    overlayVisible: (() => { const o = document.querySelector('.c-pop'); if (!o) return null; const r = o.getBoundingClientRect(); return r.height > 1 && getComputedStyle(o).visibility !== 'hidden' && !o.hidden; })(),
  }));

  // Tab reachability from body start (bounded)
  out.tab = await page.evaluate(() => null);
  await page.evaluate(() => { document.body.focus(); window.scrollTo(0, 0); });
  const tabTrail = [];
  let found = false;
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName, cls: el?.className?.toString().slice(0, 40), member: el?.dataset?.member || '', text: (el?.getAttribute('aria-label') || el?.textContent || '').trim().slice(0, 24) };
    });
    tabTrail.push(info);
    if (await page.evaluate((sel) => document.activeElement === document.querySelector(sel), VARIANTS[variant].entry)) { found = true; break; }
  }
  out.tab = { reachable: found, steps: tabTrail.length, trail: tabTrail.slice(0, 12) };

  out.errors = errors;
  await ctx.close();
  return out;
}

async function stressPass(browser, variant) {
  const out = {};
  for (const vp of ['1440', '390']) {
    const { ctx, page, errors } = await newPage(browser, variant, '?clean=1&members=40', vp, `${variant}-40-${vp}`);
    await openTeam(page, variant);
    const m = await measurePage(page);
    const expected = await expectedStates(page);
    const mismatches = m.rows.map((r) => {
      const exp = expected.find((e) => e.key === r.key);
      return exp && exp.state !== r.state ? { key: r.key, expected: exp.state, actual: r.state } : null;
    }).filter(Boolean);
    const closedCollapsed = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-member]')].filter((el) => el.dataset.state === 'closed');
      const hiddenRows = rows.filter((el) => el.closest('[hidden]') || el.hidden || el.getClientRects().length === 0).length;
      const toggles = [...document.querySelectorAll('[aria-expanded]')].filter((el) => /已结束|closed/i.test(el.textContent || '') || el.getAttribute('data-tb-group') === 'closed').map((el) => ({ text: (el.textContent || '').trim().slice(0, 12), expanded: el.getAttribute('aria-expanded') }));
      return { closedTotal: rows.length, closedHidden: hiddenRows, toggles };
    });
    // search 39
    await page.fill(VARIANTS[variant].search, '成员39');
    await page.waitForTimeout(400);
    const searched = await page.evaluate(() => {
      const vis = [...document.querySelectorAll('[data-member]')].filter((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
      return { visible: vis.map((el) => el.dataset.member), count: vis.length, listHScroll: [...document.querySelectorAll('[data-team-ui] *')].some((el) => { const cs = getComputedStyle(el); return ['auto', 'scroll'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 2; }) };
    });
    if (vp === '1440') out.shotSearch = await shot(page, variant, '1440-40-search-39');
    // open member-39
    await page.locator(`${VARIANTS[variant].row}[data-member="member-39"]`).click();
    await page.waitForTimeout(400);
    out[`vp${vp}`] = { count: m.rowCount, visible: m.visibleRowCount, hScroll: m.hScroll, pageScrollWidth: m.pageScrollWidth, clip: m.clip, states: m.statesAll, mismatches, closedCollapsed, searched, memberTitle: await page.evaluate(() => document.querySelector('.pt-side-titles strong')?.textContent || ''), errors, scrollers: m.scrollers };
    if (vp === '1440') out.shotMember = await shot(page, variant, '1440-40-member-39');
    await ctx.close();
  }
  return out;
}

async function closedPass(browser, variant) {
  const { ctx, page, errors } = await newPage(browser, variant, '?clean=1&closed=1', '1440', `${variant}-closed`);
  await openTeam(page, variant);
  const m = await measurePage(page);
  const teamText = await page.evaluate(() => document.querySelector('[data-team-ui]')?.innerText || '');
  const hint = await page.evaluate(() => [...document.querySelectorAll('[data-team-ui] *')].filter((el) => /只读|已关闭/.test(el.textContent || '') && el.children.length === 0).map((el) => el.textContent.trim()).slice(0, 8));
  await shot(page, variant, '1440-closed');
  await expandClosedGroup(page, variant);
  await page.locator(`${VARIANTS[variant].row}[data-member="backend"]`).click();
  await page.waitForTimeout(400);
  const member = await page.evaluate(() => ({
    title: document.querySelector('.pt-side-titles strong')?.textContent || '',
    disabled: document.querySelector('.pt-side textarea')?.disabled,
    placeholder: document.querySelector('.pt-side textarea')?.placeholder,
    note: document.querySelector('.pt-member-note')?.textContent?.trim() || '',
  }));
  const closedShot = await shot(page, variant, '1440-closed-member');
  await ctx.close();
  return { hScroll: m.hScroll, pageScrollWidth: m.pageScrollWidth, states: m.statesAll, teamTextHasRunning: teamText.includes('运行中'), teamText: teamText.replace(/\s+/g, ' ').slice(0, 600), hint, member, leadComposerDisabled: m.leadComposerDisabled, errors };
}

async function mobileHitPass(browser, variant) {
  const out = {};
  for (const vp of ['390', '320']) {
    const { ctx, page, errors } = await newPage(browser, variant, '?clean=1', vp, `${variant}-hit-${vp}`);
    const entryBox = await page.locator(VARIANTS[variant].entry).boundingBox();
    await openTeam(page, variant);
    const m = await measurePage(page);
    const rowBoxes = await page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0).map((el) => { const r = el.getBoundingClientRect(); return { key: el.dataset.member, h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top), bottom: Math.round(r.bottom) }; }), VARIANTS[variant].row);
    const closeBoxes = await page.evaluate(() => [...document.querySelectorAll('[data-pt-side-back], [data-pt-side-close], [data-c-cancel], [data-c-close], [data-tb-group], .tc-group-toggle')].filter((el) => el.getClientRects().length > 0).map((el) => { const r = el.getBoundingClientRect(); return { cls: el.className?.toString().slice(0, 40), h: Math.round(r.height), w: Math.round(r.width) }; }));
    const overlayBox = await page.evaluate(() => {
      const el = document.querySelector('.c-pop');
      if (!el || el.hidden) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), inViewport: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1 };
    });
    // pseudo hit area for C pill
    const pillHit = await page.evaluate(() => {
      const pill = document.querySelector('.c-pill');
      if (!pill) return null;
      const r = pill.getBoundingClientRect();
      const hit = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && (el === pill || pill.contains(el)); };
      return { rectH: Math.round(r.height), above4: hit(r.left + r.width / 2, r.top - 4), below4: hit(r.left + r.width / 2, r.bottom + 4) };
    });
    if (vp === '320') await shot(page, variant, '320-open');
    out[vp] = { entryBox, rowBoxes: rowBoxes.slice(0, 20), closeBoxes, overlayBox, pillHit, hScroll: m.hScroll, pageScrollWidth: m.pageScrollWidth, clip: m.clip, errors };
    await ctx.close();
  }
  return out;
}

const browser = await chromium.launch();
try {
  for (const variant of ['a', 'b', 'c']) {
    const v = {};
    v.viewports = [];
    for (const vp of ['1440', '1100', '390', '320']) {
      v.viewports.push(await viewportPass(browser, variant, vp));
      console.log(variant, 'viewport', vp, 'done');
    }
    v.interaction = await interactionPass(browser, variant);
    console.log(variant, 'interaction done');
    v.stress = await stressPass(browser, variant);
    console.log(variant, 'stress done');
    v.closed = await closedPass(browser, variant);
    console.log(variant, 'closed done');
    v.mobile = await mobileHitPass(browser, variant);
    console.log(variant, 'mobile done');
    results.variants[variant] = v;
  }
  results.consoleSummary = Object.fromEntries(Object.entries(results.variants).map(([k, v]) => [k, {
    viewportErrors: v.viewports.map((x) => ({ vp: x.vp, ...x.errors })),
    interaction: v.interaction.errors,
    stress: Object.fromEntries(Object.entries(v.stress).filter(([kk]) => kk.startsWith('vp')).map(([kk, vv]) => [kk, vv.errors])),
    closed: v.closed.errors,
    mobile: Object.fromEntries(Object.entries(v.mobile).map(([kk, vv]) => [kk, vv.errors])),
  }]));
} finally {
  await browser.close();
}

await writeFile(path.join(OUT, 'scripts', 'results.json'), JSON.stringify(results, null, 2));
console.log('wrote', path.join(OUT, 'scripts', 'results.json'));
