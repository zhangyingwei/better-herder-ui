import { createHash } from 'node:crypto';
import { normalizeLine, parseScreen, promptShape, shapeKey, type PromptShape } from '../../question-menu.js';
import type { AgentPrompt, AgentPromptOption, TerminalPromptContext } from '../types.js';

/**
 * Pi prompt extraction.
 *
 * Pi has no native structured question in the transcript today, so everything here comes
 * from the terminal. The trust gate is deliberately narrow: only the default `→ Trust` row
 * is answerable from the workbench, because every other row needs cursor movement whose
 * result cannot be verified reliably.
 */

export function piPromptFingerprint(prompt: AgentPrompt): string {
  const key = JSON.stringify([
    prompt.kind,
    prompt.title,
    prompt.questions.map(question => [question.question, question.options.map(option => option.label)]),
    prompt.context?.reason ?? '',
    prompt.context?.command ?? '',
  ]);
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** Only the default row is confirmed; a moved cursor or a missing row is not a prompt. */
export function piTrustPrompt(screen: string): AgentPrompt | null {
  try {
    if (typeof screen !== 'string' || !screen.trim()) return null;
    if (!/Trust project folder\?/i.test(screen)) return null;
    if (!/^\s*[→❯›>]\s*Trust\s*$/m.test(screen)) return null;
    const path = trustPath(screen);
    const prompt: AgentPrompt = {
      id: '',
      kind: 'trust',
      title: 'Pi 需要信任这个项目目录',
      context: { reason: 'Trust project folder?', ...(path ? { command: path } : {}) },
      questions: [{
        header: 'Pi',
        question: 'Pi 需要信任这个项目目录才能开始',
        options: [{ label: '信任此目录', description: '与 Pi 菜单中的 Trust 相同' }],
        custom: false,
      }],
      allowCancel: true,
      source: 'terminal',
      confidence: 'parsed',
    };
    prompt.id = piPromptFingerprint(prompt);
    return prompt;
  } catch {
    return null;
  }
}

/** A Pi approval dialog, when one is recognizable; unknown screens stay null. */
export function piTerminalPrompt(screen: string, _context?: TerminalPromptContext): AgentPrompt | null {
  try {
    return piTrustPrompt(screen) ?? piApprovalPrompt(screen);
  } catch {
    return null;
  }
}

export function piScreenIdentity(screen: string, prompt?: AgentPrompt): { key: string; kind: string; head: string } {
  try {
    if (typeof screen !== 'string' || !screen.trim()) return { key: '', kind: '', head: '' };
    const shape = safeShape(screen, prompt);
    if (shape) return { key: shapeKey(shape), kind: shape.kind, head: shape.head };
    const detected = piTerminalPrompt(screen);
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

export function piIsNoise(screen: string): boolean {
  try {
    if (typeof screen !== 'string' || !screen.trim()) return true;
    if (piTerminalPrompt(screen)) return false;
    const lines = screen.split('\n').map(line => normalizeLine(line)).filter(Boolean);
    if (!lines.length) return true;
    return lines.every(line => {
      const clean = line.replace(/^[πΠ]\s*/, '').trim();
      return !clean
        || /^(?:welcome|ready|working|thinking|running|idle|esc to interrupt|enter to (?:send|submit)|shift\+tab|ctrl\+|tab to)/i.test(clean)
        || /^[╭╮╰╯─━│┃┆┇┊┋]+$/.test(line);
    });
  } catch {
    return true;
  }
}

const PI_APPROVAL_LINE = /\b(?:Allow|Approve|Run|Execute|Proceed)\b[^\n]*\?/i;

function piApprovalPrompt(screen: string): AgentPrompt | null {
  const lines = screen.split('\n');
  const normalized = lines.map(line => normalizeLine(line));
  const questionAt = findLast(normalized, line => PI_APPROVAL_LINE.test(line));
  if (questionAt < 0) return null;
  if (questionAt < Math.max(0, lines.length - 22)) return null;
  const options = screenOptions(screen);
  if (options.length < 2) return null;
  if (!options.some(option => /^(?:yes|allow|proceed|approve|accept)\b/i.test(option.label))) return null;
  if (!options.some(option => /^(?:no|deny|reject|cancel)\b/i.test(option.label))) return null;
  const question = normalized[questionAt];
  if (!question) return null;
  const command = normalized.slice(0, questionAt)
    .filter(line => line
      && !/^\d+\.\s/.test(line)
      && !/^[╭╮╰╯─━│┃]+$/.test(line)
      && !/^(?:esc|enter|tab|↑\/↓|type something)\b/i.test(line))
    .slice(-3)
    .join('\n')
    .trim();
  const prompt: AgentPrompt = {
    id: '',
    kind: 'approval',
    title: 'Pi 请求确认',
    context: { reason: question, ...(command ? { command } : {}) },
    questions: [{ question, options, custom: false }],
    allowCancel: true,
    source: 'terminal',
    confidence: 'parsed',
  };
  prompt.id = piPromptFingerprint(prompt);
  return prompt;
}

function trustPath(screen: string): string | undefined {
  const lines = screen.split('\n');
  const headingAt = lines.findIndex(line => /Trust project folder\?/i.test(normalizeLine(line)));
  for (let index = headingAt + 1; index < lines.length; index++) {
    const raw = lines[index];
    const value = normalizeLine(raw);
    if (!value) continue;
    if (/^\s*[→❯›>]?\s*(?:Trust|Trust parent folder|Do not trust)\b/i.test(raw)) break;
    if (/^(?:↑\/↓|enter select|navigate)/i.test(value)) break;
    if (/^(?:\/|~\/|[A-Za-z]:\\)/.test(value)) return value;
  }
  return undefined;
}

function screenOptions(screen: string): AgentPromptOption[] {
  const parsed = parseScreen(screen);
  if (parsed?.options.length) return parsed.options.map(row => ({ label: normalizeLine(row.label) }));
  const options: AgentPromptOption[] = [];
  for (const line of screen.split('\n')) {
    const match = /^\s*[→❯›>]\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const label = normalizeLine(match[1]);
    if (!label || /^(?:navigate|select|cancel|submit|type something|chat about this)/i.test(label)) continue;
    options.push({ label });
  }
  return options;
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

function findLast(lines: string[], predicate: (line: string) => boolean): number {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (predicate(lines[index])) return index;
  }
  return -1;
}
