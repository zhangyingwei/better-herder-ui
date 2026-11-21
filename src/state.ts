import type { Agent, HistoryAnchor, Message, MessageBlock, Panel, Session, Snapshot, StateEvent } from '../shared/types';
function compareMessages(a: Message, b: Message) { return a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId); }
/** Identity of one block inside a message, used to merge two parses of the same message. */
function blockKey(block: MessageBlock): string {
  switch (block.type) {
    case 'tool': return block.id ? `tool:${block.id}` : `tool:${JSON.stringify(block)}`;
    case 'file': return `file:${block.path}`;
    case 'image': return 'image:' + block.path;
    case 'interaction': return `interaction:${block.id}`;
    case 'command': return `command:${block.name}:${block.args ?? ''}`;
    // Text and thinking only dedupe when their content is exactly the same.
    case 'text': return `text:${block.text}`;
    case 'thinking': return `thinking:${block.text}`;
  }
}
/** A user text that is exactly `/name [args]` is the bubble a command block replaces. */
function typedCommand(text: string): { name: string; args: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { name: `/${match[1]}`, args: (match[2] ?? '').trim() } : null;
}
const sameCommand = (block: Extract<MessageBlock, { type: 'command' }>, command: { name: string; args: string }) =>
  block.name === command.name && (block.args ?? '').trim() === command.args;
/**
 * The same native message can arrive twice with different completeness: a page can
 * split a message across two JSONL records, and the live tail can be shorter than an
 * older page. Merge keeps `newer`'s metadata, replaces matching blocks in place, and
 * appends newer-only blocks, so no block is ever lost and none is duplicated.
 *
 * A first-seen prompt is a text bubble that the transcript later upgrades to a command
 * block; that is the same sentence, not a second block, so the text gives way to the chip.
 */
export function mergeMessage(older: Message, newer: Message): Message {
  const newerByKey = new Map<string, MessageBlock>();
  for (const block of newer.blocks) if (!newerByKey.has(blockKey(block))) newerByKey.set(blockKey(block), block);
  const commands = newer.blocks.filter((block): block is Extract<MessageBlock, { type: 'command' }> => block.type === 'command');
  const used = new Set<string>();
  const blocks: MessageBlock[] = [];
  for (const block of older.blocks) {
    const command = block.type === 'text' ? typedCommand(block.text) : null;
    if (command && commands.some(item => sameCommand(item, command))) continue;
    const key = blockKey(block);
    const replacement = newerByKey.get(key);
    if (replacement) { blocks.push(replacement); used.add(key); }
    else blocks.push(block);
  }
  for (const block of newer.blocks) {
    const key = blockKey(block);
    if (used.has(key)) continue;
    blocks.push(block); used.add(key);
  }
  return { ...newer, blocks };
}
/** True when `merged` added nothing over `newer`; lets callers keep the incoming object. */
function sameBlocks(merged: Message, newer: Message): boolean {
  return merged.blocks.length === newer.blocks.length && merged.blocks.every((block, index) => block === newer.blocks[index]);
}
/**
 * A terminal fallback reprints the whole visible screen under a stable id, so each
 * update replaces the previous text; merging would stack every old screen frame.
 */
const synthesized = (message: Message) => message.presentation === 'terminal';
/**
 * Keep every user-message anchor across a snapshot merge; the server's newest text wins
 * for an id both sides know, and chronological order is restored once.
 */
