import assert from 'node:assert/strict';
import test from 'node:test';
import { userErrorText } from '../src/error-copy.js';

test('technical transport errors become actionable user copy', () => {
  assert.equal(
    userErrorText(new Error('Herdr agent.prompt timed out after 10000ms; result is unknown and the request was not retried')),
    '操作超时，请稍后重试。',
  );
  assert.equal(
    userErrorText(new Error('Herdr socket connection failed (ENOENT)')),
    '连接已断开，请稍后重试。',
  );
  assert.equal(
    userErrorText(new TypeError('Failed to fetch')),
    '连接已断开，请检查网络后重试。',
  );
  assert.equal(
    userErrorText(new Error('浏览器预览失败：HTTP 502')),
    '页面无法打开，请检查地址后重试。',
  );
  assert.equal(
    userErrorText(new Error('Browser proxy blocked redirect')),
    '这个地址无法预览，请检查后重试。',
  );
});

test('plain user-facing server messages pass through unchanged', () => {
  assert.equal(userErrorText(new Error('访问令牌不正确')), '访问令牌不正确');
  assert.equal(userErrorText(new Error('消息可能已发送，但未收到确认。')), '消息可能已发送，但未收到确认。');
});

test('empty errors use the provided fallback', () => {
  assert.equal(userErrorText(undefined, '请稍后重试。'), '请稍后重试。');
  assert.equal(userErrorText('', '请求失败。'), '请求失败。');
});
