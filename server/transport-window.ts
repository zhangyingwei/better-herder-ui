import type { Agent, Message, Snapshot } from '../shared/types.js';

/**
 * The wire window for one top-level Claude Agent. Messages stay untouched internally;
 * only the copy sent to clients is bounded, and the client pages the rest back through
 * the phase-two history contract.
 */
export const TRANSPORT_WINDOW = { messages: 40, bytes: 48 * 1024 };

/**
 * The wire window for a subagent. Subagents have no history endpoint, so what is cut
 * here is not recoverable; the window is sized to keep their recent activity readable.
 */
export const TRANSPORT_CHILD_WINDOW = { messages: 40, bytes: 32 * 1024 };

export interface WindowOffsets {
  /** Transcript identity these offsets belong to; never mixed across sessions. */
  identity: string;
  /** Earliest native record offset for each message id. */
  offsets: Record<string, number>;
}

/** The bytes one message adds to the JSON wire payload. */
function wireBytes(message: Message): number {
  return Buffer.byteLength(JSON.stringify(message), 'utf8');
}

/**
 * Bound every Claude transcript window for transport.
 *
 * - Top-level targets need a matching `history.identity`; subagent targets only need
 *   offsets, because they have no paging entry and must not gain a fake `history`.
 * - Only native messages (those with an offset) consume the count/byte budget.
 * - The newest native suffix is kept — contiguously, so paging never skips a message —
 *   and at least one message always survives.
 * - Synthetic messages (provisional, terminal fallback) have no offset and are always
 *   kept in their original order, without consuming budget.
 * - A trimmed top-level Agent advertises the oldest kept native offset as its cursor;
 *   subagents never advertise one.
 * - Codex/Pi, terminal-only Agents and identity mismatches are untouched.
 */
export function projectSnapshot(
  value: Snapshot,
  offsets: Map<string, WindowOffsets>,
  limits = TRANSPORT_WINDOW,
  childLimits = TRANSPORT_CHILD_WINDOW,
): Snapshot {
  const topLevel = new Map<string, WindowOffsets>();
  const children = new Map<string, WindowOffsets>();
  for (const agent of value.agents) {
    const entry = offsets.get(agent.id);
    if (!entry) continue;
    if (agent.parentAgentId) { children.set(agent.id, entry); continue; }
    if (agent.kind !== 'claude') continue;
    const identity = agent.history?.identity;
    if (!identity || entry.identity !== identity) continue;
    topLevel.set(agent.id, entry);
  }
  if ((!topLevel.size && !children.size) || !value.messages.length) return value;

  const byAgent = new Map<string, Message[]>();
  for (const message of value.messages) {
    if (!topLevel.has(message.agentId) && !children.has(message.agentId)) continue;
    const list = byAgent.get(message.agentId);
    if (list) list.push(message); else byAgent.set(message.agentId, [message]);
  }

  const keep = new Set<string>();
  const trimmedAgents = new Set<string>();
  const histories = new Map<string, Agent['history']>();
  for (const [agentId, messages] of byAgent) {
    const entry = topLevel.get(agentId) ?? children.get(agentId)!;
    const budget = topLevel.has(agentId) ? limits : childLimits;
    const native: { message: Message; offset: number }[] = [];
    const synthetic: string[] = [];
    for (const message of messages) {
      const offset = entry.offsets[message.id];
      if (offset === undefined) synthetic.push(message.id);
      else native.push({ message, offset });
    }
    if (!native.length) continue; // No native messages, so no window can be cut.

    let count = 0, bytes = 0, cursor = Number.POSITIVE_INFINITY;
    let cut = native.length;
    const kept = new Set<string>();
    // Walk newest to oldest and stop at the first message that does not fit: the kept
    // native messages must stay a contiguous suffix, or paging would skip a message.
    for (let index = native.length - 1; index >= 0; index--) {
      const { message, offset } = native[index];
      const size = wireBytes(message);
      // The newest message is kept even when it alone exceeds the byte budget.
      if (count > 0 && (count >= budget.messages || bytes + size > budget.bytes)) { cut = index + 1; break; }
      kept.add(message.id);
      count++; bytes += size;
      if (offset < cursor) cursor = offset;
    }
    if (kept.size === native.length) continue; // Everything fits; leave the Agent exactly as it was.
    // The cursor only pages messages *before* it. If the array order disagrees with the
    // record offsets, a dropped message could sit at or after the cursor and would be
    // unreachable; abandon this Agent's trim rather than create a hole.
    if (native.slice(0, cut).some(item => item.offset >= cursor)) continue;

    trimmedAgents.add(agentId);
    for (const id of kept) keep.add(id);
    for (const id of synthetic) keep.add(id);
    // Subagents have no paging entry: never invent a history field for them.
    if (topLevel.has(agentId)) histories.set(agentId, { cursor, hasMore: cursor > 0, identity: entry.identity });
  }
  if (!trimmedAgents.size) return value;

  const messages = value.messages.filter(message => !trimmedAgents.has(message.agentId) || keep.has(message.id));
  const agents = value.agents.map(agent => {
    const history = histories.get(agent.id);
    return history ? { ...agent, history } : agent;
  });
  return { ...value, messages, agents };
}
