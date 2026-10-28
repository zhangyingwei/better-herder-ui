import type { Snapshot, StateEvent } from '../shared/types';
export function applyEvent(state: Snapshot, event: StateEvent): Snapshot {
  if (event.seq <= state.seq) return state;
  if (event.type === 'reset' && event.snapshot) return event.snapshot;
  if (event.type === 'pending' && event.pending) return { ...state, pending: event.pending, seq: event.seq };
  if (event.type === 'ui') return { ...state, ui: event.ui!, seq: event.seq };
  if (event.entity) {
    const records = state[event.entity] as { id: string }[];
    const next = event.type === 'remove' ? records.filter(r => r.id !== event.id) : records.some(r => r.id === event.record!.id) ? records.map(r => r.id === event.record!.id ? event.record! : r) : [...records, event.record!];
    return { ...state, [event.entity]: next, seq: event.seq };
  }
  return { ...state, seq: event.seq };
}
