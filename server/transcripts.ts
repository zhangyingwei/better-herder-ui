import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Agent, BackgroundTask, FileChange, InteractionOption, InteractionQuestion, Message, MessageBlock, Run, Status } from '../shared/types.js';
import { createCodexSessionIndex, type CodexChildFile, type CodexSessionIndex } from './codex-sessions.js';
import { capChange, changeFromApplyPatch, changeFromTool, changeFromUnified, normalizeHunks } from './diff.js';
import { samePath } from './native-path.js';

export interface TranscriptInput {
  kind: string;
  session: { kind: 'id' | 'path'; value: string };
  cwd: string;
  agentId: string;
  panelId: string;
}
export interface TranscriptRoots { claude: string; codex: string; pi: string }
/** One completion notice, whether or not its tool call is inside this transcript window. */
export interface BackgroundTaskEvent { toolId?: string; taskId: string; status: BackgroundTask['status']; output?: string; summary?: string }
export interface AgentTranscript {
  messages: Message[];
  children?: { agent: Agent; messages: Message[]; runs: Run[]; /** Internal transport-window input for a subagent; never part of the public Agent. */ window?: { identity: string; offsets: Record<string, number> } }[];
  source: 'native' | 'unavailable';
  reason?: string;
  /** The Agent has not written its native log yet; this is not a corrupt or unsupported log. */
  missing?: boolean;
  /** Byte offset of the oldest record in this page; feed back as "before" to load earlier messages. */
  cursor?: number;
  hasMore?: boolean;
  /** Latest model/effort the native CLI recorded or selected; neither guesses provider availability. */
  model?: string;
  reasoning?: string;
  /** Completion notices seen in this window; the caller keeps them after the start record leaves the page. */
  background?: BackgroundTaskEvent[];
  /** Claude only: byte offset of the earliest record for each message id. */
  messageOffsets?: Record<string, number>;
}
interface ParsedTranscript { messages: Message[]; model?: string; reasoning?: string; background?: BackgroundTaskEvent[]; messageOffsets?: Record<string, number> }

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_RECORDS = 10_000;
/**
 * Process-memory cache bounds. One entry belongs to one Agent (the key includes its pane and
 * panel), so the entry count must stay above the number of Agents a workbench keeps open:
 * below that, the LRU evicts entries every poll and every refresh re-reads and re-parses the
 * same tail windows. The byte cap keeps that bounded when the retained windows are large.
 */
const CACHE_ENTRIES = 64;
const CACHE_BYTES = 256 * 1024 * 1024;
/** Claude history is read in tail windows so long sessions keep their messages instead of falling back to terminal text. */
const CLAUDE_PAGE_BYTES = 4 * 1024 * 1024;
const CLAUDE_PAGE_RECORDS = 3_000;
const CLAUDE_HEAD_BYTES = 256 * 1024;
/** Subagents live in <sessionId>/subagents/agent-<id>.jsonl; read a bounded tail of each. */
const CLAUDE_CHILD_BYTES = 2 * 1024 * 1024;
const CLAUDE_CHILD_RECORDS = 2_000;
/** A Codex subagent is its own rollout file; the same tail bound keeps a huge child affordable. */
const CODEX_CHILD_BYTES = 2 * 1024 * 1024;
const CODEX_CHILD_RECORDS = 2_000;
const MAX_CHILDREN = 20;
const CHILD_META_BYTES = 64 * 1024;
const CHILD_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
export interface TranscriptPage { before?: number }
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Wire = Record<string, unknown>;
type RecordLine = { data: Wire; line: number; /** Byte offset of this record's first line; stripped from the public transcript. */ offset?: number };
interface ChildFile { path: string; metaPath: string; agentId: string; size: number; stamp: string }
class TranscriptError extends Error {}
const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const array = (value: unknown): Wire[] => Array.isArray(value) ? value.map(object) : [];
function fail(reason: string): never { throw new TranscriptError(reason); }
function unavailable(error: unknown): AgentTranscript {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
  return { messages: [], children: [], source: 'unavailable', ...(code === 'ENOENT' || code === 'ENOTDIR' ? { missing: true } : {}), reason: error instanceof TranscriptError ? error.message : '无法读取 Herdr 关联的原生会话日志' };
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
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0') && samePath(resolve(value), resolve(cwd));
}
/** Claude records the cwd of each entry, so an Agent that ran `cd` inside the project must stay readable. */
function sameCwdOrInside(value: unknown, cwd: string): boolean {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) return false;
  return within(resolve(cwd), resolve(value));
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
  return { root: canonical, path, actual, info, stamp: stamp(info) };
}

