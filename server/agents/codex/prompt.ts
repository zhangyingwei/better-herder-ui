import { createHash } from 'node:crypto';
import type { Status } from '../../../shared/types.js';
import { matchQuestionIndex, promptShape } from '../../question-menu.js';
import type { AgentPrompt, AgentPromptOption, PromptRecord, TerminalPromptContext } from '../types.js';

/**
 * Codex prompt parsing: native `request_user_input_async` calls and the terminal
 * `Action Required` approval screen.
 *
 * Everything here is pure: rows are already-decoded JSONL objects and `screen` is
 * fixed-size plain text. Failures return `null` / an empty list rather than throw.
 */

const PROMPT_CALL = 'request_user_input_async';
/** Codex keeps its approval overlay at the bottom; older transcript screens must not match. */
const TAIL_LINES = 40;

type Obj = Record<string, unknown>;
const asObject = (value: unknown): Obj => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const asText = (value: unknown): string => typeof value === 'string' ? value : '';

function decodeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try { return JSON.parse(trimmed); } catch { return undefined; }
}

/** A record is either a decoded JSONL row (`{type, payload}`) or a bare payload in tests. */
function payloadOf(record: unknown): Obj {
  const row = asObject(record);
  return row.payload === undefined ? row : asObject(row.payload);
}

const tailOf = (screen: string, lines = TAIL_LINES): string[] => {
  const all = screen.replace(/\r\n?/g, '\n').split('\n');
  return all.slice(Math.max(0, all.length - lines));
};

/** Border/decorative characters the TUI draws around the bottom pane. */
const stripFrame = (line: string): string => line
  .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
  .replace(/^[\s│|┃║┌┐└┘─━]+/, '')
  .replace(/[\s│|┃║┌┐└┘─━]+$/, '');

const flatten = (value: string): string => value.replace(/\s+/g, '');

/**
 * Rejoin a wrapped line. A continuation that keeps the option's hanging indent wrapped
 * at a word boundary, so the dropped space comes back. A continuation at column 0 is a
 * hard cut through a token (`start` → `st` + `art`) and must join without a space.
 */
