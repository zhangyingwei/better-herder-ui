import type { AgentKind } from '../../shared/types.js';
import { genericTerminal } from './generic/index.js';
import type { AgentAdapter } from './types.js';

/**
 * Internal adapter registry. The directory is static so bundling stays simple;
 * a missing adapter is an explicit "unsupported parse" rather than a guess.
 */
const adapters = new Map<AgentKind, AgentAdapter>();

export function registerAdapter(adapter: AgentAdapter): void {
  adapters.set(adapter.kind, adapter);
}

export function adapterFor(kind: AgentKind): AgentAdapter | undefined {
  return adapters.get(kind);
}

/**
 * The terminal side of a kind, or the generic fallback when the registry has no adapter.
 * A terminal read must never crash or invent a card for an Agent it does not understand;
 * the generic implementation parses nothing and reports no noise.
 */
export function terminalAdapterFor(kind: string): AgentAdapter['terminal'] {
  return adapters.get(kind as AgentKind)?.terminal ?? genericTerminal;
}

export function registeredKinds(): AgentKind[] {
  return [...adapters.keys()];
}

/** Test seam: lets a test replace the directory without clearing a production module. */
export function resetAdapters(): void {
  adapters.clear();
}
