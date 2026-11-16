import type { AgentKind } from '../../shared/types.js';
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

export function registeredKinds(): AgentKind[] {
  return [...adapters.keys()];
}

/** Test seam: lets a test replace the directory without clearing a production module. */
export function resetAdapters(): void {
  adapters.clear();
}
