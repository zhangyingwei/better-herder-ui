import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Agent, AgentKind, BackgroundTask, Message, Run, Status } from '../shared/types.js';
import { createCodexSessionIndex, type CodexChildFile, type CodexSessionIndex } from './codex-sessions.js';
import { agentAdapter } from './agents/index.js';
import type { AgentPrompt, ParsedTranscript } from './agents/types.js';
import { claudeAssociation, claudeChildTurnFinished, parseClaudeTranscript } from './agents/claude/parse.js';
import { codexChildStatus } from './agents/codex/parse.js';
import { fail, object, sameCwd, sameCwdOrInside, text, TranscriptError, within, type RecordLine } from './agents/shared/transcript.js';

export interface TranscriptInput {
  kind: string;
  session: { kind: 'id' | 'path'; value: string };
  cwd: string;
  agentId: string;
  panelId: string;
}
export interface TranscriptRoots { claude: string; codex: string; pi: string; omp: string }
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
  /**
   * OMP only: the active branch's last entry still belongs to a running turn. Herdr has
   * no OMP integration in this build, so the workbench derives the spinner from the log.
   */
  active?: boolean;
  /** Completion notices seen in this window; the caller keeps them after the start record leaves the page. */
  background?: BackgroundTaskEvent[];
  /** Claude only: byte offset of the earliest record for each message id. */
  messageOffsets?: Record<string, number>;
  /**
   * Native structured prompts (AskUserQuestion / request_user_input_async) the adapter
   * extracted from this window. They are history until the coordinator proves liveness;
   * the transcript reader only carries them so the service can do that.
   */
  prompts?: AgentPrompt[];
}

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
/**
 * An OMP `task` subagent is a session file inside the parent session's artifact directory;
 * 2 MiB / 2,000 records is the same tail bound Claude and Codex children get.
 */
const OMP_CHILD_BYTES = 2 * 1024 * 1024;
const OMP_CHILD_RECORDS = 2_000;
/** Enough for the fixed `title` record and the session header that follows it. */
const OMP_CHILD_HEAD_BYTES = 16 * 1024;
const MAX_CHILDREN = 20;
const CHILD_META_BYTES = 64 * 1024;
const CHILD_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
export interface TranscriptPage { before?: number }
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
interface ChildFile { path: string; metaPath: string; agentId: string; size: number; stamp: string }
/** An OMP child session file; the name is the subagent's display name. */
interface OmpChildFile { path: string; name: string; size: number; stamp: string }

/**
 * OMP's session root, resolved the way the CLI resolves it: an explicit override, then the
 * CLI's own agent directory, then the default install. `server/omp-sessions.ts` discovers
 * sessions from the same order; the reader only needs the root to stay inside it.
 */
export function ompTranscriptRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = typeof env.OMP_SESSIONS_DIR === 'string' ? env.OMP_SESSIONS_DIR.trim() : '';
  if (explicit) return resolve(explicit);
  const agentDir = typeof env.PI_CODING_AGENT_DIR === 'string' ? env.PI_CODING_AGENT_DIR.trim() : '';
  if (agentDir) return resolve(join(agentDir, 'sessions'));
  return join(homedir(), '.omp', 'agent', 'sessions');
}

