import { normalizeLine, parseQuestionMenu, parseScreen, reviewing, type ParsedScreen } from '../../question-menu.js';
import type {
  AgentPrompt,
  AgentPromptOption,
  AgentPromptQuestion,
  AnswerChoice,
  AnswerExecution,
  AnswerExecutionState,
  AnswerStep,
} from '../types.js';
import { claudePromptFingerprint, claudeScreenIdentity } from './prompt.js';

/**
 * Claude answer planning.
 *
 * The dispatcher owns the loop: read the fixed screen, call `next`, send exactly one step,
 * read again. Nothing here sends keys or depends on a hidden timer, so every step is
 * re-derived from the screen that is actually in front of the Agent.
 */

export function claudeAnswer(prompt: AgentPrompt, choice: AnswerChoice): AnswerExecution {
  const questionIndex = choiceQuestionIndex(prompt, choice);
  const question = questionIndex >= 0 ? prompt?.questions?.[questionIndex] : undefined;
  const options = question?.options ?? [];
  const supported = claudeChoiceSupported(prompt, choice);

  return {
    next(state: AnswerExecutionState): AnswerStep | undefined {
      try {
        if (!supported || !state) return undefined;
        const sent = Array.isArray(state.sent) ? state.sent : [];
        const screen = typeof state.current === 'string' && state.current
          ? state.current
          : typeof state.before === 'string' ? state.before : '';
        if ('cancel' in choice && choice.cancel === true) return sent.length ? undefined : key('esc');
        if ('keys' in choice) {
          const sentKeys = sent.filter(step => step?.kind === 'key').length;
          return sentKeys < choice.keys.length ? key(choice.keys[sentKeys]) : undefined;
        }
        if ('text' in choice) return planText(screen, choice.text, options, question, sent, prompt);
        if ('toggle' in choice) return planOption(screen, choice.toggle, true, options, sent, prompt, question);
        if ('option' in choice) return planOption(screen, choice.option, false, options, sent, prompt, question);
        if ('submit' in choice && choice.submit === true) return planSubmit(screen, options, sent, prompt, question);
        return undefined;
      } catch {
        return undefined;
      }
    },
    verify(before: string, after: string) {
      return verifyScreen(prompt, before, after);
    },
    maxSteps: 16,
    timeoutMs: 20_000,
    expect: { kind: 'prompt-gone', fingerprint: fingerprintOf(prompt) },
  };
}

function fingerprintOf(prompt: AgentPrompt | undefined): string {
  try {
    return prompt ? claudePromptFingerprint(prompt) : '';
  } catch {
    return '';
  }
}

/**
 * `next()` must never move a cursor the prompt cannot support. The dispatcher can use this
 * to reject an impossible choice before starting an execution (and before sending a key).
 */
export function claudeChoiceSupported(prompt: AgentPrompt, choice: AnswerChoice): boolean {
  try {
    if (!prompt || !Array.isArray(prompt.questions) || !choice || typeof choice !== 'object') return false;
    const index = choiceQuestionIndex(prompt, choice);
    if (index < 0) return false;
    const question = prompt.questions[index];
    if ('cancel' in choice && choice.cancel === true) return prompt.allowCancel !== false;
    if ('keys' in choice) {
      return prompt.source !== 'native'
        && Array.isArray(choice.keys)
        && choice.keys.length > 0
        && choice.keys.every(value => typeof value === 'string' && value.length > 0);
    }
    if (!question) return false;
    // A terminal approval/trust card only takes a listed option, raw keys or cancel.
    if (prompt.kind !== 'question'
      && ('toggle' in choice || 'submit' in choice || 'text' in choice)) return false;
    if ('text' in choice) {
      return typeof choice.text === 'string' && choice.text.trim().length > 0 && question.custom !== false;
    }
    if ('toggle' in choice) {
      return Number.isInteger(choice.toggle)
        && choice.toggle >= 0
        && choice.toggle < question.options.length
        && question.multiSelect === true;
    }
    if ('option' in choice) {
      return Number.isInteger(choice.option) && choice.option >= 0 && choice.option < question.options.length;
    }
    if ('submit' in choice && choice.submit === true) return question.multiSelect === true;
    return false;
  } catch {
    return false;
  }
}

