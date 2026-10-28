import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright';
import type { ConversationProps } from '../src/components/Conversation.js';

const filename = fileURLToPath(new URL('../src/components/Conversation.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function props(patch: Partial<ConversationProps> = {}): ConversationProps {
  return {
    agent: { id: 'a', panelId: 'p', parentAgentId: null, kind: 'codex', name: 'Codex', status: 'idle', model: 'model-a', reasoning: 'high' },
    messages: [], runs: [], draft: { text: '', contexts: [] }, connected: true,
    onDraft: () => {}, onSend: async () => {}, onStop: async () => {}, onRetry: async () => {}, onAnswer: async () => {},
    pending: [], onPendingSend: async () => {}, onPendingDiscard: async () => {},
    onConfigure: () => {}, onOpenFile: () => {}, searchFiles: async () => [],
    suggestionsDismissed: false, onDismissSuggestions: () => {}, ...patch,
  };
}

function render(patch: Partial<ConversationProps> = {}) {
  assert.equal(typeof compiled.exports.Conversation, 'function', 'Conversation must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.Conversation, props(patch)));
}

test('Markdown renders code and emphasis while blocking executable HTML and URLs', () => {
  const html = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
    { type: 'text', text: '**safe**\n\n```ts\nconst x = 1;\n```\n\n<script>alert(1)</script>\n\n[bad](javascript:alert%281%29)\n\n[good](https://example.com)' },
  ] }] });
  assert.match(html, /<strong>safe<\/strong>/);
  assert.match(html, /<pre><code class="language-ts">/);
  assert.doesNotMatch(html, /<script|href="javascript:|onclick=/i);
  assert.match(html, /rel="noopener noreferrer"/);
});

test('only the selected agent messages and runs are rendered', () => {
  const html = render({ messages: [{ id: 'other', agentId: 'b', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'OTHER_AGENT_SECRET' }] }] });
  assert.doesNotMatch(html, /OTHER_AGENT_SECRET/);
  assert.match(html, /从这里开始/);
});

test('empty, offline, and unavailable composers cannot send', () => {
  assert.match(render(), /aria-label="发送消息"[^>]*disabled/);
  assert.match(render({ draft: { text: 'hello', contexts: [] }, connected: false }), /aria-label="发送消息"[^>]*disabled/);
  assert.match(render({ draft: { text: 'hello', contexts: [] }, capability: { kind: 'codex', name: 'Codex', available: false, reason: '未配置', models: [], reasoning: [], commands: [], supportsSubagents: false } }), /aria-label="发送消息"[^>]*disabled/);
  assert.doesNotMatch(render({ draft: { text: 'hello', contexts: [] } }), /aria-label="发送消息"[^>]*disabled/);
});

test('configuration selectors follow capabilities and draft contexts can be removed', () => {
  const html = render({ draft: { text: '', contexts: ['src/main.ts'] }, capability: { kind: 'codex', name: 'Codex', available: true, models: [{ id: 'model-a', name: 'Model A' }], reasoning: ['high'], commands: [], supportsSubagents: false } });
  assert.match(html, /aria-label="模型"/);
  assert.match(html, /aria-label="思考强度"/);
  assert.match(html, /aria-label="移除 src\/main.ts"/);
  assert.doesNotMatch(render(), /aria-label="模型"|aria-label="思考强度"/);
});

test('synthetic Herdr runs keep the stop control without a run card', () => {
  const run = { id: 'herdr-run', panelId: 'p', agentId: 'a', status: 'running' as const, steps: [{ id: 'herdr', label: 'Herdr 正在工作', status: 'running' as const }], startedAt: '', requestId: '', prompt: '', contexts: [], userMessageId: '' };
  const html = render({ runs: [run] });
  assert.doesNotMatch(html, /Herdr 正在工作/);
  assert.doesNotMatch(html, /aria-label="运行状态"/);
  assert.match(html, /aria-label="停止生成"/);
  assert.match(html, /cv-running-dock/);
  assert.match(html, /正在进行中/);
  assert.doesNotMatch(html.slice(html.indexOf('cv-composer-area')), /aria-label="停止生成"/);
  assert.doesNotMatch(render(), /cv-running-dock/);
});

