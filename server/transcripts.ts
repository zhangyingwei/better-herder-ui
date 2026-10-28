import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Agent, InteractionOption, InteractionQuestion, Message, MessageBlock, Run } from '../shared/types.js';

export interface TranscriptInput {
  kind: string;
  session: { kind: 'id' | 'path'; value: string };
  cwd: string;
  agentId: string;
  panelId: string;
}
export interface TranscriptRoots { claude: string; codex: string; pi: string }
export interface AgentTranscript {
  messages: Message[];
  children?: { agent: Agent; messages: Message[]; runs: Run[] }[];
  source: 'native' | 'unavailable';
  reason?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_RECORDS = 10_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Wire = Record<string, unknown>;
type RecordLine = { data: Wire; line: number };
class TranscriptError extends Error {}
const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const array = (value: unknown): Wire[] => Array.isArray(value) ? value.map(object) : [];
function fail(reason: string): never { throw new TranscriptError(reason); }
function unavailable(error: unknown): AgentTranscript {
  return { messages: [], children: [], source: 'unavailable', reason: error instanceof TranscriptError ? error.message : '无法读取 Herdr 关联的原生会话日志' };
}
function within(root: string, target: string): boolean {
  const rest = relative(root, target);
  return !rest || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}
function sameCwd(value: unknown, cwd: string): boolean {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0') && resolve(value) === resolve(cwd);
}
function validate(input: TranscriptInput): void {
  if (!input || !['claude', 'codex', 'pi'].includes(input.kind)) fail('不支持此代理的原生会话日志');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd) || input.cwd.includes('\0')) fail('Herdr 会话的工作目录无效');
  if (!input.session || !['id', 'path'].includes(input.session.kind) || typeof input.session.value !== 'string' || !input.session.value || input.session.value.includes('\0')) fail('Herdr 会话关联无效');
  if (typeof input.agentId !== 'string' || !input.agentId || typeof input.panelId !== 'string' || !input.panelId) fail('Herdr 代理或面板关联无效');
  if (input.session.kind === 'path') {
    if (input.kind !== 'pi' || !isAbsolute(input.session.value) || !input.session.value.endsWith('.jsonl')) fail('此代理需要精确的原生会话 ID');
  } else if (input.kind === 'pi' ? !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.session.value) : !UUID.test(input.session.value)) {
    fail('原生会话 ID 无效');
  }
}

/** Search names only: unrelated transcripts are never opened or selected by recency. */
async function findSession(root: string, id: string, kind: string): Promise<string> {
  const directories = [{ path: root, depth: 0 }];
  let found = '', scanned = 0;
  for (let i = 0; i < directories.length; i++) {
    const current = directories[i];
    const directory = await fs.opendir(current.path);
    for await (const entry of directory) {
      if (++scanned > MAX_RECORDS) fail('原生日志目录超过扫描上限');
      if (entry.isDirectory() && current.depth < 4 && !entry.name.startsWith('.')) {
        directories.push({ path: join(current.path, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && (entry.name === `${id}.jsonl` || entry.name.endsWith(`${kind === 'pi' ? '_' : '-'}${id}.jsonl`))) {
        if (found) fail('同一原生会话 ID 对应多份日志，无法可靠关联');
        found = join(current.path, entry.name);
      }
    }
  }
  if (!found) fail('未找到 Herdr 精确关联的原生会话日志');
  return found;
}

type FileIdentity = { root: string; path: string; actual: string; info: Stats; stamp: string };
const stamp = (info: Stats): string => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
async function inspect(root: string, path: string): Promise<FileIdentity> {
  const canonical = await fs.realpath(root);
  if (!within(canonical, resolve(path))) fail('原生会话日志不在允许的会话目录内');
  const info = await fs.lstat(path);
  if (!info.isFile()) fail('原生会话日志必须是常规文件');
  const actual = await fs.realpath(path);
  if (!within(canonical, actual)) fail('原生会话日志不在允许的会话目录内');
  if (info.size > MAX_BYTES) fail('原生会话日志超过 64 MiB 上限');
  return { root: canonical, path, actual, info, stamp: stamp(info) };
}

async function readLog(identity: FileIdentity): Promise<{ records: RecordLine[]; stable: boolean }> {
  const file = await fs.open(identity.actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const checked = await inspect(identity.root, identity.path);
    if (!info.isFile() || checked.actual !== identity.actual || info.ino !== checked.info.ino || info.dev !== checked.info.dev) fail('原生会话日志路径已变化，请重试');
    if (info.size > MAX_BYTES) fail('原生会话日志超过 64 MiB 上限');
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= MAX_BYTES) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_BYTES + 1 - size));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead)); size += bytesRead;
    }
    if (size > MAX_BYTES) fail('原生会话日志超过 64 MiB 上限');
    const after = await inspect(identity.root, identity.path);
    if (after.actual !== identity.actual || info.ino !== after.info.ino || info.dev !== after.info.dev) fail('原生会话日志路径已变化，请重试');
    const source = Buffer.concat(chunks, size).toString('utf8');
    const records: RecordLine[] = [];
    let offset = 0, line = 0;
    while (offset < source.length) {
      const newline = source.indexOf('\n', offset);
      const raw = source.slice(offset, newline < 0 ? source.length : newline).trim();
      line++; offset = newline < 0 ? source.length : newline + 1;
      if (!raw) continue;
      let value: unknown;
      try { value = JSON.parse(raw); }
      catch { if (newline < 0) break; fail('原生会话日志包含损坏的完整记录'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('无法识别原生会话日志格式');
      if (records.length >= MAX_RECORDS) fail('原生会话日志超过 10,000 条记录上限');
      records.push({ data: object(value), line });
    }
    if (!records.length) fail('原生会话日志尚无完整记录');
    return { records, stable: identity.stamp === after.stamp };
  } finally { await file.close(); }
}

