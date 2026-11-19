import type { AgentCapability, AgentKind } from '../shared/types.js';

export interface AgentConfigPatch { model?: string; reasoning?: string }
export interface ResolvedAgentConfig { model?: string; reasoning?: string }

/** The same conservative shape used for CLI arguments; also blocks newlines and spaces. */
export function isModelId(value: string): boolean {
  return /^[\w][\w./:+-]{0,255}(?:\[[\w]+\])?$/.test(value) && !/^(?:https?|file):/i.test(value);
}

function baseModel(value: string): string {
  return value.toLowerCase().replace(/\[[^\]]*\]$/, '').split('/').pop() ?? '';
}

/** Keep the user's selected option when the native log reports a provider-specific spelling. */
export function matchDiscoveredModel(models: AgentCapability['models'], value: string): string {
  if (!value) return '';
  const lower = value.toLowerCase();
  const exact = models.find(model => model.id.toLowerCase() === lower);
  if (exact) return exact.id;
  // A terminal footer may omit a provider prefix; prefer a unique full suffix before base names.
  const suffix = models.filter(model => model.id.toLowerCase().endsWith(`/${lower}`));
  if (suffix.length === 1) return suffix[0].id;
  const base = baseModel(value);
  if (!base) return value;
  const matches = models.filter(model => model.id && baseModel(model.id) === base);
  if (matches.length === 1) return matches[0].id;
  // "auto/gpt-6-sol" and "gpt-6-sol" share a base; the direct model is the safer choice.
  return matches.find(model => !model.id.includes('/'))?.id ?? value;
}

/** The first named model after "CLI default" is the model each CLI reads from its own config. */
function configuredDefault(kind: AgentKind, capability: AgentCapability): string {
  return capability.models.find(model => model.id)?.id ?? (kind === 'claude' ? 'default' : '');
}

/**
 * Resolve a patch against the capability list. Live switching only accepts models the local
 * CLI declared; the transcript value is deliberately not accepted as a new switch target.
 */
export function resolveConfig(kind: AgentKind, capability: AgentCapability, patch: AgentConfigPatch): ResolvedAgentConfig | { error: string } {
  const resolved: ResolvedAgentConfig = {};
  if (patch.model !== undefined) {
    if (typeof patch.model !== 'string') return { error: '模型参数无效。' };
    if (patch.model === '') {
      const fallback = configuredDefault(kind, capability);
      if (!fallback) return { error: '没有可用的默认模型，请选择一个具体模型。' };
      resolved.model = fallback;
    } else {
      if (!isModelId(patch.model)) return { error: '模型参数无效。' };
      if (!capability.models.some(model => model.id === patch.model)) return { error: '这个模型不在本机 CLI 的模型列表中。' };
      resolved.model = patch.model;
    }
  }
  if (patch.reasoning !== undefined) {
    if (typeof patch.reasoning !== 'string' || !capability.reasoning.includes(patch.reasoning)) return { error: '思考强度参数无效。' };
    // "Default" has no portable live command (Claude accepts it, Codex resets by omitting
    // --reasoning, Pi has no keyword). Require an explicit level rather than guessing.
    if (patch.reasoning === '') return { error: '请选择一个具体的思考强度。' };
    resolved.reasoning = patch.reasoning;
  }
  return resolved;
}

/** Native slash commands. Nothing is sent when the requested value already matches. */
export function configCommands(kind: AgentKind, current: { model?: string; reasoning?: string }, target: ResolvedAgentConfig): { commands: string[]; error?: string } {
  const commands: string[] = [];
  if (kind === 'codex') {
    const model = target.model ?? current.model ?? '';
    if (!model) return { commands: [], error: '请先选择一个模型，再切换思考强度。' };
    const changed = target.model !== undefined ? target.model !== current.model : false;
    const reasoningChanged = target.reasoning !== undefined && target.reasoning !== current.reasoning;
    if (changed || reasoningChanged) commands.push(`/model ${model}${target.reasoning ? ` --reasoning=${target.reasoning}` : ''}`);
    return { commands };
  }
  if (target.model !== undefined && target.model !== current.model) commands.push(`/model ${target.model}`);
  if (target.reasoning !== undefined && target.reasoning !== current.reasoning) {
    commands.push(kind === 'claude' ? `/effort ${target.reasoning}` : `/thinking ${target.reasoning}`);
  }
  return { commands };
}

