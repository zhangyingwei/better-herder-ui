/**
 * Codex rollout parsing: response items, event messages, exec JS normalization and the
 * native `request_user_input_async` prompt. Pure row parsing only.
 */
import type { InteractionQuestion, MessageBlock, Status } from '../../../shared/types.js';
import type { TranscriptInput } from '../../transcripts.js';
import type { AgentPrompt, AgentPromptQuestion } from '../types.js';
import {
  argumentsOf, array, collector, fail, object, sameCwd, staticImagePaths, text, timestamp,
  promptsOfMessages, type AgentParseResult, type RecordLine, type Wire,
} from '../shared/transcript.js';
import { codexOutputAnswered } from './prompt.js';

/** Codex reaches view_image through its JS `exec` tool; only static object literals are reliable. */
const EXEC_VIEW_IMAGE = /tools?\.view_image\s*\(\s*\{\s*path\s*:\s*(["'`])([^"'`]+)\1/g;
const VIEW_IMAGE = /view_image\s*\(\s*\{\s*path\s*:\s*(["'`])([^"'`]+)\1/g;

/**
 * Codex's picture reads: a `view_image` call, or a static `tools.view_image({path:"..."})`
 * literal inside the JS `exec` cell (the normalized input loses that code, so `raw` is read).
 */
export function codexImagePaths(name: string, input: Wire, raw: string): string[] {
  const tool = name.toLowerCase(), paths: string[] = [];
  if (tool === 'exec') {
    for (const match of raw.matchAll(EXEC_VIEW_IMAGE)) paths.push(match[2]);
    // Also matches the tail of the namespaced form above; the shared dedupe removes that copy.
    for (const match of raw.matchAll(VIEW_IMAGE)) paths.push(match[2]);
  } else if (tool === 'view_image') {
    const path = text(input.path || input.file_path);
    if (path) paths.push(path);
  }
  return staticImagePaths(paths);
}

/** Decode the escapes Codex leaves in a raw JS tool argument before it becomes a label. */
export function decodeJs(value: string): string {
  return value.replace(/\\(["'`\\nrt])/g, (_match, char: string) => char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char);
}
const EXEC_CALL = /tools\.exec_command\(\{\s*(?:cmd|command)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g;
const PATCH_CALL = /tools\.apply_patch\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/;
/**
 * Codex's `exec` tool is a JS cell, not JSON: the command lives inside
 * `tools.exec_command({cmd:"..."})`. Without lifting it out every call renders as a
 * bare `exec`, indistinguishable from the next one.
 */
export function codexExecSummary(source: string): string {
  const commands = [...source.matchAll(EXEC_CALL)]
    .map(match => decodeJs(match[1] ?? match[2] ?? match[3] ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (commands.length) {
    const first = commands[0].length > 120 ? `${commands[0].slice(0, 120)}…` : commands[0];
    return commands.length > 1 ? `${first} +${commands.length - 1}` : first;
  }
  const patch = PATCH_CALL.exec(source);
  if (patch) {
    const files = [...decodeJs(patch[1] ?? patch[2] ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(match => match[1].trim());
    if (files.length) return files.length > 1 ? `${files[0]} +${files.length - 1}` : files[0];
  }
  const image = /tools\.view_image\(\{\s*path\s*:\s*"([^"]+)"\s*[,}]/.exec(source)?.[1];
  if (image) return image;
  const stdin = /tools\.write_stdin\(\{[^}]*?session_id\s*:\s*(\d+)/.exec(source)?.[1];
  if (stdin) return `session ${stdin}`;
  // An unrecognized JS cell stays unnamed rather than echoing a line of code.
  return '';
}

/** Normalize a Codex tool call's raw input into the fields the shared collector reads. */
export function codexCallInput(name: string, raw: unknown): Wire {
  const parsed = argumentsOf(raw);
  if (typeof raw !== 'string') return parsed;
  if (name === 'exec') {
    const summary = codexExecSummary(raw);
    return summary ? { ...parsed, command: summary } : parsed;
  }
  if (name === 'wait') {
    const cell = text(parsed.cell_id);
    return cell ? { ...parsed, command: `cell ${cell}` } : parsed;
  }
  if (name === 'wait_agent') {
    const timeout = Number(parsed.timeout_ms);
    return { ...parsed, command: Number.isFinite(timeout) && timeout > 0 ? `等待 ${timeout}ms` : '等待子代理' };
  }
  return parsed;
}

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

/**
 * Codex injects AGENTS.md instructions and an environment snapshot as a synthetic user
 * message. They are model context, not something the person typed. Filter whole envelopes
 * and individual content parts; a real prompt in the same message must survive.
 */
export function codexContextOnly(text: string): boolean {
  const value = text.trim();
  return /^# AGENTS\.md instructions(?: for [^\r\n]+)?\r?\n\s*<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>(?:\s*<environment_context>[\s\S]*<\/environment_context>)?$/.test(value)
    || /^<(environment_context|permissions instructions|turn_aborted|subagent_notification)>[\s\S]*<\/\1>$/.test(value);
}

function parseJson(raw: unknown): Wire {
  if (typeof raw !== 'string') return {};
  try { return object(JSON.parse(raw)); } catch { return {}; }
}

/** The prompt's questions as the message stream's interaction block stores them. */
function interactionQuestionsOf(prompt: AgentPrompt): InteractionQuestion[] {
  return prompt.questions.map(question => ({
    question: question.question,
    ...(question.header ? { header: question.header } : {}),
    options: question.options.map(option => ({
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.key ? { key: option.key } : {}),
    })),
    ...(question.multiSelect === true ? { multiSelect: true } : {}),
    ...(question.custom === false ? { custom: false } : {}),
  }));
}

/**
 * Call ids whose rollout carries an explicit answer (`answers`/`answer`/`responses`, or
 * declined/cancelled). `{"accepted":true}` is delivery, not an answer, so an accepted-only
 * call stays a pending candidate (§7.1). Matching is by call id, which Codex keeps unique.
 */
function answeredPromptCalls(records: RecordLine[]): Set<string> {
  const asked = new Set<string>(), answered = new Set<string>();
  for (const row of records) {
    const payload = object(row.data.payload);
    if ((payload.type === 'function_call' || payload.type === 'custom_tool_call') && text(payload.name) === 'request_user_input_async') {
      const id = text(payload.call_id || payload.id);
      if (id) asked.add(id);
    }
  }
  if (!asked.size) return answered;
  for (const row of records) {
    const payload = object(row.data.payload);
    if (payload.type !== 'function_call_output' && payload.type !== 'custom_tool_call_output') continue;
    const id = text(payload.call_id);
    if (asked.has(id) && codexOutputAnswered(payload.output)) answered.add(id);
  }
  return answered;
}

export function parseCodexTranscript(records: RecordLine[], input: TranscriptInput): AgentParseResult {
  const header = records[0].data, meta = object(header.payload);
  if (header.type !== 'session_meta' || text(meta.id).toLowerCase() !== input.session.value.toLowerCase() || !sameCwd(meta.cwd, input.cwd)) fail('Codex session_meta 与 Herdr 会话 ID 或工作目录不一致');
  const out = collector(input, text(meta.id), timestamp(header.timestamp), { imagePaths: codexImagePaths, userContextOnly: codexContextOnly });
  const answeredCalls = answeredPromptCalls(records);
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
          const callId = text(payload.call_id || payload.id);
          const prompt = requestUserInputPrompt(callId, rawInput);
          if (prompt && answeredCalls.has(callId)) {
            // An explicit answer turns the prompt into history: one read-only interaction
            // block in the message stream, and the coordinator no longer offers it as pending.
            out.message(row, 'assistant', payload.id || payload.call_id, [{
              type: 'interaction', id: callId, questions: interactionQuestionsOf(prompt), answered: true,
            }]);
          } else if (prompt) prompts.push(prompt);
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
        if (value && !(role === 'user' && codexContextOnly(value))) {
          out.message(row, role, payload.id || data.uuid, [{ type: type === 'agent_reasoning' ? 'thinking' : 'text', text: value }]);
        }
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
