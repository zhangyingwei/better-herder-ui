/**
 * Codex rollout parsing: response items, event messages, exec JS normalization and the
 * native `request_user_input_async` prompt. Pure row parsing only.
 */
import type { MessageBlock, Status } from '../../../shared/types.js';
import type { TranscriptInput } from '../../transcripts.js';
import type { AgentPrompt, AgentPromptQuestion } from '../types.js';
import {
  array, codexCallInput, collector, fail, object, sameCwd, text, timestamp,
  promptsOfMessages, type AgentParseResult, type RecordLine, type Wire,
} from '../shared/transcript.js';

/**
 * The queued follow-up footer is shown while the turn is still running. It may sit under an
 * "Action Required" title, but it is not a question and must never become an answer card.
 * Codex's terminal adapter owns that classifier (`codexIsNoise`); the parse module stays
 * limited to rollout rows.
 */

/** Codex structured questions use `title` for the prompt; Claude uses `question`. */
function codexPromptQuestions(input: Wire): AgentPromptQuestion[] {
  const questions: AgentPromptQuestion[] = [];
  for (const raw of array(input.questions)) {
    const question = object(raw), prompt = text(question.question) || text(question.title);
    if (!prompt) continue;
    // Real rollouts write `options: ["..."]` (plain strings); object options are accepted
    // for forward compatibility, but string options must not be dropped.
    const rawOptions = Array.isArray(question.options) ? question.options : [];
    const options = rawOptions.flatMap(raw => {
      const option = object(raw);
      const label = typeof raw === 'string' ? raw.trim() : text(option.label);
      return label ? [{ label, ...(text(option.description) ? { description: text(option.description) } : {}) }] : [];
    });
    questions.push({
      question: prompt,
      ...(text(question.header) ? { header: text(question.header) } : {}),
      options,
      ...(question.multiSelect === true ? { multiSelect: true } : {}),
      ...(question.custom === false ? { custom: false } : {}),
    });
  }
  return questions;
}

/**
 * `request_user_input_async` is already written to the rollout as
 * `response_item / custom_tool_call`. The adapter renders it as a question card, so the
 * message stream must not also carry the raw tool row.
 */
function requestUserInputPrompt(callId: string, raw: unknown): AgentPrompt | null {
  if (!callId) return null;
  const questions = codexPromptQuestions(raw && typeof raw === 'object' ? object(raw) : parseJson(raw));
  if (!questions.length) return null;
  return {
    id: callId,
    kind: 'question',
    title: questions[0].question,
    questions,
    allowCancel: true,
    source: 'native',
    confidence: 'exact',
  };
}

function parseJson(raw: unknown): Wire {
  if (typeof raw !== 'string') return {};
  try { return object(JSON.parse(raw)); } catch { return {}; }
}

export function parseCodexTranscript(records: RecordLine[], input: TranscriptInput): AgentParseResult {
  const header = records[0].data, meta = object(header.payload);
  if (header.type !== 'session_meta' || text(meta.id).toLowerCase() !== input.session.value.toLowerCase() || !sameCwd(meta.cwd, input.cwd)) fail('Codex session_meta 与 Herdr 会话 ID 或工作目录不一致');
  const out = collector(input, text(meta.id), timestamp(header.timestamp));
  const nativeRoles = new Set(records.filter(r => r.data.type === 'response_item' && object(r.data.payload).type === 'message').map(r => text(object(r.data.payload).role)));
  const nativeReasoning = records.some(r => r.data.type === 'response_item' && object(r.data.payload).type === 'reasoning');
  const prompts: AgentPrompt[] = [];
  let recognized = 0, unknown = 0, model = '', reasoning = '';
  for (const row of records.slice(1)) {
    const data = row.data, payload = object(data.payload);
    if (data.type === 'session_meta') fail('Codex 原生日志包含重复会话头');
    if (data.type === 'turn_context') {
      // Each turn carries the model and effort actually used for that turn.
      if (text(payload.model)) model = text(payload.model);
      if (text(payload.effort) || text(payload.reasoning_effort)) reasoning = text(payload.effort) || text(payload.reasoning_effort);
      continue;
    }
    if (data.type === 'response_item') {
      if (payload.type === 'message') {
        recognized++;
        if (payload.role === 'user' || payload.role === 'assistant') out.content(row, payload.role, payload.id || data.uuid, payload.content);
      } else if (payload.type === 'reasoning') {
        recognized++;
        const blocks: MessageBlock[] = [...array(payload.summary), ...array(payload.content)].filter(b => ['summary_text', 'reasoning_text', 'text'].includes(text(b.type)) && text(b.text)).map(b => ({ type: 'thinking', text: text(b.text) }));
        out.message(row, 'assistant', payload.id || data.uuid, blocks);
      } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        recognized++;
        // `custom_tool_call` carries the patch as raw input; `function_call` wraps it in JSON arguments.
        const rawInput = payload.arguments || payload.input;
        if (text(payload.name) === 'request_user_input_async') {
          // This call is the question card, not a tool execution: emitting a tool block here
          // puts a redundant `request_user_input_async` row next to the card. Its output row
          // still flows through `out.result`, which is a no-op without a tool block.
          const prompt = requestUserInputPrompt(text(payload.call_id || payload.id), rawInput);
          if (prompt) prompts.push(prompt);
        } else {
          const callArgs = codexCallInput(text(payload.name), rawInput);
          out.tool(row, payload.id || payload.call_id, payload.call_id, payload.name, callArgs, text(payload.input) || text(callArgs.input), text(payload.status));
        }
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        recognized++;
        const output = text(payload.output), metadata = parseJson(payload.output);
        const error = payload.is_error === true || Number(payload.exit_code || metadata.exit_code) > 0 || /Process exited with code [1-9]/.test(output);
        out.result(payload.call_id, error, payload.type !== 'custom_tool_call_output' || /^Success\./.test(output) || /^Success\./.test(text(metadata.output)));
      } else if (payload.type === 'web_search_call') {
        recognized++; out.tool(row, payload.id, payload.id, 'web_search', payload.action);
      } else unknown++;
    } else if (data.type === 'event_msg') {
      const type = text(payload.type);
      if (['user_message', 'agent_message', 'agent_reasoning'].includes(type)) {
        recognized++;
        const role = type === 'user_message' ? 'user' : 'assistant';
        if (type === 'agent_reasoning' ? nativeReasoning : nativeRoles.has(role)) continue;
        const value = text(payload.message || payload.text);
        if (value) out.message(row, role, payload.id || data.uuid, [{ type: type === 'agent_reasoning' ? 'thinking' : 'text', text: value }]);
      } else if (['task_started', 'task_complete', 'turn_aborted', 'token_count', 'context_compacted', 'warning', 'error'].includes(type)) recognized++;
      else unknown++;
    } else unknown++;
  }
  if (unknown && !recognized) fail('无法识别 Codex 原生会话日志格式');
  const messages = out.messages();
  return { messages, model, reasoning, messageOffsets: out.messageOffsets(), prompts: [...promptsOfMessages(messages), ...prompts] };
}

/** Codex writes a turn's start and completion as event rows; the newest one decides whether the child is still working. */
export function codexChildStatus(records: RecordLine[]): Status {
  for (let index = records.length - 1; index >= 0; index--) {
    const data = records[index].data;
    if (data.type !== 'event_msg') continue;
    const type = text(object(data.payload).type);
    if (type === 'task_complete' || type === 'turn_aborted') return 'done';
    if (type === 'task_started') return 'running';
  }
  return 'running';
}
