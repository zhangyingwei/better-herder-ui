/**
 * The one loop that turns an adapter's `AnswerExecution` into terminal input.
 *
 * An execution never carries a fixed key script: every iteration re-reads the visible screen,
 * asks the adapter for at most one next step, sends exactly that step, reads again and asks
 * `verify(before, after)` whether the asking ended. This keeps the answer correct when a TUI
 * redraws between keys (a cursor that is already on the target, a draft that replaced the
 * custom row, Claude's two-step review screen).
 *
 * The dispatcher knows nothing about Agent kinds: it only drives the hooks the caller passes
 * (`agent.read` for a fresh frame, `agent.send_keys` for a key, `pane.send_text` for text).
 * It never guesses: when `next()` returns undefined nothing is sent, and an answer that the
 * screen never confirms is reported as `unknown` so the prompt stays retryable.
 */
import type { AnswerExecution, AnswerExecutionState, AnswerStep } from './types.js';

/** The screen verdict of a finished plan: applied and stale are final, unknown stays retryable. */
export type AnswerDispatchOutcome = 'applied' | 'stale' | 'unknown';

/** IO the loop needs, keyed by the pane it answers. All three calls must be fresh (no cache). */
export interface AnswerDispatchHooks {
  /** A fresh visible-screen read, matching the surface the identity check used. */
  read(paneId: string): Promise<string>;
  /** Send one key through the existing terminal key channel. */
  sendKeys(paneId: string, keys: string[]): Promise<void>;
  /** Send text through the existing text channel (`pane.send_text`). */
  sendText(paneId: string, text: string): Promise<void>;
}

export interface AnswerDispatchInput {
  execution: AnswerExecution;
  paneId: string;
  /** The frame the caller proved still shows the asking; the first `next()` plans against it. */
  before: string;
  hooks: AnswerDispatchHooks;
  /** Identity the caller validated, echoed in the result for the route's response. */
  promptId?: string;
  questionIndex?: number;
  /**
   * How long a completed plan waits for the screen to confirm. Defaults to the execution's
   * own `timeoutMs`; the route passes its verification window so a changed TUI does not
   * stretch one answer far beyond the old confirmation budget.
   */
  verifyMs?: number;
  /** Delay between verification re-reads. */
  pollMs?: number;
  /**
   * How long to let the terminal repaint after a key or text before reading it. A fast
   * sequence of keys can outrun Claude's render loop; reading immediately then replans
   * against the previous frame and sends the same move again (a cursor overshoots the
   * target and can land on "Chat about this"). Tests that update the frame synchronously
   * pass 0 here.
   */
  settleMs?: number;
}

export interface AnswerDispatchResult {
  outcome: AnswerDispatchOutcome;
  /** Steps the dispatcher actually sent, in order; the caller uses it for diagnostics. */
  sent: AnswerStep[];
  promptId?: string;
  questionIndex?: number;
}

const DEFAULT_POLL_MS = 80;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Enough for Claude's render loop to repaint a moved cursor before the next read. */
const DEFAULT_SETTLE_MS = 120;

/**
 * Drive one serialized answer. Returns once the adapter confirms the asking ended
 * (`applied`), a different prompt replaced it (`stale`), or the step/time budget ran out
 * (`unknown`). Every step goes out alone and is followed by a fresh read.
 */
