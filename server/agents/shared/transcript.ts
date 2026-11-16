/**
 * Pure transcript parsing pieces shared by every Agent adapter.
 *
 * Nothing here touches the filesystem, Herdr or the transcript reader: adapters receive
 * already-decoded rows and return normalized messages. That keeps `server/transcripts.ts`
 * limited to discovery, validation, reading, caching, paging and child-file IO.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { FileChange, InteractionOption, InteractionQuestion, Message, MessageBlock } from '../../../shared/types.js';
import { capChange, changeFromApplyPatch, changeFromTool, changeFromUnified, normalizeHunks } from '../../diff.js';
import { samePath } from '../../native-path.js';
import type { BackgroundTaskEvent, TranscriptInput } from '../../transcripts.js';
import type { AgentPrompt, AgentPromptOption, AgentPromptQuestion } from '../types.js';

export type Wire = Record<string, unknown>;
export interface RecordLine {
  data: Wire;
  line: number;
  /** Byte offset of this record's first line; stripped from the public transcript. */
  offset?: number;
}

/**
 * The pure half of a parsed native log. Named `ParsedRows` rather than `ParsedTranscript`
 * because `AgentAdapter.transcript.parse` already owns that name for the
 * `{ transcript, prompts }` envelope.
 */
export interface ParsedRows {
  messages: Message[];
  model?: string;
  reasoning?: string;
  background?: BackgroundTaskEvent[];
  messageOffsets?: Record<string, number>;
}

/** What a per-Agent parse module returns: normalized rows plus native structured prompts. */
export interface AgentParseResult extends ParsedRows {
  prompts: AgentPrompt[];
}

export class TranscriptError extends Error {}
export function fail(reason: string): never { throw new TranscriptError(reason); }

export const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
export const text = (value: unknown): string => typeof value === 'string' ? value : '';
export const array = (value: unknown): Wire[] => Array.isArray(value) ? value.map(object) : [];

export function within(root: string, target: string): boolean {
  const rest = relative(root, target);
  return !rest || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}

export function timestamp(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export function sameCwd(value: unknown, cwd: string): boolean {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0') && samePath(resolve(value), resolve(cwd));
}

/** Claude records the cwd of each entry, so an Agent that ran `cd` inside the project must stay readable. */
export function sameCwdOrInside(value: unknown, cwd: string): boolean {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) return false;
  return within(resolve(cwd), resolve(value));
}

export function argumentsOf(value: unknown): Wire {
  if (typeof value !== 'string') return object(value);
  try { return object(JSON.parse(value)); } catch { return {}; }
}

export function targetOf(input: Wire): string {
  // Codex's collaboration tools use `target` / `task_name` / `title`; the question
  // prompt itself is the only useful target a request_user_input call carries.
  return text(input.file_path || input.path || input.command || input.cmd || input.query || input.pattern || input.description || input.url
    || input.target || input.task_name || input.title || object(array(input.questions)[0]).title || object(array(input.questions)[0]).question);
}

export function questionsOf(input: Wire): InteractionQuestion[] | undefined {
  const questions = array(input.questions).map(raw => {
    const question = object(raw), prompt = text(question.question);
    if (!prompt) return undefined;
    const rawOptions = array(question.options);
    const options = rawOptions.map(raw => {
      const option = object(raw), label = text(option.label);
      return label ? { label, ...(text(option.description) ? { description: text(option.description) } : {}) } : undefined;
    }).filter((option): option is InteractionOption => !!option);
    // Claude's preview layout (any option carries `preview`) swaps the custom row for a note
    // prompt, so the panel must not offer a free-text answer for these questions.
    const preview = rawOptions.some(raw => object(raw).preview !== undefined);
    return { question: prompt, ...(text(question.header) ? { header: text(question.header) } : {}), ...(question.multiSelect === true ? { multiSelect: true } : {}), ...(preview ? { custom: false } : {}), options };
  }).filter((question): question is InteractionQuestion => !!question);
  return questions.length ? questions : undefined;
}

/** Convert one normalized question into the adapter model, keeping per-question capabilities. */
export function promptQuestions(questions: InteractionQuestion[]): AgentPromptQuestion[] {
  return questions.map(question => ({
    question: question.question,
    ...(question.header ? { header: question.header } : {}),
    options: question.options.map(option => ({
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.key ? { key: option.key } : {}),
    } as AgentPromptOption)),
    ...(question.multiSelect === true ? { multiSelect: true } : {}),
    ...(question.custom === false ? { custom: false } : {}),
  }));
}

