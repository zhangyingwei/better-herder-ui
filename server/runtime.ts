import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { AgentCapability, AgentKind, MessageBlock, RuntimeInfo, Status } from '../shared/types.js';

export type RuntimeEvent = MessageBlock
  | { type: 'session'; sessionId: string }
  | { type: 'subagent'; id: string; name: string; status: Status; blocks?: MessageBlock[] }
  | { type: 'done' }
  | { type: 'error'; error: string };
export interface RuntimeOptions {
  runId: string; agentId: string; kind: AgentKind; cwd: string; prompt: string;
  model: string; reasoning: string; sessionId?: string; contexts: string[];
}
export interface RuntimeHandle { stop: () => void; done: Promise<void> }

const exec = promisify(execFile);
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const REASONING: Record<AgentKind, string[]> = {
  codex: ['', 'low', 'medium', 'high', 'xhigh', 'ultra'],
  claude: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  omp: ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto'],
};
const LABELS: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', omp: 'OMP' };

type ModelOption = AgentCapability['models'][number];
/** Each CLI's own picker is the source of truth; a high ceiling only guards a runaway catalog. */
const MAX_MODELS = 500;
const defaultModels = (): ModelOption[] => [{ id: '', name: 'CLI 默认' }];
async function optionalText(path: string): Promise<string> {
  try { return (await stat(path)).size <= 2 * 1024 * 1024 ? await readFile(path, 'utf8') : ''; }
  catch { return ''; }
}
async function optionalJson(path: string): Promise<Record<string, unknown>> {
  try { const data = JSON.parse(await optionalText(path)); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; }
  catch { return {}; }
}
function modelId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w][\w./:+-]{0,255}(?:\[[\w]+\])?$/.test(value) && !/^(https?|file):/i.test(value);
}
function clean(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').slice(0, 180) : '';
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * One scalar from `config.yml`: `modelRoles:` followed by an indented `default: <selector>`.
 * The user's YAML is only read; anything that is not that simple shape is ignored.
 */
function modelRole(config: string, table: string, role: string): string {
  const lines = config.split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^${table}:\\s*(?:#.*)?$`).test(line));
  if (start < 0) return '';
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) break;
    const match = new RegExp(`^\\s+${role}:\\s*(.*)$`).exec(line);
    if (match) return match[1]!.replace(/\s+#.*$/, '').replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
  }
  return '';
}

/** `modelPicker.options` is the table Claude Code's own /model panel renders. */
function claudePicker(settings: Record<string, unknown>): ModelOption[] {
  const picker = settings.modelPicker;
  const options = picker && typeof picker === 'object' && !Array.isArray(picker) ? (picker as Record<string, unknown>).options : undefined;
  if (!Array.isArray(options)) return [];
  return options.flatMap(option => {
    if (!option || typeof option !== 'object' || Array.isArray(option)) return [];
    const entry = option as Record<string, unknown>;
    if (!modelId(entry.model)) return [];
    const label = clean(entry.label), description = clean(entry.description);
    return [{ id: entry.model, name: label || entry.model, ...(description ? { description } : {}) }];
  });
}

/** `codex debug models` renders the catalog the Codex /model picker is built from. */
async function codexCatalog(): Promise<{ slug?: unknown; display_name?: unknown; description?: unknown; visibility?: unknown; priority?: unknown }[]> {
  try {
    const result = await exec('codex', ['debug', 'models'], { timeout: 8000, maxBuffer: 2 * 1024 * 1024 });
    const data = JSON.parse(result.stdout) as { models?: unknown };
    const models = Array.isArray(data.models) ? data.models : [];
    return models
      .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && !Array.isArray(m) && m.visibility === 'list')
      .sort((a, b) => (typeof a.priority === 'number' ? a.priority : Infinity) - (typeof b.priority === 'number' ? b.priority : Infinity));
  } catch { return []; }
}

