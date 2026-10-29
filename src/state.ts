import type { Message, Snapshot, StateEvent } from '../shared/types';
function compareMessages(a: Message, b: Message) { return a.createdAt.localeCompare(b.createdAt) || a.agentId.localeCompare(b.agentId); }
/** History pages arrive after the live tail; keep the list chronological without re-sorting on every event. */
function upsertMessage(records: Message[], record: Message): Message[] {
  if (records.some(item => item.id === record.id)) return records.map(item => item.id === record.id ? record : item);
  let index = records.length;
  while (index > 0 && compareMessages(records[index - 1], record) > 0) index--;
  return index === records.length ? [...records, record] : [...records.slice(0, index), record, ...records.slice(index)];
}
export function applyEvent(state: Snapshot, event: StateEvent): Snapshot {
  if (event.seq <= state.seq) return state;
  if (event.type === 'reset' && event.snapshot) return event.snapshot;
  if (event.type === 'pending' && event.pending) return { ...state, pending: event.pending, seq: event.seq };
  if (event.type === 'ui') return { ...state, ui: event.ui!, seq: event.seq };
  if (event.entity === 'messages' && event.type !== 'remove' && event.record) return { ...state, messages: upsertMessage(state.messages, event.record as Message), seq: event.seq };
  if (event.entity) {
    const records = state[event.entity] as { id: string }[];
    const next = event.type === 'remove' ? records.filter(r => r.id !== event.id) : records.some(r => r.id === event.record!.id) ? records.map(r => r.id === event.record!.id ? event.record! : r) : [...records, event.record!];
    return { ...state, [event.entity]: next, seq: event.seq };
  }
  return { ...state, seq: event.seq };
}
