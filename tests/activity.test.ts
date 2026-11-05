import test from 'node:test';
import assert from 'node:assert/strict';
import { activityStats, activitySummary, foldProcessRows, formatClock, formatDuration, groupConversationBlocks, isProcessBlock, isProcessOnlyMessage, type ConversationRow } from '../src/activity.js';
import type { Message, MessageBlock, Run } from '../shared/types.js';

const thinking = (text = '想一下', seconds?: number): MessageBlock => ({ type: 'thinking', text, seconds });
const tool = (name: string, target = 'x', status = 'done'): MessageBlock => ({ type: 'tool', name, target, status });
const file = (path: string, added?: number, removed?: number): MessageBlock => ({ type: 'file', path, added, removed, applied: true });
const background = (id = 'task-1'): MessageBlock => ({ type: 'tool', name: 'Bash', target: 'npm run dev', status: 'running', background: { id, status: 'running' } });
const text = (value: string): MessageBlock => ({ type: 'text', text: value });
const message = (id: string, blocks: MessageBlock[], patch: Partial<Message> = {}): Message => ({
  id, panelId: 'panel', agentId: 'agent', role: 'assistant', blocks, createdAt: '', ...patch,
});
const run = (id: string): Run => ({
  id, panelId: 'panel', agentId: 'agent', status: 'done', steps: [], startedAt: '', endedAt: '', requestId: id, prompt: '', contexts: [], userMessageId: '',
});

test('two or more consecutive process blocks fold; text breaks the group', () => {
  const blocks = [thinking(), tool('Bash', 'npm test'), file('a.ts', 2, 1), text('完成'), tool('Read', 'b.ts')];
  const items = groupConversationBlocks(blocks, true);
  assert.deepEqual(items.map(item => item.kind), ['activity', 'block', 'block']);
  assert.deepEqual(items[0].kind === 'activity' ? items[0].blocks.map(item => item.index) : [], [0, 1, 2]);
  assert.deepEqual(items.slice(1).map(item => item.kind === 'block' ? item.index : -1), [3, 4]);
});

test('a single process block stays a plain block and disabled grouping is a no-op', () => {
  const blocks = [thinking(), text('只有一段')];
  assert.deepEqual(groupConversationBlocks(blocks, true).map(item => item.kind), ['block', 'block']);
  assert.deepEqual(groupConversationBlocks(blocks, false).map(item => item.kind), ['block', 'block']);
  assert.equal(isProcessBlock(thinking()), true);
  assert.equal(isProcessBlock(text('x')), false);
});

test('group keys stay stable while later blocks stream in', () => {
  const first = groupConversationBlocks([thinking(), tool('Bash')], true)[0];
  const later = groupConversationBlocks([thinking(), tool('Bash'), tool('Read')], true)[0];
  assert.equal(first.kind === 'activity' ? first.key : '', later.kind === 'activity' ? later.key : '');
});

test('a background task keeps its own row instead of folding into a phone summary', () => {
  const blocks = [thinking(), tool('Bash', 'npm test'), background(), tool('Read', 'a.ts'), tool('Grep', 'b.ts')];
  const items = groupConversationBlocks(blocks, true);
  assert.deepEqual(items.map(item => item.kind), ['activity', 'block', 'activity']);
  assert.deepEqual(items.map(item => item.kind === 'activity' ? item.blocks.map(entry => entry.index) : item.kind === 'block' ? item.index : -1), [[0, 1], 2, [3, 4]]);
});

test('process-only messages with a background task are not folded into a group row', () => {
  const row = (id: string, blocks: MessageBlock[]): ConversationRow => ({ key: id, messages: [message(id, blocks)], runs: [] });
  const rows = [row('a', [thinking()]), row('b', [background()]), row('c', [tool('Read', 'a.ts')])];
  assert.deepEqual(foldProcessRows(rows, true).map(item => item.messages.map(entry => entry.id)), [['a'], ['b'], ['c']]);
});

test('activity stats count unique files, commands and thinking', () => {
  const stats = activityStats([thinking(), tool('Bash'), tool('exec_command'), tool('Read'), file('a.ts', 3, 1), file('a.ts', 2, 2), file('b.ts')]);
  assert.deepEqual(stats, { files: 2, added: 5, removed: 3, commands: 2, tools: 3, thinking: 1 });
});

