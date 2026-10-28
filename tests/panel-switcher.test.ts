import test from 'node:test';
import assert from 'node:assert/strict';
import type { Panel } from '../shared/types';
import { PANEL_STATUS_TEXT, panelMark, panelOrder, panelStack } from '../src/panel-switcher';

function panel(id: string, title: string, updatedAt: string): Panel {
  return { id, projectId: 'project-1', title, branch: 'main', createdAt: updatedAt, updatedAt };
}

const a = panel('a', '端优化', '2026-10-28T10:00:00.000Z');
const b = panel('b', '手机端输入框卡顿', '2026-10-28T11:00:00.000Z');
const c = panel('c', '面板加号的 Agent 选择', '2026-10-28T12:00:00.000Z');
const d = panel('d', '第四个会话', '2026-10-28T09:00:00.000Z');
const e = panel('e', '第五个会话', '2026-10-28T08:00:00.000Z');
const f = panel('f', '第六个会话', '2026-10-28T07:00:00.000Z');

test('panelStack hides the stack for a single panel', () => {
  assert.deepEqual(panelStack([a], 'a'), { visible: [], overflow: 0 });
});

test('panelStack shows all panels up to three with the active one first', () => {
  const two = panelStack([a, b], 'b');
  assert.deepEqual(two.visible.map(p => p.id), ['b', 'a']);
  assert.equal(two.overflow, 0);

  const three = panelStack([a, b, c], 'a');
  assert.deepEqual(three.visible.map(p => p.id), ['a', 'c', 'b']);
  assert.equal(three.overflow, 0);
});

test('panelStack keeps the active panel plus the most recent one and counts the rest', () => {
  const four = panelStack([a, b, c, d], 'a');
  assert.deepEqual(four.visible.map(p => p.id), ['a', 'c']);
  assert.equal(four.overflow, 2);

  const six = panelStack([a, b, c, d, e, f], 'd');
  assert.deepEqual(six.visible.map(p => p.id), ['d', 'c']);
  assert.equal(six.overflow, 4);
});

test('panelStack falls back to the first panel when the active id is unknown', () => {
  const result = panelStack([a, b], 'missing');
  assert.deepEqual(result.visible.map(p => p.id), ['a', 'b']);
});

test('panelStack keeps input order when updatedAt ties', () => {
  const sameA = panel('same-a', '同时间 A', '2026-10-28T12:00:00.000Z');
  const sameB = panel('same-b', '同时间 B', '2026-10-28T12:00:00.000Z');
  const result = panelStack([sameA, sameB], 'same-a');
  assert.deepEqual(result.visible.map(p => p.id), ['same-a', 'same-b']);
});

test('panelOrder lists every panel with the active one first', () => {
  assert.deepEqual(panelOrder([a, b, c], 'b').map(p => p.id), ['b', 'c', 'a']);
  assert.deepEqual(panelOrder([], 'b'), []);
});

test('panelMark takes the first grapheme', () => {
  assert.equal(panelMark(a), '端');
  assert.equal(panelMark(panel('en', 'Claude Code', '2026-10-28T10:00:00.000Z')), 'C');
  assert.equal(panelMark(panel('num', '1. 修复', '2026-10-28T10:00:00.000Z')), '1');
  assert.equal(panelMark(panel('emoji', '🚀 发布', '2026-10-28T10:00:00.000Z')), '🚀');
});

test('panelMark falls back for empty titles', () => {
  assert.equal(panelMark(panel('empty', '', '2026-10-28T10:00:00.000Z')), '·');
  assert.equal(panelMark(panel('blank', '   ', '2026-10-28T10:00:00.000Z')), '·');
});

test('PANEL_STATUS_TEXT covers every panel state', () => {
  assert.deepEqual(PANEL_STATUS_TEXT, {
    blocked: '等待回答',
    error: '失败',
    running: '进行中',
    done: '已完成',
    idle: '就绪',
  });
});