function mergeAnchors(previous: HistoryAnchor[] = [], next: HistoryAnchor[] = []): HistoryAnchor[] {
  if (!previous.length) return next;
  if (!next.length) return previous;
  const map = new Map<string, HistoryAnchor>();
  for (const anchor of previous) map.set(anchor.id, anchor);
  for (const anchor of next) map.set(anchor.id, anchor);
  return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
/**
 * The server always reports its native-window cursor; a client that already paged
 * deeper keeps its own cursor while the transcript identity is unchanged. A new
 * session (or an Agent without an identity) takes the incoming record as-is.
 */
function mergeHistory(previous: Agent | undefined, next: Agent): Agent {
  const identity = previous?.history?.identity;
  if (!identity || next.history?.identity !== identity) return next;
  const prior = previous!.history!;
  const anchors = mergeAnchors(prior.anchors, next.history?.anchors);
  return { ...next, history: { ...prior, ...(anchors.length ? { anchors } : {}) } };
}
/**
 * A reset replaces live data, but history the client already paged in is its own and
 * must survive a reconnect. Keep older messages only while the Agent exists on both
 * sides and its transcript identity is unchanged; keep the local cursor/hasMore under
 * the same identity so an already-deep transcript does not jump back to the tail.
 */
export function rebaseSnapshot(previous: Snapshot, next: Snapshot): Snapshot {
  const nextIds = new Set(next.messages.map(message => message.id));
  const previousById = new Map(previous.messages.map(message => [message.id, message]));
  const previousAgents = new Map(previous.agents.map(agent => [agent.id, agent]));
  const nextAgents = new Map(next.agents.map(agent => [agent.id, agent]));
  const kept = previous.messages.filter(message => {
    if (nextIds.has(message.id)) return false;
    const identity = previousAgents.get(message.agentId)?.history?.identity;
    return Boolean(identity) && nextAgents.get(message.agentId)?.history?.identity === identity;
  });
  // The reset's copy of a message can be the short tail version while the client already
  // holds a fuller parse; merge blocks instead of letting the shorter one win.
  let addedBlocks = false;
  const messages = next.messages.map(message => {
    const before = previousById.get(message.id);
    if (!before) return message;
    if (synthesized(before) || synthesized(message)) return message;
    const merged = mergeMessage(before, message);
    if (sameBlocks(merged, message)) return message;
    addedBlocks = true;
    return merged;
  });
  const agents = next.agents.map(agent => mergeHistory(previousAgents.get(agent.id), agent));
  // An older transport may omit `sessions` entirely. Keep the ones this view
  // already knows rather than dropping the whole hierarchy on a reconnect.
  const normalized = next.sessions ? next : { ...next, sessions: previous.sessions ?? [] };
  if (!kept.length && !addedBlocks && agents.every((agent, index) => agent === next.agents[index])) return normalized;
  return { ...normalized, messages: kept.length ? [...kept, ...messages].sort(compareMessages) : messages, agents };
}
/** History pages arrive after the live tail; keep the list chronological without re-sorting on every event. */
function upsertMessage(records: Message[], record: Message): Message[] {
  if (records.some(item => item.id === record.id)) return records.map(item => item.id === record.id
    ? (synthesized(item) || synthesized(record) ? record : mergeMessage(item, record))
    : item);
  let index = records.length;
  while (index > 0 && compareMessages(records[index - 1], record) > 0) index--;
  return index === records.length ? [...records, record] : [...records.slice(0, index), record, ...records.slice(index)];
}
/**
 * A panel created locally joins the snapshot immediately, so the new conversation opens before
 * the next snapshot arrives. The following reset replaces this copy with the server's.
 */
export function addPanel(state: Snapshot, panel: Panel): Snapshot {
  if (state.panels.some(item => item.id === panel.id)) return state;
  return { ...state, panels: [...state.panels, panel] };
}
/**
 * A session created locally joins the snapshot with its root conversation, so the
 * sidebar shows the new workspace before the server broadcasts it.
 */
export function addSession(state: Snapshot, session: Session): Snapshot {
  const sessions = state.sessions ?? [];
  if (sessions.some(item => item.id === session.id)) return state;
  return { ...state, sessions: [...sessions, session] };
}
/** A split's Agent arrives in the create response; show its pane before the next snapshot. */
export function addAgent(state: Snapshot, agent: Agent): Snapshot {
  if (state.agents.some(item => item.id === agent.id)) return state;
  return { ...state, agents: [...state.agents, agent] };
}
export function applyEvent(state: Snapshot, event: StateEvent): Snapshot {
  if (event.seq <= state.seq) return state;
  if (event.type === 'reset' && event.snapshot) return rebaseSnapshot(state, event.snapshot);
  if (event.type === 'pending' && event.pending) return { ...state, pending: event.pending, seq: event.seq };
  if (event.type === 'panes') return {
    ...state,
    browserPanes: event.browserPanes ?? state.browserPanes,
    terminalPanes: event.terminalPanes ?? state.terminalPanes,
    paneOrder: event.paneOrder ?? state.paneOrder,
    seq: event.seq,
  };
  if (event.type === 'runtime') return { ...state, runtime: event.runtime ?? state.runtime, capabilities: event.capabilities ?? state.capabilities, seq: event.seq };
  if (event.type === 'ui') return { ...state, ui: event.ui!, seq: event.seq };
  if (event.entity === 'messages' && event.type !== 'remove' && event.record) return { ...state, messages: upsertMessage(state.messages, event.record as Message), seq: event.seq };
  if (event.entity) {
    const records = state[event.entity] as { id: string }[];
    if (event.type === 'remove') return { ...state, [event.entity]: records.filter(r => r.id !== event.id), seq: event.seq };
    const record = event.record!;
    if (event.entity === 'agents') {
      // A status or model upsert ships the server's native-window cursor; keep the
      // client's deeper cursor while the same transcript is still being read.
      const previous = state.agents.find(item => item.id === record.id);
      const incoming = record as Agent;
      const merged = mergeHistory(previous, incoming);
      // A session switch also arrives as a live upsert, not a reset. Every message the
      // client holds for this Agent belongs to the old transcript (window or paged), so
      // drop them now; this same publish's message upserts/removes refill the new window.
      // A transient read failure (F1) keeps the identity, and subagents/terminal Agents
      // carry none on either side, so neither clears anything.
      const switched = previous?.history?.identity !== incoming.history?.identity;
      const messages = switched ? state.messages.filter(message => message.agentId !== incoming.id) : state.messages;
      const next = previous ? state.agents.map(item => item.id === merged.id ? merged : item) : [...state.agents, merged];
      return { ...state, agents: next, messages, seq: event.seq };
    }
    const next = records.some(r => r.id === record.id) ? records.map(r => r.id === record.id ? record : r) : [...records, record];
    return { ...state, [event.entity]: next, seq: event.seq };
  }
  return { ...state, seq: event.seq };
}
