import { parseQuestionMenu } from '../../question-menu.js';
import type {
  AgentPrompt,
  AgentPromptOption,
  AnswerChoice,
  AnswerExecution,
  AnswerExecutionState,
  AnswerStep,
} from '../types.js';
import { piPromptFingerprint, piScreenIdentity } from './prompt.js';

/**
 * Pi answer planning. The trust gate only ever confirms the highlighted default row, so its
 * plan is exactly one Enter; approvals reuse the same one-step-at-a-time menu walk as Claude.
 */

export function piAnswer(prompt: AgentPrompt, choice: AnswerChoice): AnswerExecution {
  const supported = piChoiceSupported(prompt, choice);
  const question = prompt?.questions?.[choiceQuestionIndex(prompt, choice)];
  const options = question?.options ?? [];

  return {
    next(state: AnswerExecutionState): AnswerStep | undefined {
      try {
        if (!supported || !state) return undefined;
        const sent = Array.isArray(state.sent) ? state.sent : [];
        const screen = typeof state.current === 'string' && state.current
          ? state.current
          : typeof state.before === 'string' ? state.before : '';
        if ('cancel' in choice && choice.cancel === true) return sent.length ? undefined : key('esc');
        if (prompt.kind === 'trust') {
          // The default row must still be the selected one; a moved cursor is not a
          // confirmation and a blind Enter would trust the wrong choice.
          if (state.current && !/^\s*[→❯›>]\s*Trust\s*$/m.test(state.current)) return undefined;
          // Default row + Enter; a non-Enter key could move the cursor off "Trust".
          return sent.some(step => step?.kind === 'key') ? undefined : key('enter');
        }
        if ('keys' in choice) {
          const sentKeys = sent.filter(step => step?.kind === 'key').length;
          return sentKeys < choice.keys.length ? key(choice.keys[sentKeys]) : undefined;
        }
        if ('option' in choice) return planOption(screen, choice.option, options, sent);
        return undefined;
      } catch {
        return undefined;
      }
    },
    verify(before: string, after: string) {
      return verifyScreen(prompt, before, after);
    },
    maxSteps: 12,
    timeoutMs: 20_000,
    expect: { kind: 'prompt-gone', fingerprint: fingerprintOf(prompt) },
  };
}

function fingerprintOf(prompt: AgentPrompt | undefined): string {
  try {
    return prompt ? piPromptFingerprint(prompt) : '';
  } catch {
    return '';
  }
}

/** Pi trust takes only option 0 or `keys: ['enter']`; everything else is an unverified move. */
export function piChoiceSupported(prompt: AgentPrompt, choice: AnswerChoice): boolean {
  try {
    if (!prompt || !Array.isArray(prompt.questions) || !choice || typeof choice !== 'object') return false;
    if ('cancel' in choice && choice.cancel === true) return prompt.allowCancel !== false;
    if (prompt.kind === 'trust') {
      if ('option' in choice) return choice.option === 0;
      if ('keys' in choice) return Array.isArray(choice.keys) && choice.keys.length === 1 && choice.keys[0] === 'enter';
      return false;
    }
    const index = choiceQuestionIndex(prompt, choice);
    if (index < 0) return false;
    const question = prompt.questions[index];
    if (!question) return false;
    if ('keys' in choice) {
      return Array.isArray(choice.keys) && choice.keys.length > 0
        && choice.keys.every(value => typeof value === 'string' && value.length > 0);
    }
    if ('option' in choice) {
      return Number.isInteger(choice.option) && choice.option >= 0 && choice.option < question.options.length;
    }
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
  if (requested !== undefined && prompt.questionIndex !== undefined && requested !== prompt.questionIndex) return -1;
  return index;
}

function planOption(
  screen: string,
  target: number,
  options: AgentPromptOption[],
  sent: AnswerStep[],
): AnswerStep | undefined {
  if (!Number.isInteger(target) || target < 0 || target >= options.length) return undefined;
  const menu = parseQuestionMenu(screen);
  // Pi approvals are only answered when a highlighted row proves the cursor position.
  if (!menu) return undefined;
  const current = typeof menu.current === 'number' ? menu.current : 0;
  if (current !== target) return key(target > current ? 'down' : 'up');
  if (sent.some(step => step?.kind === 'key' && (step.value === 'space' || step.value === 'enter'))) return undefined;
  return key('enter');
}

function verifyScreen(prompt: AgentPrompt, before: string, after: string): 'applied' | 'pending' | 'stale' {
  try {
    // An unreadable frame is not proof that the prompt left the screen.
    if (typeof after !== 'string' || !after.trim()) return 'pending';
    const beforeIdentity = piScreenIdentity(before, prompt);
    const afterIdentity = piScreenIdentity(after, prompt);
    if (!beforeIdentity.key) return 'pending';
    if (!afterIdentity.key) return 'applied';
    if (beforeIdentity.key === afterIdentity.key) return 'pending';
    return 'stale';
  } catch {
    return 'pending';
  }
}

function key(value: string): AnswerStep {
  return { kind: 'key', value };
}
