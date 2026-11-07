import test from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError } from '../src/api.js';

test('a hung request is aborted and reported as an unconfirmed timeout', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  })) as typeof fetch;
  try {
    await assert.rejects(api('/hung', { timeoutMs: 25 }), (error: unknown) =>
      error instanceof ApiError && error.status === 0 && error.code === 'timeout');
  } finally {
    globalThis.fetch = original;
  }
});

test('server rejections keep their status and stable code instead of looking like timeouts', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: '问题已经更新', code: 'prompt_changed' }), {
    status: 409,
    headers: { 'content-type': 'application/json' },
  })) as typeof fetch;
  try {
    await assert.rejects(api('/answer', { timeoutMs: 1000 }), (error: unknown) =>
      error instanceof ApiError && error.status === 409 && error.code === 'prompt_changed' && error.message === '问题已经更新');
  } finally {
    globalThis.fetch = original;
  }
});
