// Integration check against the built App. All API and WebSocket data is local fixture data.
// Run: npm run build && node scripts/subagent-navigation-check.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, 'dist');
const shots = process.env.SUBAGENT_CHECK_SHOTS || '/private/tmp/subagent-navigation-check';
await mkdir(shots, { recursive: true });
const now = '2026-11-06T08:00:00.000Z';
const parent = { id: 'main-agent', panelId: 'panel', parentAgentId: null, kind: 'claude', name: '主 Agent', status: 'running', model: '', reasoning: '' };
const other = { ...parent, id: 'other-agent', name: '另一主 Agent' };
const children = Array.from({ length: 24 }, (_, i) => ({ ...parent, id: `child-${String(i + 1).padStart(2, '0')}`, parentAgentId: parent.id, name: `检查任务 ${String(i + 1).padStart(2, '0')}：核对长名称、列表返回位置与桌面鼠标操作`, status: ['running', 'done', 'error', 'queued'][i % 4] }));
function fixture() {
  return {
    seq: 1,
    projects: [{ id: 'project', name: '导航验收示例', path: '/fixture/navigation', createdAt: now, browserUrl: '' }],
    panels: [{ id: 'panel', projectId: 'project', title: '子代理导航验收', branch: 'main', createdAt: now, updatedAt: now }],
    agents: [parent, other, ...children, { ...children[0], id: 'other-child', parentAgentId: other.id, name: '另一主 Agent 的子代理' }],
    messages: [parent, ...children].map(agent => ({ id: `message-${agent.id}`, agentId: agent.id, panelId: 'panel', role: 'assistant', createdAt: now, blocks: [{ type: 'text', text: `${agent.name} 的示例进度。此页面只使用隔离测试数据。` }, { type: 'tool', name: 'Bash', target: 'npm run check\nnpm test', status: 'done' }, { type: 'text', text: '[示例参考链接](https://example.com)' }] })),
    runs: [], pending: [], backgroundTasks: [], capabilities: [],
    runtime: { name: 'fixture', version: '1', status: 'ready', detail: 'isolated test' },
    ui: { activePanelId: 'panel', collapsed: [], lastPanels: { project: 'panel' }, panels: { panel: { activeAgentId: parent.id, toolOpen: false, toolTab: 'files', toolWidth: 320, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 } }, drafts: {}, suggestionsDismissed: ['panel'], completionSeen: {}, attentionSeen: {}, archivedProjects: [] },
  };
}
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) { res.writeHead(501); res.end('API must be intercepted'); return; }
  const target = resolve(dist, `.${path === '/' ? '/index.html' : path}`);
  if (!target.startsWith(dist + sep)) { res.writeHead(403); res.end(); return; }
  try { res.writeHead(200, { 'Content-Type': mime[extname(target)] || 'application/octet-stream' }); res.end(await readFile(target)); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  for (const spec of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'phone', width: 390, height: 844 }, { name: 'narrow-desktop', width: 1024, height: 768 }]) {
    const mobile = spec.width < 960;
    const page = await browser.newPage({ viewport: { width: spec.width, height: spec.height }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => localStorage.setItem('better-herdr:tool-ui', JSON.stringify({ panel: { toolOpen: false, toolTab: 'files', toolWidth: 320, toolWidthRatio: 0, selectedFile: '' } })));
    page.on('pageerror', error => errors.push(`${spec.name}: ${error.message}`));
    const state = fixture();
    let socket;
    await page.routeWebSocket('**/api/events?*', ws => { socket = ws; });
    await page.route('**/api/**', route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      assert.ok(!path.endsWith('/messages'), 'the check must never send a message');
      const body = path === '/api/session' ? { csrf: 'fixture' } : path === '/api/state' ? state : path === '/api/events-ticket' ? { ticket: 'fixture' } : path.endsWith('/commands') ? { commands: [] } : path.endsWith('/files') || path.endsWith('/search') ? [] : {};
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(base);
    if (mobile) await page.locator('.panel-row').first().click();
    const entry = page.getByRole('button', { name: /^查看子代理，共 24 个/ });
    await entry.click();
    const list = page.getByRole('region', { name: '子代理列表' });
    await list.waitFor({ state: 'visible' });
    assert.equal(await list.locator('.subagent-list-row').count(), 24, 'all children must be reachable');
    assert.equal(await page.locator('.tools-agent-chip').count(), 0, 'horizontal tabs must be removed');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'page must not overflow horizontally');
    if (!mobile) assert.ok(Math.abs((await page.locator('.right-tools').boundingBox()).width - 320) < 2, 'desktop rail must actually be 320px');
    else await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.subagent-sheet-scrim')).opacity) === 1);
    await page.screenshot({ path: `${shots}/${spec.name}-list.png` });
    const scroller = list.locator('.subagent-list-scroll');
    await scroller.hover();
    await page.mouse.wheel(0, 3000);
    await page.waitForFunction(() => document.querySelector('.subagent-list-scroll')?.scrollTop > 200);
    const row = list.getByRole('button', { name: /^检查任务 24/ });
    await row.click();
    await page.locator('.subagent-detail').waitFor({ state: 'visible' });
    assert.match(await page.locator('.subagent-detail').innerText(), /检查任务 24/, 'the last child must open');
    const statusLines = await page.locator('.tools-agent-heading > span').first().evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); return range.getClientRects().length; });
    assert.equal(statusLines, 1, 'detail status must remain on one line beside a long name');
    await page.screenshot({ path: `${shots}/${spec.name}-detail.png` });
    const back = page.getByRole('button', { name: '返回子代理列表' });
    if (mobile) {
      await page.keyboard.press('Tab');
      assert.equal(await page.getByRole('button', { name: '完成，关闭子代理面板' }).evaluate(el => el === document.activeElement), true, 'Tab reaches Done');
      await page.keyboard.press('Tab');
      const summary = page.locator('.subagent-sheet .tools-tool-line summary');
      assert.equal(await summary.evaluate(el => el === document.activeElement), true, 'Tab must reach expandable tool output');
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.subagent-sheet .tools-tool-line').evaluate(el => el.open), true, 'Enter expands tool output');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('.subagent-sheet').getByRole('link', { name: '示例参考链接' }).evaluate(el => el === document.activeElement), true, 'Tab reaches the detail reference link');
      await page.keyboard.press('Tab');
      assert.equal(await back.evaluate(el => el === document.activeElement), true, 'Tab loops back within the visible sheet');
    }
    await back.click();
    await list.waitFor({ state: 'visible' });
    assert.ok(await scroller.evaluate(el => el.scrollTop) > 200, 'return must preserve the scrolled list position');
    assert.match(await row.getAttribute('aria-label'), /上次查看/, 'return marks the last viewed child');
    const search = page.getByRole('searchbox', { name: '搜索子代理' });
    await search.fill('任务 24');
    assert.equal(await list.locator('.subagent-list-row').count(), 1, 'search filters by task name');
    await row.click();
    if (!mobile) {
      // A header entry click must reveal the list even when the rail already shows a detail.
      if (await entry.isEnabled() && !(await entry.evaluate(el => !!el.closest('[inert]')))) await entry.click();
      else await back.click();
    } else await back.click();
    await list.waitFor({ state: 'visible' });
    assert.equal(await search.inputValue(), '任务 24', 'return preserves search text');
    await search.fill('无匹配关键词');
    await page.getByText('没有匹配的子代理', { exact: true }).waitFor();
    await search.fill('');
    if (mobile) await page.getByRole('button', { name: '完成，关闭子代理面板' }).click();
    else await page.getByRole('button', { name: '关闭工具面板', exact: true }).last().click();
    await list.waitFor({ state: 'hidden' });
    await entry.click();
    await list.waitFor({ state: 'visible' });
    if (!mobile && spec.width === 1440) {
      await page.getByRole('tab', { name: /另一主 Agent/ }).click();
      await list.getByRole('button', { name: /^另一主 Agent 的子代理/ }).waitFor();
      assert.equal(await list.locator('.subagent-list-row').count(), 1, 'switching the parent scopes the list');
      await page.getByRole('tab', { name: /Claude：主 Agent|Claude Code：主 Agent/ }).click();
      await list.getByRole('button', { name: /^检查任务 01/ }).waitFor();
      await list.getByRole('button', { name: /^检查任务 01/ }).click();
      await page.locator('.subagent-detail').waitFor();
      assert.ok(socket, 'the fixture websocket should connect');
      socket.send(JSON.stringify({ seq: 2, type: 'remove', entity: 'agents', id: children[0].id }));
      await list.waitFor({ state: 'visible' });
      assert.equal(await list.locator('.subagent-list-row').count(), 23, 'removed selection returns to remaining agents');
    }
    console.log(`${spec.name}: avatar, 24 rows, wheel scroll, last-row detail, return position, search, close/reopen passed`);
    await page.close();
  }
  assert.deepEqual(errors, [], 'the real App should have no browser errors');
  console.log(`Screenshots: ${shots}`);
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
}