function argumentsOf(value: unknown): Wire {
  if (typeof value !== 'string') return object(value);
  try { return object(JSON.parse(value)); } catch { return {}; }
}
function targetOf(input: Wire): string {
  return text(input.file_path || input.path || input.command || input.cmd || input.query || input.pattern || input.description || input.url);
}
function questionsOf(input: Wire): InteractionQuestion[] | undefined {
  const questions = array(input.questions).map(raw => {
    const question = object(raw), prompt = text(question.question);
    if (!prompt) return undefined;
    const options = array(question.options).map(raw => {
      const option = object(raw), label = text(option.label);
      return label ? { label, ...(text(option.description) ? { description: text(option.description) } : {}) } : undefined;
    }).filter((option): option is InteractionOption => !!option);
    return { question: prompt, ...(text(question.header) ? { header: text(question.header) } : {}), ...(question.multiSelect === true ? { multiSelect: true } : {}), options };
  }).filter((question): question is InteractionQuestion => !!question);
  return questions.length ? questions : undefined;
}
function mergeBlock(message: Message, block: MessageBlock): MessageBlock {
  for (const existing of message.blocks) {
    if (existing.type !== block.type) continue;
    if (existing.type === 'tool' && block.type === 'tool' && block.id && existing.id === block.id) return existing;
    if (existing.type === 'interaction' && block.type === 'interaction' && existing.id === block.id) return existing;
    if (existing.type === 'file' && block.type === 'file' && existing.path === block.path) { Object.assign(existing, block); return existing; }
    if ((existing.type === 'text' || existing.type === 'thinking') && (block.type === 'text' || block.type === 'thinking')) {
      if (existing.text === block.text || existing.text.startsWith(block.text)) return existing;
      if (block.text.startsWith(existing.text)) { existing.text = block.text; return existing; }
    }
  }
  message.blocks.push(block);
  return block;
}

