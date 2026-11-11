import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/components/StatusMark.tsx', import.meta.url));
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

function render(tone: string, size?: 'md' | 'sm') {
  assert.equal(typeof compiled.exports.StatusMark, 'function', 'StatusMark must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.StatusMark, { tone, size }));
}

test('running is three bars, so the state survives a frozen animation', () => {
  const html = render('running');
  assert.match(html, /class="status-mark status-mark--md is-running"/);
  assert.equal((html.match(/<i><\/i>/g) ?? []).length, 3, 'the three bar ticks are the shape');
});

test('a completion waiting to be read is a filled check, not another dot', () => {
  const unread = render('unread');
  assert.match(unread, /class="status-mark status-mark--md is-unread"/);
  assert.match(unread, /<svg/);
  assert.doesNotMatch(unread, /<i>/, 'no dot: the check badge is a different silhouette');
  const done = render('done');
  assert.match(done, /is-done/);
  assert.match(done, /<svg/);
});

test('waiting, failure and idle keep the dot vocabulary', () => {
  for (const tone of ['attention', 'error', 'idle']) {
    const html = render(tone);
    assert.match(html, new RegExp(`is-${tone}`));
    assert.equal((html.match(/<i><\/i>/g) ?? []).length, 1, `${tone} is one dot`);
  }
});

test('the compact size keeps the same silhouettes at 10px', () => {
  assert.match(render('running', 'sm'), /status-mark--sm is-running/);
  assert.match(render('unread', 'sm'), /status-mark--sm is-unread/);
});
