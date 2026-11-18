import type { AgentPrompt, PromptRecord } from './types.js';

/**
 * Production PromptRecord lifecycle.
 *
 * An adapter prompt is history until the evidence proves it is the interaction the
 * Agent still waits on: the current visible screen (or a specific caller-supplied
 * visibility check), no delivered answer, and no newer prompt superseding it.
 *
 * Agent status is deliberately not evidence. Herdr's `queued` can lag behind a
 * terminal answer and queue hints are noise, so trusting it would revive a prompt
 * the user already dismissed. The screen is the authority; a read failure yields
 * `expired` for that refresh and recovers on the next one.
 */
export interface PromptEvidence {
  /** Prompt ids already answered in the native transcript. */
  resolved?: ReadonlySet<string>;
  /** How many questions of each prompt the panel already delivered. */
  answered?: ReadonlyMap<string, number>;
  /** The last unresolved prompt is pending only when this returns true. */
  visible?: (prompt: AgentPrompt) => boolean;
  /** Injectable clock for deterministic tests. */
  now?: string;
}

export function promptRecords(prompts: AgentPrompt[], evidence: PromptEvidence = {}): PromptRecord[] {
  const list = Array.isArray(prompts) ? prompts.filter(prompt => prompt && Array.isArray(prompt.questions)) : [];
  const resolved = evidence.resolved ?? new Set<string>();
  const answered = evidence.answered ?? new Map<string, number>();
  const now = evidence.now ?? new Date().toISOString();
  return list.map((prompt, index) => {
    const delivered = Math.max(0, answered.get(prompt.id) ?? 0);
    const complete = resolved.has(prompt.id) || (prompt.questions.length > 0 && delivered >= prompt.questions.length);
    const superseded = index < list.length - 1;
    // A prompt with no questions can never be answered; treating it as pending would
    // render an empty card that no key can dismiss.
    const answerable = prompt.questions.length > 0;
    const screen = answerable && !complete && !superseded ? Boolean(evidence.visible?.(prompt)) : false;
    const status: PromptRecord['status'] = complete ? 'answered'
      : superseded ? 'expired'
      : screen ? 'pending'
      : 'expired';
    return {
      prompt,
      identity: prompt.id,
      createdAt: now,
      lastSeenAt: now,
      status,
      evidence: screen ? { terminalSeenAt: now } : {},
    };
  });
}

/** The newest prompt that may still be answered. */
export function pendingPrompt(records: PromptRecord[]): AgentPrompt | undefined {
  return [...records].reverse().find(record => record.status === 'pending')?.prompt;
}

/** Question indexes the panel already delivered, from a call-id keyed marker map. */
export function answeredCounts(
  prompts: AgentPrompt[],
  marker: (promptId: string) => number,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const prompt of prompts) counts.set(prompt.id, marker(prompt.id));
  return counts;
}
