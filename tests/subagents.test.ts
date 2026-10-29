import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent } from '../shared/types';
import { childrenOf, subagentMark, subagentStack } from '../src/subagents';

function agent(id: string, name: string, parentAgentId: string | null = 'parent'): Agent {
  return { id, panelId: 'panel', parentAgentId, kind: 'claude', name, status: 'running', model: '', reasoning: '' };
}

const a = agent('a', 'Explore the codebase');
const b = agent('b', '核对动画');
const c = agent('c', 'Run the test suite');
const d = agent('d', '第四个');

test('childrenOf returns only the active Agent\'s children', () => {
  const agents = [agent('parent', 'Claude Code', null), a, b, agent('other', '另一个', 'another-parent')];
  assert.deepEqual(childrenOf(agents, 'parent').map(item => item.id), ['a', 'b']);
});

test('childrenOf needs an active Agent and ignores top-level Agents', () => {
  assert.deepEqual(childrenOf([a, b], undefined), []);
  assert.deepEqual(childrenOf([agent('top', 'Top', null)], 'top'), []);
});

test('subagentMark takes the first grapheme', () => {
  assert.equal(subagentMark(a), 'E');
  assert.equal(subagentMark(b), '核');
  assert.equal(subagentMark(agent('emoji', '🚀 发布')), '🚀');
  assert.equal(subagentMark(agent('num', '1. 修复')), '1');
});

test('subagentMark falls back for empty names', () => {
  assert.equal(subagentMark(agent('empty', '')), '·', 'an empty name still needs a visible mark');
  assert.equal(subagentMark(agent('blank', '   ')), '·', 'a blank name still needs a visible mark');
});

test('subagentStack shows one or three subagents in full', () => {
  assert.deepEqual(subagentStack([a]).visible.map(item => item.id), ['a']);
  assert.deepEqual(subagentStack([a, b]).visible.map(item => item.id), ['a', 'b']);
  const three = subagentStack([a, b, c]);
  assert.deepEqual(three.visible.map(item => item.id), ['a', 'b', 'c']);
  assert.equal(three.overflow, 0);
});

test('subagentStack keeps two avatars and counts the rest', () => {
  const four = subagentStack([a, b, c, d]);
  assert.deepEqual(four.visible.map(item => item.id), ['a', 'b']);
  assert.equal(four.overflow, 2);
});

test('subagentStack handles an empty list', () => {
  assert.deepEqual(subagentStack([]), { visible: [], overflow: 0 });
});
