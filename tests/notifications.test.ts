import test from 'node:test';
import assert from 'node:assert/strict';
import { addNotice, dismissNotice, noticeLifetime, resolveKey, visibleNotices, type Notice } from '../src/notifications.js';

test('the same key updates the card in place instead of stacking', () => {
  let list = addNotice([], { tone: 'progress', message: '正在启动 Claude…', key: 'agent-launch' }, 1);
  list = addNotice(list, { tone: 'success', message: 'Claude 已在新标签页启动', key: 'agent-launch' }, 2);
  assert.equal(list.length, 1);
  assert.equal(list[0].tone, 'success');
  assert.equal(list[0].message, 'Claude 已在新标签页启动');
  assert.equal(list[0].revision, 1);
});

test('identical messages dedupe even without an explicit key', () => {
  let list = addNotice([], { tone: 'error', message: '草稿同步失败，请稍后重试' }, 1);
  list = addNotice(list, { tone: 'error', message: '草稿同步失败，请稍后重试' }, 2);
  assert.equal(list.length, 1);
  assert.equal(list[0].revision, 1);
});

test('different tones with the same words stay separate', () => {
  let list = addNotice([], { tone: 'info', message: '已完成' }, 1);
  list = addNotice(list, { tone: 'success', message: '已完成' }, 2);
  assert.equal(list.length, 2);
});

test('dismissing and resolving remove only the named notice', () => {
  let list = addNotice([], { tone: 'error', message: '同步失败', key: 'draft-sync' }, 1);
  list = addNotice(list, { tone: 'success', message: '已复制' }, 2);
  const failure = list.find(notice => notice.tone === 'error')!;
  assert.deepEqual(dismissNotice(list, failure.id).map(n => n.message), ['已复制']);
  assert.deepEqual(resolveKey(list, 'draft-sync').map(n => n.message), ['已复制']);
  assert.equal(resolveKey(list, 'missing').length, 2);
});

test('the store keeps new confirmations by dropping the oldest one', () => {
  let list: Notice[] = [];
  for (let index = 0; index < 6; index += 1) list = addNotice(list, { tone: 'success', message: `第 ${index} 条` }, index);
  assert.equal(list.length, 5);
  assert.equal(list.at(-1)?.message, '第 1 条');
});

test('errors are evicted only after every expiring notice is gone', () => {
  let list: Notice[] = [];
  for (let index = 0; index < 3; index += 1) list = addNotice(list, { tone: 'error', message: `错误 ${index}` }, index);
  list = addNotice(list, { tone: 'success', message: '已复制' }, 3);
  list = addNotice(list, { tone: 'success', message: '已保存' }, 4);
  list = addNotice(list, { tone: 'success', message: '已刷新' }, 5);
  assert.deepEqual(list.filter(n => n.tone === 'error').map(n => n.message), ['错误 2', '错误 1', '错误 0']);
  assert.deepEqual(list.filter(n => n.tone === 'success').map(n => n.message), ['已刷新', '已保存']);
});

test('phones show two notices and never hide an error behind a newer confirmation', () => {
  let list: Notice[] = [];
  list = addNotice(list, { tone: 'error', message: '草稿未同步', key: 'draft-sync' }, 1);
  for (let index = 0; index < 3; index += 1) list = addNotice(list, { tone: 'success', message: `第 ${index} 条` }, 10 + index);
  assert.deepEqual(visibleNotices(list, true).map(n => n.message), ['第 2 条', '草稿未同步']);
  assert.equal(visibleNotices(list, true).length, 2);
});

test('desktop shows the newest three', () => {
  let list: Notice[] = [];
  for (let index = 0; index < 5; index += 1) list = addNotice(list, { tone: 'success', message: `第 ${index} 条` }, index);
  assert.deepEqual(visibleNotices(list, false).map(n => n.message), ['第 4 条', '第 3 条', '第 2 条']);
});

test('confirmations expire but progress and errors wait for a result', () => {
  assert.equal(noticeLifetime('success'), 3500);
  assert.equal(noticeLifetime('info'), 3500);
  assert.equal(noticeLifetime('progress'), null);
  assert.equal(noticeLifetime('error'), null);
});