/** A native question block as the adapter-level prompt card model. */
export function promptFromQuestions(id: string, questions: InteractionQuestion[], title?: string): AgentPrompt {
  return {
    id,
    kind: 'question',
    title: title || questions[0]?.question || '问题',
    questions: promptQuestions(questions),
    allowCancel: true,
    source: 'native',
    confidence: 'exact',
  };
}

/**
 * Native prompts already normalized into the message stream. Liveness is decided by the
 * coordinator (§7.1), so this returns every structured prompt the log contains, not just
 * the latest unanswered one.
 */
export function promptsOfMessages(messages: Message[]): AgentPrompt[] {
  const prompts: AgentPrompt[] = [];
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === 'interaction') prompts.push(promptFromQuestions(block.id, block.questions));
    }
  }
  return prompts;
}

export function mergeBlock(message: Message, block: MessageBlock): MessageBlock {
  for (const existing of message.blocks) {
    if (existing.type !== block.type) continue;
    if (existing.type === 'tool' && block.type === 'tool' && block.id && existing.id === block.id) return existing;
    if (existing.type === 'interaction' && block.type === 'interaction' && existing.id === block.id) return existing;
    if (existing.type === 'file' && block.type === 'file' && existing.path === block.path) { Object.assign(existing, block); return existing; }
    // One picture read twice (or merged across pages) keeps a single card.
    if (existing.type === 'image' && block.type === 'image' && existing.path === block.path) return existing;
    if ((existing.type === 'text' || existing.type === 'thinking') && (block.type === 'text' || block.type === 'thinking')) {
      if (existing.text === block.text || existing.text.startsWith(block.text)) return existing;
      if (block.text.startsWith(existing.text)) { existing.text = block.text; return existing; }
    }
  }
  message.blocks.push(block);
  return block;
}

export interface PendingTool { block: Extract<MessageBlock, { type: 'tool' }>; message: Message; files: string[]; imagePaths: string[]; input: Wire; name: string; patch: string; failed: boolean }

