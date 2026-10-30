// Visual check for the diff view inside the file preview (desktop + phone).
// Run with: node scripts/diff-preview-shots.mjs
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'diff-preview');
mkdirSync(outDir, { recursive: true });

const fileText = [
  'import { useMemo } from \'react\';',
  'import type { MessageBlock } from \'../../shared/types\';',
  '',
  'export function groupConversationBlocks(blocks: MessageBlock[], fold: boolean) {',
  '  const items = blocks.map((block, index) => ({ block, index }));',
  '  if (!fold) return items;',
  '  return items.filter(item => item.block.type === \'text\');',
  '}',
].join('\n');

const change = {
  located: true,
  added: 6,
  removed: 4,
  hunks: [
    {
      oldStart: 4,
      oldLines: 5,
      newStart: 4,
      newLines: 5,
      lines: [' export function groupConversationBlocks(blocks: MessageBlock[], fold: boolean) {', '-  const items = blocks.map((block, index) => ({ block, index }));', '-  if (!fold) return items;', '+  const items = blocks.map((block, index) => ({ block, index }));', '+  if (!fold || blocks.length < 2) return items;', '   return items.filter(item => item.block.type === \'text\');', ' }'],
    },
    {
      oldStart: 12,
      oldLines: 2,
      newStart: 12,
      newLines: 3,
      lines: ['-export function activitySummary(blocks: MessageBlock[]) {', '+export function activitySummary(blocks: MessageBlock[]) {', '+  const files = new Set<string>();', '   return blocks.length;'],
    },
  ],
};

const state = {
  project: { id: 'p', name: 'better-herder', path: root, createdAt: '2026-10-30T00:00:00.000Z', browserUrl: '' },
  path: 'src/components/Conversation.tsx',
  line: 4,
  change,
};

const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { FileViewer } from './src/components/FileViewer';
      const state = ${JSON.stringify(state)};
      globalThis.fetch = async () => ({ ok: true, json: async () => ({
        path: state.path, kind: 'text', mime: 'text/plain', size: 420, language: 'typescript', encoding: 'utf-8',
        content: ${JSON.stringify(fileText)},
      }) });
      createRoot(document.getElementById('root')).render(React.createElement('div', { className: 'modal-wide' },
        React.createElement(FileViewer, { project: state.project, path: state.path, line: state.line, change: state.change, onOpenFile: () => {} })));
    `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  // The lazy PDF preview is never rendered here; its worker URL import only exists for Vite.
  plugins: [{
    name: 'stub-pdf',
    setup(builder) {
      builder.onResolve({ filter: /\?url$/ }, args => ({ path: args.path, namespace: 'pdf-stub' }));
      builder.onResolve({ filter: /^pdfjs-dist(\/|$)/ }, args => ({ path: args.path, namespace: 'pdf-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'pdf-stub' }, () => ({ contents: 'export default ""; export const getDocument = () => ({}); export const GlobalWorkerOptions = {};', loader: 'js' }));
    },
  }],
});

const css = readFileSync(join(root, 'src/components/file-viewer.css'), 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{--ui-text-scale:1}html,body,#root{height:100%;margin:0}.modal-wide{height:100%;display:flex}body{background:#f2f2f7}${css}</style>
</head><body><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(html);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

const desktop = await browser.newPage({ viewport: { width: 980, height: 760 }, deviceScaleFactor: 2 });
await desktop.goto(url);
await desktop.waitForSelector('.file-viewer-diff');
await desktop.screenshot({ path: join(outDir, 'desktop-diff.png') });
await desktop.getByRole('button', { name: '文件', exact: true }).click();
await desktop.waitForSelector('.file-viewer-code .cm-editor');
await desktop.screenshot({ path: join(outDir, 'desktop-file.png') });

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await phone.goto(url);
await phone.waitForSelector('.file-viewer-diff');
await phone.screenshot({ path: join(outDir, 'phone-diff.png') });

await browser.close();
server.close();
console.log(outDir);
