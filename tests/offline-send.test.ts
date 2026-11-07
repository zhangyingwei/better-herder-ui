import test from 'node:test';
import assert from 'node:assert/strict';
import { isNetworkError, sameDraft, shouldReportDraftSyncError } from '../src/offline-send.js';

test('sameDraft requires identical text and ordered contexts', () => {
  assert.equal(sameDraft({ text: 'hello', contexts: [] }, { text: 'hello', contexts: [] }), true);
  assert.equal(sameDraft({ text: 'hello', contexts: ['a'] }, { text: 'hello', contexts: ['a'] }), true);
  assert.equal(sameDraft({ text: 'hello', contexts: [] }, { text: 'hello!', contexts: [] }), false);
  assert.equal(sameDraft({ text: 'hello', contexts: ['a'] }, { text: 'hello', contexts: ['b'] }), false);
  assert.equal(sameDraft({ text: 'hello', contexts: ['a', 'b'] }, { text: 'hello', contexts: ['b', 'a'] }), false);
  assert.equal(sameDraft({ text: 'hello', contexts: [] }, { text: 'hello', contexts: ['a'] }), false);
  assert.equal(sameDraft(null, null), true);
  assert.equal(sameDraft({ text: '', contexts: [] }, null), false);
});

test('only transport failures enter the offline retry queue', () => {
  assert.equal(isNetworkError(new TypeError('Failed to fetch')), true);
  assert.equal(isNetworkError(new TypeError('Load failed')), true);
  assert.equal(isNetworkError(new Error('NetworkError when attempting to fetch resource.')), true);
  // An aborted request is ambiguous, not a server rejection: retry with the same requestId.
  assert.equal(isNetworkError(Object.assign(new Error('请求超时，结果尚未确认，请稍后重试'), { code: 'timeout' })), true);
  assert.equal(isNetworkError(new Error('Request failed with status 500')), false);
  assert.equal(isNetworkError(new Error('访问令牌不正确')), false);
  assert.equal(isNetworkError('not an error object'), false);
});

test('draft sync stays quiet while the connection is gone', () => {
  const offline = new TypeError('Failed to fetch');
  const serverError = new Error('Request failed with status 500');
  assert.equal(shouldReportDraftSyncError(offline, false), false, 'offline transport failure should stay quiet');
  assert.equal(shouldReportDraftSyncError(serverError, false), false, 'offline server failure should stay quiet');
  assert.equal(shouldReportDraftSyncError(offline, true), false, 'online transport failure has no actionable message');
  assert.equal(shouldReportDraftSyncError(serverError, true), true, 'online server failure should still be reported');
});
