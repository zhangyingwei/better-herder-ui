import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

// Render the actual Tools integration with fixture data; no server or live sessions.
test('subagent navigation preserves list context and isolates parents and panels', { timeout: 45_000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { Tools } from './src/components/Tools';
        import { SubagentList } from './src/components/SubagentList';
        const root = createRoot(document.getElementById('root'));
        const parent = { id: 'parent', panelId: 'panel', parentAgentId: null, kind: 'claude', name: 'Parent', status: 'running', model: '', reasoning: '' };
        const children = Array.from({length: 24}, (_, index) => ({ ...parent, id: 'child-' + String(index).padStart(2, '0'), parentAgentId: 'parent', name: '检查子代理名称在窄面板中的多行展示与返回位置 Task ' + index, status: ['running', 'done', 'queued', 'error'][index % 4] }));
        window.fixture = {
          project: { id: 'project', name: 'Project', path: '/tmp/fixture', createdAt: '', browserUrl: '' },
          panel: { id: 'panel', projectId: 'project', title: 'Session', branch: '', createdAt: '', updatedAt: '' },
          agent: parent, agents: [parent, ...children], messages: [], runs: [], backgroundTasks: [],
          ui: { activeAgentId: 'parent', toolOpen: true, toolTab: 'subagents', toolWidth: 320, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 },
          onUi: () => {}, onClose: () => {}, onOpenFile: () => {}, mobile: false,
        };
        window.update = patch => { Object.assign(window.fixture, patch); flushSync(() => root.render(<Tools {...window.fixture} />)); };
        window.update({});
        window.listFixture = {agents: children, onSelect: id => window.renderList({active: false, lastViewedId: id})};
        window.renderList = patch => {
          Object.assign(window.listFixture, patch);
          flushSync(() => root.render(<div className="subagent-sheet"><header><h2>子代理</h2></header><div className="subagent-sheet-body"><SubagentList {...window.listFixture} /></div></div>));
        };
      `,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    external: ['./PdfPreview'], loader: { '.css': 'empty' },
  });
  const css = ['src/ui/tokens.css', 'src/components/tools.css', 'src/components/subagent-browser.css', 'src/components/subagents.css'].map(path => {
    const file = new URL(`../${path}`, import.meta.url);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  }).join('\n');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    page.setDefaultTimeout(3000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<style>${css}html,body{margin:0}#root{width:320px;height:680px}</style><div id="root"></div>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const search = page.getByRole('searchbox', { name: '搜索子代理' });
    assert.equal(await search.count(), 1, 'desktop opens the searchable list');
    const rows = page.locator('.subagent-list-row');
    assert.equal(await rows.count(), 24);
    assert.match(await page.locator('.subagent-list-summary').innerText(), /共 24 个.*6 个进行中/);
    assert.equal(await page.locator('.subagent-detail').count(), 0);
    assert.equal(await page.locator('#root').evaluate(el => el.scrollWidth <= el.clientWidth), true, '320px rail has no horizontal overflow');

    const finalRow = rows.last();
    await finalRow.scrollIntoViewIfNeeded();
    const scrollTop = await page.locator('.subagent-list-scroll').evaluate(el => el.scrollTop);
    assert.ok(scrollTop > 0, '24 long names scroll vertically');
    await finalRow.focus();
    await page.keyboard.press('Enter');
    const back = page.getByRole('button', { name: '返回子代理列表' });
    await back.waitFor();
    assert.equal(await back.evaluate(el => el === document.activeElement), true, 'opening detail hands focus to the fixed back action');
    assert.equal(await search.isVisible(), false);
    await page.evaluate(`window.update({agents: window.fixture.agents.map(a => a.id === 'child-23' ? {...a, status: 'done'} : a)})`);
    assert.match(await page.locator('.tools-agent-heading').innerText(), /Task 23/);
    await back.click();
    assert.equal(await finalRow.evaluate(el => el === document.activeElement), true, 'return focuses the original row');
    assert.equal(await page.locator('.subagent-list-scroll').evaluate(el => el.scrollTop), scrollTop, 'return restores list scroll');
    assert.match(await finalRow.innerText(), /上次查看/);

    await search.fill('Task 2');
    assert.equal(await rows.count(), 5);
    await page.evaluate(`window.update({agents: window.fixture.agents.map(a => ({...a, status: 'running'}))})`);
    assert.equal(await search.evaluate(el => el === document.activeElement), true, 'live updates preserve search focus');
    assert.deepEqual(await rows.locator('.subagent-list-name').allTextContents(), [2, 20, 21, 22, 23].map(i => '检查子代理名称在窄面板中的多行展示与返回位置 Task ' + i), 'status updates do not reorder rows');
    await rows.last().click();
    await back.click();
    assert.equal(await search.inputValue(), 'Task 2');
    await rows.last().click();
    await page.evaluate('window.update({subagentListRequest: 1})');
    assert.equal(await search.isVisible(), true, 'an explicit request returns to the list');
    await rows.last().click();
    await page.evaluate('window.update({subagentListRequest: 2})');
    assert.equal(await search.isVisible(), true, 'repeated requests also return to the list');
    await rows.last().click();
    await page.evaluate(`window.update({agents: window.fixture.agents.filter(a => a.id !== 'child-23')})`);
    assert.equal(await search.isVisible(), true, 'removing the selected child returns to the list');
    assert.equal(await search.evaluate(el => el === document.activeElement), true, 'missing original row falls back to search');
    await page.evaluate(`window.update({agents: [...window.fixture.agents, {...window.fixture.agents[1], id: 'child-23'}]})`);
    assert.equal(await page.locator('.subagent-detail').count(), 0, 'a disappearing child cannot reopen itself on reappearance');
    await search.fill('no matches');
    assert.equal(await rows.count(), 0);
    await page.getByText('没有匹配的子代理', { exact: true }).waitFor();
    await search.fill('Task');
    await rows.first().click();
    await page.evaluate(`window.update({agent: {...window.fixture.agent, id: 'other'}, agents: window.fixture.agents.map(a => ({...a, parentAgentId: a.parentAgentId ? 'other' : null}))})`);
    assert.equal(await search.inputValue(), '', 'changing parent resets query');
    assert.equal(await page.locator('.subagent-detail').count(), 0, 'new parent starts at list');
    await search.fill('Task');
    await rows.first().click();
    await page.evaluate(`window.update({panel: {...window.fixture.panel, id: 'other-panel'}})`);
    assert.equal(await search.inputValue(), '', 'changing panel resets query');
    assert.equal(await page.locator('.subagent-detail').count(), 0, 'new panel starts at list');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#root').evaluate(el => { el.style.width = '390px'; });
    assert.equal(await page.locator('#root').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'shared list fits a 390px mobile host');
    assert.ok(await rows.first().evaluate(el => el.getBoundingClientRect().height >= 44), 'phone rows have touch targets');
    await page.evaluate('window.update({agents: []})');
    await page.getByText('还没有子代理', { exact: true }).waitFor();
    await page.evaluate('window.renderList({})');
    assert.equal(await search.isVisible(), true, 'shared list is active by default without a Tools host');
    await search.fill('Task');
    await page.evaluate(`document.querySelector('.subagent-list-scroll').scrollTop = 500; window.renderList({active: false})`);
    assert.equal(await search.isVisible(), false);
    await page.evaluate('window.renderList({active: true})');
    assert.equal(await search.inputValue(), 'Task');
    assert.equal(await page.locator('.subagent-list-scroll').evaluate(el => el.scrollTop), 500, 'external active toggles preserve scroll before the scroll event fires');
    await rows.last().click();
    await page.evaluate('window.renderList({active: true})');
    assert.equal(await rows.last().evaluate(el => el === document.activeElement), true, 'standalone phone list restores row focus');
    assert.equal(await page.locator('.subagent-sheet-body').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'list fits the actual sheet body');
    assert.deepEqual(errors, [], 'navigation has no browser errors');
  } finally { await browser.close(); }
});
