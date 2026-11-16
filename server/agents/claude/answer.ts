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
        if ('text' in choice) return planText(screen, choice.text, options, question, sent);
        if ('toggle' in choice) return planOption(screen, choice.toggle, true, options, sent);
        if ('option' in choice) return planOption(screen, choice.option, false, options, sent);
        if ('submit' in choice && choice.submit === true) return planSubmit(screen, options, sent);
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
): AnswerStep | undefined {
  if (!Number.isInteger(target) || target < 0 || target >= options.length) return undefined;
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

function planSubmit(screen: string, options: AgentPromptOption[], sent: AnswerStep[]): AnswerStep | undefined {
  const menu = parseQuestionMenu(screen);
  const review = reviewing(screen);
  const enters = sent.filter(step => step?.kind === 'key' && step.value === 'enter').length;
  if (menu) {
    const current = typeof menu.current === 'number' ? menu.current : 0;
    const target = typeof menu.submit === 'number' ? menu.submit : current;
    if (current !== target) return key(target > current ? 'down' : 'up');
    // The Submit row opens Claude's review screen; a second Enter submits it.
    if (review) return enters >= 2 ? undefined : key('enter');
    return enters >= 1 ? undefined : key('enter');
  }
  const frame = parseScreen(screen);
  const row = frame && typeof frame.submit === 'number' ? frame.base + frame.submit : undefined;
  if (row !== undefined && optionRowsMatch(frame, options)) {
    const sequence = [...anchor(options.length), ...moves(row), 'enter'];
    const sentCount = sent.filter(step => step?.kind === 'key').length;
    if (sentCount < sequence.length) return key(sequence[sentCount]);
  }
  if (review && enters < 2) return key('enter');
  return undefined;
}

function planText(
  screen: string,
  value: string,
  options: AgentPromptOption[],
  question: AgentPromptQuestion | undefined,
  sent: AnswerStep[],
): AnswerStep | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  if (question?.custom === false) return undefined;
  const multi = question?.multiSelect === true;
  const textSent = sent.some(step => step?.kind === 'text');
  const keysBeforeText: AnswerStep[] = [];
  const keysAfterText: AnswerStep[] = [];
  let seenText = false;
  for (const step of sent) {
    if (step?.kind === 'text') { seenText = true; continue; }
    if (step?.kind !== 'key') continue;
    if (seenText) keysAfterText.push(step);
    else keysBeforeText.push(step);
  }
  const menu = parseQuestionMenu(screen);
  if (menu) {
    const current = typeof menu.current === 'number' ? menu.current : 0;
    if (!textSent) {
      if (menu.custom === undefined) return undefined; // preview questions have no custom row
      if (current !== menu.custom) return key(menu.custom > current ? 'down' : 'up');
      return { kind: 'text', value };
    }
    // After typing, the draft replaces the "Type something." row, so `custom` disappears
    // from the parsed menu; the Submit row is the remaining anchor.
    if (multi) {
      if (typeof menu.submit !== 'number') return undefined;
      if (current !== menu.submit) return key(menu.submit > current ? 'down' : 'up');
      return keysAfterText.some(step => step.value === 'enter') ? undefined : key('enter');
    }
    return keysAfterText.some(step => step.value === 'enter') ? undefined : key('enter');
  }
  const frame = parseScreen(screen);
  const clipped = optionRowsMatch(frame, options);
  if (!textSent) {
    if (clipped) {
      const focus = [...anchor(options.length), ...moves(options.length)];
      if (keysBeforeText.length < focus.length) return key(focus[keysBeforeText.length]);
    }
    return { kind: 'text', value };
  }
  if (multi) {
    // The custom row is checked by typing; the Submit row sits directly below it.
    const tail = ['down', 'enter'];
    return keysAfterText.length < tail.length ? key(tail[keysAfterText.length]) : undefined;
  }
  return keysAfterText.some(step => step.value === 'enter') ? undefined : key('enter');
}

function verifyScreen(prompt: AgentPrompt, before: string, after: string): 'applied' | 'pending' | 'stale' {
  try {
    // An unreadable frame is not proof that the prompt left the screen.
    if (typeof after !== 'string' || !after.trim()) return 'pending';
    const beforeIdentity = claudeScreenIdentity(before, prompt);
    const afterIdentity = claudeScreenIdentity(after, prompt);
    // Nothing we can fingerprint before the send; the dispatcher's other witnesses decide.
    if (!beforeIdentity.key) return 'pending';
    if (!afterIdentity.key) return 'applied';
    if (beforeIdentity.key === afterIdentity.key) return 'pending';
    // Claude's review screen is part of the answer flow, not a different prompt.
    if (afterIdentity.kind === 'review') return 'pending';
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
