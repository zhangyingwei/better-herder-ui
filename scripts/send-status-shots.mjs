// Visual check for the delivery status beside outgoing bubbles (desktop + phone).
// Run with: node scripts/send-status-shots.mjs
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'send-status');
mkdirSync(outDir, { recursive: true });

const state = {
  agent: { id: 'a', panelId: 'p', parentAgentId: null, kind: 'claude', name: 'Claude Code', status: 'idle', model: 'opus', reasoning: 'high' },
  messages: [
    { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '2026-10-30T13:00:00.000Z', blocks: [{ type: 'text', text: '帮我把设置页的文字大小抽成公共配置。' }] },
    { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '2026-10-30T13:00:02.000Z', blocks: [{ type: 'text', text: '已经改好了：新增 `text-size.ts`，对话和工作台分别读取自己的缩放值，修改后立即生效。' }] },
    { id: 'pending:send-1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '2026-10-30T13:00:04.000Z', pendingId: 'send-1', delivery: 'sending', blocks: [{ type: 'text', text: '再把手机端的字号也一起对齐。' }] },
    { id: 'pending:send-2', agentId: 'a', panelId: 'p', role: 'user', createdAt: '2026-10-30T13:00:05.000Z', pendingId: 'send-2', delivery: 'error', deliveryError: '网络中断', blocks: [{ type: 'text', text: '顺便检查一下设置页的说明文案。' }] },
  ],
  runs: [],
  draft: { text: '', contexts: [] },
  connected: true,
  keepKeyboardOpen: true,
  pending: [],
  suggestionsDismissed: true,
};

const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Conversation } from './src/components/Conversation';
      const state = ${JSON.stringify(state)};
      Object.assign(state, {
        onDraft: () => {}, onSend: async () => {}, onUploadFile: async () => '',
        onStop: async () => {}, onRetry: async () => {}, onAnswer: async () => {},
        onPendingSend: async () => {}, onPendingDiscard: async () => {},
        onConfigure: async () => {}, onOpenFile: () => {},
        searchFiles: async () => [], listProjectFiles: async () => [],
        onDismissSuggestions: () => {},
      });
      createRoot(document.getElementById('root')).render(React.createElement(Conversation, state));
    `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
});

const css = readFileSync(join(root, 'src/components/conversation.css'), 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{--cv-text-scale:1}html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}body{background:#fff}${css}</style>
</head><body><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  async function shot(name, width, height, prepare) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator('article[data-message-id="pending:send-2"]').waitFor();
    if (prepare) await prepare(page);
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    await page.close();
  }

  await shot('desktop', 1180, 760);
  await shot('desktop-menu', 1180, 760, async page => {
    await page.locator('.cv-send-failed').click();
    await page.locator('.cv-send-menu').waitFor();
  });
  await shot('phone', 390, 844);
  await shot('phone-sheet', 390, 844, async page => {
    await page.locator('.cv-send-failed').click();
    const sheet = page.locator('.cv-action-sheet');
    await sheet.waitFor();
    await sheet.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  });
  console.log('shots:', outDir);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
