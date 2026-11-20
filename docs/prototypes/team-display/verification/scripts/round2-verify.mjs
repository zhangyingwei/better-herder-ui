// Round 2 independent verification: P1/P2 recheck + full matrix regression.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');

const BASE = 'http://127.0.0.1:4400/docs/prototypes/team-display';
const ROOT = path.resolve(process.cwd(), 'docs/prototypes/team-display/verification');
const SHOTS = path.join(ROOT, 'shots/round2');
const V = {
  a: { dir: 'a-collapsible-card', entry: '.tc-toggle', row: '.tc-row', search: '.tc-search input' },
  b: { dir: 'b-rail-team', entry: '.tb-entry', row: '.tb-row', search: '[data-tb-search]' },
  c: { dir: 'c-pill-overlay', entry: '.c-pill', row: '.c-row', search: '[data-c-search]' },
};
const VP = { '1440': [1440, 900], '1100': [1100, 800], '390': [390, 844], '320': [320, 568] };
const results = { generatedAt: new Date().toISOString(), p1: {}, p2: {}, regression: {}, words: {}, shared: {} };

async function load(browser, v, query, w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  const errors = { console: [], pageerror: [], requestfailed: [] };
  page.on('console', (m) => { if (m.type() === 'error') errors.console.push(m.text()); });
  page.on('pageerror', (e) => errors.pageerror.push(String(e)));
  page.on('requestfailed', (r) => errors.requestfailed.push(`${r.url()} ${r.failure()?.errorText || ''}`));
  await page.goto(`${BASE}/${V[v].dir}/index.html${query}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(350);
  return { ctx, page, errors };
}
async function openTeam(page, v) { await page.click(V[v].entry); await page.waitForTimeout(450); }
async function shot(page, v, name) {
  const dir = path.join(SHOTS, v);
  await mkdir(dir, { recursive: true });
  const rel = `docs/prototypes/team-display/verification/shots/round2/${v}/${name}.png`;
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  return rel;
}
async function ensureClosed(page, v) {
  for (let i = 0; i < 3; i += 1) {
    const open = await page.evaluate((kind) => {
      if (kind === 'a') return document.querySelector('.tc-toggle')?.getAttribute('aria-expanded') === 'true';
      if (kind === 'b') return document.querySelector('.tb-entry')?.getAttribute('aria-expanded') === 'true';
      return document.querySelector('#c-overlay')?.hidden === false;
    }, v);
    if (!open) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
}
async function base(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el || el.closest('[hidden]')) return false;
      if (getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const roots = [...document.querySelectorAll('[data-team-ui]')];
    const vroots = roots.filter(vis);
    const root = vroots[vroots.length - 1] || roots[0] || null;
    const rows = root ? [...root.querySelectorAll('[data-member]')] : [];
    const keyCount = new Map();
    rows.forEach((el) => keyCount.set(el.dataset.member, (keyCount.get(el.dataset.member) || 0) + 1));
    const teamHScroll = vroots.map((el) => ({ cls: el.className, sw: el.scrollWidth, cw: el.clientWidth })).filter((x) => x.sw > x.cw + 1);
    return {
      innerWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
      pageHScroll: document.documentElement.scrollWidth > innerWidth + 1,
      rootCount: roots.length,
      visibleRootCount: vroots.length,
      rowCount: rows.length,
      uniqueRows: keyCount.size,
      duplicates: [...keyCount.entries()].filter(([, n]) => n > 1).map(([k, n]) => ({ k, n })),
      visibleRows: rows.filter(vis).length,
      statesAll: [...new Set(rows.map((el) => el.dataset.state))].sort(),
      statesVisible: [...new Set(rows.filter(vis).map((el) => el.dataset.state))].sort(),
      hiddenClosed: rows.filter((el) => el.dataset.state === 'closed' && !vis(el)).length,
      teamHScroll,
      text: vroots.map((el) => el.innerText).join('\n').replace(/\s+/g, ' ').slice(0, 1500),
      sideOpen: (() => { const s = document.querySelector('.pt-side'); return s ? !s.hidden : false; })(),
      sideTitle: document.querySelector('.pt-side-titles strong')?.textContent || '',
      memberLayer: !!document.querySelector('.pt-member'),
      textareaDisabled: document.querySelector('.pt-side textarea')?.disabled ?? null,
      leadDisabled: document.querySelector('.pt-conversation .pt-composer textarea')?.disabled ?? null,
      toast: document.querySelector('.pt-toast.show')?.textContent || '',
    };
  });
}
async function countsB(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const nums = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
    return {
      entry: nums(q('.tb-entry')),
      stats: nums(q('.tb-stats')),
      filters: [...document.querySelectorAll('.tb-filter')].map((b) => ({ key: b.dataset.tbFilter, text: b.innerText.replace(/\s+/g, ' '), disabled: b.disabled })),
      groups: [...document.querySelectorAll('.tb-group')].map((g) => ({ key: g.dataset.group, head: nums(g.querySelector('.tb-group-head')), rows: g.querySelectorAll('[data-member]').length, hidden: g.hidden })),
      closedExpanded: q('[data-tb-group="closed"]')?.getAttribute('aria-expanded'),
    };
  });
}
async function countsC(page) {
  return page.evaluate(() => {
    const pop = document.querySelector('#c-overlay');
    const pill = document.querySelector('.c-pill');
    const list = pop?.querySelector('[data-c-list]');
    const fade = pop?.querySelector('.c-fade');
    return {
      pill: pill?.innerText.replace(/\s+/g, ' ').trim() || '',
      pillLabel: pill?.getAttribute('aria-label') || '',
      pillBox: pill ? (() => { const r = pill.getBoundingClientRect(); return { w: Math.round(r.width), sw: pill.scrollWidth, cw: pill.clientWidth }; })() : null,
      head: pop?.querySelector('.c-head-meta')?.innerText.replace(/\s+/g, ' ').trim() || '',
      groups: pop ? [...pop.querySelectorAll('.c-group')].map((g) => ({ key: g.dataset.group, head: g.querySelector('.c-group-head')?.innerText.replace(/\s+/g, ' ').trim(), rows: g.querySelectorAll('[data-member]').length })) : [],
      ended: pop?.querySelector('[data-c-ended]')?.getAttribute('aria-expanded') || null,
      pop: pop ? (() => { const r = pop.getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width) }; })() : null,
      list: list ? { sh: list.scrollHeight, ch: list.clientHeight, st: list.scrollTop } : null,
      fadeOpacity: fade ? getComputedStyle(fade).opacity : null,
      scrollableClass: pop?.classList.contains('c-scrollable') || false,
      atBottomClass: pop?.classList.contains('c-at-bottom') || false,
    };
  });
}
async function words(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el || el.closest('[hidden]')) return false;
      if (getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const text = document.body.innerText || '';
    const attrs = [...document.querySelectorAll('[aria-label],[title],[placeholder]')]
      .filter(vis)
      .map((el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder')].filter(Boolean).join(' | '));
    const toast = document.querySelector('.pt-toast.show')?.textContent || '';
    const all = [text, ...attrs, toast].join('\n');
    const hit = (re) => (all.match(re) || []).slice(0, 8);
    return {
      pane: hit(/\bpane\b/gi),
      session: hit(/\bsession\b/gi),
      gate: hit(/\bgate\b/gi),
      runJson: hit(/run\.json/gi),
      workspace: hit(/workspace/gi),
      excerpt: all.replace(/\s+/g, ' ').slice(0, 1200),
    };
  });
}
async function totalA(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-tc-total]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      text: el.textContent, w: Math.round(r.width), h: Math.round(r.height),
      sw: el.scrollWidth, cw: el.clientWidth,
      fs: getComputedStyle(el).fontSize,
      visible: r.width > 4 && r.height > 4 && getComputedStyle(el).display !== 'none',
      inScroll: !!el.closest('.tc-list, .tc-body'),
    };
  });
}
async function rowQualityA(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('.tc-row')].filter((el) => el.getClientRects().length);
    const summary = document.querySelector('.tc-summary');
    const bad = rows.map((row) => {
      const name = row.querySelector('.tc-name');
      const state = row.querySelector('.tc-state');
      const role = row.querySelector('.tc-role');
      const info = (el) => el ? { sw: el.scrollWidth, cw: el.clientWidth, w: Math.round(el.getBoundingClientRect().width), display: getComputedStyle(el).display, text: el.innerText } : null;
      return {
        key: row.dataset.member,
        name: info(name), state: info(state), role: info(role),
        nameOk: name && name.scrollWidth <= name.clientWidth + 1 && name.getBoundingClientRect().width > 4,
        stateOk: state && state.scrollWidth <= state.clientWidth + 1 && state.getBoundingClientRect().width > 4,
      };
    });
    return {
      rows: bad,
      summary: summary ? { fs: getComputedStyle(summary).fontSize, h: Math.round(summary.getBoundingClientRect().height), text: summary.innerText.replace(/\s+/g, ' ') } : null,
      nameFail: bad.filter((x) => !x.nameOk).map((x) => x.key),
      stateFail: bad.filter((x) => !x.stateOk).map((x) => x.key),
      roleHidden: bad.filter((x) => !x.role || x.role.display === 'none' || x.role.w === 0).length,
    };
  });
}
async function memberRoundtrip(page, v) {
  await page.locator(`${V[v].row}[data-member="backend"]`).click();
  await page.waitForTimeout(450);
  const opened = await base(page);
  await page.click('.pt-side-back');
  await page.waitForTimeout(400);
  const back = await page.evaluate(() => ({
    sideHidden: document.querySelector('.pt-side')?.hidden,
    title: document.querySelector('.pt-side-titles strong')?.textContent || '',
    activeMember: document.activeElement?.dataset?.member || '',
    activeIsEntry: document.activeElement === document.querySelector('.tc-toggle, .c-pill, .tb-entry'),
  }));
  return { opened, back };
}

const browser = await chromium.launch();
try {
  /* ── Round 1 P1 recheck ─────────────────────────────────────── */
  for (const v of ['a', 'b', 'c']) results.p1[v] = {};
  for (const vp of ['1440', '1100', '390', '320']) {
    const [w, h] = VP[vp];
    for (const v of ['a', 'b', 'c']) {
      const { ctx, page, errors } = await load(browser, v, '?clean=1', w, h);
      const collapsed = await base(page);
      await openTeam(page, v);
      const opened = await base(page);
      const rec = { vp, w, h, collapsed: { rows: collapsed.rowCount, visible: collapsed.visibleRows, states: collapsed.statesVisible, hScroll: collapsed.pageHScroll }, opened: { rows: opened.rowCount, visible: opened.visibleRows, states: opened.statesVisible, hiddenClosed: opened.hiddenClosed, hScroll: opened.pageHScroll, teamHScroll: opened.teamHScroll }, errors };
      if (v === 'a') {
        rec.totalCollapsed = await totalA(page);
        rec.rows320 = vp === '320' ? await rowQualityA(page) : null;
      }
      if (v === 'b') rec.counts = await countsB(page);
      if (v === 'c') rec.counts = await countsC(page);
      // 14 default all six states + closed group expanded
      rec.endedExpanded = await page.evaluate((kind) => {
        if (kind === 'b') return document.querySelector('[data-tb-group="closed"]')?.getAttribute('aria-expanded') || null;
        if (kind === 'c') return document.querySelector('[data-c-ended]')?.getAttribute('aria-expanded') || null;
        return document.querySelector('.tc-group-toggle')?.getAttribute('aria-expanded') || null;
      }, v);
      results.p1[v][vp] = rec;
      await ctx.close();
    }
  }
  // A totals at 40 + screenshots
  for (const vp of ['1440', '1100', '390', '320']) {
    const [w, h] = VP[vp];
    const { ctx, page, errors } = await load(browser, 'a', '?clean=1&members=40', w, h);
    const col = await totalA(page);
    await openTeam(page, 'a');
    const open = await totalA(page);
    results.p1.a[`40-${vp}`] = { collapsed: col, open, page: (await base(page)).pageHScroll, errors };
    await ctx.close();
  }

  /* ── 40 P1: B/C default closed and 7 hidden ─────────────────── */
  for (const v of ['b', 'c']) {
    const { ctx, page, errors } = await load(browser, v, '?clean=1&members=40', 1440, 900);
    await openTeam(page, v);
    const b = await base(page);
    const expanded = await page.evaluate((kind) => kind === 'b'
      ? document.querySelector('[data-tb-group="closed"]')?.getAttribute('aria-expanded')
      : document.querySelector('[data-c-ended]')?.getAttribute('aria-expanded'), v);
    results.p1[v]['40'] = { rows: b.rowCount, visible: b.visibleRows, hiddenClosed: b.hiddenClosed, states: b.statesVisible, endedExpanded: expanded, errors };
    await ctx.close();
  }

  /* ── P2 A 320 / B counts / C counts+fade ────────────────────── */
  {
    const { ctx, page, errors } = await load(browser, 'a', '?clean=1', 320, 568);
    const collapsed = await totalA(page);
    await openTeam(page, 'a');
    const open = await totalA(page);
    const rows = await rowQualityA(page);
    results.p2.a320 = { collapsed, open, rows, errors };
    await ctx.close();
  }
  {
    for (const stress of [false, true]) {
      const { ctx, page, errors } = await load(browser, 'b', stress ? '?clean=1&members=40' : '?clean=1', 1440, 900);
      await openTeam(page, 'b');
      const data = await countsB(page);
      const expected = await page.evaluate(() => {
        const st = window.PrototypeShell.getState();
        const bound = st.members.filter((m) => window.PrototypeShell.isBound(m));
        const attention = bound.filter((m) => m.blocked || m.state === 'failed');
        const running = bound.filter((m) => m.state === 'running' && !m.blocked);
        const submitted = bound.filter((m) => m.state === 'submitted' && !m.blocked);
        const closed = bound.filter((m) => m.state === 'closed' && !m.blocked);
        return {
          total: st.members.length, attention: attention.length, blocked: attention.filter((m) => m.blocked).length,
          failed: attention.filter((m) => m.state === 'failed').length, running: running.length,
          submitted: submitted.length, closed: closed.length, unbound: st.members.filter((m) => !window.PrototypeShell.isBound(m)).length,
        };
      });
      results.p2[`b${stress ? 40 : 14}`] = { data, expected, errors };
      await ctx.close();
    }
  }
  {
    for (const vp of ['1440', '1100']) {
      const [w, h] = VP[vp];
      const { ctx, page, errors } = await load(browser, 'c', '?clean=1', w, h);
      const c = await countsC(page);
      results.p2[`cPill${vp}`] = { pill: c.pill, label: c.pillLabel, box: c.pillBox, errors };
      await ctx.close();
    }
    for (const vp of ['1440', '1100']) {
      const [w, h] = VP[vp];
      const { ctx, page, errors } = await load(browser, 'c', '?clean=1&members=40', w, h);
      const c = await countsC(page);
      results.p2[`c40Pill${vp}`] = { pill: c.pill, label: c.pillLabel, box: c.pillBox, errors };
      await ctx.close();
    }
    const { ctx, page, errors } = await load(browser, 'c', '?clean=1&members=40', 1440, 900);
    await openTeam(page, 'c');
    const initial = await countsC(page);
    const initialShot = await shot(page, 'c', '1440-40-fade-top');
    await page.evaluate(() => { const l = document.querySelector('[data-c-list]'); if (l) l.scrollTop = l.scrollHeight; });
    await page.waitForTimeout(400);
    const bottom = await countsC(page);
    const bottomShot = await shot(page, 'c', '1440-40-fade-bottom');
    results.p2.c40 = { initial, bottom, initialShot, bottomShot, errors };
    await ctx.close();
  }

  /* ── Internal words at 14 / 40 / closed + unbound toast ─────── */
  for (const v of ['a', 'b', 'c']) {
    results.words[v] = {};
    for (const [label, query, w, h] of [['14', '?clean=1', 1440, 900], ['40', '?clean=1&members=40', 1440, 900], ['closed', '?clean=1&closed=1', 1440, 900]]) {
      const { ctx, page } = await load(browser, v, query, w, h);
      await openTeam(page, v);
      const before = await words(page);
      let afterToast = null;
      const contract = page.locator(`${V[v].row}[data-member="contract"]`);
      if (await contract.count()) {
        await contract.scrollIntoViewIfNeeded();
        await contract.click();
        await page.waitForTimeout(400);
        afterToast = await words(page);
      }
      results.words[v][label] = { before, afterToast };
      await ctx.close();
    }
  }

  /* ── Shared regressions ─────────────────────────────────────── */
  {
    results.shared.back = {};
    results.shared.subline = {};
    for (const v of ['a', 'b', 'c']) {
      results.shared.back[v] = {};
      for (const vp of ['390', '320']) {
        const [w, h] = VP[vp];
        const { ctx, page } = await load(browser, v, '?clean=1', w, h);
        await openTeam(page, v);
        await page.locator(`${V[v].row}[data-member="backend"]`).click();
        await page.waitForTimeout(400);
        results.shared.back[v][vp] = await page.evaluate(() => {
          const el = document.querySelector('.pt-side-back');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(el).display };
        });
        await ctx.close();
      }
    }
    const { ctx, page } = await load(browser, 'b', '?clean=1', 320, 568);
    results.shared.subline = await page.evaluate(() => {
      const el = document.querySelector('.pt-subline');
      const r = el.getBoundingClientRect();
      return { visible: r.width > 1 && r.height > 1, h: Math.round(r.height), w: Math.round(r.width), lh: getComputedStyle(el).lineHeight, ws: getComputedStyle(el).whiteSpace, sw: el.scrollWidth, cw: el.clientWidth, overflow: getComputedStyle(el).overflow };
    });
    await ctx.close();
  }

  /* ── Full matrix + fresh screenshots ───────────────────────── */
  for (const v of ['a', 'b', 'c']) {
    const rec = { viewports: {}, flows: {}, errors: [] };
    for (const vp of ['1440', '1100', '390', '320']) {
      const [w, h] = VP[vp];
      const { ctx, page, errors } = await load(browser, v, '?clean=1', w, h);
      const loadState = await base(page);
      if (vp === '1440' || vp === '1100') await shot(page, v, `${vp}-default`);
      await openTeam(page, v);
      const openState = await base(page);
      await shot(page, v, `${vp}-open`);
      if (vp === '1440' || vp === '1100' || vp === '390') {
        await page.locator(`${V[v].row}[data-member="backend"]`).click();
        await page.waitForTimeout(450);
        if (vp === '1440') await shot(page, v, '1440-member-backend');
        if (vp === '1100') await shot(page, v, '1100-member-backend');
        if (vp === '390') await shot(page, v, '390-member-backend');
        await page.click('.pt-side-back');
        await page.waitForTimeout(300);
      }
      rec.viewports[vp] = { loadState, openState, errors };
      rec.errors.push(...errors.console, ...errors.pageerror, ...errors.requestfailed);
      await ctx.close();
    }
    // 40 at 1440/390 + search + member-39 + screenshots
    for (const vp of ['1440', '390']) {
      const [w, h] = VP[vp];
      const { ctx, page, errors } = await load(browser, v, '?clean=1&members=40', w, h);
      await openTeam(page, v);
      const b40 = await base(page);
      await shot(page, v, `${vp}-40-open`);
      await page.fill(V[v].search, '成员39');
      await page.waitForTimeout(450);
      const searched = await base(page);
      if (vp === '1440') await shot(page, v, '1440-40-search-39');
      const target = page.locator(`${V[v].row}[data-member="member-39"]`);
      await target.scrollIntoViewIfNeeded();
      await target.click();
      await page.waitForTimeout(450);
      const member = await base(page);
      if (vp === '1440') await shot(page, v, '1440-40-member-39');
      rec.viewports[`40-${vp}`] = { b40, searched, member, errors };
      rec.errors.push(...errors.console, ...errors.pageerror, ...errors.requestfailed);
      await ctx.close();
    }
    // closed + closed member
    {
      const { ctx, page, errors } = await load(browser, v, '?clean=1&closed=1', 1440, 900);
      await openTeam(page, v);
      const closed = await base(page);
      await shot(page, v, '1440-closed');
      // ensure closed group visible where collapsed
      const toggle = { a: '.tc-group-toggle', b: '[data-tb-group="closed"]', c: '[data-c-ended]' }[v];
      if (await page.locator(`${toggle}[aria-expanded="false"]`).count()) {
        await page.locator(toggle).first().click({ force: true });
        await page.waitForTimeout(350);
      }
      await page.locator(`${V[v].row}[data-member="backend"]`).click();
      await page.waitForTimeout(450);
      const closedMember = await base(page);
      await shot(page, v, '1440-closed-member');
      rec.flows.closed = { closed, closedMember, errors };
      rec.errors.push(...errors.console, ...errors.pageerror, ...errors.requestfailed);
      await ctx.close();
    }
    // unbound toast + screenshot
    {
      const { ctx, page, errors } = await load(browser, v, '?clean=1', 1440, 900);
      await openTeam(page, v);
      const contract = page.locator(`${V[v].row}[data-member="contract"]`);
      await contract.scrollIntoViewIfNeeded();
      await contract.click();
      await page.waitForTimeout(350);
      const toast = await base(page);
      await shot(page, v, '1440-unbound-toast');
      rec.flows.unbound = { state: toast, errors };
      rec.errors.push(...errors.console, ...errors.pageerror, ...errors.requestfailed);
      await ctx.close();
    }
    results.regression[v] = rec;
  }
} finally {
  await browser.close();
}

await writeFile(path.join(ROOT, 'scripts', 'results-round2.json'), JSON.stringify(results, null, 2));
console.log('wrote results-round2.json');
