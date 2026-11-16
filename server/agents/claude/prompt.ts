import { createHash } from 'node:crypto';
import type { InteractionQuestion, Message, MessageBlock } from '../../../shared/types.js';
import { normalizeLine, parseScreen, promptShape, shapeKey, type PromptShape } from '../../question-menu.js';
import type {
  AgentPrompt,
  AgentPromptOption,
  AgentPromptQuestion,
  TerminalPromptContext,
} from '../types.js';

/**
 * Claude prompt extraction.
 *
 * Native `AskUserQuestion` calls are the authoritative source for questions; the terminal
 * parser only covers what never reaches the transcript (permission dialogs and the startup
 * trust gate). Every entry point is total: malformed rows and unknown screens return null or
 * an empty list rather than throwing into the snapshot loop.
 */

type InteractionBlock = Extract<MessageBlock, { type: 'interaction' }>;

/** A prompt identity derived from its content, stable while the cursor moves. */
export function claudePromptFingerprint(prompt: AgentPrompt): string {
  const key = JSON.stringify([
    prompt.kind,
    prompt.title,
    prompt.questions.map(question => [
      question.question,
      question.options.map(option => [option.label, option.key ?? '']),
      question.multiSelect === true,
      question.custom === false,
    ]),
    prompt.context?.reason ?? '',
    prompt.context?.command ?? '',
  ]);
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * The latest interaction block of each Agent's newest message. Only that block can still be
 * waiting: an abandoned AskUserQuestion keeps its unanswered block forever, so older messages
 * would otherwise revive questions Claude has already moved past.
 */
export function claudeNativePrompts(messages: Message[]): AgentPrompt[] {
  try {
    if (!Array.isArray(messages)) return [];
    const latest = new Map<string, Message>();
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      const agentId = typeof message.agentId === 'string' ? message.agentId : '';
      latest.set(agentId, message);
    }
    const prompts: AgentPrompt[] = [];
    for (const message of latest.values()) {
      const blocks = Array.isArray(message.blocks) ? message.blocks : [];
      const block = blocks.findLast(
        (item): item is InteractionBlock => !!item && item.type === 'interaction' && item.answered !== true,
      );
      if (!block || typeof block.id !== 'string' || !block.id) continue;
      const questions = interactionQuestions(block.questions);
      if (!questions.length) continue;
      prompts.push({
        id: block.id,
        kind: 'question',
        title: questions[0].header || 'Claude 提问',
        questions,
        allowCancel: true,
        source: 'native',
        confidence: 'exact',
      });
    }
    return prompts;
  } catch {
    return [];
  }
}

function interactionQuestions(input: InteractionQuestion[] | undefined): AgentPromptQuestion[] {
  if (!Array.isArray(input)) return [];
  const questions: AgentPromptQuestion[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || typeof raw.question !== 'string' || !raw.question) continue;
    const options: AgentPromptOption[] = [];
    for (const option of Array.isArray(raw.options) ? raw.options : []) {
      if (!option || typeof option.label !== 'string' || !option.label) continue;
      options.push({
        label: option.label,
        ...(typeof option.description === 'string' && option.description ? { description: option.description } : {}),
        ...(typeof option.key === 'string' && option.key ? { key: option.key } : {}),
      });
    }
    questions.push({
      ...(typeof raw.header === 'string' && raw.header ? { header: raw.header } : {}),
      question: raw.question,
      options,
      ...(raw.multiSelect === true ? { multiSelect: true } : {}),
      // Absence means "free text is available"; only an explicit false closes the custom row.
      ...(raw.custom === false ? { custom: false } : {}),
    });
  }
  return questions;
}

/** Permission dialog and startup trust gate; null for every other screen. */
export function claudeTerminalPrompt(screen: string, _context?: TerminalPromptContext): AgentPrompt | null {
  try {
    return detectTerminalPrompt(screen);
  } catch {
    return null;
  }
}

/** The visible prompt identity used by answer verification; empty when no prompt is on screen. */
export function claudeScreenIdentity(screen: string, prompt?: AgentPrompt): { key: string; kind: string; head: string } {
  try {
    if (typeof screen !== 'string' || !screen.trim()) return { key: '', kind: '', head: '' };
    const shape = safeShape(screen, prompt);
    if (shape) return { key: shapeKey(shape), kind: shape.kind, head: shape.head };
    const detected = detectTerminalPrompt(screen);
    if (detected) {
      return {
        key: `prompt:${detected.id}`,
        kind: detected.kind,
        head: detected.questions[0]?.question ?? detected.title,
      };
    }
    return { key: '', kind: '', head: '' };
  } catch {
    return { key: '', kind: '', head: '' };
  }
}

