import test from 'node:test';
import assert from 'node:assert/strict';
import { addNotice, dismissNotice, noticeKey, visibleNotices, NOTICE_STORE_LIMIT } from '../src/notifications.js';

// The store only carries failures: `NoticeInput` has no tone, so a success or
// progress message cannot reach the top banner without changing this contract.

test('the same key updates the card in place instead of stacking', () => {
  let list = addNotice([], { message: '草稿同步失败', key: 'draft-sync' }, 1);
  list = addNotice(list, { message: '草稿同步失败，请稍后重试', key: 'draft-sync' }, 2);
  assert.equal(list.length, 1, '同一 key 只保留一张卡片');
  assert.equal(list[0].message, '草稿同步失败，请稍后重试', '卡片内容被更新');
  assert.equal(list[0].revision, 1, '内容更新会让卡片重新播报');
});

test('identical messages dedupe even without an explicit key', () => {
  let list = addNotice([], { message: '实时事件读取失败，请刷新页面' }, 1);
  list = addNotice(list, { message: '实时事件读取失败，请刷新页面' }, 2);
  assert.equal(list.length, 1, '相同文案只保留一张卡片');
  assert.equal(list[0].revision, 1, '重复的错误会重新播报');
});

test('different messages stay separate', () => {
  let list = addNotice([], { message: '无法复制路径' }, 1);
  list = addNotice(list, { message: '实时事件读取失败' }, 2);
  assert.deepEqual(list.map(notice => notice.message), ['实时事件读取失败', '无法复制路径'], '新错误排在前面');
});

test('dismissing removes only the named notice', () => {
  let list = addNotice([], { message: '同步失败', key: 'draft-sync' }, 1);
  list = addNotice(list, { message: '无法复制路径' }, 2);
  assert.deepEqual(dismissNotice(list, 'draft-sync').map(notice => notice.message), ['无法复制路径'], '按 key 只移除对应卡片');
  assert.equal(dismissNotice(list, 'missing').length, 2, '未知 key 不影响现有卡片');
});

test('the store keeps the newest notices', () => {
  let list = addNotice([], { message: '错误' }, 0).slice();
  for (let index = 1; index < NOTICE_STORE_LIMIT + 1; index += 1) list = addNotice(list, { message: `第 ${index} 条` }, index);
  assert.equal(list.length, NOTICE_STORE_LIMIT, '存储不超过上限');
  assert.equal(list[0].message, `第 ${NOTICE_STORE_LIMIT} 条`, '最新的在最前');
  assert.equal(list.at(-1)?.message, '第 1 条', '最旧的被淘汰');
});

test('phones show two notices and desktop shows three', () => {
  let list = addNotice([], { message: '第一条错误' }, 0);
  for (let index = 1; index < 5; index += 1) list = addNotice(list, { message: `第 ${index} 条错误` }, index);
  assert.deepEqual(visibleNotices(list, true).map(notice => notice.message), ['第 4 条错误', '第 3 条错误'], '手机最多两条');
  assert.deepEqual(visibleNotices(list, false).map(notice => notice.message), ['第 4 条错误', '第 3 条错误', '第 2 条错误'], '桌面最多三条');
});

test('a notice without a key dedupes on its message', () => {
  assert.equal(noticeKey({ message: '无法复制路径' }), '无法复制路径', '默认用文案作为 key');
  assert.equal(noticeKey({ message: '无法复制路径', key: 'copy' }), 'copy', '显式 key 优先');
});