test('runs show errors and retry controls, while active runs offer stop', () => {
  const run = { id: 'r', panelId: 'p', agentId: 'a', status: 'error' as const, steps: [{ id: 's', label: '读取文件', status: 'done' as const }], startedAt: '', requestId: 'request', prompt: 'hello', contexts: [], userMessageId: 'm', error: 'connection failed' };
  const html = render({ runs: [run] });
  assert.match(html, /connection failed/);
  assert.match(html, /读取文件/);
  assert.match(html, /重试/);
  assert.match(render({ runs: [{ ...run, status: 'running', error: undefined }] }), /停止/);
});

test('a busy Agent still allows sending and shows queued messages', () => {
  const agent = { ...props().agent, status: 'running' as const };
  const html = render({ agent, draft: { text: 'next', contexts: [] } });
  assert.doesNotMatch(html, /aria-label="发送消息"[^>]*disabled/);
  assert.match(html, /新消息会排队/);
  const queued = render({ agent, pending: [{ id: 'q', agentId: 'a', panelId: 'p', text: 'later please', contexts: [], state: 'queued', createdAt: '' }] });
  assert.match(queued, /later please/);
  assert.match(queued, /等待下一轮/);
  assert.match(queued, /立即发送/);
});

test('a blocked Agent shows the terminal question and answer controls', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, readOnlyReason: 'Agent 正在等待审批或回答，请在下方直接处理。', pendingInput: { text: 'Do you want to proceed?\n  1. Yes\n  2. No' } };
  const html = render({ agent });
  assert.match(html, /正在等待你的回答/);
  assert.match(html, /Do you want to proceed\?/);
  assert.match(html, /aria-label="快捷回答"/);
  assert.match(html, /aria-label="回答内容"/);
  assert.match(html, /发送回答/);
  assert.doesNotMatch(render(), /aria-label="快捷回答"/);
});

test('a pending question renders its options for direct answering', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { questions: [{ header: 'Route', question: 'Pick a path', options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }] }], callId: 'ask' } };
  const html = render({ agent });
  assert.match(html, /Pick a path/);
  assert.match(html, /1\. Fast/);
  assert.match(html, /Shortest/);
  assert.match(html, /2\. Safe/);
  assert.doesNotMatch(html, /aria-label="快捷回答"/);
});

test('tool, thinking, and changed file blocks keep their content', () => {
  const html = render({ messages: [{ id: 'm', panelId: 'p', agentId: 'a', role: 'assistant', createdAt: '', blocks: [
    { type: 'tool', name: 'Read', target: 'src/main.ts', status: 'done' },
    { type: 'thinking', text: '先检查类型', seconds: 3 },
    { type: 'file', path: 'src/main.ts', added: 4, removed: 2, applied: true },
  ] }] });
  for (const text of ['Read', '先检查类型', 'src/main.ts', '+4', '−2', '已应用']) assert.ok(html.includes(text), text);
});

test('file mentions use the caret and do not mistake an email for a file', () => {
  assert.equal(typeof compiled.exports.getComposerToken, 'function');
  const parse = compiled.exports.getComposerToken;
  assert.deepEqual(parse('查看 @src/mai 后续', 11), { kind: 'file', query: 'src/mai', start: 3, end: 11 });
  assert.equal(parse('hello@example.com', 17), null);
  assert.deepEqual(parse('/com', 4), { kind: 'command', query: 'com', start: 0, end: 4 });
  assert.equal(parse('说明 /com', 7), null);
});

