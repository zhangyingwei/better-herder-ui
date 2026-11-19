import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentKind, CommandForm, SlashCommand } from '../shared/types.js';

/**
 * Command catalogs are read-only local declarations. They never execute a command, inspect
 * credentials, or scan outside the user's agent directory and the current project.
 */
const MAX_FILES = 300;
const MAX_BYTES = 256 * 1024;
const NAME = /^[A-Za-z0-9][\w.:-]*$/;

type Fields = Record<string, string | boolean>;

/** A small YAML frontmatter reader: the keys commands and skills use, including folded text. */
export function parseFields(source: string): Fields {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!header) return {};
  const lines = header[1]!.split(/\r?\n/);
  const fields: Fields = {};
  for (let index = 0; index < lines.length; index++) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[index]!);
    if (!match) continue;
    let value = match[2]!.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('>');
      const parts: string[] = [];
      while (index + 1 < lines.length && (/^\s+/.test(lines[index + 1]!) || lines[index + 1]!.trim() === '')) {
        index++;
        parts.push(lines[index]!.trim());
      }
      value = folded ? parts.join(' ') : parts.join('\n');
    } else {
      value = value.replace(/^(['"])([\s\S]*)\1$/, '$2');
    }
    fields[match[1]!] = /^(true|false)$/i.test(value) ? value.toLowerCase() === 'true' : value;
  }
  return fields;
}

function firstLine(source: string, limit: number): string {
  const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const line = body.split(/\r?\n/).find(item => item.trim())?.trim() ?? '';
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

function description(fields: Fields, source: string, fallback: string, sourceText = true): string {
  const declared = typeof fields.description === 'string' ? fields.description.replace(/\s+/g, ' ').trim() : '';
  if (declared) return declared.length > 160 ? `${declared.slice(0, 160)}…` : declared;
  const line = sourceText ? firstLine(source, 120) : '';
  return line || fallback;
}

function hidden(fields: Fields): boolean {
  const value = fields['user-invocable'];
  return value === false || (typeof value === 'string' && ['false', 'no', 'off', '0'].includes(value.trim().toLowerCase()));
}

async function readText(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_BYTES) return null;
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function markdownFiles(root: string, depth: number): Promise<string[]> {
  const found: string[] = [];
  async function visit(directory: string, level: number): Promise<void> {
    if (found.length >= MAX_FILES) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory() && level < depth) await visit(path, level + 1);
      else if (entry.isFile() && entry.name.endsWith('.md')) found.push(path);
    }
  }
  await visit(root, 0);
  return found;
}

async function skillFiles(root: string, depth: number): Promise<string[]> {
  const found: string[] = [];
  async function visit(directory: string, level: number): Promise<void> {
    if (found.length >= MAX_FILES) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    const skill = entries.find(entry => entry.isFile() && entry.name === 'SKILL.md');
    if (skill) {
      found.push(join(directory, skill.name));
      return;
    }
    if (level >= depth) return;
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      await visit(join(directory, entry.name), level + 1);
    }
  }
  await visit(root, 0);
  return found;
}

const none: CommandForm[] = [{ match: 'bare', interaction: 'none' }];
const terminal: CommandForm[] = [{ match: 'bare', interaction: 'terminal' }];
const dialog = (name: string): CommandForm[] => [{ match: 'bare', interaction: 'dialog', dialog: name }, { match: 'other', interaction: 'none' }];
const bareTerminal = terminal;

function builtin(name: string, descriptionText: string, forms: CommandForm[], extra: Partial<SlashCommand> = {}): SlashCommand {
  return { name, description: descriptionText, source: 'builtin', forms, visibility: 'offered', ...extra };
}