function collector(input: TranscriptInput, sessionId: string, headerTime = '') {
  const messages = new Map<string, Message>();
  const tools = new Map<string, { block: Extract<MessageBlock, { type: 'tool' }>; message: Message; files: string[] }>();
  const interactions = new Map<string, Extract<MessageBlock, { type: 'interaction' }>>();
  function message(row: RecordLine, role: 'user' | 'assistant', nativeId: unknown, blocks: MessageBlock[]): Message | undefined {
    if (!blocks.length) return;
    const id = text(nativeId) || `${input.kind}:${sessionId}:${row.line}`;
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
  function tool(row: RecordLine, nativeId: unknown, callId: unknown, name: unknown, args: unknown, patch = '') {
    const id = text(callId), toolName = text(name);
    if (!id || !toolName) return;
    const inputArgs = argumentsOf(args), target = targetOf(inputArgs);
    const block: Extract<MessageBlock, { type: 'tool' }> = { type: 'tool', id, name: toolName, target, status: 'running' };
    const owner = message(row, 'assistant', nativeId, [block])!;
    const merged = owner.blocks.find(b => b.type === 'tool' && b.id === id) as typeof block;
    const files = /^(write|edit|multiedit)$/i.test(toolName) && target ? [target]
      : /(?:^|\.)apply_patch$/.test(toolName) ? [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(match => match[1].trim()) : [];
    tools.set(id, { block: merged, message: owner, files });
  }
  function result(callId: unknown, error: boolean, applied = true) {
    const found = tools.get(text(callId));
    if (!found) return;
    found.block.status = error ? 'error' : 'done';
    if (!error && applied) for (const path of found.files) mergeBlock(found.message, { type: 'file', path, applied: true });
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
      if (block.type === 'tool_result') { result(block.tool_use_id, block.is_error === true); answered(block.tool_use_id); }
    }
  }
  return { message, tool, result, content, messages: () => [...messages.values()] };
}

function claude(records: RecordLine[], input: TranscriptInput): Message[] {
  const sessionId = input.session.value;
  let associated = false, recognized = 0, unknown = 0;
  const out = collector(input, sessionId);
  const metadata = new Set(['mode', 'permission-mode', 'system', 'progress', 'queue-operation', 'file-history-snapshot', 'summary', 'last-prompt', 'custom-title', 'agent-name', 'agent-color', 'pr-link']);
  for (const row of records) {
    const data = row.data;
    if (data.sessionId !== undefined) {
      if (text(data.sessionId).toLowerCase() !== sessionId.toLowerCase()) fail('Claude 原生日志的会话 ID 与 Herdr 不一致');
      associated = true;
    }
    if (data.cwd !== undefined && !sameCwd(data.cwd, input.cwd)) fail('Claude 原生日志的工作目录与 Herdr 不一致');
    if (metadata.has(text(data.type))) continue;
    if (data.type !== 'user' && data.type !== 'assistant') { unknown++; continue; }
    const payload = object(data.message);
    if (payload.role !== data.type) { unknown++; continue; }
    recognized++;
    if (data.isMeta === true || data.isSidechain === true) continue;
    out.content(row, data.type, data.type === 'assistant' ? payload.id || data.uuid : data.uuid || payload.id, payload.content);
  }
  if (!associated) fail('Claude 原生日志缺少可靠的会话 ID');
  if (unknown && !recognized) fail('无法识别 Claude 原生会话日志格式');
  return out.messages();
}

function codex(records: RecordLine[], input: TranscriptInput): Message[] {
  const header = records[0].data, meta = object(header.payload);
  if (header.type !== 'session_meta' || text(meta.id).toLowerCase() !== input.session.value.toLowerCase() || !sameCwd(meta.cwd, input.cwd)) fail('Codex session_meta 与 Herdr 会话 ID 或工作目录不一致');
  const out = collector(input, text(meta.id), timestamp(header.timestamp));
  const nativeRoles = new Set(records.filter(r => r.data.type === 'response_item' && object(r.data.payload).type === 'message').map(r => text(object(r.data.payload).role)));
  const nativeReasoning = records.some(r => r.data.type === 'response_item' && object(r.data.payload).type === 'reasoning');
  let recognized = 0, unknown = 0;
  for (const row of records.slice(1)) {
    const data = row.data, payload = object(data.payload);
    if (data.type === 'session_meta') fail('Codex 原生日志包含重复会话头');
    if (data.type === 'turn_context') continue;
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
        out.tool(row, payload.id || payload.call_id, payload.call_id, payload.name, payload.arguments || payload.input, text(payload.input));
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        recognized++;
        const output = text(payload.output), metadata = argumentsOf(payload.output);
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
  return out.messages();
}

function pi(records: RecordLine[], input: TranscriptInput): Message[] {
  const header = records[0].data;
  if (header.type !== 'session' || !text(header.id) || !sameCwd(header.cwd, input.cwd)
    || (input.session.kind === 'id' && header.id !== input.session.value) || ![2, 3].includes(Number(header.version))) fail('Pi 原生会话头与 Herdr 关联不一致或版本不支持');
  const out = collector(input, text(header.id), timestamp(header.timestamp));
  const entries = records.slice(1), index = new Map<string, RecordLine>();
  for (const row of entries) {
    if (row.data.type === 'session') fail('Pi 原生日志包含重复会话头');
    if (text(row.data.id)) index.set(text(row.data.id), row);
  }
  const path: RecordLine[] = [], seen = new Set<string>();
  let current = entries.at(-1);
  while (current) {
    const id = text(current.data.id);
    if (!id || seen.has(id)) fail('Pi 原生会话分支链不完整');
    seen.add(id); path.push(current);
    const parent = current.data.parentId;
    if (parent === null) break;
    if (!text(parent) || !index.has(text(parent))) fail('Pi 原生会话分支链不完整');
    current = index.get(text(parent));
  }
  const metadata = new Set(['model_change', 'thinking_level_change', 'usage', 'compaction', 'context_edit', 'branch_summary', 'custom', 'custom_message', 'label', 'session_info']);
  let recognized = 0, unknown = 0;
  for (const row of path.reverse()) {
    if (metadata.has(text(row.data.type))) continue;
    if (row.data.type !== 'message') { unknown++; continue; }
    const payload = object(row.data.message); recognized++;
    if (payload.role === 'user' || payload.role === 'assistant') out.content(row, payload.role, row.data.id, payload.content);
    if (payload.role === 'toolResult') out.result(payload.toolCallId, payload.isError === true);
  }
  if (unknown && !recognized) fail('无法识别 Pi 原生会话日志格式');
  return out.messages();
}

/** All caches are bounded process memory. Every hit rechecks realpath, inode, mtime and size. */
export function createTranscriptReader(overrides: Partial<TranscriptRoots> = {}): (input: TranscriptInput) => Promise<AgentTranscript> {
  const roots: TranscriptRoots = { claude: join(homedir(), '.claude', 'projects'), codex: join(homedir(), '.codex', 'sessions'), pi: join(homedir(), '.pi', 'agent', 'sessions'), ...overrides };
  const cache = new Map<string, { stamp: string; result: AgentTranscript; bytes: number }>();
  const pending = new Map<string, Promise<AgentTranscript>>();
  let cachedBytes = 0;
  async function load(input: TranscriptInput, key: string): Promise<AgentTranscript> {
    const root = await fs.realpath(roots[input.kind as keyof TranscriptRoots]);
    const path = input.kind === 'claude'
      ? join(root, resolve(input.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${input.session.value}.jsonl`)
      : input.session.kind === 'path' ? input.session.value : await findSession(root, input.session.value, input.kind);
    const identity = await inspect(root, path);
    const previous = cache.get(key);
    if (previous?.stamp === `${identity.actual}:${identity.stamp}`) {
      cache.delete(key); cache.set(key, previous); return previous.result;
    }
    if (previous) { cachedBytes -= previous.bytes; cache.delete(key); }
    const { records, stable } = await readLog(identity);
    let result: AgentTranscript;
    try {
      const messages = input.kind === 'claude' ? claude(records, input) : input.kind === 'codex' ? codex(records, input) : pi(records, input);
      result = { messages, children: [], source: 'native' };
    } catch (error) { result = unavailable(error); }
    if (stable) {
      cache.set(key, { stamp: `${identity.actual}:${identity.stamp}`, result, bytes: identity.info.size }); cachedBytes += identity.info.size;
      while (cache.size > 8 || cachedBytes > MAX_BYTES) {
        const oldest = cache.keys().next().value!;
        cachedBytes -= cache.get(oldest)!.bytes; cache.delete(oldest);
      }
    }
    return result;
  }
  return async input => {
    try {
      validate(input);
      const key = JSON.stringify([input.kind, input.session.kind, input.session.value, resolve(input.cwd), input.agentId, input.panelId]);
      let reading = pending.get(key);
      if (!reading) { reading = load({ ...input, session: { ...input.session } }, key); pending.set(key, reading); }
      try { return structuredClone(await reading); }
      finally { if (pending.get(key) === reading) pending.delete(key); }
    } catch (error) { return unavailable(error); }
  };
}

export const readAgentTranscript = createTranscriptReader();