export async function dispatchAnswer(input: AnswerDispatchInput): Promise<AnswerDispatchResult> {
  const execution = input.execution;
  const sent: AnswerStep[] = [];
  const result = (outcome: AnswerDispatchOutcome): AnswerDispatchResult => ({
    outcome,
    sent,
    ...(input.promptId ? { promptId: input.promptId } : {}),
    ...(input.questionIndex === undefined ? {} : { questionIndex: input.questionIndex }),
  });
  if (!execution || typeof execution.next !== 'function' || typeof execution.verify !== 'function') {
    return result('unknown');
  }

  const paneId = input.paneId;
  const hooks = input.hooks;
  if (!hooks || typeof hooks.read !== 'function' || typeof hooks.sendKeys !== 'function' || typeof hooks.sendText !== 'function') {
    return result('unknown');
  }
  const maxSteps = Math.max(1, Math.floor(Number(execution.maxSteps) || 1));
  const timeoutMs = Math.max(1, Number(execution.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const pollMs = Math.max(1, Math.floor(Number(input.pollMs) || DEFAULT_POLL_MS));
  const settleMs = Math.max(0, Math.floor(Number(input.settleMs ?? DEFAULT_SETTLE_MS) || 0));
  const verifyMs = Math.max(0, Number(input.verifyMs ?? timeoutMs));
  const stepDeadline = Date.now() + timeoutMs;
  const before = typeof input.before === 'string' ? input.before : '';
  let current = before;
  let attempt = 0;
  let completedAt: number | undefined;

  try {
    for (;;) {
      const now = Date.now();
      if (now >= stepDeadline) return result('unknown');

      const state: AnswerExecutionState = { before, sent, attempt, current };
      const step = nextStep(execution, state);

      if (!step) {
        // The plan has nothing more to send. Verify the frame that is in front of the Agent;
        // while it still shows the asking, wait for the TUI to settle and verify again.
        completedAt ??= now;
        const verdict = verifyScreen(execution, before, current);
        if (verdict === 'applied' || verdict === 'stale') return result(verdict);
        if (now - completedAt >= verifyMs) return result('unknown');
        await sleep(pollMs);
        current = await read(hooks, paneId);
        attempt += 1;
        continue;
      }

      if (step.kind === 'wait') {
        await sleep(Math.max(0, Number(step.ms) || pollMs));
        sent.push(step);
        attempt += 1;
        continue;
      }
      if (sent.length >= maxSteps) return result('unknown');

      if (step.kind === 'text') {
        if (typeof step.value !== 'string' || !step.value) return result('unknown');
        await hooks.sendText(paneId, step.value);
      } else if (step.kind === 'key') {
        if (typeof step.value !== 'string' || !step.value) return result('unknown');
        await hooks.sendKeys(paneId, [step.value]);
      } else {
        return result('unknown');
      }

      // Let the TUI repaint before planning against its screen. Without this, a run of
      // cursor moves can read the pre-move frame each time and send the same direction
      // again, overshooting the target row.
      if (settleMs) await sleep(settleMs);

      sent.push(step);
      current = await read(hooks, paneId);
      attempt += 1;

      const verdict = verifyScreen(execution, before, current);
      if (verdict === 'applied') return result('applied');
      if (verdict === 'stale') {
        // A typed draft or a checkbox flip changes the screen's shape while the plan still
        // has steps (the Enter that submits). Only a plan with nothing left can be stale.
        const more = nextStep(execution, { before, sent, attempt, current });
        if (!more) return result('stale');
      }
      // `pending`, or a mid-plan shape change: read again and let the adapter plan the next step.
    }
  } catch {
    // A failed read or send says nothing about whether the key landed: keep it retryable.
    return result('unknown');
  }
}

function nextStep(execution: AnswerExecution, state: AnswerExecutionState): AnswerStep | undefined {
  try {
    const step = execution.next(state);
    if (!step || typeof step !== 'object') return undefined;
    return step;
  } catch {
    return undefined;
  }
}

function verifyScreen(execution: AnswerExecution, before: string, after: string): 'applied' | 'pending' | 'stale' {
  try {
    const verdict = execution.verify(before, after);
    return verdict === 'applied' || verdict === 'stale' ? verdict : 'pending';
  } catch {
    return 'pending';
  }
}

function read(hooks: AnswerDispatchHooks, paneId: string): Promise<string> {
  return hooks.read(paneId).then(value => (typeof value === 'string' ? value : ''));
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