function claudeBuiltins(): SlashCommand[] {
  return [
    builtin('compact', '压缩当前会话上下文', none),
    builtin('clear', '清空当前对话上下文', none, { danger: true }),
    builtin('context', '查看当前上下文占用', none),
    builtin('init', '为项目生成 CLAUDE.md', none),
    builtin('security-review', '审查待提交改动的安全问题', none),
    builtin('code-review', '审查当前改动或 pull request 的问题', none),
    builtin('simplify', '检查改动中可以复用或简化的部分', none),
    builtin('doctor', '检查 Claude Code 安装状态', none),
    builtin('release-notes', '查看发布说明', none),
    // Bare /review opens a picker; with words it runs a review as a turn.
    builtin('review', '审查当前改动；带说明时按说明审查', [{ match: 'bare', interaction: 'terminal' }, { match: 'other', interaction: 'none' }], { visibility: 'terminal' }),
    builtin('export', '导出当前会话；不带路径时打开选择器', dialog('claude-export'), { visibility: 'terminal' }),
    builtin('model', '切换模型', dialog('claude-model')),
    builtin('effort', '切换思考强度', dialog('claude-effort')),
    ...['config', 'permissions', 'hooks', 'mcp', 'agents', 'resume', 'rewind', 'plugin', 'skills', 'status', 'usage', 'cost', 'help', 'memory', 'statusline', 'output-style', 'terminal-setup', 'bug', 'add-dir', 'vim', 'sandbox', 'tasks', 'diff', 'copy', 'ide']
      .map(name => builtin(name, `在终端中打开 /${name}`, bareTerminal, { visibility: 'terminal' as const })),
    builtin('logout', '退出登录', bareTerminal, { visibility: 'terminal', danger: true }),
    builtin('exit', '结束当前 Claude Code 进程', none, { visibility: 'agent-hidden', danger: true }),
  ];
}

function piBuiltins(): SlashCommand[] {
  return [
    builtin('compact', '压缩当前会话上下文', none),
    builtin('name', '设置会话名称；不带名称时显示当前名称', [{ match: 'bare', interaction: 'terminal' }, { match: 'other', interaction: 'none' }], { visibility: 'terminal' }),
    builtin('model', '切换模型', dialog('pi-model')),
    builtin('thinking', '切换思考强度', dialog('pi-thinking')),
    ...['settings', 'tree', 'scoped-models', 'export', 'import', 'share', 'bug', 'copy', 'session', 'changelog', 'hotkeys', 'fork', 'clone', 'trust', 'login', 'resume', 'reload']
      .map(name => builtin(name, `在终端中打开 /${name}`, bareTerminal, { visibility: 'terminal' as const })),
    builtin('new', '开始新会话', bareTerminal, { visibility: 'terminal', danger: true }),
    builtin('logout', '退出登录', bareTerminal, { visibility: 'terminal', danger: true }),
    builtin('quit', '退出 Pi', bareTerminal, { visibility: 'agent-hidden', danger: true }),
  ];
}

function ompBuiltins(): SlashCommand[] {
  return [
    builtin('compact', '压缩当前会话上下文', none),
    builtin('model', '切换模型', dialog('omp-model')),
    builtin('thinking', '切换思考强度', dialog('omp-thinking')),
    ...['settings', 'setup', 'providers', 'session', 'tree', 'branch', 'fork', 'resume', 'export', 'share', 'handoff', 'collab', 'join', 'leave', 'tools', 'todo', 'jobs', 'memory', 'mcp', 'marketplace', 'extensions', 'trust', 'login', 'reload', 'hotkeys', 'context', 'usage', 'rename']
      .map(name => builtin(name, `在终端中打开 /${name}`, bareTerminal, { visibility: 'terminal' as const })),
    builtin('new', '开始新会话', bareTerminal, { visibility: 'terminal', danger: true }),
    builtin('quit', '退出 OMP', bareTerminal, { visibility: 'agent-hidden', danger: true }),
  ];
}

function builtinsFor(kind: AgentKind): SlashCommand[] {
  if (kind === 'claude') return claudeBuiltins();
  if (kind === 'pi') return piBuiltins();
  if (kind === 'omp') return ompBuiltins();
  return []; // Codex is the next step: its TUI command table is not exposed locally.
}

interface Candidate { command: SlashCommand; priority: number }