function joinWrapped(left: string, right: string, indented: boolean): string {
  if (!left) return right;
  const cjk = /[　-鿿豈-﫿]/;
  const last = left.slice(-1), first = right.slice(0, 1);
  if (cjk.test(last) || cjk.test(first)) return left + right;
  if (!indented && /[A-Za-z0-9`'"()]$/.test(left) && /^[A-Za-z0-9`'"()]/.test(right)) return left + right;
  return `${left} ${right}`;
}

/** The tool call whose rows must render as a prompt card instead of a tool line. */
export function isCodexPromptCall(name: string): boolean {
  return name === PROMPT_CALL;
}

/** Call ids the transcript layer should suppress from tool blocks (they become prompts). */
export function codexPromptCallIds(records: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    const payload = payloadOf(record);
    const type = asText(payload.type);
    if (type !== 'function_call' && type !== 'custom_tool_call') continue;
    if (!isCodexPromptCall(asText(payload.name))) continue;
    const callId = asText(payload.call_id) || asText(payload.id);
    if (callId) ids.add(callId);
  }
  return ids;
}

interface NativeQuestion {
  title: string;
  options: string[];
  multiSelect?: boolean;
}

function readQuestions(value: unknown): NativeQuestion[] {
  const bag = asObject(decodeJson(value) ?? value);
  const questions: NativeQuestion[] = [];
  for (const item of asArray(bag.questions)) {
    const question = asObject(item);
    const title = (asText(question.title) || asText(question.question) || asText(question.text)).trim();
    if (!title) continue;
    const options: string[] = [];
    for (const option of asArray(question.options)) {
      const label = (typeof option === 'string' ? option : asText(asObject(option).label) || asText(asObject(option).title) || asText(asObject(option).text)).trim();
      if (label) options.push(label);
    }
    const multiSelect = typeof question.multiSelect === 'boolean' ? question.multiSelect : undefined;
    questions.push({ title, options, ...(multiSelect === undefined ? {} : { multiSelect }) });
  }
  return questions;
}

function nativePrompt(id: string, questions: NativeQuestion[]): AgentPrompt {
  return {
    id,
    kind: 'question',
    title: questions.length === 1 ? questions[0].title : 'Codex 提问',
    questions: questions.map(question => ({
      question: question.title,
      options: question.options.map(label => ({ label })),
      // The tool schema states the UI always offers free-text, even with options.
      custom: true,
      ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
    })),
    allowCancel: true,
    source: 'native',
    confidence: 'exact',
  };
}

interface CollectedPrompt {
  prompt: AgentPrompt;
  /** Row index where this prompt first appeared. */
  at: number;
}

function collectNativePrompts(records: unknown[]): CollectedPrompt[] {
  const collected: CollectedPrompt[] = [];
  const seen = new Set<string>();
  records.forEach((record, at) => {
    const payload = payloadOf(record);
    const type = asText(payload.type);
    let id = '';
    let rawQuestions: unknown;
    if (type === 'function_call' || type === 'custom_tool_call') {
      if (!isCodexPromptCall(asText(payload.name))) return;
      id = asText(payload.call_id) || asText(payload.id);
      rawQuestions = payload.arguments ?? payload.input;
    } else if (type === 'item_completed') {
      const item = asObject(payload.item);
      if (asText(item.type) !== 'AgentMessage' || !Array.isArray(item.questions)) return;
      // Prefer the call id; the observed item id is the same call id, but older rolls
      // may use a message id when the AgentMessage is the only trace.
      id = asText(item.call_id) || asText(item.id);
      rawQuestions = { questions: item.questions };
    } else {
      return;
    }
    if (!id || seen.has(id)) return;
    const questions = readQuestions(rawQuestions);
    if (!questions.length) return;
    seen.add(id);
    collected.push({ prompt: nativePrompt(id, questions), at });
  });
  return collected;
}

/**
 * Structured questions Codex wrote natively. The function-call row and the matching
 * `AgentMessage.questions` row are one interaction, deduped by call id.
 */
export function codexNativePrompts(records: unknown[]): AgentPrompt[] {
  try {
    return collectNativePrompts(asArray(records)).map(item => item.prompt);
  } catch {
    return [];
  }
}

export interface CodexNativePromptContext {
  /** Herdr status at the same moment; `queued` means blocked on input. */
  agentStatus?: Status;
  /** Fixed-size plain-text screen, when a TerminalMirror frame is available. */
  screen?: string;
}

export interface CodexNativePromptState {
  prompt: AgentPrompt;
  at: number;
  status: PromptRecord['status'];
  evidence: { nativeResultSeen: boolean; screenSeen: boolean; agentWaiting: boolean };
}

/**
 * `{"accepted":true}` only acknowledges the call; it does not mean the user answered.
 * Shared with the row parser so the message stream and the prompt lifecycle agree on
 * what an explicit answer is.
 */
export function codexOutputAnswered(output: unknown): boolean {
  const raw = decodeJson(output);
  const bag = asObject(raw);
  if (bag.answers !== undefined || bag.answer !== undefined || bag.responses !== undefined) return true;
  if (bag.declined === true || bag.cancelled === true || bag.canceled === true) return true;
  return false;
}

const outputRecords = (records: unknown[], callId: string, after: number): unknown[] => records
  .slice(after + 1)
  .filter(record => {
    const payload = payloadOf(record);
    return (asText(payload.type).endsWith('_output') || asText(payload.type).endsWith('_call_output'))
      && asText(payload.call_id) === callId;
  });

/**
 * Decide which native prompts are still answerable.
 *
 * A printed question is history: it becomes `pending` only when the fixed VT still
 * shows it (or Codex is currently blocked on the latest one). An accepted-only tool
 * result is not an answer, and an older prompt superseded by a newer one expires.
 * Without live evidence the prompt stays history instead of resurfacing.
 */
export function codexNativePromptStates(records: unknown[], context: CodexNativePromptContext = {}): CodexNativePromptState[] {
  try {
    const rows = asArray(records);
    const collected = collectNativePrompts(rows);
    // A visible terminal approval is the interaction Codex waits on now; any native
    // question is superseded even if its old text is still above in the transcript.
    const approvalOnScreen = context.screen
      ? codexTerminalPrompt(context.screen, { agentStatus: 'queued', inputReady: false })
      : null;
    return collected.map(({ prompt, at }) => {
      const nativeResultSeen = outputRecords(rows, prompt.id, at).some(record => codexOutputAnswered(payloadOf(record).output));
      const superseded = collected.some(other => other.at > at);
      const screenSeen = context.screen ? codexScreenShowsPrompt(context.screen, prompt) : false;
      const agentWaiting = context.agentStatus === 'queued';
      const status: PromptRecord['status'] = nativeResultSeen ? 'answered'
        : superseded ? 'expired'
        : approvalOnScreen ? 'expired'
        : screenSeen ? 'pending'
        : agentWaiting ? 'pending'
        : 'expired';
      return { prompt, at, status, evidence: { nativeResultSeen, screenSeen, agentWaiting } };
    });
  } catch {
    return [];
  }
}

/** Convenience for the coordinator: only prompts that still carry live evidence. */
export function codexPendingNativePrompts(records: unknown[], context: CodexNativePromptContext = {}): AgentPrompt[] {
  return codexNativePromptStates(records, context).filter(state => state.status === 'pending').map(state => state.prompt);
}

// ---------------------------------------------------------------------------
// Terminal approval screen
// ---------------------------------------------------------------------------

/**
 * Codex 0.165 no longer puts "Action Required" in the screen body: that text lives in
 * Herdr's terminal_title only. The body starts with the command/edit question. Both
 * shapes are accepted; a numbered option block after the header is still required.
 */
const HEADER = /^(?:\[\s*[!.]\s*\]\s*)?Action Required$|^(?:Would you like to (?:run|make|continue|allow)\b.*\?)$/i;
/** Bound the search window; the structural rules below reject an old header. */
const HEADER_WINDOW = 32;
/** A reason/command can wrap, but a header above an unrelated screen has more body. */
const MAX_BODY_LINES = 24;
/** Option labels wrap on narrow panes; keep a small bound so unrelated text is not absorbed. */
const MAX_WRAPPED_LINES = 4;
/** The live option block ends at the bottom; only the instruction footer follows. */
const MAX_FOOTER_LINES = 6;
const OPTION_ROW = /^([❯›>])?\s*(\d+)[.)]\s+(.+?)$/;
const OPTION_KEY = /\((esc|y|p|n|a|d)\)$/i;
const INSTRUCTION = /^(?:Press\s+.*\b(?:confirm|cancel)|esc\s+to\s+cancel|enter\s+to\s+confirm|↑|↓|\/\s*to\s)/i;

