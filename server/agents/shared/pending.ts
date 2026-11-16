/**
 * The single seam from the adapter-level `AgentPrompt` to today's wire-level `PendingInput`.
 *
 * Native questions keep their existing wire shape (`callId` + `questions` + optional
 * identity); terminal fallbacks keep `text`; Pi trust keeps `callId: 'pi-trust'`. The card
 * fields `kind` / `context` are added only where the UI needs a different shape
 * (approval, trust, terminal), so existing question snapshots do not change.
 */
import type { InteractionOption, InteractionQuestion, PendingInput } from '../../../shared/types.js';
import type { AgentPrompt } from '../types.js';

/** A blocked screen no adapter could structure: the terminal frame is the card. */
export function terminalFallbackPrompt(text: string): AgentPrompt {
  return {
    id: '',
    kind: 'unknown',
    title: '',
    questions: [],
    allowCancel: false,
    source: 'synthetic',
    confidence: 'fallback',
    context: { text },
  };
}

export interface PromptIdentity {
  promptId?: string;
  contentKey?: string;
  questionIndex?: number;
}

function interactionQuestions(prompt: AgentPrompt): InteractionQuestion[] | undefined {
  const questions = prompt.questions.map(question => ({
    question: question.question,
    ...(question.header ? { header: question.header } : {}),
    ...(question.multiSelect === true ? { multiSelect: true } : {}),
    ...(question.custom === false ? { custom: false } : {}),
    options: question.options.map(option => ({
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.key ? { key: option.key } : {}),
    } as InteractionOption)),
  }));
  return questions.length ? questions : undefined;
}

/**
 * Map a prompt to the legacy `PendingInput` card. Identity fields are only added when the
 * caller resolved a stable prompt id for the current screen, matching the existing
 * `identityFor` behaviour where an absent prompt id means "unverified".
 *
 * `callId` overrides the card id for a wire contract that predates the adapter, such as
 * Pi's `pi-trust` (checked by the answer route and the client).
 */
export function promptToPendingInput(prompt: AgentPrompt, identity: PromptIdentity = {}, options: { callId?: string } = {}): PendingInput {
  // A terminal fallback has no structured options; it stays the raw screen text and tells
  // the card to render it as the unparsed terminal frame.
  if (prompt.kind === 'unknown') {
    return { kind: 'terminal', text: prompt.context?.text ?? '', prompt };
  }
  const questions = interactionQuestions(prompt);
  const base: PendingInput = { callId: options.callId ?? prompt.id, ...(questions ? { questions } : {}), prompt };
  if (prompt.kind === 'approval') {
    base.kind = 'approval';
    const reason = prompt.context?.reason, command = prompt.context?.command;
    if (reason || command) base.context = { ...(reason ? { reason } : {}), ...(command ? { command } : {}) };
  } else if (prompt.kind === 'trust') {
    base.kind = 'trust';
  }
  // A native question keeps today's card shape (no `kind`) until the UI switches wholesale.
  if (!identity.promptId) return base;
  return {
    ...base,
    promptId: identity.promptId,
    verified: true,
    ...(identity.contentKey ? { contentKey: identity.contentKey } : {}),
    ...(identity.questionIndex === undefined ? {} : { questionIndex: identity.questionIndex }),
  };
}