function choiceQuestionIndex(prompt: AgentPrompt | undefined, choice: AnswerChoice): number {
  if (!prompt || !Array.isArray(prompt.questions) || !choice || typeof choice !== 'object') return -1;
  const requested = 'question' in choice && typeof choice.question === 'number' ? choice.question : undefined;
  const index = requested ?? prompt.questionIndex ?? 0;
  if (!Number.isInteger(index) || index < 0 || index >= prompt.questions.length) return -1;
  // A card for an older question must not answer the one now on screen.
  if (requested !== undefined && prompt.questionIndex !== undefined && requested !== prompt.questionIndex) return -1;
  return index;
}

function planOption(
  screen: string,
  target: number,
  toggle: boolean,
  options: AgentPromptOption[],
  sent: AnswerStep[],
  prompt: AgentPrompt,
  question: AgentPromptQuestion | undefined,
): AnswerStep | undefined {
  if (!Number.isInteger(target) || target < 0 || target >= options.length) return undefined;
  if (!onSameQuestion(screen, prompt, question, false)) return undefined;
  const menu = parseQuestionMenu(screen);
  if (menu) {
    const current = typeof menu.current === 'number' ? menu.current : 0;
    if (current !== target) return key(target > current ? 'down' : 'up');
    if (sent.some(step => step?.kind === 'key' && (step.value === 'space' || step.value === 'enter'))) return undefined;
    return key(toggle ? 'space' : 'enter');
  }
  // Arrow-only lists (Claude's trust gate) never take a blind Enter: the highlighted row
  // must match an option we can name before the plan moves or confirms.
  const arrowCurrent = arrowMenuCurrent(screen, options);
  if (arrowCurrent !== undefined) {
    if (arrowCurrent !== target) return key(target > arrowCurrent ? 'down' : 'up');
    if (sent.some(step => step?.kind === 'key' && (step.value === 'space' || step.value === 'enter'))) return undefined;
    return key(toggle ? 'space' : 'enter');
  }
  const frame = parseScreen(screen);
  if (!optionRowsMatch(frame, options)) return undefined;
  if (hasCompletingKey(sent)) return undefined;
  // A clipped menu has no visible cursor: clamp to the first row, then walk to the target.
  const sequence = [...anchor(options.length), ...moves(target), toggle ? 'space' : 'enter'];
  const sentCount = sent.filter(step => step?.kind === 'key').length;
  return sentCount < sequence.length ? key(sequence[sentCount]) : undefined;
}

function planSubmit(
  screen: string,
  options: AgentPromptOption[],
  sent: AnswerStep[],
  prompt: AgentPrompt,
  question: AgentPromptQuestion | undefined,
): AnswerStep | undefined {
  if (!onSameQuestion(screen, prompt, question, true)) return undefined;
  const review = reviewing(screen);
  // A review page that reports unanswered questions would cancel the whole asking when
  // confirmed (Claude records "no answer"); the plan never presses Enter on it.
  if (review && /some questions are unanswered/i.test(screen)) return undefined;
  const menu = parseQuestionMenu(screen);
  const frame = parseScreen(screen);
  const enters = sent.filter(step => step?.kind === 'key' && step.value === 'enter').length;
  if (menu) {
    // The Submit row is the only commit target; without a parsed one the plan must not guess
    // with an Enter on whatever row the cursor happens to be on.
    const target = menu.submit;
    const current = typeof menu.current === 'number' ? menu.current : undefined;
    if (target === undefined || current === undefined) return undefined;
    if (current !== target) return key(target > current ? 'down' : 'up');
    // A bare Submit row shares its index with the numbered row after it (Chat about this);
    // the highlight itself must be on the action row before Enter.
    if (!onSubmitRow(frame, current)) return undefined;
    // The Submit row opens Claude's review screen; a second Enter submits it.
    if (review) return enters >= 2 ? undefined : key('enter');
    return enters >= 1 ? undefined : key('enter');
  }
  const row = frame && typeof frame.submit === 'number' ? frame.base + frame.submit : undefined;
  if (row !== undefined && optionRowsMatch(frame, options)) {
    const sequence = [...anchor(options.length), ...moves(row), 'enter'];
    const sentCount = sent.filter(step => step?.kind === 'key').length;
    if (sentCount < sequence.length) return key(sequence[sentCount]);
  }
  return undefined;
}

