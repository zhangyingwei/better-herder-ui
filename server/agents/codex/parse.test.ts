import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message, MessageBlock } from '../../../shared/types.js';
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

/**
 * The question payloads above are real rollout rows. The output rows below are constructed:
 * `{"accepted":true}` is the real delivery receipt (rollout 2026-11-16T10-35-38-... line 225),
 * while an answer arrives as `answers` on the same call id. No captured rollout on this
 * machine contains an answered async prompt yet, so this row is labelled, not presented as one.
 */
const answeredOutput = { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_a193d832b383419f9f0b9b3dd037a4af', output: JSON.stringify({ answers: { [questions[0].title]: ['打字后文字出现慢'] } }) } };

type InteractionBlock = Extract<MessageBlock, { type: 'interaction' }>;
const interactionBlocks = (messages: Message[]): InteractionBlock[] => messages
  .flatMap(message => message.blocks)
  .filter((block): block is InteractionBlock => block.type === 'interaction');

test('an explicitly answered async prompt becomes one read-only interaction block', () => {
  const parsed = parseCodexTranscript(records(
    { type: 'response_item', payload: { type: 'function_call', status: 'completed', name: 'request_user_input_async', call_id: 'call_a193d832b383419f9f0b9b3dd037a4af', arguments: JSON.stringify({ questions }) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_a193d832b383419f9f0b9b3dd037a4af', output: '{"accepted":true}' } },
    answeredOutput,
    { type: 'response_item', payload: { type: 'message', id: 'msg-after', role: 'assistant', content: [{ type: 'output_text', text: '继续' }] } },
  ), input);
  const blocks = parsed.messages.flatMap(message => message.blocks);
  const interactions = interactionBlocks(parsed.messages);
  assert.equal(interactions.length, 1, 'the answer leaves exactly one history block, not a duplicate per output row');
  assert.equal(interactions[0].answered, true, 'the block is history, never a pending card');
  assert.equal(interactions[0].id, 'call_a193d832b383419f9f0b9b3dd037a4af');
  assert.deepEqual(interactions[0].questions.map(question => question.question), questions.map(question => question.title));
  assert.deepEqual(interactions[0].questions[0].options.map(option => option.label), questions[0].options,
    'string options from the real payload survive in the history block');
  assert.deepEqual(blocks.filter(block => block.type === 'tool'), [], 'the question call is a card, not a tool row');
  assert.equal(parsed.prompts.length, 1, 'the answered prompt is exposed once');
  assert.equal(parsed.prompts[0].id, 'call_a193d832b383419f9f0b9b3dd037a4af');
  assert.deepEqual(parsed.messages.map(message => message.id), ['call_a193d832b383419f9f0b9b3dd037a4af', 'msg-after'],
    'the history block keeps its place before the text that followed the answer');
});

test('an accepted-only output is not an answer and leaves the prompt pending', () => {
  const parsed = parseCodexTranscript(records(
    { type: 'response_item', payload: { type: 'function_call', status: 'completed', name: 'request_user_input_async', call_id: 'call_ask', arguments: JSON.stringify({ questions }) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_ask', output: '{"accepted":true}' } },
  ), input);
  assert.deepEqual(interactionBlocks(parsed.messages), [],
    'delivery is not an answer, so no history block appears');
  assert.equal(parsed.prompts.length, 1, 'the prompt stays available as a pending candidate');
  assert.equal(parsed.prompts[0].id, 'call_ask');
  assert.deepEqual(parsed.prompts[0].questions[0].options.map(option => option.label), questions[0].options);
});

test('declined and cancelled outputs are explicit answers', () => {
  for (const output of ['{"declined":true}', '{"cancelled":true}']) {
    const parsed = parseCodexTranscript(records(
      { type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', call_id: 'call_stop', arguments: JSON.stringify({ questions: [questions[1]] }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_stop', output } },
    ), input);
    const interactions = interactionBlocks(parsed.messages);
    assert.deepEqual(interactions.map(block => block.answered), [true], `${output} ends the question`);
    assert.equal(interactions[0].id, 'call_stop');
    assert.deepEqual(interactions[0].questions[0].options.map(option => option.label), questions[1].options);
  }
});


test('AGENTS.md and environment context never become user messages', () => {
  const synthetic = '# AGENTS.md instructions\n\n<INSTRUCTIONS>\n- rule\n</INSTRUCTIONS>\n<environment_context>\n  <cwd>/tmp/project</cwd>\n</environment_context>';
  const parsed = parseCodexTranscript(records(
    { type: 'response_item', payload: { type: 'message', id: 'm1', role: 'user', content: [{ type: 'input_text', text: synthetic }] } },
    { type: 'response_item', payload: { type: 'message', id: 'm2', role: 'user', content: [{ type: 'input_text', text: '问我一个问题' }] } },
    { type: 'response_item', payload: { type: 'message', id: 'm3', role: 'assistant', content: [{ type: 'output_text', text: '你现在最想解决什么？' }] } },
  ), input);
  assert.deepEqual(parsed.messages.map(message => ({ role: message.role, text: message.blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('') })), [
    { role: 'user', text: '问我一个问题' },
    { role: 'assistant', text: '你现在最想解决什么？' },
  ]);
});

test('a mixed user message keeps its real text while dropping only the injected part', () => {
  const parsed = parseCodexTranscript(records(
    { type: 'response_item', payload: { type: 'message', id: 'm1', role: 'user', content: [
      { type: 'input_text', text: '<environment_context>\n  <cwd>/tmp/project</cwd>\n</environment_context>' },
      { type: 'input_text', text: 'Fix chat' },
    ] } },
  ), input);
  assert.equal(parsed.messages.length, 1);
  assert.deepEqual(parsed.messages[0]?.blocks, [{ type: 'text', text: 'Fix chat' }]);
});

test('incomplete or user-extended AGENTS text is still shown', () => {
  for (const text of [
    '# AGENTS.md instructions\nExplain this',
    '# AGENTS.md instructions for /tmp/project\n<INSTRUCTIONS>rule</INSTRUCTIONS>\nPlease explain.',
  ]) {
    const parsed = parseCodexTranscript(records({
      type: 'response_item', payload: { type: 'message', id: 'm1', role: 'user', content: [{ type: 'input_text', text }] },
    }), input);
    assert.equal(parsed.messages.length, 1, text);
    assert.deepEqual(parsed.messages[0]?.blocks, [{ type: 'text', text }]);
  }
});

test('a synthetic event_msg user_message is filtered too', () => {
  const synthetic = '<environment_context>\n  <cwd>/tmp/project</cwd>\n</environment_context>';
  const parsed = parseCodexTranscript(records(
    { type: 'event_msg', payload: { type: 'user_message', message: synthetic } },
    { type: 'event_msg', payload: { type: 'user_message', message: '真实问题' } },
    { type: 'response_item', payload: { type: 'message', id: 'm1', role: 'assistant', content: [{ type: 'output_text', text: '回答' }] } },
  ), input);
  assert.deepEqual(parsed.messages.map(message => message.blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('')), ['真实问题', '回答']);
});
