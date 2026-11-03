import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, ApiError, isTrustRequired } from '../src/api.js';

test('trust_required only matches the 409 marker the server sends', () => {
  assert.equal(isTrustRequired(new ApiError('尚未信任', 409, 'trust_required')), true);
  assert.equal(isTrustRequired(new ApiError('尚未信任', 409)), false);
  assert.equal(isTrustRequired(new ApiError('尚未信任', 409, 'other_code')), false);
  assert.equal(isTrustRequired(new ApiError('尚未信任', 400, 'trust_required')), false);
  assert.equal(isTrustRequired(new Error('trust_required')), false);
  // A plain object is not an ApiError, even when it looks like one.
  assert.equal(isTrustRequired({ status: 409, code: 'trust_required' }), false);
  assert.equal(isTrustRequired(null), false);
  assert.equal(isTrustRequired(undefined), false);
});

/** Replace fetch for one call so the test never touches the network. */
async function withFetch<T>(response: () => Response, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => response()) as typeof fetch;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test('api carries a string code from the error body and ignores other types', async () => {
  await assert.rejects(
    withFetch(
      () => new Response(JSON.stringify({ error: '此目录尚未信任，请确认后添加信任。', code: 'trust_required' }), { status: 409 }),
      () => api('/api/projects', { method: 'POST' }),
    ),
    (caught: unknown) => isTrustRequired(caught) && caught.message.includes('尚未信任'),
  );
  await assert.rejects(
    withFetch(
      () => new Response(JSON.stringify({ error: '出错了', code: 42 }), { status: 409 }),
      () => api('/api/settings'),
    ),
    (caught: unknown) => caught instanceof ApiError && caught.status === 409 && caught.code === undefined,
  );
  const ok = await withFetch(
    () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }),
    () => api<{ ok: number }>('/api/settings'),
  );
  assert.deepEqual(ok, { ok: 1 });
});

const filename = fileURLToPath(new URL('../src/components/AccessSettings.tsx', import.meta.url));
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

test('访问目录设置组件有导出，并先渲染加载态', () => {
  assert.equal(typeof compiled.exports.AccessSettings, 'function', 'AccessSettings must be exported');
  const html = renderToStaticMarkup(createElement(compiled.exports.AccessSettings));
  assert.match(html, /正在读取访问目录/);
  assert.match(html, /role="status"/);
});