/**
 * Status lines, the working spinner and chrome are not prompts. Ordinary output is not noise
 * either: it is history the coordinator may still show, and `detectPrompt` already refuses it.
 */
export function claudeIsNoise(screen: string): boolean {
  try {
    if (typeof screen !== 'string' || !screen.trim()) return true;
    if (detectTerminalPrompt(screen)) return false;
    const lines = normalizedLines(screen);
    if (!lines.length) return true;
    return lines.every(line => {
      const clean = line.replace(/^(?:[⏵▸❯›>]\s*)+/, '').replace(/^[⠀-⣿✻✽✶✳✢·*]\s*/, '').trim();
      return !clean
        || /^(?:working|thinking|running|idle|esc to interrupt|tokens?|context(?:\s|$)|shift\+tab|tab to|auto-accept|accept edits|plan mode|bypass permissions|for shortcuts|type to (?:chat|interrupt))/i.test(clean)
        || /^[╭╮╰╯─━│┃┆┇┊┋]+$/.test(line)
        || /^(?:shift\+tab|tab|esc|enter|↑\/↓)\b/i.test(clean);
    });
  } catch {
    return true;
  }
}

function detectTerminalPrompt(screen: string): AgentPrompt | null {
  if (typeof screen !== 'string' || !screen.trim()) return null;
  return trustPrompt(screen) ?? approvalPrompt(screen);
}

const TRUST_HEAD = /Do you trust the files in this folder\?|Quick safety check:[^\n]*\btrust\?/i;

function trustPrompt(screen: string): AgentPrompt | null {
  if (!TRUST_HEAD.test(screen)) return null;
  const options = screenOptions(screen);
  // The list may be clipped to the highlighted row; without both a trust and an exit row
  // the caller keeps the raw terminal card instead of guessing an answer.
  if (options.length < 2) return null;
  if (!options.some(isAllowOption) || !options.some(isDenyOption)) return null;
  const reason = normalizedLines(screen).find(line => TRUST_HEAD.test(line))
    ?? 'Claude 需要信任这个文件夹才能继续';
  const workspace = workspacePath(screen);
  const prompt: AgentPrompt = {
    id: '',
    kind: 'trust',
    title: 'Claude 需要信任这个文件夹',
    context: { reason, ...(workspace ? { command: workspace } : {}) },
    questions: [{ question: 'Claude 需要信任这个文件夹才能开始', options, custom: false }],
    // "Esc to cancel" is printed on the real screen; the client may decline the gate.
    allowCancel: true,
    source: 'terminal',
    confidence: 'parsed',
  };
  prompt.id = claudePromptFingerprint(prompt);
  return prompt;
}

function workspacePath(screen: string): string | undefined {
  for (const line of normalizedLines(screen)) {
    if (/^(?:\/|~\/|[A-Za-z]:\\)/.test(line) && !/\s/.test(line)) return line;
  }
  return undefined;
}

const APPROVAL_LINE = /(?:Do you want to (?:proceed|make|create|run|execute|allow|apply|edit|write|delete|use)\b[^\n]*\?|Would you like to (?:proceed|allow|run)\b[^\n]*\?|Allow (?:this|the) [^\n]*\?)/i;
/** Claude's permission dialog names what it is about to do; a bare yes/no prompt does not. */
const APPROVAL_HEADER = /^(?:Bash command|Shell command|Run command|Write command|Edit file|Create file|Update file|Delete file|Apply patch)\s*$/im;

function approvalPrompt(screen: string): AgentPrompt | null {
  const lines = screen.split('\n');
  const normalized = lines.map(line => normalizeLine(line));
  const questionAt = findApprovalQuestion(normalized);
  if (questionAt < 0) return null;
  // A transcript above the live dialog can quote the same words; only the bottom counts.
  if (questionAt < Math.max(0, lines.length - 22)) return null;
  const options = screenOptions(screen);
  if (options.length < 2) return null;
  if (!options.some(isAllowOption) || !options.some(isDenyOption)) return null;
  // The workbench's long-standing contract treats a bare two-row question as raw terminal
  // text. Only a dialog that names its subject (or offers the usual third choice) is
  // structured as an approval card.
  if (options.length < 3 && !APPROVAL_HEADER.test(screen)) return null;
  const question = normalized[questionAt];
  if (!question) return null;
  const prompt: AgentPrompt = {
    id: '',
    kind: 'approval',
    title: approvalTitle(normalized, questionAt),
    context: approvalContext(normalized, questionAt, question),
    questions: [{ question, options, custom: false }],
    allowCancel: true,
    source: 'terminal',
    confidence: 'parsed',
  };
  prompt.id = claudePromptFingerprint(prompt);
  return prompt;
}

