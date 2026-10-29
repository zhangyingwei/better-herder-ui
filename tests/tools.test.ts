import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ToolsProps } from '../src/components/Tools.js';

const filename = fileURLToPath(new URL('../src/components/Tools.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', './PdfPreview'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function props(patch: Partial<ToolsProps> = {}): ToolsProps {
  return {
    project: { id: 'project', name: 'Project', path: '/tmp/project', createdAt: '', browserUrl: '' },
    panel: { id: 'panel', projectId: 'project', title: 'Session', branch: '', createdAt: '', updatedAt: '' },
    agent: { id: 'parent', panelId: 'panel', parentAgentId: null, kind: 'claude', name: 'Claude Code', status: 'running', model: 'sonnet', reasoning: 'high' },
    agents: [
      { id: 'parent', panelId: 'panel', parentAgentId: null, kind: 'claude', name: 'Claude Code', status: 'running', model: 'sonnet', reasoning: 'high' },
      { id: 'child', panelId: 'panel', parentAgentId: 'parent', kind: 'claude', name: 'Explore the codebase', status: 'running', model: 'sonnet', reasoning: 'high' },
    ],
    messages: [{
      id: 'message', panelId: 'panel', agentId: 'child', role: 'assistant', createdAt: '',
      blocks: [
        { type: 'text', text: '正在检查入口。' },
        { type: 'tool', id: 't1', name: 'Bash', target: 'npm test', status: 'done' },
        { type: 'tool', id: 't2', name: 'Edit', target: 'src/components/Tools.tsx', status: 'done' },
        { type: 'tool', id: 't3', name: 'MultiEdit', target: 'src/components/Conversation.tsx', status: 'done' },
        { type: 'tool', id: 't4', name: 'Write', target: 'src/new-file.ts', status: 'done' },
        { type: 'tool', id: 't5', name: 'Read', target: 'src/App.tsx', status: 'done' },
        { type: 'tool', id: 't6', name: 'Grep', target: 'useEffect', status: 'done' },
        { type: 'text', text: '检查完成。' },
      ],
    }],
    runs: [],
    ui: { activeAgentId: 'parent', toolOpen: true, toolTab: 'subagents', toolWidth: 420, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 },
    onUi: () => {}, onClose: () => {}, onOpenFile: () => {}, mobile: false,
    ...patch,
  };
}

function render(patch: Partial<ToolsProps> = {}) {
  assert.equal(typeof compiled.exports.Tools, 'function', 'Tools must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.Tools, props(patch)));
}

test('non-command, non-edit tool calls collapse into one closed group per run', () => {
  const html = render();
  assert.match(html, /<details class="tools-tool-group">/);
  assert.doesNotMatch(html, /<details class="tools-tool-group" open/);
  assert.doesNotMatch(html, /<details class="tools-tool-line" open/);
  assert.match(html, /<strong>工具调用<\/strong><span class="tools-tool-count">2<\/span>/);
  assert.match(html, /Read · Grep/);
  assert.match(html, /已完成/);
  assert.match(html, /正在检查入口。|检查完成。/);
});

test('Bash and edit tools stay visible as one truncated line with a full-text disclosure', () => {
  const html = render();
  assert.equal((html.match(/<details class="tools-tool-line">/g) ?? []).length, 4);
  assert.match(html, /<strong>Bash<\/strong><code title="npm test">npm test<\/code>/);
  assert.match(html, /<strong>Edit<\/strong><code title="src\/components\/Tools\.tsx">/);
  assert.match(html, /<strong>MultiEdit<\/strong><code title="src\/components\/Conversation\.tsx">/);
  assert.match(html, /<strong>Write<\/strong><code title="src\/new-file\.ts">/);
  assert.match(html, /<pre>npm test<\/pre>/);
  assert.match(html, /<pre>src\/components\/Tools\.tsx<\/pre>/);
  assert.match(html, /<pre>src\/new-file\.ts<\/pre>/);
});

test('expanded tool rows keep their targets and statuses', () => {
  const html = render();
  const body = html.slice(html.indexOf('tools-tool-group-body'));
  assert.doesNotMatch(body, /npm test/, 'Bash lives outside the group');
  assert.match(body, /src\/App\.tsx/);
  assert.match(body, /useEffect/);
  assert.match(html, /<pre>npm test<\/pre>/);
});

test('tools separated by text form independent groups', () => {
  const html = render({
    messages: [{
      id: 'message', panelId: 'panel', agentId: 'child', role: 'assistant', createdAt: '',
      blocks: [
        { type: 'tool', id: 'a', name: 'Bash', target: 'one', status: 'done' },
        { type: 'text', text: '中间说明。' },
        { type: 'tool', id: 'b', name: 'Read', target: 'two', status: 'running' },
      ],
    }],
  });
  assert.equal((html.match(/class="tools-tool-group"/g) ?? []).length, 1);
  assert.equal((html.match(/class="tools-tool-line"/g) ?? []).length, 1);
  assert.match(html, /tools-tool-group-status is-running/);
});

test('multi-line Bash commands expand to the complete script', () => {
  const html = render({
    messages: [{
      id: 'message', panelId: 'panel', agentId: 'child', role: 'assistant', createdAt: '',
      blocks: [{ type: 'tool', id: 'script', name: 'Bash', target: 'set -e\nnpm test\nnpm run build', status: 'done' }],
    }],
  });
  assert.match(html, /<details class="tools-tool-line">/);
  assert.match(html, /<pre>set -e\nnpm test\nnpm run build<\/pre>/);
  assert.doesNotMatch(html, /<details class="tools-tool-group"/);
});

test('messages without tool calls render without a group', () => {
  const html = render({
    messages: [{ id: 'message', panelId: 'panel', agentId: 'child', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: '只有文字。' }] }],
  });
  assert.doesNotMatch(html, /tools-tool-group/);
  assert.match(html, /只有文字。/);
});

test('assistant messages do not repeat the subagent role header', () => {
  const html = render();
  assert.doesNotMatch(html, /tools-message-heading/);
});

test('task and system messages keep their role header', () => {
  const html = render({
    messages: [
      { id: 'user', panelId: 'panel', agentId: 'child', role: 'user', createdAt: '2026-10-28T10:00:00.000Z', blocks: [{ type: 'text', text: '任务内容。' }] },
      { id: 'system', panelId: 'panel', agentId: 'child', role: 'system', createdAt: '2026-10-28T10:01:00.000Z', blocks: [{ type: 'text', text: '系统内容。' }] },
    ],
  });
  assert.match(html, /tools-message-heading"><span>任务<\/span>/);
  assert.match(html, /tools-message-heading"><span>系统<\/span>/);
});

test('desktop keeps the subagents tab in the tools rail', () => {
  const html = render();
  assert.match(html, />子代理/, 'desktop still needs the rail tab for subagent progress');
  assert.match(html, /aria-selected="true"[^>]*>子代理/);
});

test('phones reach subagents from the header stack, so the rail drops the tab', () => {
  const html = render({ mobile: true });
  assert.doesNotMatch(html, />子代理/, 'the phone rail must not offer a second subagent entry');
  assert.match(html, />浏览器/);
  assert.match(html, />文件/);
  // A tab saved on desktop is not offered after rotating to a phone layout.
  assert.match(html, /aria-selected="true"[^>]*>浏览器/, 'an unavailable saved tab falls back to the browser');
});
