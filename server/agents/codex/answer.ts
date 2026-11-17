import type { AgentPrompt, AnswerChoice, AnswerExecution, AnswerExecutionState, AnswerStep } from '../types.js';
import { parseQuestionMenu } from '../../question-menu.js';
import { codexScreenShowsPrompt, codexScreenShowsQuestion, codexTerminalPrompt } from './prompt.js';

/**
 * Answer plans for Codex.
 *
 * A plan is a short list of steps, but `next()` only ever returns one step and
 * stops once the fixed screen no longer shows the prompt, so the dispatcher can
 * re-read the screen between sends. Nothing here sleeps, sends or retries.
 */

export type CodexVerification = 'applied' | 'pending' | 'stale';

const QUESTION_INDEX = (prompt: AgentPrompt, index?: number): number => {
  const value = index ?? prompt.questionIndex ?? 0;
  return Number.isInteger(value) && value >= 0 && value < prompt.questions.length ? value : 0;
};

function approvalSteps(prompt: AgentPrompt, choice: AnswerChoice): AnswerStep[] {
  if ('cancel' in choice) return [{ kind: 'key', value: 'esc' }];
  if ('keys' in choice) return choice.keys.filter(key => typeof key === 'string' && key.length > 0).map(key => ({ kind: 'key', value: key }));
  if ('text' in choice) return [{ kind: 'text', value: choice.text }, { kind: 'key', value: 'enter' }];
  if ('submit' in choice) return [{ kind: 'key', value: 'enter' }];
  if ('toggle' in choice) return [{ kind: 'key', value: String(choice.toggle + 1) }];
  if ('option' in choice) {
    const question = prompt.questions[QUESTION_INDEX(prompt, choice.question)];
    const option = question?.options[choice.option];
    if (!option) return [];
    // Direct shortcuts (y / p / esc) are what Codex advertises; digits are the fallback.
    if (option.key) return [{ kind: 'key', value: option.key }];
    const steps: AnswerStep[] = [{ kind: 'key', value: String(choice.option + 1) }];
    // Older approval overlays select on digit and need Enter; newer ones confirm on digit.
    if (/press\s+enter\s+to\s+confirm/i.test(prompt.context?.text ?? '')) steps.push({ kind: 'key', value: 'enter' });
    return steps;
  }
  return [];
}

function questionSteps(prompt: AgentPrompt, choice: AnswerChoice): AnswerStep[] {
  if ('cancel' in choice) return [{ kind: 'key', value: 'esc' }];
  if ('keys' in choice) return choice.keys.filter(key => typeof key === 'string' && key.length > 0).map(key => ({ kind: 'key', value: key }));
  if ('text' in choice) return [{ kind: 'text', value: choice.text }, { kind: 'key', value: 'enter' }];
  if ('submit' in choice) return [{ kind: 'key', value: 'enter' }];
  if ('toggle' in choice) return [{ kind: 'key', value: String(choice.toggle + 1) }];
  if ('option' in choice) {
    const question = prompt.questions[QUESTION_INDEX(prompt, choice.question)];
    const option = question?.options[choice.option];
    if (!option) return [];
    if (option.key) return [{ kind: 'key', value: option.key }];
    // Codex's question UI moves with digits and submits with Enter.
    return [{ kind: 'key', value: String(choice.option + 1) }, { kind: 'key', value: 'enter' }];
  }
  return [];
}

function plan(prompt: AgentPrompt, choice: AnswerChoice): AnswerStep[] {
  try {
    if (!prompt?.questions?.length && !('keys' in choice) && !('cancel' in choice)) return [];
    return prompt.kind === 'approval' ? approvalSteps(prompt, choice) : questionSteps(prompt, choice);
  } catch {
    return [];
  }
}

/**
 * Fingerprint comparison for a before/after pair:
 * - the same prompt is still on screen → `pending`
 * - a different prompt replaced it → `stale`
 * - the prompt is gone → `applied`
 */
export function codexVerify(prompt: AgentPrompt, before: string, after: string): CodexVerification {
  try {
    // An unavailable/blank screen snapshot proves nothing: keep the prompt retryable
    // instead of reporting a successful answer the screen never confirmed.
    if (!after || !after.trim()) return 'pending';
    if (codexScreenShowsPrompt(after, prompt)) return 'pending';
    const other = codexTerminalPrompt(after, { agentStatus: 'queued', inputReady: false });
    if (other) return 'stale';
    // The prompt is gone. `before` is kept so a future rule can compare fingerprints;
    // today absence is enough evidence that the answer landed.
    void before;
    return 'applied';
  } catch {
    return 'stale';
  }
}

export function codexAnswer(prompt: AgentPrompt, choice: AnswerChoice): AnswerExecution {
  const steps = plan(prompt, choice);
  const questionIndex = QUESTION_INDEX(prompt, 'question' in choice ? choice.question : undefined);
  // A native question is answerable only while the screen is an active menu showing that
  // exact question. Once Codex advances to the next question, the remaining Enter must not
  // be sent: it would submit a question the person has not seen yet.
  const sameQuestion = (screen: string): boolean => prompt.kind === 'approval'
    ? codexScreenShowsPrompt(screen, prompt)
    : Boolean(parseQuestionMenu(screen)) && codexScreenShowsQuestion(screen, prompt, questionIndex);
  const maxSteps = Math.max(steps.length, 1);
  return {
    next(state: AnswerExecutionState): AnswerStep | undefined {
      const index = state.sent.length;
      if (index >= steps.length) return undefined;
      // A terminal-sourced prompt exists only while its screen does; never send blind.
      // Native prompts may not be on screen yet, so an absent snapshot is still allowed, but a
      // snapshot that shows a different question blocks every step (including the first).
      if (state.current && (index > 0 || prompt.source === 'terminal' || prompt.kind !== 'approval') && !sameQuestion(state.current)) return undefined;
      const step = steps[index];
      return { ...step };
    },
    verify(before: string, after: string): CodexVerification {
      return codexVerify(prompt, before, after);
    },
    maxSteps,
    timeoutMs: 15_000,
    expect: { kind: 'prompt-gone', fingerprint: prompt.id },
  };
}
