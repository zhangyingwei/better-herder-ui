import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptInput } from '../../transcripts.js';
import type { RecordLine } from '../shared/transcript.js';
import { parseCodexTranscript } from './parse.js';

// Same payload as rollout 2026-11-16T10-35-38-01a1e235-... line 222: options are
// plain strings, and dropping them left the question card with no answers.
const questions = [
  { title: '你最明显感到的卡顿是哪一种？我会继续检查共用链路，这个信息能帮助确定优化优先级。', options: ['打字后文字出现慢', '连续输出或滚动不流畅', '切换进终端时加载慢', '以上几种都明显'] },
  { title: '卡顿主要发生在哪种访问方式？', options: ['电脑本机浏览器', '手机通过局域网访问', '电脑和手机都卡', '远程网络访问'] },
];

const input: TranscriptInput = { kind: 'codex', session: { kind: 'id', value: '01a1e235-c920-7240-9781-e78039d42362' }, cwd: '/tmp/project', agentId: 'pane', panelId: 'tab' };

function records(...rows: unknown[]): RecordLine[] {
  return [
    { data: { type: 'session_meta', payload: { id: '01a1e235-c920-7240-9781-e78039d42362', cwd: '/tmp/project' }, timestamp: '2026-11-16T02:39:19.597Z' }, line: 0 },
    ...rows.map((data, index) => ({ data: data as Record<string, unknown>, line: index + 1 })),
  ];
}

test('string options in the real request_user_input_async payload keep their labels', () => {
  const parsed = parseCodexTranscript(records({
    type: 'response_item',
    payload: { type: 'function_call', status: 'completed', name: 'request_user_input_async', call_id: 'call_a193d832b383419f9f0b9b3dd037a4af', arguments: JSON.stringify({ questions }) },
  }), input);
  assert.equal(parsed.prompts.length, 1);
  assert.equal(parsed.prompts[0].id, 'call_a193d832b383419f9f0b9b3dd037a4af');
  assert.equal(parsed.prompts[0].questions.length, 2);
  assert.deepEqual(parsed.prompts[0].questions[0].options.map(option => option.label), questions[0].options);
  assert.deepEqual(parsed.prompts[0].questions[1].options.map(option => option.label), questions[1].options);
  assert.deepEqual(parsed.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool'), [],
    'the question call must not also render as a tool row');
});

test('object options with labels still parse', () => {
  const parsed = parseCodexTranscript(records({
    type: 'response_item',
    payload: {
      type: 'custom_tool_call',
      name: 'request_user_input_async',
      call_id: 'call_object',
      input: JSON.stringify({ questions: [{ title: '选择', options: [{ label: '快' }, { label: '稳', description: '更慢但安全' }] }] }),
    },
  }), input);
  assert.equal(parsed.prompts.length, 1);
  assert.deepEqual(parsed.prompts[0].questions[0].options, [{ label: '快' }, { label: '稳', description: '更慢但安全' }]);
});