/**
 * The variables a model-listing child needs to run at all — never provider credentials.
 * A Herdr pane is a child of the Herdr daemon, not of this server, so credentials this
 * process inherited from its own launcher (e.g. another tool's ANTHROPIC_AUTH_TOKEN) are
 * invisible to the Pi TUI. Passing them to discovery would advertise providers the TUI
 * cannot select, which then fails after the user picks one.
 */
function discoveryEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const keep = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec', 'PATHEXT']);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    // PI_* selects Pi's own config directory/offline mode; it is not a provider credential.
    if (keep.has(key) || key.startsWith('PI_')) env[key] = value;
  }
  return { ...env, ...extra };
}

/** Only read model declarations; never inspect auth files or return configuration objects. */
async function localModels(kind: AgentKind, help: string): Promise<ModelOption[]> {
  const models = defaultModels();
  const add = (id: unknown, label?: unknown, description?: unknown) => {
    if (!modelId(id) || models.some(m => m.id === id) || models.length >= MAX_MODELS) return;
    const note = clean(description);
    models.push({ id, name: clean(label) || id, ...(note ? { description: note } : {}) });
  };
  if (kind === 'codex') {
    const dir = process.env.CODEX_HOME || join(homedir(), '.codex');
    const [config, cache, catalog] = await Promise.all([
      optionalText(join(dir, 'config.toml')), optionalJson(join(dir, 'models_cache.json')), codexCatalog(),
    ]);
    // Only the root TOML model field, before any table; provider/profile fields are not model choices.
    const configured = config.split(/^\s*\[/m)[0].match(/^\s*model\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*(?:#.*)?$/m);
    add(configured?.[1] || configured?.[2]);
    if (catalog.length) {
      for (const model of catalog) add(model.slug, model.display_name, model.description);
    } else if (Array.isArray(cache.models)) {
      // Older CLIs have no catalog command; their cache is the same list the picker reads.
      const listed = cache.models.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && m.visibility === 'list');
      listed.sort((a, b) => (typeof a.priority === 'number' ? a.priority : Infinity) - (typeof b.priority === 'number' ? b.priority : Infinity));
      for (const model of listed) add(model.slug, model.display_name);
    }
  } else if (kind === 'claude') {
    const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const settings = await optionalJson(join(dir, 'settings.json'));
    const picker = claudePicker(settings);
    // Keep the CLI's configured model first (it is the "default" target) but borrow the picker's label.
    const configured = process.env.ANTHROPIC_MODEL || settings.model;
    const known = picker.find(model => model.id === configured);
    add(configured, known?.name, known?.description);
    if (picker.length) {
      for (const model of picker) add(model.id, model.name, model.description);
    } else {
      // Without a configured picker the CLI only advertises aliases in its help text.
      const start = help.search(/^\s{2}--model\s/m);
      const entry = start < 0 ? '' : help.slice(start).split(/\n(?= {0,2}-)/)[0];
      const aliases = entry.match(/\balias[\s\S]*?\(([\s\S]*?)\)/i)?.[1] || '';
      for (const match of aliases.matchAll(/['"]([a-zA-Z][\w-]*)['"]/g)) add(match[1], `${match[1]}（CLI 别名）`);
    }
  } else if (kind === 'omp') {
    const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.omp', 'agent');
    const configured = modelRole(await optionalText(join(dir, 'config.yml')), 'modelRoles', 'default');
    // `omp models` is the catalog its own picker is built from; selectors match the log's model name.
    const catalog = async () => {
      const result = await exec('omp', ['models', '--json', '--no-extensions'],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, env: discoveryEnv({ NO_COLOR: '1' }) });
      const data = JSON.parse(result.stdout) as { models?: unknown };
      return (Array.isArray(data.models) ? data.models : []).filter(isRecord).flatMap(model => {
        if (model.kind !== undefined && model.kind !== 'chat') return [];
        const provider = typeof model.provider === 'string' ? model.provider : '';
        const id = typeof model.id === 'string' ? model.id : '';
        const selector = typeof model.selector === 'string' && model.selector ? model.selector : provider && id ? `${provider}/${id}` : '';
        return selector ? [{ selector, id, name: clean(model.name) }] : [];
      });
    };
    // Startup runs four CLIs at once; one failed catalog read would otherwise pin the model
    // picker to "CLI 默认" until the user discovers the manual refresh in Settings.
    let listed: Awaited<ReturnType<typeof catalog>> = [];
    for (let attempt = 0; attempt < 2 && !listed.length; attempt++) {
      try { listed = await catalog(); } catch (error) {
        if (attempt === 1) console.warn(`Better Herdr: OMP 模型清单读取失败：${readableError(error)}`);
      }
      if (!listed.length && attempt === 0) await new Promise(resolve => setTimeout(resolve, 500));
    }
    // Keep the CLI's configured default first (it is the "default" target) but borrow its label.
    const current = listed.find(model => model.selector === configured || (model.id && model.id === configured));
    if (current) add(current.selector, current.name);
    for (const model of listed) add(model.selector, model.name);
  } else if (help.includes('--list-models')) {
    const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');
    const settings = await optionalJson(join(dir, 'settings.json'));
    try {
      const result = await exec('pi', ['--offline', '--no-extensions', '--no-mcp', '--no-context-files', '--list-models'],
        { timeout: 5000, maxBuffer: 256 * 1024, env: discoveryEnv({ PI_OFFLINE: '1', NO_COLOR: '1' }) });
      const rows = result.stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => parts.length >= 4 && /^\d/.test(parts[2]));
      const current = rows.find(([provider, id]) => provider === settings.defaultProvider && id === settings.defaultModel);
      if (current) add(`${current[0]}/${current[1]}`);
      for (const [provider, id] of rows) if (modelId(provider) && modelId(id)) add(`${provider}/${id}`);
    } catch { /* No reliable CLI declaration: keep the default rather than guess provider readiness. */ }
  }
  return models;
}

/** Read-only executable discovery. Installation is not a claim about provider authentication. */
export async function discoverRuntime(): Promise<{ capabilities: AgentCapability[]; runtime: RuntimeInfo }> {
  const versions: string[] = [];
  const capabilities = await Promise.all((['claude', 'codex', 'pi', 'omp'] as AgentKind[]).map(async kind => {
    let available = false, reason: string | undefined;
    let models = defaultModels();
    try {
      const [version, help] = await Promise.all([
        exec(kind, ['--version'], { timeout: 6000, maxBuffer: 128 * 1024 }),
        exec(kind, kind === 'codex' ? ['exec', '--help'] : ['--help'], { timeout: 6000, maxBuffer: 256 * 1024 }),
      ]);
      const required = kind === 'codex' ? ['--json', '--skip-git-repo-check'] : kind === 'claude'
        ? ['stream-json', '--include-partial-messages', '--forward-subagent-text']
        // OMP owns its session files and has no `--session-id`; resume takes the id instead.
        : kind === 'omp' ? ['--mode', '--model', '--thinking'] : ['--mode', '--session-id'];
      available = required.every(flag => help.stdout.includes(flag));
      if (!available) reason = `${LABELS[kind]} 版本过旧，请升级后重试。`;
      versions.push(`${LABELS[kind]} ${version.stdout.trim()}`);
      if (available) models = await localModels(kind, help.stdout);
    } catch (error) {
      const message = readableError(error);
      reason = /ENOENT|not found|command not found/i.test(message)
        ? `${LABELS[kind]} 未安装或不在 PATH 中。`
        : /timed out|timeout/i.test(message)
          ? `${LABELS[kind]} 检测超时，请稍后重试。`
          : `${LABELS[kind]} 暂时不可用，请检查安装状态。`;
    }
    return { kind, name: LABELS[kind], available, reason, models,
      reasoning: available ? [...REASONING[kind]] : [''], commands: [], supportsSubagents: available && kind === 'claude' };
  }));
  let herdr = 'Herdr 未安装';
  try { herdr = (await exec('herdr', ['--version'], { timeout: 4000, maxBuffer: 8192 })).stdout.trim(); } catch { /* Native CLIs do not require Herdr. */ }
  return { capabilities, runtime: { name: 'Native CLI fallback', version: '1',
    status: capabilities.some(c => c.available) ? 'ready' : 'unavailable',
    detail: `${versions.join('；')}。${herdr}：未接管会话；Herdr 终端事件不提供结构化消息/工具/子代理内容。模型来自各 CLI 的本地声明/缓存，未逐一验证服务商可用性；CLI 安装检测不代表认证成功。` } };
}

/** Exposed for command-contract tests; user text goes to stdin, never a shell. */
export function buildRuntimeCommand(options: RuntimeOptions): { command: string; args: string[]; input: string } {
  const { kind, model, reasoning, sessionId } = options;
  if (!Object.hasOwn(LABELS, kind)) throw new Error(`不支持的运行时：${String(kind)}`);
  if (typeof options.prompt !== 'string' || !options.prompt.trim()) throw new Error('Prompt 不能为空。');
  if (!isAbsolute(options.cwd) || !statSync(options.cwd).isDirectory()) throw new Error('运行目录必须是存在的绝对目录。');
  if (sessionId && !UUID.test(sessionId)) throw new Error('会话 sessionId 必须是明确的 UUID；禁止恢复最近会话。');
  if (typeof model !== 'string' || model.length > 256 || /[\x00-\x1f]/.test(model)) throw new Error('模型参数无效。');
  if (!REASONING[kind].includes(reasoning)) throw new Error(`${LABELS[kind]} 不支持推理级别 ${JSON.stringify(reasoning)}。`);
  const root = realpathSync(options.cwd);
  for (const path of options.contexts) {
    if (typeof path !== 'string' || path.includes('\0')) throw new Error('上下文文件路径无效。');
    const target = realpathSync(resolve(root, path));
    const rel = relative(root, target);
    if (rel === '..' || rel.split(sep).includes('..') || isAbsolute(rel) || !statSync(target).isFile()) throw new Error(`上下文文件必须位于项目内：${path}`);
  }
  const input = options.contexts.length
    ? `${options.prompt}\n\nUser-selected context files (project-relative paths, read as needed):\n${JSON.stringify(options.contexts)}` : options.prompt;
  let args: string[];
  if (kind === 'codex') {
    args = ['exec', '--sandbox', 'workspace-write'];
    if (sessionId) args.push('resume', sessionId);
    args.push('--json', '--skip-git-repo-check');
    if (model) args.push('--model', model);
    if (reasoning) args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
    args.push('-');
  } else if (kind === 'claude') {
    args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--forward-subagent-text', '--permission-mode', 'dontAsk'];
    if (sessionId) args.push('--resume', sessionId);
    else args.push('--session-id', randomUUID());
    if (model) args.push('--model', model);
    if (reasoning) args.push('--effort', reasoning);
  } else if (kind === 'omp') {
    // OMP assigns its own session id and reports it on the stream; a fresh run only prints.
    args = ['--mode', 'json', '--print'];
    if (sessionId) args.push('--resume', sessionId);
    if (model) args.push('--model', model);
    if (reasoning) args.push('--thinking', reasoning);
  } else {
    args = ['--mode', 'json', '--print', '--session-id', sessionId || randomUUID(), '--no-extensions', '--no-mcp', '--offline'];
    if (model) args.push('--model', model);
    if (reasoning) args.push('--thinking', reasoning);
  }
  return { command: kind, args, input };
}

// CLI JSON is an external protocol, narrowed at each field read below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Wire = Record<string, any>;
const string = (value: unknown): string => typeof value === 'string' ? value : '';
function readableError(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function targetOf(input: Wire | undefined): string {
  if (!input || typeof input !== 'object') return '';
  return string(input.file_path || input.path || input.command || input.query || input.pattern || input.description || input.url);
}

/** Each invocation owns all framing/content/tool/child state; nothing is shared between runs. */
export function createEventParser(kind: AgentKind, emit: (event: RuntimeEvent) => void) {
  let completed = false, failed = false, mainText = false, claudeMessage = '', piMessage = 0;
  const messages = new Map<string, string>();
  const tools = new Map<string, { name: string; target: string }>();
  const partialTools = new Map<string, { id: string; name: string; input: string }>();
  const children = new Map<string, { name: string; status: Status; blocks: MessageBlock[] }>();
  const confirmedChildren = new Set<string>();
  const taskIds = new Map<string, string>();
  const childMessages = new Map<string, string>();
  function childId(id: string): string {
    let canonical = id;
    for (let i = 0; i < 8 && taskIds.has(canonical) && taskIds.get(canonical) !== canonical; i++) canonical = taskIds.get(canonical)!;
    return canonical;
  }

  function error(message: string) {
    if (failed) return;
    failed = true; emit({ type: 'error', error: message || `${LABELS[kind]} 运行失败。` });
  }
  function child(id: string, status: Status = 'running', name?: string) {
    let state = children.get(id);
    if (!state) { state = { name: name || tools.get(id)?.target || '子代理', status, blocks: [] }; children.set(id, state); }
    state.status = status;
    if (name) state.name = name;
    // Publish confirmed Agent launches or native content, never unrelated task placeholders.
    if (state.blocks.length || confirmedChildren.has(id)) emit({ type: 'subagent', id, name: state.name, status: state.status, blocks: state.blocks.map(b => ({ ...b })) });
    return state;
  }
  function block(event: MessageBlock, parent = '') {
    if (!parent) { if (event.type === 'text') mainText = true; emit(event); return; }
    const state = children.get(parent) || child(parent);
    const last = state.blocks.at(-1);
    if ((event.type === 'text' || event.type === 'thinking') && last?.type === event.type) last.text += event.text;
    else if (event.type === 'tool' && event.id && state.blocks.some(b => b.type === 'tool' && b.id === event.id)) {
      const index = state.blocks.findIndex(b => b.type === 'tool' && b.id === event.id);
      state.blocks[index] = { ...event };
    } else state.blocks.push({ ...event });
    child(parent, state.status);
  }
  function content(key: string, text: string, type: 'text' | 'thinking', snapshot: boolean, parent = '') {
    if (!text) return;
    const fullKey = `${parent}:${key}:${type}`;
    const previous = messages.get(fullKey) || '';
    const delta = snapshot ? (text.startsWith(previous) ? text.slice(previous.length) : previous ? '' : text) : text;
    messages.set(fullKey, snapshot ? text : previous + text);
    if (delta) block({ type, text: delta }, parent);
  }
  function tool(id: string, name: string, input: Wire, status: string, parent = '') {
    const previous = tools.get(id);
    const value = { name: name || previous?.name || 'tool', target: targetOf(input) || previous?.target || '' };
    tools.set(id, value);
    block({ type: 'tool', id, ...value, status }, parent);
    if (status === 'done' && /^(write|edit|multiedit)$/i.test(value.name) && value.target) {
      block({ type: 'file', path: value.target, applied: true }, parent);
    }
  }
  function snapshots(blocks: unknown, messageId: string, parent = '') {
    if (!Array.isArray(blocks)) return;
    blocks.forEach((b: Wire, index: number) => {
      if (b.type === 'text') content(`${messageId}:${index}`, string(b.text), 'text', true, parent);
      if (b.type === 'thinking') content(`${messageId}:${index}`, string(b.thinking || b.text), 'thinking', true, parent);
      if (b.type === 'tool_use' && !tools.has(string(b.id))) tool(string(b.id), string(b.name), b.input, 'running', parent);
    });
  }
  function codex(e: Wire) {
    if (e.type === 'thread.started' && string(e.thread_id)) emit({ type: 'session', sessionId: e.thread_id });
    if (e.type === 'error' || e.type === 'turn.failed') error(string(e.message || e.error?.message || e.error));
    if (e.type === 'turn.completed') completed = true;
    const item = e.item;
    if (!item || !['item.started', 'item.updated', 'item.completed'].includes(e.type)) return;
    const status = item.status === 'failed' || item.exit_code > 0 ? 'error' : e.type === 'item.completed' ? 'done' : 'running';
    if (item.type === 'agent_message') content(string(item.id), string(item.text), 'text', true);
    if (item.type === 'reasoning') content(string(item.id), string(item.text), 'thinking', true);
    if (item.type === 'command_execution') tool(string(item.id), 'shell', { command: item.command }, status);
    if (item.type === 'mcp_tool_call') tool(string(item.id), `${item.server || 'mcp'}/${item.tool || 'tool'}`, item.arguments || {}, status);
    if (item.type === 'web_search') tool(string(item.id), 'web_search', { query: item.query }, status);
    if (item.type === 'collab_tool_call') tool(string(item.id), string(item.tool) || 'subagent', { description: item.prompt }, status);
    if (item.type === 'file_change' && e.type === 'item.completed' && Array.isArray(item.changes)) {
      for (const change of item.changes) {
        const lines = string(change.diff).split('\n');
        emit({ type: 'file', path: string(change.path), applied: status === 'done',
          ...(change.diff ? { added: lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length,
            removed: lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length } : {}) });
      }
    }
  }
  function claude(e: Wire) {
    const rawParent = string(e.parent_tool_use_id);
    const nativeAgent = string(e.agent_id);
    const parent = rawParent ? childId(taskIds.get(nativeAgent) || rawParent) : '';
    if (parent && nativeAgent) taskIds.set(nativeAgent, parent);
    if (parent && rawParent !== parent) taskIds.set(rawParent, parent);
    if (string(e.session_id) && (e.type === 'system' && e.subtype === 'init')) emit({ type: 'session', sessionId: e.session_id });
    if (e.type === 'system' && ['task_started', 'task_progress', 'task_notification'].includes(e.subtype)) {
      const rawTool = string(e.tool_use_id);
      const id = childId(taskIds.get(string(e.task_id)) || rawTool || string(e.task_id));
      if (id) {
        if (e.task_id) taskIds.set(e.task_id, id);
        if (rawTool && rawTool !== id) taskIds.set(rawTool, id);
        const status: Status = e.subtype !== 'task_notification' ? 'running' : e.status === 'completed' ? 'done' : e.status === 'failed' ? 'error' : e.status === 'stopped' ? 'cancelled' : 'running';
        child(id, status, string(e.description) || undefined);
      }
    }
    if (e.type === 'stream_event' && e.event) {
      const event = e.event;
      if (event.type === 'message_start') {
        if (parent) childMessages.set(parent, string(event.message?.id));
        else claudeMessage = string(event.message?.id);
      }
      const key = `${parent ? childMessages.get(parent) || '' : claudeMessage}:${event.index ?? 0}`;
      if (event.type === 'content_block_start' && event.content_block) {
        const b = event.content_block;
        if (b.type === 'tool_use') {
          partialTools.set(`${parent}:${key}`, { id: string(b.id), name: string(b.name), input: '' });
          tool(string(b.id), string(b.name), b.input || {}, 'running', parent);
        }
        if (b.type === 'text' && b.text) content(key, b.text, 'text', false, parent);
        if (b.type === 'thinking' && b.thinking) content(key, b.thinking, 'thinking', false, parent);
      }
      if (event.type === 'content_block_delta') {
        const d = event.delta || {};
        if (d.type === 'text_delta') content(key, string(d.text), 'text', false, parent);
        if (d.type === 'thinking_delta') content(key, string(d.thinking), 'thinking', false, parent);
        const pending = partialTools.get(`${parent}:${key}`);
        if (d.type === 'input_json_delta' && pending) pending.input += string(d.partial_json);
      }
      if (event.type === 'content_block_stop') {
        const pending = partialTools.get(`${parent}:${key}`);
        if (pending?.input) {
          try { tool(pending.id, pending.name, JSON.parse(pending.input), 'running', parent); }
          catch { error('Claude 工具参数不是有效 JSON。'); }
        }
        partialTools.delete(`${parent}:${key}`);
      }
    }
    if (e.type === 'assistant' && e.message) snapshots(e.message.content, string(e.message.id) || (parent ? childMessages.get(parent) || '' : claudeMessage), parent);
    if (e.type === 'user' && Array.isArray(e.message?.content)) {
      for (const b of e.message.content) {
        if (b.type !== 'tool_result') continue;
        const id = string(b.tool_use_id);
        const name = tools.get(id)?.name;
        const result = e.tool_use_result || e.toolUseResult || {};
        if (name === 'Agent' || name === 'Task') {
          const native = string(result.agentId || result.agent_id);
          if (native) {
            const canonical = childId(id);
            taskIds.set(native, canonical); confirmedChildren.add(canonical);
            child(canonical, b.is_error ? 'error' : result.isAsync || result.status === 'async_launched' ? 'running' : 'done');
          }
          // Async tool success means launch succeeded, not that its child finished.
          if (children.has(childId(id)) && !result.isAsync && result.status !== 'async_launched') child(childId(id), b.is_error ? 'error' : 'done');
        } else if (name === 'SendMessage') {
          const native = string(result.resumedAgentId || result.revivedAgentId);
          if (native && taskIds.has(native)) taskIds.set(id, childId(native));
        }
        tool(id, '', {}, b.is_error ? 'error' : 'done', parent);
      }
    }
    if (e.type === 'result') {
      if (e.is_error || e.subtype !== 'success') error(Array.isArray(e.errors) ? e.errors.map(String).join('\n') : string(e.result) || `Claude: ${e.subtype || '运行失败'}`);
      else { if (!mainText && e.result) block({ type: 'text', text: string(e.result) }); completed = true; }
    }
    if (e.type === 'error') error(string(e.error?.message || e.message || e.error));
  }
  function pi(e: Wire) {
    if (e.type === 'session' && string(e.id)) emit({ type: 'session', sessionId: e.id });
    if (e.type === 'message_start' && e.message?.role === 'assistant') piMessage++;
    if (e.type === 'message_update') {
      const d = e.assistantMessageEvent || {};
      const key = `${piMessage}:${d.contentIndex ?? 0}`;
      if (d.type === 'text_delta') content(key, string(d.delta), 'text', false);
      if (d.type === 'thinking_delta') content(key, string(d.delta), 'thinking', false);
    }
    if (e.type === 'message_end' && e.message?.role === 'assistant') {
      snapshots(e.message.content, String(piMessage));
      if (['error', 'aborted', 'length'].includes(e.message.stopReason)) error(string(e.message.errorMessage) || `${LABELS[kind]} 响应未完成：${e.message.stopReason}`);
    }
    if (e.type === 'tool_execution_start') tool(string(e.toolCallId), string(e.toolName), e.args || {}, 'running');
    if (e.type === 'tool_execution_end') tool(string(e.toolCallId), string(e.toolName), e.args || {}, e.isError ? 'error' : 'done');
    // Pi settles after retries and queued work; OMP ends a print run with a terminal agent_end.
    if (e.type === 'agent_settled' || (e.type === 'agent_end' && e.isTerminal === true)) {
      if (e.aborted) error(`${LABELS[kind]} 运行已中止。`);
      else completed = true;
    }
    if (e.type === 'error') error(string(e.error?.message || e.error || e.message));
  }
  return { get completed() { return completed; }, get failed() { return failed; }, error,
    push(event: unknown) {
      if (!event || typeof event !== 'object' || Array.isArray(event) || typeof (event as Wire).type !== 'string') { error('CLI JSON 事件缺少 type。'); return; }
      if (kind === 'codex') codex(event as Wire);
      else if (kind === 'claude') claude(event as Wire);
      else pi(event as Wire);
    } };
}

export function startRuntime(options: RuntimeOptions, emit: (event: RuntimeEvent) => void): RuntimeHandle {
  let stopped = false;
  let child: ReturnType<typeof spawn> | undefined;
  let forceKill: ReturnType<typeof setTimeout> | undefined;
  // Keep inherited credentials/configuration, but never let this child impersonate an existing Herdr pane.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('HERDR_')) delete env[key];
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child?.pid) return;
    try {
      if (process.platform === 'win32') child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      // A finished group can disappear between exit and pipe cleanup on macOS.
      // Cleanup must never throw from an stdout/exit callback and crash the server.
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && child.exitCode === null && child.signalCode === null) {
        try { child.kill(signal); } catch { /* The owned process is already unavailable. */ }
      }
    }
  };
  function terminate() {
    if (!child?.pid) return;
    signalGroup('SIGTERM');
    if (!forceKill) forceKill = setTimeout(() => { signalGroup('SIGKILL'); }, 1200);
  }
  const done = new Promise<void>(resolveDone => {
    // Defer startup so callers can record the run before receiving errors or session events.
    queueMicrotask(() => {
      if (stopped) { resolveDone(); return; }
      let command: ReturnType<typeof buildRuntimeCommand>;
      try { command = buildRuntimeCommand(options); }
      catch (error) { emit({ type: 'error', error: readableError(error) }); resolveDone(); return; }
      const send = (event: RuntimeEvent) => {
        if (!stopped) emit(event);
        if (event.type === 'error') terminate();
      };
      const parser = createEventParser(options.kind, send);
      let buffer = '', stderr = '', spawnFailed = false;
      child = spawn(command.command, command.args, { cwd: options.cwd, env, shell: false,
        detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout!.setEncoding('utf8');
      child.stderr!.setEncoding('utf8');
      function line(value: string) {
        if (!value.trim() || stopped) return;
        try { parser.push(JSON.parse(value)); }
        catch (error) { parser.error(`无法解析 ${LABELS[options.kind]} JSONL 协议：${readableError(error)}`); terminate(); }
      }
      child.stdout!.on('data', (chunk: string) => {
        buffer += chunk;
        let index: number;
        // Only LF frames JSONL; U+2028/U+2029 inside text must survive intact.
        while ((index = buffer.indexOf('\n')) !== -1) { const value = buffer.slice(0, index); buffer = buffer.slice(index + 1); line(value); }
        if (buffer.length > 8 * 1024 * 1024) { parser.error('CLI 单条 JSON 事件超过 8 MiB 限制。'); terminate(); buffer = ''; }
      });
      child.stderr!.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-16000); });
      child.stdin!.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE' && !stopped) parser.error(`CLI 输入失败：${error.message}`); });
      child.on('error', error => { spawnFailed = true; parser.error(`无法启动 ${LABELS[options.kind]}：${readableError(error)}`); });
      child.on('exit', () => {
        // A tool may keep inherited pipes open after its CLI exits. Reap only this owned process group.
        if (process.platform !== 'win32') terminate();
      });
      child.on('close', (code, signal) => {
        if (buffer) line(buffer);
        if (!stopped && !spawnFailed && !parser.failed) {
          if (code !== 0) parser.error(`${LABELS[options.kind]} 退出（${signal || code}）${stderr.trim() ? `：${stderr.trim()}` : '，未提供错误详情。'}`);
          else if (!parser.completed) parser.error(`${LABELS[options.kind]} 已退出，但没有收到完整完成事件${stderr.trim() ? `：${stderr.trim()}` : '。'}`);
          else send({ type: 'done' });
        }
        // Leave escalation active if surviving grandchildren still belong to the group.
        if (forceKill && process.platform !== 'win32' && child?.pid) {
          try { process.kill(-child.pid, 0); } catch { clearTimeout(forceKill); }
        }
        resolveDone();
      });
      child.stdin!.end(command.input);
    });
  });
  return { done, stop() { if (stopped) return; stopped = true; terminate(); } };
}