test('summary leads with real duration and prefers files and commands', () => {
  const blocks = [thinking(), tool('Bash'), tool('Read'), file('a.ts', 3, 1)];
  assert.deepEqual(activitySummary(blocks, 175), { lead: '处理 2 分 55 秒', detail: '编辑 1 个文件 · 运行 1 条命令' });
  assert.deepEqual(activitySummary(blocks), { lead: '处理过程', detail: '编辑 1 个文件 · 运行 1 条命令' });
});

test('a live group says 处理中 even without a duration', () => {
  const blocks = [thinking(), tool('Bash')];
  assert.deepEqual(activitySummary(blocks, undefined, true), { lead: '处理中', detail: '运行 1 条命令' });
  assert.deepEqual(activitySummary(blocks, 175, true), { lead: '处理中', detail: '运行 1 条命令' });
  assert.equal(activitySummary(blocks, 175, false).lead, '处理 2 分 55 秒');
});

test('summary falls back to tools, thinking, then step count', () => {
  assert.deepEqual(activitySummary([tool('Read'), tool('Grep')]), { lead: '处理过程', detail: '调用 2 个工具' });
  assert.deepEqual(activitySummary([thinking(), thinking()]), { lead: '处理过程', detail: '2 段思考' });
  assert.deepEqual(activitySummary([]), { lead: '处理过程', detail: '0 个步骤' });
});

test('duration formatting stays readable across scales', () => {
  assert.equal(formatDuration(undefined), '');
  assert.equal(formatDuration(0.4), '');
  assert.equal(formatDuration(42), '42 秒');
  assert.equal(formatDuration(60), '1 分钟');
  assert.equal(formatDuration(175), '2 分 55 秒');
  assert.equal(formatDuration(3 * 3600 + 42 * 60), '3 小时 42 分');
  assert.equal(formatDuration(Number.NaN), '');
});

test('the running clock stays compact and fixed-width', () => {
  assert.equal(formatClock(undefined), '');
  assert.equal(formatClock(Number.NaN), '');
  assert.equal(formatClock(-1), '');
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(8.9), '0:08');
  assert.equal(formatClock(65), '1:05');
  assert.equal(formatClock(754), '12:34');
  assert.equal(formatClock(3723), '1:02:03');
});

test('process-only messages fold across consecutive rows on phones', () => {
  const rows = [
    { key: 'm1', messages: [message('m1', [thinking(), tool('Bash')])], runs: [] },
    { key: 'm2', messages: [message('m2', [tool('Edit'), file('a.ts', 1, 1)])], runs: [] },
    { key: 'm3', messages: [message('m3', [text('完成')])], runs: [] },
    { key: 'm4', messages: [{ ...message('m4', [tool('Read')]), role: 'user' as const }], runs: [] },
    { key: 'm5', messages: [message('m5', [tool('Grep')])], runs: [run('r1')] },
  ];
  const folded = foldProcessRows(rows, true);
  assert.deepEqual(folded.map(row => row.messages.map(item => item.id)), [['m1', 'm2'], ['m3'], ['m4'], ['m5']]);
  assert.deepEqual(foldProcessRows(rows, false).map(row => row.messages.map(item => item.id)), [['m1'], ['m2'], ['m3'], ['m4'], ['m5']]);
});

test('the fold stops at text, user turns, runs and terminal output', () => {
  assert.equal(isProcessOnlyMessage([thinking(), tool('Read')]), true);
  assert.equal(isProcessOnlyMessage([thinking(), text('答案')]), false);
  assert.equal(isProcessOnlyMessage([]), false);
  const rows = [
    { key: 'a', messages: [message('a', [thinking()])], runs: [] },
    { key: 'b', messages: [message('b', [tool('Read')])], runs: [] },
    { key: 'c', messages: [message('c', [text('答案')])], runs: [] },
    { key: 'd', messages: [message('d', [tool('Bash')])], runs: [] },
    { key: 'e', messages: [message('e', [tool('Bash')], { presentation: 'terminal' })], runs: [] },
  ];
  assert.deepEqual(foldProcessRows(rows, true).map(row => row.messages.map(item => item.id)), [['a', 'b'], ['c'], ['d'], ['e']]);
});
