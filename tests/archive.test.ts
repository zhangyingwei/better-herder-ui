import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ArchivedProject } from '../shared/types.js';
import { archiveMeta, archivedSessionCount, restoreOutcomeNotice } from '../src/archive.js';

const filename = fileURLToPath(new URL('../src/components/RestoreNotice.tsx', import.meta.url));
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

const NOW = Date.parse('2026-11-10T00:00:00.000Z');

function archived(patch: Partial<ArchivedProject> = {}): ArchivedProject {
  return {
    id: 'archive-1', name: 'demo', path: '/work/demo',
    archivedAt: '2026-11-09T00:00:00.000Z', sessions: 4, worktrees: [],
    ...patch,
  };
}

test('old archive records without sessionCount keep the legacy sessions count', () => {
  const item = archived({ sessions: 6, worktrees: [{ path: '/w/a', name: 'a' }, { path: '/w/b', name: 'b' }] });
  assert.equal(archivedSessionCount(item), 6);
  assert.equal(archiveMeta(item, NOW), '1 天前 · 6 个工作区 · 2 个 Worktree');
});

test('new archive records show sessionCount instead of the legacy tab count', () => {
  const item = archived({ sessions: 6, sessionCount: 2 });
  assert.equal(archivedSessionCount(item), 2);
  assert.equal(archiveMeta(item, NOW), '1 天前 · 2 个工作区');
});

test('sessionCount zero is a real count, not a missing value', () => {
  const item = archived({ sessions: 4, sessionCount: 0 });
  assert.equal(archivedSessionCount(item), 0);
  assert.match(archiveMeta(item, NOW), /0 个工作区/);
});

test('a normal restore with zero creations has no re-creation notice', () => {
  assert.equal(restoreOutcomeNotice({}), undefined);
  assert.equal(restoreOutcomeNotice({ createdSessions: 0, failedCheckouts: [] }), undefined);
});

test('recreated sessions say they are empty and never claim the old conversation came back', () => {
  const notice = restoreOutcomeNotice({ createdSessions: 3, failedCheckouts: [] });
  assert.ok(notice, 'created sessions must raise a notice');
  assert.equal(notice.tone, 'info');
  assert.match(notice.text, /已补建 3 个空工作区；不会恢复原 Agent 对话/);
  assert.doesNotMatch(notice.text, /已恢复/);
  assert.doesNotMatch(notice.text, /checkout/);
});

test('failed checkouts surface the count and the actual error as an error notice', () => {
  const notice = restoreOutcomeNotice({
    createdSessions: 0,
    failedCheckouts: [{ path: '/work/demo-feature', error: 'branch already checked out' }],
  });
  assert.ok(notice, 'failed checkout must raise a notice');
  assert.equal(notice.tone, 'error');
  assert.match(notice.text, /1 个 checkout 未能补建/);
  assert.match(notice.text, /\/work\/demo-feature：branch already checked out/);
  assert.doesNotMatch(notice.text, /已补建/);
});

test('a partial restore shows both what was recreated and what failed', () => {
  const notice = restoreOutcomeNotice({
    createdSessions: 2,
    failedCheckouts: [
      { path: '/w/a', error: 'boom a' },
      { path: '/w/b', error: 'boom b' },
      { path: '/w/c', error: 'boom c' },
    ],
  });
  assert.ok(notice, 'partial restore must raise a notice');
  assert.equal(notice.tone, 'error');
  assert.match(notice.text, /已补建 2 个空工作区；不会恢复原 Agent 对话/);
  assert.match(notice.text, /3 个 checkout 未能补建/);
  assert.match(notice.text, /\/w\/a：boom a/);
  assert.match(notice.text, /\/w\/b：boom b/);
  assert.match(notice.text, /\/w\/c：boom c/);
  assert.doesNotMatch(notice.text, /未列出/);
});

test('restore notice renders in place with a dismiss control and the right tone', () => {
  const { RestoreNotice } = compiled.exports;
  assert.equal(typeof RestoreNotice, 'function', 'RestoreNotice must compile');
  const html = renderToStaticMarkup(createElement(RestoreNotice, {
    notice: { tone: 'info', text: '已补建 2 个空工作区；不会恢复原 Agent 对话。' },
    onDismiss: () => {},
  }));
  assert.match(html, /class="restore-outcome"/);
  assert.match(html, /notice-inline is-info/);
  assert.match(html, /已补建 2 个空工作区/);
  assert.match(html, /aria-label="关闭恢复提示"/);
});

test('restore notice renders checkout failures with the error tone', () => {
  const { RestoreNotice } = compiled.exports;
  const html = renderToStaticMarkup(createElement(RestoreNotice, {
    notice: { tone: 'error', text: '1 个 checkout 未能补建：/w/a：boom。' },
    onDismiss: () => {},
  }));
  assert.match(html, /notice-inline is-error/);
  assert.match(html, /1 个 checkout 未能补建/);
  assert.match(html, /role="alert"/);
});