function findApprovalQuestion(lines: string[]): number {
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (line && APPROVAL_LINE.test(line)) return index;
  }
  return -1;
}

function isAllowOption(option: AgentPromptOption): boolean {
  return /^(?:yes|allow|proceed|approve|accept)\b/i.test(option.label);
}

function isDenyOption(option: AgentPromptOption): boolean {
  return /^(?:no|deny|reject|cancel)\b/i.test(option.label) || /tell claude what to do differently/i.test(option.label);
}

function approvalTitle(lines: string[], questionAt: number): string {
  const head = lines.slice(0, questionAt + 1).join('\n');
  if (/bash command|shell command|run command|execute command/i.test(head)) return 'Claude 请求执行命令';
  if (/\b(?:edit|write|create|modify|apply (?:a )?patch|file)\b/i.test(head)) return 'Claude 请求修改文件';
  return 'Claude 请求确认';
}

function approvalContext(lines: string[], questionAt: number, question: string): AgentPrompt['context'] {
  const before = lines.slice(0, questionAt)
    .filter(line => line
      && !/^\d+\.\s/.test(line)
      && !/^[✔✓☑]/.test(line)
      && !/^[╭╮╰╯─━│┃┆┇┊┋]+$/.test(line)
      && !/^(?:esc|enter|tab|shift\+tab|↑\/↓|type something)\b/i.test(line)
      && !/^(?:yes|no)\b/i.test(line));
  const headerAt = before.findIndex(line => /^(?:bash command|command|shell command|run command)$/i.test(line));
  const raw = headerAt >= 0 ? before.slice(headerAt + 1) : before.slice(-3);
  const command = raw
    .map(line => line.replace(/^[│┃]\s?/, '').replace(/\s?[│┃]$/, '').trim())
    .filter(line => line && !APPROVAL_LINE.test(line))
    .join('\n')
    .trim();
  return { reason: question, ...(command ? { command } : {}) };
}

/**
 * Rows of the visible option list. Claude uses numbered rows in permission dialogs and
 * arrow-only rows in the trust gate; both are in screen order so an option index always
 * names the row the cursor would land on.
 */
function screenOptions(screen: string): AgentPromptOption[] {
  try {
    const parsed = parseScreen(screen);
    if (parsed?.options.length) return parsed.options.map(row => optionOf(row.label));
    const lines = screen.split('\n');
    const selectedAt = lines.findIndex(line => /^\s*[→❯›>]\s+\S/.test(line));
    if (selectedAt < 0) return [];
    const optionLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^(?:enter to (?:confirm|select)|esc to (?:cancel|exit)|↑\/↓|shift\+tab|tab to)/i.test(trimmed)) return false;
      if (/^[╭╮╰╯─━│┃┆┇┊┋]+$/.test(trimmed)) return false;
      return /^\s*[→❯›>]\s+\S/.test(line) || /^\s{2,}\S/.test(line);
    };
    let start = selectedAt, end = selectedAt;
    while (start > 0 && optionLine(lines[start - 1])) start--;
    while (end + 1 < lines.length && optionLine(lines[end + 1])) end++;
    // An indented paragraph next to the cursor is not an option list.
    if (end - start + 1 > 6) return [];
    return lines.slice(start, end + 1).map(line => optionOf(line)).filter(option => Boolean(option.label));
  } catch {
    return [];
  }
}

function optionOf(raw: string): AgentPromptOption {
  const label = normalizeLine(raw);
  // Claude prints the direct key after the label, e.g. "No, and tell ... (esc)".
  const hint = /\((esc|y|n|enter|tab)\)\s*$/i.exec(label);
  return { label, ...(hint ? { key: hint[1].toLowerCase() } : {}) };
}

function safeShape(screen: string, prompt?: AgentPrompt): PromptShape | null {
  try {
    const questions = prompt?.questions?.map(question => ({
      question: question.question,
      options: question.options.map(option => ({ label: option.label })),
    }));
    return promptShape(screen, questions?.length ? { questions } : undefined);
  } catch {
    return null;
  }
}

function normalizedLines(screen: string): string[] {
  return screen.split('\n').map(line => normalizeLine(line)).filter(Boolean);
}