test('slash suggestions contain only valid capability commands', () => {
  assert.equal(typeof compiled.exports.getCommandSuggestions, 'function');
  const commands = [{ name: '/compact', description: '压缩上下文' }, { name: 'help', description: '帮助' }, { name: 'bad command', description: '忽略' }];
  assert.deepEqual(compiled.exports.getCommandSuggestions(commands, 'co'), [{ name: '/compact', description: '压缩上下文' }]);
  assert.equal(compiled.exports.getCommandSuggestions(commands, 'unknown').length, 0);
  assert.equal(compiled.exports.getCommandSuggestions(commands, '').length, 2);
});

test('short conversations keep every message without virtual row wrappers', () => {
  const messages = Array.from({ length: 100 }, (_, index) => ({ id: `m-${index}`, panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: `message ${index}` }] }));
  const html = render({ messages });
  assert.equal((html.match(/class="cv-message cv-message-user"/g) ?? []).length, 100);
  assert.doesNotMatch(html, /data-virtualized="true"|class="cv-virtual-row"/);
});

test('10000 messages use a bounded virtual window and retain the newest run', () => {
  const messages = Array.from({ length: 10000 }, (_, index) => ({ id: `m-${index}`, panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: `message ${index}` }] }));
  const html = render({ messages, runs: [{ id: 'latest-run', panelId: 'p', agentId: 'a', status: 'running', steps: [{ id: 'step', label: '最新运行步骤', status: 'running' }], startedAt: '', requestId: 'request', prompt: '', contexts: [], userMessageId: 'm-9999' }] });
  assert.match(html, /data-virtualized="true"/);
  assert.ok((html.match(/class="cv-virtual-row"/g) ?? []).length < 40);
  assert.match(html, /data-message-id="m-9999"/);
  assert.match(html, /最新运行步骤/);
});

test('default reasoning retains its label and no agent switch autofocus is introduced', () => {
  const html = render({ agent: { ...props().agent, reasoning: '' }, capability: { kind: 'codex', name: 'Codex', available: true, models: [], reasoning: ['', 'high'], commands: [], supportsSubagents: false } });
  assert.match(html, />默认思考强度<\/option>/);
  assert.doesNotMatch(html, /autofocus/i);
});

test('Markdown local links become preview buttons while web and mail links remain external', () => {
  const html = render({ messages: [{ id: 'links', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
    { type: 'text', text: '[absolute](/Users/me/project/file.ts:12) [relative](src/main.ts#L12) [readme](./README.md) [bare](README.md:12) [web](https://example.com/src/main.ts) [mail](mailto:hello@example.com)' },
  ] }] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /href="(?:\/Users|src\/|\.\/README|README)/);
  assert.match(html, /href="https:\/\/example.com\/src\/main.ts"/);
  assert.match(html, /href="mailto:hello@example.com"/);
});

test('local file URLs link in Markdown, prose, inline code and user text without native file navigation', () => {
  const html = render({ messages: [
    { id: 'file-url', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: '[file](file:///Users/me/project/file.ts:12) file:///Users/me/project/file.ts `file:///Users/me/project/file.ts#L12` [remote](file://remote-host/etc/file.ts)' }] },
    { id: 'user-url', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'file://localhost/Users/me/project/file.ts' }] },
  ] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /href="file:/);
});

test('root files and explicit unknown or extensionless Markdown links open previews', () => {
  const html = render({ messages: [{ id: 'root-files', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{
    type: 'text', text: 'foo.png `sample.ts` [image](image.png) [unknown](unknown.bin) [docker](Dockerfile) [extensionless](BUILD) unknown.bin [web](https://domain.com) [mail](mailto:a@example.com)',
  }] }] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 6);
  assert.doesNotMatch(html, /href="(?:image\.png|unknown\.bin|Dockerfile|BUILD)"/);
  assert.match(html, /href="https:\/\/domain.com"/);
  assert.match(html, /href="mailto:a@example.com"/);
});