export interface ScreenResult { status: 'ok' | 'error' | 'unknown'; model?: string; reasoning?: string; error?: string }

/** Last-resort current model/effort from the TUI footer when no native transcript exists. */
export function parseTerminalConfig(kind: AgentKind, text: string): { model?: string; reasoning?: string } {
  if (kind === 'codex') {
    for (const line of text.trimEnd().split('\n').reverse()) {
      const match = /^\s*(.+?)\s+(off|minimal|low|medium|high|xhigh|ultra)\s+·\s/.exec(line);
      if (match) return { model: match[1].trim(), reasoning: match[2] };
    }
  }
  if (kind === 'omp') {
    // OMP's status line is `⠏ 3m · ◒ DeepSeek-V4.1-Flash · DeepSeek · 📁 ~/dir · …`. Only the model
    // display name has a fixed position there; the thinking level is deliberately not guessed.
    for (const line of text.trimEnd().split('\n').reverse()) {
      const match = /(?:^|\s)◒\s*([^·\n]{1,80}?)\s*·/.exec(line);
      if (match) return { model: match[1]!.trim() };
    }
    return {};
  }
  if (kind === 'pi') {
    const match = [...text.matchAll(/\(([\w.-]+)\)\s+([\w./:+-]+)\s+•\s+(\w+)/g)].at(-1);
    if (match) return { model: `${match[1]}/${match[2]}`, reasoning: match[3] };
  }
  return {};
}

/** Read only the tail: old confirmations stay in scrollback and must not confirm a new command. */
function tail(text: string, lines = 30): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

function lastMatch(text: string, pattern: RegExp): { index: number; match: RegExpMatchArray } | null {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  let found: { index: number; match: RegExpMatchArray } | null = null;
  for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
    if (match.index !== undefined) found = { index: match.index, match };
  }
  return found;
}

export function parseConfigScreen(kind: AgentKind, screen: string): ScreenResult {
  const text = tail(screen);
  if (kind === 'codex') {
    const success = lastMatch(text, /Model changed to (\S+?)(?:\s+(\w+))?\s+for this session/i);
    const failure = lastMatch(text, /Model '([^']*)' is unavailable|Unexpected argument '([^']*)'/i);
    if (failure && (!success || failure.index > success.index)) return { status: 'error', error: `Codex 不接受这个模型：${failure.match[1] || failure.match[2] || '参数无效'}` };
    if (success) return { status: 'ok', model: success.match[1], reasoning: success.match[2] };
    return { status: 'unknown' };
  }
  if (kind === 'claude') {
    const success = lastMatch(text, /Set (?:model to .*|effort level to (\w+))/i);
    const failure = lastMatch(text, /Usage: \/model|Available:|Invalid|Unknown model|not found|unable to/i);
    if (failure && (!success || failure.index > success.index)) return { status: 'error', error: 'Claude 没有接受这个设置。' };
    if (success) return { status: 'ok', reasoning: success.match[1] };
    return { status: 'unknown' };
  }
  // OMP's selector text comes from the same TUI source as Pi's; only the wording differs.
  const label = kind === 'omp' ? 'OMP' : 'Pi';
  const success = lastMatch(text, /Thinking level: (\w+)|Model: ([\w./:+-]+)/i);
  const picker = lastMatch(text, /No matching models|Enter to select|Escape\/Ctrl\+C/i);
  if (picker && (!success || picker.index > success.index)) {
    // The picker also opens when the provider itself is not configured in this session;
    // that is a credentials problem, not a wrong model id, and needs a different next step.
    const unconfigured = /only showing models from configured providers|use \/login to add providers/i.test(text);
    return { status: 'error', error: unconfigured
      ? `${label} 当前会话没有配置这个模型所属的服务商，请先在 ${label} 中登录或添加凭据后再切换。`
      : `${label} 没有找到这个模型。` };
  }
  if (success) return success.match[1] ? { status: 'ok', reasoning: success.match[1] } : { status: 'ok', model: success.match[2] };
  return { status: 'unknown' };
}