function planText(
  screen: string,
  value: string,
  options: AgentPromptOption[],
  question: AgentPromptQuestion | undefined,
  sent: AnswerStep[],
  prompt: AgentPrompt,
): AnswerStep | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  if (question?.custom === false) return undefined;
  const multi = question?.multiSelect === true;
  const textSent = sent.some(step => step?.kind === 'text');
  const clearedK = sent.some(step => step?.kind === 'key' && step.value === 'ctrl+k');
  const clearedU = sent.some(step => step?.kind === 'key' && step.value === 'ctrl+u');
  const keysAfterText: AnswerStep[] = [];
  let seenText = false;
  for (const step of sent) {
    if (step?.kind === 'text') { seenText = true; continue; }
    if (step?.kind !== 'key' || !seenText) continue;
    keysAfterText.push(step);
  }
  const menu = parseQuestionMenu(screen);
  if (!textSent) {
    // The route's identity check and this first key are separate reads: if the TUI advanced
    // to another question meanwhile, typing would land in that question's draft row.
    if (!onSameQuestion(screen, prompt, question, false)) return undefined;
    if (menu) {
      const current = typeof menu.current === 'number' ? menu.current : undefined;
      if (menu.custom === undefined || current === undefined) return undefined;
      if (current !== menu.custom) return key(menu.custom > current ? 'down' : 'up');
      // A retried answer keeps the previous draft in the row: empty it, once per key, before
      // typing. An empty editor would otherwise take the new text after the old one.
      if (menu.drafted && !clearedK) return key('ctrl+k');
      if ((menu.drafted || clearedK) && !clearedU) return key('ctrl+u');
      return { kind: 'text', value };
    }
    // Clearing the draft can blank the focused row and drop it from the numbered block; the
    // clear keys already accepted prove where the text still goes.
    if (clearedK && !clearedU) return key('ctrl+u');
    if (clearedK && clearedU) return { kind: 'text', value };
    return undefined;
  }
  // After typing, the draft row no longer advertises itself as the custom row. Only continue
  // while the screen still shows this question: a new question must not receive our keys.
  const identity = claudeScreenIdentity(screen, prompt);
  if (!reviewing(screen) && (!identity.head || !sameQuestion(identity.head, question?.question ?? ''))) {
    return undefined;
  }
  const frame = parseScreen(screen);
  if (!menu || !frame) return undefined;
  const custom = menu.custom;
  let shown: string | undefined;
  if (custom !== undefined) {
    shown = rowAt(frame, custom)?.label;
  } else {
    // A screen without "Chat about this" is only usable when the cursor sits on the row right
    // after the listed options and that row holds the text we just typed.
    if (menu.current === undefined || menu.current !== options.length) return undefined;
    shown = rowAt(frame, menu.current)?.label;
  }
  if (shown === undefined || !showsDraft(shown, value)) return undefined;
  if (multi) {
    if (menu.submit === undefined || menu.current === undefined) return undefined;
    if (menu.current !== menu.submit) return key(menu.submit > menu.current ? 'down' : 'up');
    // Typing checks the custom row; the commit only goes to the proven Submit row, never to
    // the numbered row that shares its index (Chat about this).
    if (!onSubmitRow(frame, menu.current)) return undefined;
    return keysAfterText.some(step => step.value === 'enter') ? undefined : key('enter');
  }
  const current = menu.current;
  if (current === undefined) return undefined;
  const focus = custom ?? options.length;
  if (current !== focus) return key(focus > current ? 'down' : 'up');
  return keysAfterText.some(step => step.value === 'enter') ? undefined : key('enter');
}

/** The visible question line still names the question this answer belongs to. */
function sameQuestion(head: string, question: string): boolean {
  const shown = head.replace(/\s+/g, ' ').trim();
  const asked = question.replace(/\s+/g, ' ').trim();
  return Boolean(shown && asked) && (shown.includes(asked) || asked.includes(shown));
}

/**
 * Whether the visible asking still belongs to the question this plan answers. A review page is
 * the continuation of the current asking; a different question (or dialog) ends the plan so the
 * dispatcher verifies the advance instead of sending keys onto the next screen.
 */
function onSameQuestion(
  screen: string,
  prompt: AgentPrompt,
  question: AgentPromptQuestion | undefined,
  allowReview: boolean,
): boolean {
  if (reviewing(screen)) return allowReview;
  const identity = claudeScreenIdentity(screen, prompt);
  // A clipped frame has no visible identity; its numbered rows are matched by the caller's own
  // fallbacks, so only a positively different visible question stops the plan here.
  if (!identity.key) return true;
  if (identity.kind === 'trust') return prompt.kind === 'trust';
  if (!question?.question) return true;
  return sameQuestion(identity.head, question.question);
}