test('plain messages and inline code link files without changing fenced code or shell tool commands', () => {
  const html = render({ messages: [
    { id: 'user-path', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '查看 src/main.ts 和 https://example.com/src/main.ts' }] },
    { id: 'assistant-path', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
      { type: 'text', text: '查看 src/main.ts 和 `./README.md`\n\n```\ncat src/main.ts\n```\n\n[code label `src/main.ts`](https://example.com)' },
      { type: 'tool', name: 'Read', target: 'src/main.ts', status: 'done' },
      { type: 'tool', name: 'Shell', target: 'cat src/main.ts', status: 'done' },
      { type: 'tool', name: 'exec_command', target: '/usr/bin/cat src/main.ts', status: 'done' },
    ] },
  ] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.match(html, /<pre><code>cat src\/main.ts\n<\/code><\/pre>/);
  assert.match(html, /<code title="cat src\/main.ts">cat src\/main.ts<\/code>/);
  assert.doesNotMatch(html, /<a[^>]*>[^<]*<button/);
});

test('only the current assistant response has a streaming cursor and initial history has no entrance', () => {
  const messages = ['old', 'new'].map(id => ({ id, runId: id, agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text: id }] }));
  const run = { id: 'new', panelId: 'p', agentId: 'a', status: 'running' as const, steps: [], startedAt: '', requestId: 'request', prompt: '', contexts: [], userMessageId: 'user' };
  const html = render({ messages, runs: [run] });
  assert.equal((html.match(/cv-message-streaming/g) ?? []).length, 1);
  assert.match(html, /cv-run-pulse/);
  assert.doesNotMatch(html, /cv-message-enter/);
  assert.doesNotMatch(render({ messages }), /cv-message-streaming/);
});