async function commandFiles(root: string, origin: 'user' | 'project' | 'plugin', priority: number, prefix = ''): Promise<Candidate[]> {
  const result: Candidate[] = [];
  for (const path of await markdownFiles(root, 3)) {
    const source = await readText(path);
    if (source === null) continue;
    const fields = parseFields(source);
    if (hidden(fields)) continue;
    const name = relative(root, path).replace(/\.md$/, '').split(sep).join(':');
    if (!NAME.test(name)) continue;
    const argumentHint = typeof fields['argument-hint'] === 'string' ? fields['argument-hint'].trim() || undefined : undefined;
    result.push({
      priority,
      command: { name: prefix + name, description: description(fields, source, `运行 /${name}`), source: 'command', origin, forms: none, visibility: 'offered', argumentHint },
    });
  }
  return result;
}

async function skillDirs(root: string, origin: 'user' | 'project' | 'plugin', priority: number, depth: number, skillPrefix = ''): Promise<Candidate[]> {
  const result: Candidate[] = [];
  for (const path of await skillFiles(root, depth)) {
    const source = await readText(path);
    if (source === null) continue;
    const fields = parseFields(source);
    if (hidden(fields)) continue;
    const folder = basename(join(path, '..'));
    const declared = typeof fields.name === 'string' ? fields.name.trim() : '';
    const name = declared || folder;
    if (!NAME.test(name)) continue;
    result.push({
      priority,
      command: { name: `${skillPrefix}${name}`, description: description(fields, source, `使用技能 ${name}`), source: 'skill', origin, forms: none, visibility: 'offered' },
    });
  }
  return result;
}

async function piTemplates(root: string, origin: 'user' | 'project', priority: number): Promise<Candidate[]> {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return []; }
  const result: Candidate[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.md')) continue;
    const path = join(root, entry.name);
    const source = await readText(path);
    if (source === null) continue;
    const fields = parseFields(source);
    const name = basename(entry.name, '.md');
    if (!NAME.test(name)) continue;
    const argumentHint = typeof fields['argument-hint'] === 'string' ? fields['argument-hint'].trim() || undefined : undefined;
    result.push({
      priority,
      command: { name, description: description(fields, source, `运行 /${name}`), source: 'prompt', origin, forms: none, visibility: 'offered', argumentHint },
    });
  }
  return result;
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  const value = await readJsonValue(path);
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

async function readJsonValue(path: string): Promise<unknown> {
  const source = await readText(path);
  if (source === null) return null;
  try { return JSON.parse(source); } catch { return null; }
}

/** Pi's trust.json: an absolute-path list, or a nested map of path to a boolean/verdict. */
function trustDecisions(value: unknown, into = new Map<string, boolean>()): Map<string, boolean> {
  if (Array.isArray(value)) {
    for (const entry of value) if (typeof entry === 'string' && isAbsolute(entry)) into.set(resolve(entry), true);
    return into;
  }
  if (!value || typeof value !== 'object') return into;
  for (const [key, entry] of Object.entries(value)) {
    const verdict = typeof entry === 'boolean'
      ? entry
      : entry && typeof entry === 'object'
        ? (entry as { trusted?: unknown }).trusted ?? (entry as { trust?: unknown }).trust
        : undefined;
    if (isAbsolute(key) && typeof verdict === 'boolean') into.set(resolve(key), verdict);
    else if (!isAbsolute(key) && entry && typeof entry === 'object') trustDecisions(entry, into);
  }
  return into;
}