/** The custom row holds the text just typed; a narrow terminal may truncate it to a prefix. */
function showsDraft(shown: string, expected: string): boolean {
  const visible = normalizeLine(shown);
  const typed = normalizeLine(expected);
  if (!visible || !typed) return false;
  if (visible === typed) return true;
  return visible.length >= Math.min(4, typed.length) && typed.startsWith(visible);
}

/**
 * The highlighted row is the action row itself, not a numbered row with the same index.
 * A bare `Next`/`Submit` sets `submitSelected`; a numbered `Next` is never a submit row.
 */
function onSubmitRow(frame: ParsedScreen | null, current: number | undefined): boolean {
  if (!frame || current === undefined) return false;
  if (frame.submitSelected && frame.submit === current) return true;
  const row = rowAt(frame, current);
  return Boolean(row?.selected && /^[✔✓☑]?\s*(?:submit(?:\s+answers)?|confirm|提交|确认)\.?$/i.test(row.label));
}

/** Menu indices are relative to the block base; never index `block` positionally. */
function rowAt(frame: ParsedScreen, index: number): ParsedScreen['block'][number] | undefined {
  return frame.block.find(row => row.index === index + frame.base);
}

function verifyScreen(prompt: AgentPrompt, before: string, after: string): 'applied' | 'pending' | 'stale' {
  try {
    // An unreadable frame is not proof that the prompt left the screen.
    if (typeof after !== 'string' || !after.trim()) return 'pending';
    const beforeIdentity = claudeScreenIdentity(before, prompt);
    const afterIdentity = claudeScreenIdentity(after, prompt);
    // Nothing we can fingerprint before the send; the dispatcher's other witnesses decide.
    if (!beforeIdentity.key) return 'pending';
    if (!afterIdentity.key) {
      // Ordinary output may contain numbered lines. Only a frame that still shows a highlight
      // (a menu mid-redraw) is not proof the asking left; anything else is applied.
      return parseScreen(after)?.active ? 'pending' : 'applied';
    }
    // Claude's review screen is part of the answer flow, not a different prompt.
    if (afterIdentity.kind === 'review') return 'pending';
    // The same question is still on screen: draft typing, checkbox toggles and cursor moves
    // are answering steps, even though they change labels/custom/submit.
    if (beforeIdentity.head && afterIdentity.head
      && beforeIdentity.kind === afterIdentity.kind
      && beforeIdentity.head === afterIdentity.head) return 'pending';
    if (beforeIdentity.key === afterIdentity.key) return 'pending';
    return 'stale';
  } catch {
    return 'pending';
  }
}

function arrowMenuCurrent(screen: string, options: AgentPromptOption[]): number | undefined {
  for (const line of screen.split('\n')) {
    if (!/^\s*[→❯›>]\s+\S/.test(line)) continue;
    const label = normalizeLine(line);
    if (!label) continue;
    const matches = options
      .map((option, index) => ({ index, full: normalizeLine(option.label) }))
      .filter(({ full }) => Boolean(full) && (full === label || full.startsWith(label) || label.startsWith(full)));
    if (matches.length === 1) return matches[0].index;
  }
  return undefined;
}

function optionRowsMatch(frame: ParsedScreen | null, options: AgentPromptOption[]): boolean {
  if (!frame || !options.length) return false;
  const visible = frame.block.filter(row => Number.isInteger(row.index) && row.index >= 0 && row.index < options.length);
  if (!visible.length) return false;
  return visible.every(row => {
    const shown = normalizeLine(row.label);
    const full = normalizeLine(options[row.index]?.label ?? '');
    return Boolean(shown && full) && (full.startsWith(shown) || shown.startsWith(full));
  });
}

function key(value: string): AnswerStep {
  return { kind: 'key', value };
}

function moves(delta: number): string[] {
  return Array.from({ length: Math.abs(delta) }, () => delta > 0 ? 'down' : 'up');
}

function anchor(count: number): string[] {
  return Array.from({ length: Math.max(4, count + 3) }, () => 'up');
}

function hasCompletingKey(sent: AnswerStep[]): boolean {
  return sent.some(step => step?.kind === 'key' && (step.value === 'enter' || step.value === 'space'
    || step.value === 'esc' || step.value === 'y' || step.value === 'n'));
}