test('native file callbacks, one-time entrance, scroll intent, IME and reduced motion stay intact', { timeout: 30000 }, async () => {
  const bundle = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Conversation } from './src/components/Conversation';
      const root = createRoot(document.getElementById('root'));
      const state = ${JSON.stringify(props())};
      const qa = window.qa = { opened: [], sent: 0, entrances: {}, measurements: {}, update(patch) { Object.assign(state, patch); render(); }, append(message) { qa.update({ messages: [...state.messages, message] }); } };
      Object.assign(state, {
        onDraft: draft => qa.update({ draft }), onSend: async () => { qa.sent++; qa.update({ draft: { text: '', contexts: [] } }); },
        onStop: async () => {}, onRetry: async () => {}, onConfigure: () => {}, onOpenFile: path => qa.opened.push(path),
        searchFiles: async () => [], onDismissSuggestions: () => {},
      });
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'conversation-enter') {
          const id = event.target.dataset.messageId;
          qa.entrances[id] = (qa.entrances[id] || 0) + 1;
          const row = event.target.closest('.cv-virtual-row');
          const scroller = document.querySelector('.cv-scroll');
          if (row) qa.measurements[id] = { transform: row.style.transform, height: row.offsetHeight, scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop };
        }
      });
      function render() { root.render(<Conversation {...state} />); }
      render();
    `, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const css = readFileSync(new URL('../src/components/conversation.css', import.meta.url), 'utf8');
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('textarea').waitFor();
    await page.evaluate(`window.qa.update({ messages: [{ id: 'new', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: '[absolute](/Users/me/project/file.ts:12) [line](src/main.ts#L12) [readme](./README.md) [image](image.png) [unknown](unknown.bin) [docker](Dockerfile) [extensionless](BUILD) foo.png 查看 src/main.ts [web](https://example.com/src/main.ts) [mail](mailto:a@example.com)' }] }] })`);
    await page.waitForFunction(`window.qa.entrances.new === 1`);
    for (const label of ['absolute', 'line', 'readme', 'image', 'unknown', 'docker', 'extensionless', 'foo.png']) await page.getByRole('button', { name: label, exact: true }).click();
    assert.deepEqual(await page.evaluate('window.qa.opened'), ['/Users/me/project/file.ts:12', 'src/main.ts#L12', './README.md', 'image.png', 'unknown.bin', 'Dockerfile', 'BUILD', 'foo.png']);
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(await page.getByRole('link', { name: 'web', exact: true }).getAttribute('href'), 'https://example.com/src/main.ts');
    assert.equal(await page.getByRole('link', { name: 'mail', exact: true }).getAttribute('href'), 'mailto:a@example.com');
    await page.evaluate(`for (let index = 0; index < 8; index++) window.qa.update({ messages: [{ id: 'new', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'stream token ' + index }] }] })`);
    await page.getByText('stream token 7').waitFor();
    assert.equal(await page.evaluate('window.qa.entrances.new'), 1);
    await page.locator('textarea').fill('hello');
    await page.locator('textarea').dispatchEvent('compositionstart');
    await page.locator('textarea').press('Enter');
    assert.equal(await page.evaluate('window.qa.sent'), 0);
    await page.locator('textarea').dispatchEvent('compositionend');
    await page.locator('textarea').press('Enter');
    await page.waitForFunction('window.qa.sent === 1');
    await page.evaluate(`window.qa.update({ messages: Array.from({ length: 10000 }, (_, i) => ({ id: 'history-' + i, agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'history ' + i }] })) })`);
    await page.locator('.cv-scroll[data-virtualized=true]').waitFor();
    assert.ok(await page.locator('.cv-virtual-row').count() < 40);
    await page.evaluate(`document.querySelector('.cv-scroll').scrollTop = 0`);
    await page.locator('.cv-latest').waitFor();
    await page.evaluate(`window.qa.update({ messages: [...Array.from({ length: 10000 }, (_, i) => ({ id: 'history-' + i, agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'history ' + i }] })), { id: 'offscreen', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', runId: 'r', blocks: [{ type: 'text', text: 'last token' }] }], runs: [{ id: 'r', panelId: 'p', agentId: 'a', status: 'running', steps: [], startedAt: '', requestId: 'req', prompt: '', contexts: [], userMessageId: 'history-9999' }] })`);
    await page.waitForFunction(`document.querySelector('.cv-scroll').scrollTop < 100`);
    await page.getByRole('button', { name: '回到最新' }).click();
    await page.getByText('last token', { exact: true }).waitFor();
    assert.equal(await page.evaluate('window.qa.entrances.offscreen || 0'), 0);
    await page.evaluate(`window.qa.append({ id: 'virtual-arrival', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'virtual arrival' }] })`);
    await page.waitForFunction(`window.qa.measurements['virtual-arrival']`);
    await page.waitForFunction(`!document.querySelector('article[data-message-id="virtual-arrival"]').classList.contains('cv-message-enter')`);
    assert.deepEqual(await page.evaluate(`(() => {
      const row = document.querySelector('article[data-message-id="virtual-arrival"]').closest('.cv-virtual-row');
      const scroller = document.querySelector('.cv-scroll');
      return { transform: row.style.transform, height: row.offsetHeight, scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop };
    })()`), await page.evaluate(`window.qa.measurements['virtual-arrival']`), 'the entrance must not change virtual positioning or scroll geometry');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.cv-run-pulse').evaluate(element => getComputedStyle(element).animationName), 'none');
    assert.equal(await page.locator('.cv-message-streaming .cv-markdown p').evaluate(element => getComputedStyle(element, '::after').animationName), 'none');
    await page.evaluate(`window.qa.update({ messages: [{ id: 'reduced-arrival', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'reduced arrival' }] }], runs: [] })`);
    await page.getByText('reduced arrival', { exact: true }).waitFor();
    assert.equal(await page.locator('article[data-message-id="reduced-arrival"]').evaluate(element => element.classList.contains('cv-message-enter')), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
