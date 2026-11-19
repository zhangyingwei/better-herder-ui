/**
 * Static adapter directory. Registration is pure object construction: no filesystem,
 * Herdr or network access happens here, and every lookup stays synchronous.
 *
 * Per-Agent adapters are assembled by `{claude,codex,pi}/index.ts`; this module only
 * registers them, injects the row parsers into the adapters that take one, and fills the
 * gaps Phase 0 still has (a Pi screen that blocks input without being an answerable card).
 * `registerAdapter` never overwrites an adapter registered first, so a test or a later
 * overlay can replace a default without editing this file.
 */
import type { AgentAdapter, ParsedTranscript, TranscriptParseInput } from './types.js';
import { adapterFor, registerAdapter, registeredKinds, terminalAdapterFor } from './registry.js';
import { claudeAdapter } from './claude/index.js';
import { codexAdapter, setCodexTranscriptParser } from './codex/index.js';
import { ompAdapter } from './omp/index.js';
import { piAdapter } from './pi/index.js';
import { parseCodexTranscript } from './codex/parse.js';
import { piTrustScreen } from './pi/parse.js';
import type { RecordLine } from './shared/transcript.js';

/**
 * Codex's adapter takes its row parser through an injection seam (so the adapter module
 * compiles independently). The parser itself is pure and stays in `./codex/parse.ts`.
 */
function codexParse(input: TranscriptParseInput): ParsedTranscript {
  const parsed = parseCodexTranscript((Array.isArray(input?.rows) ? input.rows : []) as RecordLine[], input.input);
  return {
    transcript: {
      messages: parsed.messages,
      ...(parsed.model !== undefined ? { model: parsed.model } : {}),
      ...(parsed.reasoning !== undefined ? { reasoning: parsed.reasoning } : {}),
      ...(parsed.messageOffsets ? { messageOffsets: parsed.messageOffsets } : {}),
      children: [],
      source: 'native',
    },
    prompts: parsed.prompts,
  };
}
setCodexTranscriptParser(codexParse);

/**
 * A Pi trust screen with a moved cursor is still a trust wait: input stays disabled, but
 * the workbench cannot offer an answer. The Pi adapter reports the answerable case; this
 * adds only the "blocked, not answerable" bit the snapshot needs.
 */
const piWithTrustGate: AgentAdapter = {
  ...piAdapter,
  terminal: {
    ...piAdapter.terminal,
    blocksInput: (screen: string) => piTrustScreen(screen),
  },
};

const defaults: AgentAdapter[] = [
  { ...claudeAdapter },
  { ...codexAdapter },
  piWithTrustGate,
  { ...ompAdapter },
];

/** Re-register only missing kinds, so a test's `resetAdapters()` and peer overlays both work. */
function ensureRegistered(): void {
  for (const adapter of defaults) if (!adapterFor(adapter.kind)) registerAdapter(adapter);
}

/** The adapter for a kind, or undefined when the kind is unsupported. Never guesses. */
export function agentAdapter(kind: string): AgentAdapter | undefined {
  ensureRegistered();
  return adapterFor(kind as AgentAdapter['kind']);
}

/**
 * Terminal parsing for a kind. Unknown kinds get the generic fallback instead of
 * `undefined`, so a blocked screen stays a safe terminal read rather than a crash or a
 * fabricated question card. The transcript side still reports an unsupported parse.
 */
export function agentTerminal(kind: string): AgentAdapter['terminal'] {
  ensureRegistered();
  return terminalAdapterFor(kind);
}

/** Every registered adapter, in registration order. */
export function allAdapters(): AgentAdapter[] {
  ensureRegistered();
  return registeredKinds()
    .map(kind => adapterFor(kind))
    .filter((adapter): adapter is AgentAdapter => Boolean(adapter));
}