/** Extensions a transcript preview can render; SVG stays out because it is active markup. */
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|bmp|avif|ico)$/i;
const MAX_IMAGES = 8;
/** Codex reaches view_image through its JS `exec` tool; only static object literals are reliable. */
const EXEC_VIEW_IMAGE = /tools?\.view_image\s*\(\s*\{\s*path\s*:\s*(["'`])([^"'`]+)\1/g;
const VIEW_IMAGE = /view_image\s*\(\s*\{\s*path\s*:\s*(["'`])([^"'`]+)\1/g;

/**
 * The picture files a tool call read, in the log's own spelling. `raw` is the unparsed input,
 * which is the only place Codex's `exec` call keeps its JavaScript.
 */
export function imageReadPaths(kind: string, name: string, input: Wire, raw: string): string[] {
  const tool = name.toLowerCase(), paths: string[] = [];
  if (kind === 'claude' && tool === 'read') {
    const path = text(input.file_path || input.path);
    if (path) paths.push(path);
  } else if (kind === 'pi' && tool === 'read') {
    const path = text(input.path || input.file_path);
    if (path) paths.push(path);
  } else if (kind === 'codex') {
    if (tool === 'exec') {
      for (const match of raw.matchAll(EXEC_VIEW_IMAGE)) paths.push(match[2]);
      // Also matches the tail of the namespaced form above; the dedupe below removes that copy.
      for (const match of raw.matchAll(VIEW_IMAGE)) paths.push(match[2]);
    } else if (tool === 'view_image') {
      const path = text(input.path || input.file_path);
      if (path) paths.push(path);
    }
  }
  // A concatenated or interpolated path is not a static file; `${` only appears in template strings.
  return paths.filter((path, index) => !path.includes('${') && IMAGE_PATH.test(path) && paths.indexOf(path) === index).slice(0, MAX_IMAGES);
}

/**
 * The change behind a file card, in order of fidelity: the CLI's own structured patch,
 * then a patch from the tool result or input, then the old/new text the call carried.
 * A result for another file (a multi-file patch) is never applied to this card.
 */
export function fileChange(found: PendingTool, meta: Wire, path: string): FileChange | undefined {
  const target = text(meta.filePath);
  const sameFile = !target || normalisedTarget(target) === normalisedTarget(path) || target.endsWith(`/${path}`) || path.endsWith(`/${target}`);
  const flags: Partial<FileChange> = {
    ...(meta.type === 'create' ? { created: true } : {}),
    ...(meta.replaceAll === true ? { replacedAll: true } : {}),
  };
  const native = sameFile ? normalizeHunks(meta.structuredPatch) : undefined;
  if (native) return capChange({ hunks: native, added: 0, removed: 0, located: true, ...flags });
  const patch = text(meta.patch) || text(meta.diff);
  const unified = patch ? changeFromUnified(patch) : undefined;
  if (unified) return capChange({ ...unified, ...flags });
  if (/(?:^|\.)apply_patch$/i.test(found.name)) {
    const applied = changeFromApplyPatch(found.patch, path);
    if (applied) return capChange({ ...applied, ...flags });
  }
  const input = changeFromTool(found.name, found.input);
  return input ? capChange({ ...input, ...flags }) : undefined;
}
const normalisedTarget = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '');

export function collector(input: TranscriptInput, sessionId: string, headerTime = '') {
  const messages = new Map<string, Message>();
  /** The byte offset where each message first appears; paging uses the oldest record. */
  const offsets = new Map<string, number>();
  const tools = new Map<string, PendingTool>();
  const interactions = new Map<string, Extract<MessageBlock, { type: 'interaction' }>>();
  function message(row: RecordLine, role: 'user' | 'assistant', nativeId: unknown, blocks: MessageBlock[]): Message | undefined {
    if (!blocks.length) return;
    const id = text(nativeId) || `${input.kind}:${sessionId}:${row.line}`;
    // A message can span several records; only the earliest one is a valid page boundary.
    if (row.offset !== undefined) {
      const previous = offsets.get(id);
      if (previous === undefined || row.offset < previous) offsets.set(id, row.offset);
    }
    let entry = messages.get(id);
    if (entry && entry.role !== role) fail('原生会话消息 ID 存在角色冲突');
    if (!entry) {
      entry = { id, panelId: input.panelId, agentId: input.agentId, role, blocks: [],
        createdAt: timestamp(row.data.timestamp) || timestamp(object(row.data.message).timestamp) || headerTime };
      messages.set(id, entry);
    }
    for (const block of blocks) mergeBlock(entry, block);
    return entry;
  }
  function tool(row: RecordLine, nativeId: unknown, callId: unknown, name: unknown, args: unknown, patch = '', status = '') {
    const id = text(callId), toolName = text(name);
    if (!id || !toolName) return;
    const inputArgs = argumentsOf(args), target = targetOf(inputArgs);
    const block: Extract<MessageBlock, { type: 'tool' }> = { type: 'tool', id, name: toolName, target, status: 'running' };
    const owner = message(row, 'assistant', nativeId, [block])!;
    const merged = owner.blocks.find(b => b.type === 'tool' && b.id === id) as typeof block;
    const editing = /^(write|edit|multiedit)$/i.test(toolName) || /(?:^|\.)apply_patch$/.test(toolName);
    const files = /^(write|edit|multiedit)$/i.test(toolName) && target ? [target]
      : /(?:^|\.)apply_patch$/.test(toolName) ? [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(match => match[1].trim()) : [];
    // Only editing tools keep their input: diffs are built from it when the result has no native patch.
    const imagePaths = imageReadPaths(input.kind, toolName, inputArgs, patch);
    // Codex records the outcome on the call itself; Claude/Pi carry no status and rely on the result row.
    const failed = /^(?:failed|error|cancelled)$/i.test(status);
    tools.set(id, { block: merged, message: owner, files, imagePaths, input: editing ? inputArgs : {}, name: toolName, patch: editing ? patch : '', failed });
  }
  function result(callId: unknown, error: boolean, applied = true, meta: Wire = {}, output = '') {
    const found = tools.get(text(callId));
    if (!found) return;
    // A background command reports success the moment it is started; it is still running.
    // The CLI's own receipt starts with this line; a command that merely prints it must stay foreground.
    const taskId = text(meta.backgroundTaskId) || /^Command running in background with ID:\s*([\w-]+)/.exec(output.trimStart())?.[1] || '';
    if (taskId) {
      const previous = found.block.background;
      const status = previous && previous.status !== 'running' ? previous.status : 'running';
      const path = /Output is being written to:\s*(\S+\.output)/.exec(output)?.[1] || previous?.output;
      found.block.status = status;
      found.block.background = { id: taskId, status, ...(path ? { output: path } : {}), ...(previous?.summary ? { summary: previous.summary } : {}) };
      return;
    }
    const failed = error || found.failed;
    found.block.status = failed ? 'error' : 'done';
    if (failed) return;
    // A picture is readable even when the call's file-card semantics (`applied`) cannot be
    // proven: Codex writes `custom_tool_call_output.output` as an object, never "Success.".
    for (const path of found.imagePaths) mergeBlock(found.message, { type: 'image', path, toolId: found.block.id });
    if (!applied) return;
    for (const path of found.files) {
      const change = fileChange(found, meta, path);
      mergeBlock(found.message, { type: 'file', path, applied: true, ...(change ? { change, added: change.added, removed: change.removed } : {}) });
    }
  }
  /**
   * Claude Code records a finished background task as a queue-operation row holding a
   * `<task-notification>`, never as another tool_result. Every notice is reported to the
   * caller so a start record that has left the tail window can still be updated; only a
   * block that actually announced itself as a background task is changed here, because
   * foreground tool calls receive these notices in some CLI modes too.
   */
  const notices: BackgroundTaskEvent[] = [];
  function notification(content: string): boolean {
    const body = /<task-notification>([\s\S]*?)<\/task-notification>/.exec(content)?.[1];
    if (!body) return false;
    const field = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body)?.[1]?.trim() ?? '';
    const toolId = field('tool-use-id'), taskId = field('task-id');
    if (!toolId && !taskId) return false;
    const native = field('status');
    const status = native === 'completed' ? 'done' : native === 'failed' ? 'error' : native === 'stopped' ? 'cancelled' : 'running';
    const path = field('output-file'), summary = field('summary');
    notices.push({ ...(toolId ? { toolId } : {}), taskId, status, ...(path ? { output: path } : {}), ...(summary ? { summary } : {}) });
    const found = (toolId ? tools.get(toolId) : undefined)
      ?? [...tools.values()].find(item => item.block.background?.id === taskId);
    const previous = found?.block.background;
    if (!found || !previous) return true;
    found.block.status = status;
    found.block.background = { id: taskId || previous.id, status, ...(path || previous.output ? { output: path || previous.output } : {}), ...(summary ? { summary } : previous.summary ? { summary: previous.summary } : {}) };
    return true;
  }
  /** A question UI is answered exactly when its tool_result arrives; that is what ends the blocked wait. */
  function interaction(row: RecordLine, nativeId: unknown, callId: unknown, args: unknown): boolean {
    const id = text(callId), questions = questionsOf(argumentsOf(args));
    if (!id || !questions) return false;
    const block: Extract<MessageBlock, { type: 'interaction' }> = { type: 'interaction', id, questions, answered: false };
    const owner = message(row, 'assistant', nativeId, [block])!;
    const merged = owner.blocks.find(b => b.type === 'interaction' && b.id === id) as typeof block;
    interactions.set(id, merged);
    return true;
  }
  function answered(callId: unknown) {
    const block = interactions.get(text(callId));
    if (block) block.answered = true;
  }
  function content(row: RecordLine, role: 'user' | 'assistant', nativeId: unknown, value: unknown) {
    if (typeof value === 'string') { if (value) message(row, role, nativeId, [{ type: 'text', text: value }]); return; }
    for (const block of array(value)) {
      if (['text', 'input_text', 'output_text'].includes(text(block.type)) && typeof block.text === 'string' && block.text) message(row, role, nativeId, [{ type: 'text', text: block.text }]);
      if (role === 'assistant' && block.type === 'thinking' && !block.redacted && text(block.thinking || block.text)) message(row, role, nativeId, [{ type: 'thinking', text: text(block.thinking || block.text) }]);
      if (role === 'assistant' && (block.type === 'tool_use' || block.type === 'toolCall')) {
        if (text(block.name) === 'AskUserQuestion' && interaction(row, nativeId, block.id, block.input || block.arguments)) continue;
        tool(row, nativeId, block.id, block.name, block.input || block.arguments);
      }
      if (block.type === 'tool_result') {
        const output = typeof block.content === 'string' ? block.content : array(block.content).map(item => text(item.text)).join('\n');
        result(block.tool_use_id, block.is_error === true, true, object(row.data.toolUseResult ?? row.data.tool_use_result), output);
        answered(block.tool_use_id);
      }
    }
  }
  /** A command typed by the user is visible; the picker's own /model and /effort stay out of the flow. */
  function command(row: RecordLine, nativeId: unknown, name: string, args: string) {
    const block: MessageBlock = args ? { type: 'command', name, args } : { type: 'command', name };
    message(row, 'user', nativeId, [block]);
  }
  return { message, tool, result, notification, content, command, messages: () => [...messages.values()], notifications: () => notices, messageOffsets: () => Object.fromEntries(offsets) };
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