/** Read a byte range, aligned to the line boundaries inside it. */
async function readRange(identity: FileIdentity, start: number, end: number, maxRecords: number): Promise<{ records: RecordLine[]; cursor: number }> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > identity.info.size) fail('原生会话读取范围无效');
  const file = await fs.open(identity.actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const checked = await inspect(identity.root, identity.path);
    if (!info.isFile() || checked.actual !== identity.actual || info.ino !== checked.info.ino || info.dev !== checked.info.dev) fail('原生会话日志路径已变化，请重试');
    if (end > info.size) fail('原生会话日志已缩短，请刷新后重试');
    const length = end - start;
    const buffer = Buffer.allocUnsafe(length);
    let size = 0;
    while (size < length) {
      const { bytesRead } = await file.read(buffer, size, length - size, start + size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await inspect(identity.root, identity.path);
    if (after.actual !== identity.actual || after.info.ino !== info.ino || after.info.dev !== info.dev) fail('原生会话日志路径已变化，请重试');
    const bytes = buffer.subarray(0, size);
    const atEnd = end >= after.info.size;
    let from = 0, line = 0;
    if (start > 0) {
      const newline = bytes.indexOf(10);
      if (newline < 0) return { records: [], cursor: end };
      from = newline + 1;
    }
    let position = start + from;
    let cursor = position;
    const records: (RecordLine & { offset: number })[] = [];
    while (from < bytes.length) {
      const newline = bytes.indexOf(10, from);
      if (newline < 0 && !atEnd) break;
      const raw = bytes.subarray(from, newline < 0 ? bytes.length : newline).toString('utf8').trim();
      const lineStart = position;
      position = newline < 0 ? end : position + (newline - from) + 1;
      from = newline < 0 ? bytes.length : newline + 1;
      line++;
      if (!raw) continue;
      let value: unknown;
      try { value = JSON.parse(raw); }
      catch { if (newline < 0) break; fail('原生会话日志包含损坏的完整记录'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('无法识别原生会话日志格式');
      records.push({ data: object(value), line, offset: lineStart });
    }
    const kept = records.length > maxRecords ? records.slice(-maxRecords) : records;
    if (!kept.length) return { records: [], cursor };
    cursor = kept[0].offset;
    return { records: kept, cursor };
  } finally { await file.close(); }
}

/** Validate association from the head; a tail window alone might not carry the session fields. */
async function claudeHead(identity: FileIdentity, input: TranscriptInput): Promise<void> {
  const end = Math.min(identity.info.size, CLAUDE_HEAD_BYTES);
  if (end <= 0) return;
  const { records } = await readRange(identity, 0, end, 100);
  let associated = false;
  for (const row of records) {
    const data = row.data;
    if (data.sessionId !== undefined) {
      if (text(data.sessionId).toLowerCase() !== input.session.value.toLowerCase()) fail('Claude 原生日志的会话 ID 与 Herdr 不一致');
      associated = true;
    }
    if (data.cwd !== undefined && !sameCwdOrInside(data.cwd, input.cwd)) fail('Claude 原生日志的工作目录与 Herdr 不一致');
  }
  if (records.length && !associated) fail('Claude 原生日志缺少可靠的会话 ID');
}

/** The newest complete lines that end at `end`, growing the window if one record is larger than a page. */
async function claudeWindow(identity: FileIdentity, end: number, maxRecords: number): Promise<{ records: RecordLine[]; cursor: number }> {
  let span = CLAUDE_PAGE_BYTES;
  for (;;) {
    const start = Math.max(0, end - span);
    const result = await readRange(identity, start, end, maxRecords);
    if (result.records.length) return result;
    if (start === 0) fail('原生会话日志尚无完整记录');
    span *= 2;
  }
}

/** Claude keeps every subagent under <sessionId>/subagents; never read outside that session directory. */
async function claudeSubagents(identity: FileIdentity, input: TranscriptInput): Promise<{ root: string; files: ChildFile[] } | undefined> {
  try {
    const session = await fs.realpath(join(dirname(identity.path), input.session.value));
    if (!within(identity.root, session)) return undefined;
    const root = await fs.realpath(join(session, 'subagents'));
    if (!within(session, root)) return undefined;
    return { root, files: await claudeChildFiles(root) };
  } catch { return undefined; }
}

async function claudeChildFiles(directory: string): Promise<ChildFile[]> {
  let names: string[];
  try { names = await fs.readdir(directory); } catch { return []; }
  const found: (ChildFile & { mtime: number })[] = [];
  for (const name of names) {
    const match = CHILD_FILE.exec(name);
    if (!match) continue;
    const path = join(directory, name), metaPath = join(directory, `agent-${match[1]}.meta.json`);
    try {
      const info = await fs.stat(path);
      if (!info.isFile()) continue;
      const meta = await fs.stat(metaPath).catch(() => undefined);
      found.push({ path, metaPath, agentId: match[1], size: info.size, mtime: info.mtimeMs,
        stamp: `${match[1]}:${info.size}:${info.mtimeMs}:${meta?.size ?? 0}:${meta?.mtimeMs ?? 0}` });
    } catch { /* A child that disappears between readdir and stat is simply not listed. */ }
  }
  // Bound long sessions by keeping the newest children, then order stamps deterministically.
  found.sort((a, b) => b.mtime - a.mtime || a.agentId.localeCompare(b.agentId));
  return found.slice(0, MAX_CHILDREN).sort((a, b) => a.agentId.localeCompare(b.agentId))
    .map(({ mtime: _mtime, ...file }) => file);
}

async function childMeta(root: string, path: string): Promise<Wire> {
  try {
    const identity = await inspect(root, path);
    if (identity.info.size > CHILD_META_BYTES) return {};
    return object(JSON.parse(await fs.readFile(identity.actual, 'utf8')));
  } catch { return {}; }
}

function argumentsOf(value: unknown): Wire {
  if (typeof value !== 'string') return object(value);
  try { return object(JSON.parse(value)); } catch { return {}; }
}
function targetOf(input: Wire): string {
  // Codex's collaboration tools use `target` / `task_name` / `title`; the question
  // prompt itself is the only useful target a request_user_input call carries.
  return text(input.file_path || input.path || input.command || input.cmd || input.query || input.pattern || input.description || input.url
    || input.target || input.task_name || input.title || object(array(input.questions)[0]).title || object(array(input.questions)[0]).question);
}
function questionsOf(input: Wire): InteractionQuestion[] | undefined {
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
function mergeBlock(message: Message, block: MessageBlock): MessageBlock {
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

interface PendingTool { block: Extract<MessageBlock, { type: 'tool' }>; message: Message; files: string[]; imagePaths: string[]; input: Wire; name: string; patch: string; failed: boolean }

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
function imageReadPaths(kind: string, name: string, input: Wire, raw: string): string[] {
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
function fileChange(found: PendingTool, meta: Wire, path: string): FileChange | undefined {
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

function collector(input: TranscriptInput, sessionId: string, headerTime = '') {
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

/** Validate the Herdr association carried by Claude records; returns whether the window had one. */
function claudeAssociation(records: RecordLine[], input: TranscriptInput): boolean {
  const sessionId = input.session.value;
  let associated = false;
  for (const row of records) {
    const data = row.data;
    if (data.sessionId !== undefined) {
      if (text(data.sessionId).toLowerCase() !== sessionId.toLowerCase()) fail('Claude 原生日志的会话 ID 与 Herdr 不一致');
      associated = true;
    }
    if (data.cwd !== undefined && !sameCwdOrInside(data.cwd, input.cwd)) fail('Claude 原生日志的工作目录与 Herdr 不一致');
  }
  return associated;
}

// Claude 2.1.312 puts <command-message> first; older logs lead with <command-name>.
const COMMAND_ROW = /^\s*<command-(?:name|message)>/;
const COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
/** Claude Code wraps pasted input in this tag; it marks transport, not message content. */
const PASTED_CONTENT = /^\s*<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>\s*$/;
const LOCAL_STDOUT = /^<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/;
const LOCAL_COMMAND_META = /^<local-command-(?:caveat|stderr)>/;
/** Claude records slash commands as user rows; they are UI output, not conversation messages. */
function claudeCommand(raw: string): { name: string; args: string } | null {
  if (!COMMAND_ROW.test(raw)) return null;
  const name = COMMAND_NAME.exec(raw)?.[1]?.trim();
  if (!name) return null;
  return { name, args: COMMAND_ARGS.exec(raw)?.[1]?.trim() ?? '' };
}

function claude(records: RecordLine[], input: TranscriptInput, mustAssociate = true, includeSidechain = false): ParsedTranscript {
  const sessionId = input.session.value;
  const associated = claudeAssociation(records, input);
  let recognized = 0, unknown = 0;
  const out = collector(input, sessionId);
  const metadata = new Set(['mode', 'permission-mode', 'system', 'progress', 'queue-operation', 'file-history-snapshot', 'summary', 'last-prompt', 'custom-title', 'agent-name', 'agent-color', 'pr-link']);
  let selectedModel = '', selectedReasoning = '', actualModel = '', actualReasoning = '';
  let pendingCommand: { name: string; args: string } | null = null;
  for (const row of records) {
    const data = row.data;
    // A background task's completion lives in a queue row, not in the conversation itself.
    if (data.type === 'queue-operation') { out.notification(text(data.content)); continue; }
    if (metadata.has(text(data.type))) continue;
    if (data.type !== 'user' && data.type !== 'assistant') { unknown++; continue; }
    const payload = object(data.message);
    if (payload.role !== data.type) { unknown++; continue; }
    recognized++;
    if (data.isMeta === true || (!includeSidechain && data.isSidechain === true)) continue;
    // A finished background task is also recorded as a system user row; the queue row above
    // already updated its tool block, and this row would render as a raw <task-notification>.
    if (data.type === 'user' && text(object(data.origin).kind) === 'task-notification') continue;
    if (data.type === 'user' && typeof payload.content === 'string') {
      const raw = payload.content;
      const command = claudeCommand(raw);
      if (command) {
        pendingCommand = command;
        if (!/^\/(?:model|effort|thinking|reasoning)$/i.test(command.name)) out.command(row, data.uuid || payload.id, command.name, command.args);
        continue;
      }
      if (LOCAL_COMMAND_META.test(raw)) { pendingCommand = null; continue; }
      const stdout = LOCAL_STDOUT.exec(raw);
      if (stdout) {
        const output = stdout[1].trim();
        // A rejected command leaves the previous selection in force.
        if (pendingCommand?.name === '/model' && /^Set model to\b/.test(output) && pendingCommand.args) selectedModel = pendingCommand.args;
        if (pendingCommand?.name === '/effort' && /^Set effort level to\b/.test(output) && pendingCommand.args) selectedReasoning = pendingCommand.args;
        pendingCommand = null;
        continue;
      }
    }
    if (data.type === 'assistant') {
      if (text(payload.model)) actualModel = text(payload.model);
      if (text(data.effort)) actualReasoning = text(data.effort);
    }
    const userText = data.type === 'user' && typeof payload.content === 'string'
      ? PASTED_CONTENT.exec(payload.content)?.[1]?.trim() ?? payload.content
      : payload.content;
    out.content(row, data.type, data.type === 'assistant' ? payload.id || data.uuid : data.uuid || payload.id, userText);
  }
  if (mustAssociate && !associated) fail('Claude 原生日志缺少可靠的会话 ID');
  if (unknown && !recognized) fail('无法识别 Claude 原生会话日志格式');
  // The last successful slash command is the user's explicit choice; the assistant row is what ran.
  // Prefer the choice so routed aliases keep the option the user selected.
  return { messages: out.messages(), model: selectedModel || actualModel, reasoning: selectedReasoning || actualReasoning, background: out.notifications(), messageOffsets: out.messageOffsets() };
}

/** Teammate logs may have neither finished metadata nor a parent toolUseId. Only the
 * latest non-meta turn can finish them: a follow-up user message/tool call resumes work. */
function claudeChildTurnFinished(records: RecordLine[]): boolean {
  for (let i = records.length - 1; i >= 0; i--) {
    const data = records[i].data;
    if (data.isMeta === true || (data.type !== 'user' && data.type !== 'assistant')) continue;
    const message = object(data.message);
    if (message.role !== data.type) continue;
    return data.type === 'assistant' && message.stop_reason === 'end_turn'
      && array(message.content).some(block => block.type === 'text' && !!text(block.text))
      && !array(message.content).some(block => block.type === 'tool_use');
  }
  return false;
}

/** Only children with real parsed content are published; metadata alone is not a subagent. */
async function claudeChildren(root: string, files: ChildFile[], input: TranscriptInput, parentMessages: Message[]): Promise<NonNullable<AgentTranscript['children']>> {
  const toolStatus = new Map<string, string>();
  for (const message of parentMessages) for (const block of message.blocks) {
    if (block.type === 'tool' && block.id && /^(?:agent|task)$/i.test(block.name)) toolStatus.set(block.id, block.status ?? '');
  }
  const children: NonNullable<AgentTranscript['children']> = [];
  for (const file of files) {
    try {
      const identity = await inspect(root, file.path);
      const end = identity.info.size;
      const { records } = await readRange(identity, Math.max(0, end - CLAUDE_CHILD_BYTES), end, CLAUDE_CHILD_RECORDS);
      const meta = await childMeta(root, file.metaPath);
      const id = `${input.agentId}:subagent:${file.agentId}`;
      const parsed = claude(records, { ...input, agentId: id }, false, true);
      if (!parsed.messages.length) continue;
      const result = toolStatus.get(text(meta.toolUseId)) ?? '';
      const finished = meta.finished === true ? 'done' as const : meta.finished === false ? 'running' as const : undefined;
      const status: Status = result === 'error' ? 'error' : finished ?? (result === 'done' || claudeChildTurnFinished(records) ? 'done' : 'running');
      children.push({
        agent: {
          id, panelId: input.panelId, parentAgentId: input.agentId, kind: 'claude',
          name: (text(meta.description) || text(meta.agentType) || '子代理').slice(0, 120),
          status, model: text(meta.model) === 'inherit' ? parsed.model ?? '' : text(meta.model) || parsed.model || '', reasoning: '',
          source: 'herdr', inputReady: false, readOnlyReason: '子代理仅供查看，不能直接发送消息。',
        },
        messages: parsed.messages, runs: [],
        // The stamp invalidates the offsets as soon as the child log grows or is replaced.
        ...(parsed.messageOffsets ? { window: { identity: `${id}:${file.stamp}`, offsets: parsed.messageOffsets } } : {}),
      });
    } catch { /* One unreadable child must not hide the parent conversation or its siblings. */ }
  }
  children.sort((a, b) => (a.messages[0]?.createdAt ?? '').localeCompare(b.messages[0]?.createdAt ?? '') || a.agent.id.localeCompare(b.agent.id));
  return children;
}

/** Codex writes a turn's start and completion as event rows; the newest one decides whether the child is still working. */
function codexChildStatus(records: RecordLine[]): Status {
  for (let index = records.length - 1; index >= 0; index--) {
    const data = records[index].data;
    if (data.type !== 'event_msg') continue;
    const type = text(object(data.payload).type);
    if (type === 'task_complete' || type === 'turn_aborted') return 'done';
    if (type === 'task_started') return 'running';
  }
  return 'running';
}

/** Codex subagents are sibling rollout files; each parse is independent so one bad child cannot hide its siblings. */
async function codexChildren(root: string, files: CodexChildFile[], input: TranscriptInput): Promise<NonNullable<AgentTranscript['children']>> {
  const children: NonNullable<AgentTranscript['children']> = [];
  for (const file of files) {
    try {
      const identity = await inspect(root, file.path);
      const end = identity.info.size;
      if (end <= 0) continue;
      const head = await readRange(identity, 0, Math.min(end, CHILD_META_BYTES), MAX_RECORDS);
      const header = head.records[0];
      if (!header || header.data.type !== 'session_meta') continue;
      const meta = object(header.data.payload);
      const session = text(meta.id);
      if (!UUID.test(session) || text(meta.parent_thread_id).toLowerCase() !== input.session.value.toLowerCase()) continue;
      if (meta.thread_source !== 'subagent' || !sameCwd(meta.cwd, input.cwd)) continue;
      const start = Math.max(0, end - CODEX_CHILD_BYTES);
      const { records } = await readRange(identity, start, end, CODEX_CHILD_RECORDS);
      // The head provides session_meta once; a tail that includes it must not look like a duplicate.
      const tail = records.filter(row => row.data.type !== 'session_meta');
      const id = `${input.agentId}:subagent:${session}`;
      const parsed = codex([header, ...tail], { ...input, agentId: id, session: { kind: 'id', value: session } });
      if (!parsed.messages.length) continue;
      children.push({
        agent: {
          id, panelId: input.panelId, parentAgentId: input.agentId, kind: 'codex',
          name: (text(meta.agent_nickname) || file.name || '子代理').slice(0, 120),
          status: codexChildStatus(tail),
          model: parsed.model ?? '', reasoning: parsed.reasoning ?? '',
          source: 'herdr', inputReady: false, readOnlyReason: '子代理仅供查看，不能直接发送消息。',
        },
        messages: parsed.messages, runs: [],
        ...(parsed.messageOffsets ? { window: { identity: `${id}:${file.stamp}`, offsets: parsed.messageOffsets } } : {}),
      });
    } catch { /* One unreadable child must not hide the parent conversation or its siblings. */ }
  }
  children.sort((a, b) => (a.messages[0]?.createdAt ?? '').localeCompare(b.messages[0]?.createdAt ?? '') || a.agent.id.localeCompare(b.agent.id));
  return children;
}

/** Decode the escapes Codex leaves in a raw JS tool argument before it becomes a label. */
function decodeJs(value: string): string {
  return value.replace(/\\(["'`\\nrt])/g, (_match, char: string) => char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char);
}
const EXEC_CALL = /tools\.exec_command\(\{\s*(?:cmd|command)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g;
const PATCH_CALL = /tools\.apply_patch\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/;
/**
 * Codex's `exec` tool is a JS cell, not JSON: the command lives inside
 * `tools.exec_command({cmd:"..."})`. Without lifting it out every call renders as a
 * bare `exec`, indistinguishable from the next one.
 */
function codexExecSummary(source: string): string {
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
function codexCallInput(name: string, raw: unknown): Wire {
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

function codex(records: RecordLine[], input: TranscriptInput): ParsedTranscript {
  const header = records[0].data, meta = object(header.payload);
  if (header.type !== 'session_meta' || text(meta.id).toLowerCase() !== input.session.value.toLowerCase() || !sameCwd(meta.cwd, input.cwd)) fail('Codex session_meta 与 Herdr 会话 ID 或工作目录不一致');
  const out = collector(input, text(meta.id), timestamp(header.timestamp));
  const nativeRoles = new Set(records.filter(r => r.data.type === 'response_item' && object(r.data.payload).type === 'message').map(r => text(object(r.data.payload).role)));
  const nativeReasoning = records.some(r => r.data.type === 'response_item' && object(r.data.payload).type === 'reasoning');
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
        const callArgs = codexCallInput(text(payload.name), rawInput);
        out.tool(row, payload.id || payload.call_id, payload.call_id, payload.name, callArgs, text(payload.input) || text(callArgs.input), text(payload.status));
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
  return { messages: out.messages(), model, reasoning, messageOffsets: out.messageOffsets() };
}

function pi(records: RecordLine[], input: TranscriptInput): ParsedTranscript {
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
  let recognized = 0, unknown = 0, model = '', reasoning = '';
  for (const row of path.reverse()) {
    const type = text(row.data.type);
    if (type === 'model_change') {
      const provider = text(row.data.provider), modelId = text(row.data.modelId);
      if (modelId) model = provider ? `${provider}/${modelId}` : modelId;
      continue;
    }
    if (type === 'thinking_level_change') {
      if (text(row.data.thinkingLevel)) reasoning = text(row.data.thinkingLevel);
      continue;
    }
    if (metadata.has(type)) continue;
    if (type !== 'message') { unknown++; continue; }
    const payload = object(row.data.message); recognized++;
    if (payload.role === 'assistant') {
      const provider = text(payload.provider), modelId = text(payload.model);
      if (modelId) model = provider ? `${provider}/${modelId}` : modelId;
    }
    if (payload.role === 'user' || payload.role === 'assistant') out.content(row, payload.role, row.data.id, payload.content);
    if (payload.role === 'toolResult') out.result(payload.toolCallId, payload.isError === true, true, object(payload.details));
  }
  if (unknown && !recognized) fail('无法识别 Pi 原生会话日志格式');
  return { messages: out.messages(), model, reasoning };
}

/** All caches are bounded process memory. Every hit rechecks realpath, inode, mtime and size. */
export function createTranscriptReader(overrides: Partial<TranscriptRoots> = {}, codexSessions?: CodexSessionIndex): (input: TranscriptInput, page?: TranscriptPage) => Promise<AgentTranscript> {
  const roots: TranscriptRoots = { claude: join(homedir(), '.claude', 'projects'), codex: join(homedir(), '.codex', 'sessions'), pi: join(homedir(), '.pi', 'agent', 'sessions'), ...overrides };
  // Share the scanner with the service in production; a custom root (tests) gets its own index.
  const codexIndex = codexSessions ?? createCodexSessionIndex(roots.codex);
  const cache = new Map<string, { stamp: string; result: AgentTranscript; bytes: number }>();
  const pending = new Map<string, Promise<AgentTranscript>>();
  let cachedBytes = 0;
  async function load(input: TranscriptInput, key: string, page?: TranscriptPage): Promise<AgentTranscript> {
    const root = await fs.realpath(roots[input.kind as keyof TranscriptRoots]);
    const path = input.kind === 'claude'
      ? join(root, resolve(input.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${input.session.value}.jsonl`)
      : input.session.kind === 'path' ? input.session.value : await findSession(root, input.session.value, input.kind);
    const identity = await inspect(root, path);
    // Subagent logs change even while the parent log is waiting, so their stat stamps share the cache key.
    const subagents = input.kind === 'claude' ? await claudeSubagents(identity, input) : undefined;
    const codexFiles = input.kind === 'codex'
      ? await codexIndex.children({ parentId: input.session.value, parentPath: path, cwd: input.cwd }).catch(() => [])
      : [];
    const childFiles: { stamp: string }[] = input.kind === 'codex' ? codexFiles : subagents?.files ?? [];
    const cacheStamp = `${identity.actual}:${identity.stamp}|${childFiles.map(file => file.stamp).join('|')}`;
    const previous = cache.get(key);
    if (previous?.stamp === cacheStamp) {
      cache.delete(key); cache.set(key, previous); return previous.result;
    }
    if (previous) { cachedBytes -= previous.bytes; cache.delete(key); }
    let result: AgentTranscript;
    if (input.kind === 'claude') {
      // Tail window: long histories stay structured instead of failing the whole session.
      const size = identity.info.size;
      const before = page?.before;
      if (before !== undefined && (before <= 0 || before > size)) fail('历史游标无效');
      try {
        const { records, cursor } = await claudeWindow(identity, before ?? size, CLAUDE_PAGE_RECORDS);
        // Tail windows normally carry sessionId/cwd; only fall back to the head when they do not.
        if (!claudeAssociation(records, input)) await claudeHead(identity, input);
        const parsed = claude(records, input, false);
        result = { messages: parsed.messages, model: parsed.model, reasoning: parsed.reasoning, background: parsed.background, children: [], source: 'native', cursor, hasMore: cursor > 0, ...(parsed.messageOffsets ? { messageOffsets: parsed.messageOffsets } : {}) };
        if (subagents?.files.length) result.children = await claudeChildren(subagents.root, subagents.files, input, result.messages).catch(() => []);
      } catch (error) { result = unavailable(error); }
    } else {
      try {
        if (identity.info.size > MAX_BYTES) fail('原生会话日志超过 64 MiB 上限');
        const { records } = await readRange(identity, 0, identity.info.size, MAX_RECORDS + 1);
        if (records.length > MAX_RECORDS) fail('原生会话日志超过 10,000 条记录上限');
        const parsed = input.kind === 'codex' ? codex(records, input) : pi(records, input);
        result = { messages: parsed.messages, model: parsed.model, reasoning: parsed.reasoning, children: [], source: 'native' };
        if (input.kind === 'codex' && codexFiles.length) result.children = await codexChildren(root, codexFiles, input).catch(() => []);
      } catch (error) { result = unavailable(error); }
    }
    const after = await inspect(root, path).catch(() => undefined);
    const childBytes = input.kind === 'codex'
      ? codexFiles.reduce((sum, file) => sum + Math.min(file.size, CODEX_CHILD_BYTES), 0)
      : subagents?.files.reduce((sum, file) => sum + Math.min(file.size, CLAUDE_CHILD_BYTES), 0) ?? 0;
    const bytes = input.kind === 'claude' ? Math.min(identity.info.size, CLAUDE_PAGE_BYTES) + childBytes : identity.info.size;
    if (after && after.stamp === identity.stamp) {
      cache.set(key, { stamp: cacheStamp, result, bytes }); cachedBytes += bytes;
      while (cache.size > CACHE_ENTRIES || cachedBytes > CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        cachedBytes -= cache.get(oldest)!.bytes; cache.delete(oldest);
      }
    }
    return result;
  }
  return async (input, page) => {
    try {
      validate(input);
      if (page?.before !== undefined && input.kind !== 'claude') fail('仅 Claude 原生会话支持加载更早的消息');
      const key = JSON.stringify([input.kind, input.session.kind, input.session.value, resolve(input.cwd), input.agentId, input.panelId, page?.before ?? null]);
      let reading = pending.get(key);
      if (!reading) { reading = load({ ...input, session: { ...input.session } }, key, page); pending.set(key, reading); }
      try { return structuredClone(await reading); }
      finally { if (pending.get(key) === reading) pending.delete(key); }
    } catch (error) { return unavailable(error); }
  };
}

/** The process-wide Codex index; the workbench shares it with the transcript reader. */
export const codexSessions = createCodexSessionIndex();
export const readAgentTranscript = createTranscriptReader({}, codexSessions);