function unavailable(error: unknown): AgentTranscript {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
  return { messages: [], children: [], source: 'unavailable', ...(code === 'ENOENT' || code === 'ENOTDIR' ? { missing: true } : {}), reason: error instanceof TranscriptError ? error.message : '无法读取 Herdr 关联的原生会话日志' };
}
function validate(input: TranscriptInput): void {
  if (!input || !['claude', 'codex', 'pi', 'omp'].includes(input.kind)) fail('不支持此代理的原生会话日志');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd) || input.cwd.includes('\0')) fail('Herdr 会话的工作目录无效');
  if (!input.session || !['id', 'path'].includes(input.session.kind) || typeof input.session.value !== 'string' || !input.session.value || input.session.value.includes('\0')) fail('Herdr 会话关联无效');
  if (typeof input.agentId !== 'string' || !input.agentId || typeof input.panelId !== 'string' || !input.panelId) fail('Herdr 代理或面板关联无效');
  if (input.session.kind === 'path') {
    // Codex accepts a rollout path because a shared-daemon pane can lose its session id;
    // OMP has no Herdr session integration at all, so discovery hands over the file itself.
    if (!['codex', 'pi', 'omp'].includes(input.kind) || !isAbsolute(input.session.value) || !input.session.value.endsWith('.jsonl')) fail('此代理需要精确的原生会话路径');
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
      } else if (entry.isFile() && (entry.name === `${id}.jsonl` || entry.name.endsWith(`${kind === 'pi' || kind === 'omp' ? '_' : '-'}${id}.jsonl`))) {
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

async function childMeta(root: string, path: string): Promise<Record<string, unknown>> {
  try {
    const identity = await inspect(root, path);
    if (identity.info.size > CHILD_META_BYTES) return {};
    return object(JSON.parse(await fs.readFile(identity.actual, 'utf8')));
  } catch { return {}; }
}

/**
 * Parse already-decoded rows through the Agent's adapter. IO stays here; adapters only see
 * rows and the Herdr association. The native prompt list is kept alongside the rows.
 */
function parseRows(kind: AgentKind, records: RecordLine[], input: TranscriptInput, flags?: { mustAssociate?: boolean; includeSidechain?: boolean }): ParsedTranscript {
  const adapter = agentAdapter(kind);
  if (!adapter) fail('不支持此代理的原生会话日志');
  return adapter.transcript.parse({ kind, rows: records, input, ...(flags ? { flags } : {}) });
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
      // Child logs need sidechain rows and no parent association; the top-level adapter
      // envelope has no options slot for that yet, so the child path calls the same pure
      // parser the adapter uses.
      const parsed = parseClaudeTranscript(records, { ...input, agentId: id }, { mustAssociate: false, includeSidechain: true });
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
      const parsed = parseRows('codex', [header, ...tail], { ...input, agentId: id, session: { kind: 'id', value: session } }).transcript;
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

/**
 * OMP keeps a `task` subagent next to its parent: `<dir>/<session-file-stem>/<name>.jsonl`.
 * Only that directory is searched, and only when it is still inside the session root.
 */
async function ompSubagents(identity: FileIdentity): Promise<{ files: OmpChildFile[] } | undefined> {
  try {
    const directory = await fs.realpath(join(dirname(identity.path), basename(identity.path, '.jsonl')));
    if (!within(identity.root, directory) || !(await fs.stat(directory)).isDirectory()) return undefined;
    return { files: await ompChildFiles(directory) };
  } catch { return undefined; }
}

/**
 * Candidate child sessions, ordered by file name so the list is stable across reads.
 * `changes.jsonl` is the parent's file-change journal, dotfiles are lock files, and the
 * bash/eval/read artifacts OMP writes beside a session are not sessions at all.
 */
async function ompChildFiles(directory: string): Promise<OmpChildFile[]> {
  let names: string[];
  try { names = await fs.readdir(directory); } catch { return []; }
  const found: OmpChildFile[] = [];
  for (const name of names.sort()) {
    if (found.length >= MAX_CHILDREN) break;
    if (!name.endsWith('.jsonl') || name.startsWith('.') || name === 'changes.jsonl') continue;
    const path = join(directory, name);
    try {
      const info = await fs.lstat(path);
      if (!info.isFile()) continue;
      found.push({ path, name, size: info.size, stamp: `${name}:${info.size}:${info.mtimeMs}` });
    } catch { /* A child that disappears between readdir and lstat is simply not listed. */ }
  }
  return found;
}

/** OMP subagents are independent files; one broken child never hides its parent or siblings. */
async function ompChildren(root: string, parentPath: string, files: OmpChildFile[], input: TranscriptInput): Promise<NonNullable<AgentTranscript['children']>> {
  const children: NonNullable<AgentTranscript['children']> = [];
  for (const file of files) {
    try {
      const identity = await inspect(root, file.path);
      const end = identity.info.size;
      if (end <= 0) continue;
      const head = await readRange(identity, 0, Math.min(end, OMP_CHILD_HEAD_BYTES), MAX_RECORDS);
      // A `title` record precedes the header, so the first record is not the association.
      const session = head.records.find(row => row.data.type === 'session');
      if (!session) continue;
      const header = session.data;
      // Only a child whose header names this exact session file is a subagent of this Agent.
      if (!sameCwd(header.parentSession, parentPath)) continue;
      const childId = text(header.id);
      if (!childId) continue;
      const start = Math.max(0, end - OMP_CHILD_BYTES);
      const { records } = await readRange(identity, start, end, OMP_CHILD_RECORDS);
      // The head supplies the session row once; a tail window may include it too.
      const tail = records.filter(row => row.data.type !== 'session');
      const parsed = parseRows('omp', [session, ...tail], { ...input, agentId: `${input.agentId}:subagent:${childId}`, session: { kind: 'path', value: identity.path } }).transcript;
      if (parsed.source !== 'native' || !parsed.messages.length) continue;
      children.push({
        agent: {
          id: `${input.agentId}:subagent:${childId}`, panelId: input.panelId, parentAgentId: input.agentId, kind: 'omp',
          name: file.name.replace(/\.jsonl$/, '').slice(0, 120),
          status: parsed.active ? 'running' : 'done',
          model: parsed.model ?? '', reasoning: parsed.reasoning ?? '',
          source: 'herdr', inputReady: false, readOnlyReason: '子代理仅供查看，不能直接发送消息。',
        },
        messages: parsed.messages, runs: [],
      });
    } catch { /* One unreadable child must not hide the parent conversation or its siblings. */ }
  }
  return children;
}

/** The session id a Codex rollout's own header names; a path read trusts the file, not a Herdr id. */
async function codexSessionId(identity: FileIdentity): Promise<string> {
  const { records } = await readRange(identity, 0, Math.min(identity.info.size, 256 * 1024), MAX_RECORDS);
  const header = records[0];
  if (!header || header.data.type !== 'session_meta') fail('Codex 原生日志缺少会话头');
  const id = text(object(header.data.payload).id);
  if (!UUID.test(id) || !basename(identity.path).includes(id)) fail('Codex 原生日志的会话 ID 无效');
  return id;
}

/** All caches are bounded process memory. Every hit rechecks realpath, inode, mtime and size. */
export function createTranscriptReader(overrides: Partial<TranscriptRoots> = {}, codexSessions?: CodexSessionIndex): (input: TranscriptInput, page?: TranscriptPage) => Promise<AgentTranscript> {
  const roots: TranscriptRoots = { claude: join(homedir(), '.claude', 'projects'), codex: join(homedir(), '.codex', 'sessions'), pi: join(homedir(), '.pi', 'agent', 'sessions'), omp: ompTranscriptRoot(), ...overrides };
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
    // A screen-matched rollout is addressed by path. Codex's parser validates the header's
    // own session id, so derive it from the file instead of passing the path as an id.
    const codexId = input.kind === 'codex' && input.session.kind === 'path'
      ? await codexSessionId(identity)
      : input.session.value;
    const parseInput = codexId === input.session.value ? input : { ...input, session: { kind: 'id' as const, value: codexId } };
    // Subagent logs change even while the parent log is waiting, so their stat stamps share the cache key.
    const subagents = input.kind === 'claude' ? await claudeSubagents(identity, input) : undefined;
    const codexFiles = input.kind === 'codex'
      ? await codexIndex.children({ parentId: codexId, parentPath: path, cwd: input.cwd }).catch(() => [])
      : [];
    const ompFiles = input.kind === 'omp' ? await ompSubagents(identity) : undefined;
    const childFiles: { stamp: string }[] = input.kind === 'codex' ? codexFiles
      : input.kind === 'omp' ? ompFiles?.files ?? []
      : subagents?.files ?? [];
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
        const { transcript: parsed, prompts } = parseRows('claude', records, input, { mustAssociate: false });
        result = parsed.source === 'native'
          ? { messages: parsed.messages, model: parsed.model ?? '', reasoning: parsed.reasoning ?? '', background: parsed.background ?? [], children: [], source: 'native', cursor, hasMore: cursor > 0, messageOffsets: parsed.messageOffsets ?? {}, ...(prompts.length ? { prompts } : {}) }
          : { ...parsed, children: [] };
        if (subagents?.files.length) result.children = await claudeChildren(subagents.root, subagents.files, input, result.messages).catch(() => []);
      } catch (error) { result = unavailable(error); }
    } else {
      try {
        if (identity.info.size > MAX_BYTES) fail('原生会话日志超过 64 MiB 上限');
        const { records } = await readRange(identity, 0, identity.info.size, MAX_RECORDS + 1);
        if (records.length > MAX_RECORDS) fail('原生会话日志超过 10,000 条记录上限');
        const { transcript: parsed, prompts } = parseRows(input.kind as AgentKind, records, parseInput);
        result = parsed.source === 'native'
          ? { messages: parsed.messages, model: parsed.model ?? '', reasoning: parsed.reasoning ?? '', children: [], source: 'native', ...(parsed.active !== undefined ? { active: parsed.active } : {}), ...(prompts.length ? { prompts } : {}) }
          : { ...parsed, children: [] };
        if (input.kind === 'codex' && codexFiles.length) result.children = await codexChildren(root, codexFiles, parseInput).catch(() => []);
        if (input.kind === 'omp' && ompFiles?.files.length) result.children = await ompChildren(root, path, ompFiles.files, parseInput).catch(() => []);
      } catch (error) { result = unavailable(error); }
    }
    const after = await inspect(root, path).catch(() => undefined);
    const childBytes = input.kind === 'codex'
      ? codexFiles.reduce((sum, file) => sum + Math.min(file.size, CODEX_CHILD_BYTES), 0)
      : input.kind === 'omp' ? (ompFiles?.files.reduce((sum, file) => sum + Math.min(file.size, OMP_CHILD_BYTES), 0) ?? 0)
      : subagents?.files.reduce((sum, file) => sum + Math.min(file.size, CLAUDE_CHILD_BYTES), 0) ?? 0;
    // An OMP child session is part of this entry's cost: its 2 MiB tail can dwarf the parent.
    const bytes = input.kind === 'claude' ? Math.min(identity.info.size, CLAUDE_PAGE_BYTES) + childBytes
      : input.kind === 'omp' ? identity.info.size + childBytes
      : identity.info.size;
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