interface OptionDraft {
  label: string;
  line: number;
  highlighted: boolean;
  wraps: number;
}

export interface CodexApprovalPrompt extends AgentPrompt {
  kind: 'approval';
  context: { reason?: string; command?: string; text: string };
  questions: [{ header?: string; question: string; options: AgentPromptOption[]; multiSelect?: boolean; custom?: boolean }];
}

function approvalId(reason: string, command: string, options: AgentPromptOption[]): string {
  const value = JSON.stringify(['codex-approval', reason, command, options.map(option => [option.key ?? '', option.label])]);
  return `codex-approval-${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

interface LabelBlock { value: string; end: number }

/**
 * Read `Reason: …` / `Command: …`, including wrapped continuation lines.
 * The command keeps its newlines; a reason is joined into one sentence.
 */
function readLabel(lines: string[], rawLines: string[], start: number, label: 'Reason' | 'Command', until: number): LabelBlock {
  const first = new RegExp(`^${label}\\s*:\\s*(.*)$`, 'i').exec(lines[start]);
  if (!first) return { value: '', end: start };
  const values = [first[1].trim()].filter(Boolean);
  const indents = [false];
  let index = start + 1;
  for (; index < until; index++) {
    const line = lines[index];
    if (!line) break;
    const clean = stripFrame(line);
    if (OPTION_ROW.test(clean) || INSTRUCTION.test(clean)) break;
    if (/^(?:Reason|Command)\s*:/i.test(clean) || /^\$\s+/.test(clean)) break;
    values.push(clean);
    indents.push(/^[ \t]/.test(rawLines[index] ?? ''));
  }
  let value = values[0] ?? '';
  for (let at = 1; at < values.length; at++) value = joinWrapped(value, values[at], indents[at] ?? false);
  return { value: label === 'Command' ? values.join('\n') : value, end: index };
}

/**
 * Parse the Codex `Action Required` approval screen.
 *
 * Only the bottom pane is considered, and the screen must contain both the header
 * and at least one numbered option; anything else returns null.
 */
export function codexTerminalPrompt(screen: string, _context: TerminalPromptContext): CodexApprovalPrompt | null {
  try {
    if (!screen || !screen.trim()) return null;
    const rawLines = tailOf(screen);
    const lines = rawLines.map(line => stripFrame(line));
    const header = lines.map((line, index) => HEADER.test(line) ? index : -1).filter(index => index >= 0).pop();
    if (header === undefined || header < lines.length - HEADER_WINDOW) return null;

    const drafts: OptionDraft[] = [];
    const optionLines = new Set<number>();
    let current: OptionDraft | null = null;
    let seenOption = false;
    let labelBody = false;
    // Before the first option only approval body is allowed. Without this, a stale header
    // followed by arbitrary old output would absorb a later model picker's numbered rows.
    let bodyQuestion = false;
    for (let index = header + 1; index < lines.length; index++) {
      const line = lines[index];
      if (!line) {
        if (seenOption) break;
        labelBody = false;
        continue;
      }
      const row = OPTION_ROW.exec(line);
      if (row) {
        const raw = row[3].trim();
        if (!raw || INSTRUCTION.test(raw)) {
          if (seenOption) break;
          continue;
        }
        current = { label: raw, line: index, highlighted: Boolean(row[1]), wraps: 0 };
        drafts.push(current);
        optionLines.add(index);
        seenOption = true;
        continue;
      }
      if (seenOption) {
        // Narrow panes wrap long labels and their shortcut onto the following rows.
        if (INSTRUCTION.test(line) || HEADER.test(line)) break;
        if (current && current.wraps < MAX_WRAPPED_LINES) {
          current.label = joinWrapped(current.label, line, /^[ \t]/.test(rawLines[index] ?? ''));
          current.wraps++;
          optionLines.add(index);
          continue;
        }
        break;
      }
      if (/^(?:Environment|Reason|Command)\s*:/i.test(line) || /^\$\s*/.test(line)) {
        labelBody = true;
        continue;
      }
      if (INSTRUCTION.test(line)) continue;
      // A wrapped reason/command continuation is plain text after its label.
      if (labelBody) continue;
      // Some generations put the question itself right under the header.
      if (!bodyQuestion && index === header + 1) {
        bodyQuestion = true;
        continue;
      }
      return null;
    }
    // The option block is the live overlay at the bottom, not an old approval higher up.
    if (drafts.length && lines.length - 1 - drafts[drafts.length - 1].line > MAX_FOOTER_LINES) return null;
    if (drafts.length && drafts[0].line - header > MAX_BODY_LINES) return null;

    const options: AgentPromptOption[] = drafts.map(draft => {
      const keyMatch = OPTION_KEY.exec(draft.label);
      // Keep the label exactly as drawn: the shared menu matcher compares screen rows
      // against these labels, so stripping "(y)" would make the card and screen disagree.
      return { label: draft.label, ...(keyMatch?.[1] ? { key: keyMatch[1].toLowerCase() } : {}) };
    });
    const firstOption = drafts[0]?.line ?? -1;
    const lastOption = drafts[drafts.length - 1]?.line ?? -1;
    // A markdown numbered list is not an interactive approval: one row must be selected.
    if (!options.length || !drafts.some(draft => draft.highlighted)) return null;

    const until = firstOption >= 0 ? firstOption : lines.length;
    const reasonIndex = lines.findIndex((line, index) => index > header && index < until && /^Reason\s*:/i.test(line));
    const commandIndex = lines.findIndex((line, index) => index > header && index < until && /^Command\s*:/i.test(line));
    const reason = reasonIndex >= 0 ? readLabel(lines, rawLines, reasonIndex, 'Reason', until).value : '';
    let command = commandIndex >= 0 ? readLabel(lines, rawLines, commandIndex, 'Command', until).value : '';
    if (!command) {
      const dollar = lines.findIndex((line, index) => index > header && index < until && /^\$\s+\S/.test(line));
      if (dollar >= 0) {
        const values = [lines[dollar].replace(/^\$\s+/, '').trim()];
        for (let index = dollar + 1; index < until; index++) {
          const line = lines[index];
          if (!line || OPTION_ROW.test(line) || INSTRUCTION.test(line) || /^(?:Reason|Command)\s*:/i.test(line)) break;
          values.push(line);
        }
        command = values.join('\n');
      }
    }

    const body = lines.slice(header + 1, lastOption + 1)
      .filter((line, offset) => !optionLines.has(header + 1 + offset) && line && !INSTRUCTION.test(line))
      .filter(line => !/^(?:Reason|Command)\s*:/i.test(line));
    // When the TUI omits the `Reason:` label, the first body line is the question.
    const question = reason || command.split('\n')[0] || body[0] || 'Codex 需要你的确认';
    const allowCancel = options.some(option => option.key === 'esc')
      || options.some(option => /^(?:no|cancel|deny|decline)\b/i.test(option.label))
      || lines.slice(header).some(line => /esc\s+to\s+cancel/i.test(line));
    const text = lines.slice(header, lines.length).join('\n').trim();
    return {
      id: approvalId(reason, command, options),
      kind: 'approval',
      title: command ? 'Codex 请求执行命令' : 'Codex 需要你的确认',
      context: { ...(reason ? { reason } : {}), ...(command ? { command } : {}), text },
      questions: [{ header: 'Action Required', question, options }],
      allowCancel,
      source: 'terminal',
      confidence: 'parsed',
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Noise and false-prompt rejection
// ---------------------------------------------------------------------------

/**
 * Codex's queued follow-up footer: the TUI can title this "Action Required", but
 * the turn is still running and the footer is not a question.
 */
export function codexQueueFooter(screen: string): boolean {
  const tail = screen.trimEnd().split('\n').slice(-20).join('\n');
  return /Queued follow-up inputs/i.test(tail) && /Working\s*\([^)]*esc to interrupt\)/i.test(tail);
}

/** The transient `Working (… esc to interrupt)` status line. */
export function codexWorkingLine(screen: string): boolean {
  return /Working\s*\([^)]*esc to interrupt\)/i.test(screen.trimEnd().split('\n').slice(-8).join('\n'));
}

/**
 * Screens the coordinator must not turn into a pending prompt. A real approval
 * overlay always wins, even if a status line is still visible above it.
 */
export function codexIsNoise(screen: string): boolean {
  try {
    if (!screen || !screen.trim()) return false;
    if (codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false })) return false;
    if (codexQueueFooter(screen)) return true;
    return codexWorkingLine(screen);
  } catch {
    return false;
  }
}

/** Does the bottom of the fixed screen still show this exact prompt? */
export function codexScreenShowsPrompt(screen: string, prompt: AgentPrompt): boolean {
  try {
    if (!screen || !prompt?.questions?.length) return false;
    if (prompt.kind === 'approval') {
      const parsed = codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false });
      return Boolean(parsed && parsed.id === prompt.id);
    }
    return prompt.questions.some((_, index) => codexScreenShowsQuestion(screen, prompt, index));
  } catch {
    return false;
  }
}

/**
 * Does the screen show one specific question of a (possibly multi-question) native prompt?
 * Answer plans must use this instead of `codexScreenShowsPrompt`: after the first question
 * is selected Codex advances to the next one, and an "any question visible" check would
 * send the remaining Enter into the wrong question.
 */
export function codexScreenShowsQuestion(screen: string, prompt: AgentPrompt, index: number): boolean {
  try {
    const question = prompt?.questions?.[index];
    if (!screen || !question) return false;
    // The screen must be an active menu, not ordinary output that quotes the question.
    const shape = promptShape(screen, { questions: prompt.questions, callId: prompt.id });
    if (!shape) return false;
    // Multi-question prompts are identified by a unique head/label match; an ambiguous
    // screen matches no question, so the answer plan sends nothing rather than the wrong key.
    if (prompt.questions.length > 1) return matchQuestionIndex(shape, prompt.questions) === index;
    // A single question is identified by the head immediately above the active menu. The
    // question text may also appear in ordinary output above an unrelated menu, so this
    // must not search the whole bottom window: only the menu's own prompt line counts.
    // A wrapped question can end in a one-character line ("？"), so no minimum length:
    // any head that is part of the question text is evidence. Counter/number rows are not.
    const head = shape.head.replace(/\s+/g, ' ').trim();
    const text = question.question.replace(/\s+/g, ' ').trim();
    const counter = /^(?:Question\s+)?\d+\s*\/\s*\d+$/i.test(head) || /^\d+[.)]?$/.test(head);
    // The head must be the question's final line (or a wrapper containing the whole
    // question). An arbitrary word from the question ("Continue", "Go") is not evidence.
    if (head && text && !counter && (head.includes(text) || text.endsWith(head))) return true;
    // Only a question too short to identify (e.g. "选哪个？") falls back to labels. This
    // still requires the exact option set, never a shared label subset.
    const anchor = flatten(question.question);
    if (anchor.length >= 6) return false;
    const labels = question.options.map(option => flatten(option.label)).filter(Boolean);
    const shown = shape.labels.map(flatten).filter(Boolean);
    return labels.length >= 2 && shown.length === labels.length && labels.every(label => shown.includes(label));
  } catch {
    return false;
  }
}