/** Project prompts and skills load only after Pi has saved a trust decision for this folder. */
async function piProjectTrusted(agentDir: string, cwd: string): Promise<boolean> {
  const decisions = trustDecisions(await readJsonValue(join(agentDir, 'trust.json')));
  let directory = resolve(cwd);
  for (;;) {
    const decision = decisions.get(directory);
    if (decision !== undefined) return decision;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const settings = await readJson(join(agentDir, 'settings.json'));
  return settings?.defaultProjectTrust === 'always';
}

/** Skills and commands of the plugins enabled in Claude's settings, offered as `/<plugin>:<name>`. */
async function claudePlugins(config: string): Promise<Candidate[]> {
  const settings = await readJson(join(config, 'settings.json'));
  const installed = await readJson(join(config, 'plugins', 'installed_plugins.json'));
  const enabled = settings?.enabledPlugins;
  const plugins = installed?.plugins;
  if (!enabled || typeof enabled !== 'object' || Array.isArray(enabled) || !plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return [];
  const result: Candidate[] = [];
  for (const [id, on] of Object.entries(enabled)) {
    if (on !== true) continue;
    const entries = (plugins as Record<string, unknown>)[id];
    const entry = Array.isArray(entries) ? entries[0] : entries;
    const installPath = entry && typeof entry === 'object' && typeof (entry as { installPath?: unknown }).installPath === 'string'
      ? (entry as { installPath: string }).installPath
      : '';
    if (!installPath) continue;
    const plugin = id.split('@')[0]!.replace(/[^\w.-]+/g, '-');
    if (!plugin) continue;
    result.push(
      ...await skillDirs(join(installPath, 'skills'), 'plugin', 5, 1, `${plugin}:`),
      ...await commandFiles(join(installPath, 'commands'), 'plugin', 5, `${plugin}:`),
    );
  }
  return result;
}

/**
 * Claude skills and commands from the agent directory, the project, and plugin skills/commands.
 * Project rows override user rows; a skill replaces a builtin of the same name.
 */
async function claudeCandidates(cwd: string, home: string): Promise<Candidate[]> {
  const config = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const result: Candidate[] = [
    ...await skillDirs(join(config, 'skills'), 'user', 2, 1),
    ...await commandFiles(join(config, 'commands'), 'user', 1),
    ...await claudePlugins(config),
  ];
  if (cwd) {
    result.push(
      ...await commandFiles(join(cwd, '.claude', 'commands'), 'project', 3),
      ...await skillDirs(join(cwd, '.claude', 'skills'), 'project', 4, 1),
    );
  }
  return result;
}

/** Pi prompt templates (`/name`) and skills (`/skill:name`) from the agent directory and the project. */
async function piCandidates(cwd: string, home: string): Promise<Candidate[]> {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const result: Candidate[] = [
    ...await piTemplates(join(agentDir, 'prompts'), 'user', 1),
    ...await skillDirs(join(agentDir, 'skills'), 'user', 2, 3, 'skill:'),
  ];
  if (cwd && await piProjectTrusted(agentDir, cwd)) {
    result.push(
      ...await piTemplates(join(cwd, '.pi', 'prompts'), 'project', 3),
      ...await skillDirs(join(cwd, '.pi', 'skills'), 'project', 4, 3, 'skill:'),
    );
  }
  return result;
}

/** OMP commands (`/name`), prompt templates (`/name`) and skills (`/skill:name`) from the agent
 * directory and the project's `.omp`. OMP has no Pi trust gate: `.omp` files are read directly. */
async function ompCandidates(cwd: string, home: string): Promise<Candidate[]> {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(home, '.omp', 'agent');
  const result: Candidate[] = [
    ...await commandFiles(join(agentDir, 'commands'), 'user', 1),
    ...await piTemplates(join(agentDir, 'prompts'), 'user', 1),
    ...await skillDirs(join(agentDir, 'skills'), 'user', 2, 1, 'skill:'),
  ];
  if (cwd) {
    result.push(
      ...await commandFiles(join(cwd, '.omp', 'commands'), 'project', 3),
      ...await piTemplates(join(cwd, '.omp', 'prompts'), 'project', 3),
      ...await skillDirs(join(cwd, '.omp', 'skills'), 'project', 4, 1, 'skill:'),
    );
  }
  return result;
}

/** One row per name: the highest-priority declaration wins, so project beats user and skills beat commands. */
export async function discoverCommands(kind: AgentKind, cwd: string, home = homedir()): Promise<SlashCommand[]> {
  if (kind === 'codex') return [];
  const merged = new Map<string, Candidate>();
  for (const command of builtinsFor(kind)) merged.set(command.name.toLocaleLowerCase(), { command, priority: 0 });
  const candidates = kind === 'claude' ? await claudeCandidates(cwd, home)
    : kind === 'omp' ? await ompCandidates(cwd, home)
    : await piCandidates(cwd, home);
  for (const candidate of candidates) {
    const key = candidate.command.name.toLocaleLowerCase();
    const current = merged.get(key);
    if (!current || candidate.priority >= current.priority) merged.set(key, candidate);
  }
  return [...merged.values()].map(item => item.command).sort((left, right) => left.name.localeCompare(right.name));
}
