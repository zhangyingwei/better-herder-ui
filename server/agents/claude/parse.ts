/**
 * Claude Code native log parsing: user/assistant rows, slash commands, background task
 * notifications and `AskUserQuestion` interactions. Pure row parsing only; discovery,
 * paging, caching and subagent file reads stay in `server/transcripts.ts`.
 */
import type { TranscriptInput } from '../../transcripts.js';
import {
  collector, promptsOfMessages, sameCwdOrInside, staticImagePaths, text, object, array, fail,
  type AgentParseResult, type RecordLine, type Wire,
} from '../shared/transcript.js';

/**
 * Claude's `Read` tool names its target `file_path`. Only that call can preview a picture;
 * the shared collector applies the static-path/dedupe/limit rules.
 */
export function claudeImagePaths(name: string, input: Wire): string[] {
  return name.toLowerCase() === 'read' ? staticImagePaths([text(input.file_path || input.path)]) : [];
}

/** Validate the Herdr association carried by Claude records; returns whether the window had one. */
export function claudeAssociation(records: RecordLine[], input: TranscriptInput): boolean {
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
/**
 * Claude records a turn that never finished as a harness-owned `user` text row: nobody typed
 * these words, so they become a system note instead of a user bubble. The CLI puts the same
 * texts into tool results too; the collector already consumes those as results.
 */
const HARNESS_NOTES: { pattern: RegExp; note: string }[] = [
  { pattern: /^\[Request interrupted by user\]$/, note: '本轮已中断' },
  { pattern: /^\[Request interrupted by user for tool use\]$/, note: '本轮在工具调用时被中断' },
  { pattern: /^\[Request interrupted: the session ended before this agent finished\./, note: '会话提前结束，本轮未完成' },
  { pattern: /^\[This turn ended before it finished\.\]$/, note: '本轮未完成' },
];
function harnessNote(raw: string): string | null {
  const value = raw.trim();
  return HARNESS_NOTES.find(entry => entry.pattern.test(value))?.note ?? null;
}
/** Claude records slash commands as user rows; they are UI output, not conversation messages. */
function claudeCommand(raw: string): { name: string; args: string } | null {
  if (!COMMAND_ROW.test(raw)) return null;
  const name = COMMAND_NAME.exec(raw)?.[1]?.trim();
  if (!name) return null;
  return { name, args: COMMAND_ARGS.exec(raw)?.[1]?.trim() ?? '' };
}

export interface ClaudeParseOptions {
  mustAssociate?: boolean;
  includeSidechain?: boolean;
}

export function parseClaudeTranscript(records: RecordLine[], input: TranscriptInput, options: ClaudeParseOptions = {}): AgentParseResult {
  const { mustAssociate = true, includeSidechain = false } = options;
  const sessionId = input.session.value;
  const associated = claudeAssociation(records, input);
  let recognized = 0, unknown = 0;
  const out = collector(input, sessionId, '', { imagePaths: claudeImagePaths, questionTool: 'AskUserQuestion' });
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
    // A turn cut short is a status note about the conversation, not something the user said.
    // The CLI writes it as a string on some versions and as one text block on others.
    if (data.type === 'user') {
      const blocks = array(payload.content);
      const plain = typeof payload.content === 'string' ? payload.content
        : blocks.length === 1 && blocks[0].type === 'text' ? text(blocks[0].text) : '';
      const note = plain ? harnessNote(plain) : null;
      if (note) { out.note(row, data.uuid || payload.id, note); continue; }
    }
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
  const messages = out.messages();
  // The last successful slash command is the user's explicit choice; the assistant row is what ran.
  // Prefer the choice so routed aliases keep the option the user selected.
  return {
    messages,
    model: selectedModel || actualModel,
    reasoning: selectedReasoning || actualReasoning,
    background: out.notifications(),
    messageOffsets: out.messageOffsets(),
    prompts: promptsOfMessages(messages),
  };
}

/** Teammate logs may have neither finished metadata nor a parent toolUseId. Only the
 * latest non-meta turn can finish them: a follow-up user message/tool call resumes work. */
export function claudeChildTurnFinished(records: RecordLine[]): boolean {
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
