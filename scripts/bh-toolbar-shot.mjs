import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const result = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { LiveBrowser } from './src/components/LiveBrowser';
      const project = { id: 'p', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' };
      const panel = { id: 'panel', projectId: 'p', title: 'Panel', branch: '', createdAt: '', updatedAt: '' };
      window.fetch = async () => new Response(JSON.stringify({ ticket: 'ticket-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      class MockSocket {
        static OPEN = 1;
        constructor() { this.readyState = 0; window.__sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0); }
        send(data) { window.__sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; }
      }
      window.__sockets = [];
      window.__sent = [];
      window.WebSocket = MockSocket;
      const ui = { toolOpen: true, toolTab: 'browser', toolWidth: 420, selectedFile: '', browserUrl: 'https://10.222.0.10:5001/cgi-bin/', viewport: '768x1024', zoom: 50 };
      const mobile = window.__mobile === true;
      document.getElementById('root').style.width = (window.__rootWidth || window.innerWidth) + 'px';
      createRoot(document.getElementById('root')).render(<LiveBrowser project={project} panel={panel} ui={ui} onUi={() => {}} mobile={mobile} />);
      setTimeout(() => {
        const socket = window.__sockets[0];
        const emit = message => socket.onmessage?.({ data: JSON.stringify(message) });
        emit({ type: 'ready', url: 'https://10.222.0.10:5001/cgi-bin/', title: 'QNAP', viewport: { width: 768, height: 1024 }, canGoBack: false, canGoForward: false });
        emit({ type: 'state', status: 'idle' });
        emit({ type: 'pages', pages: [
          { id: 'main', title: 'QNAP', url: 'https://10.222.0.10:5001/cgi-bin/' },
          { id: 'w1', title: '登录', url: 'https://10.222.0.10:5001/login' },
        ], activeId: 'main' });
      }, 120);
    `,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
});
const css = readFileSync('src/styles.css', 'utf8') + readFileSync('src/components/tools.css', 'utf8') + readFileSync('src/components/notices.css', 'utf8');
const server = createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<style>:root{--ui-text-scale:1}html,body{margin:0;height:100%;background:#f6f6f3;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}#root{height:100%;display:flex;flex-direction:column}${css}</style><div id="root"></div><script>${result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const browser = await chromium.launch({ headless: true });
try {
  for (const [name, width, height, rootWidth, mobile] of [['desktop', 900, 520, 768, false], ['narrow', 900, 520, 420, false], ['mobile', 390, 640, 390, true]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.addInitScript(value => { window.__mobile = value.mobile; window.__rootWidth = value.rootWidth; }, { mobile, rootWidth });
    await page.goto(`http://127.0.0.1:${port}`);
    await page.waitForTimeout(700);
    await page.locator('#root').screenshot({ path: `/tmp/bh-toolbar-${name}.png` });
    console.log(name, 'saved');
    await page.close();
  }
} finally { await browser.close(); server.close(); }
