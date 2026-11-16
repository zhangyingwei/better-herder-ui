/**
 * Generic terminal fallback.
 *
 * `question-menu.ts` stays the implementation of the terminal menu shape, prompt identity
 * and answer whitelist; this object only gives the registry a safe floor for screens no
 * adapter understands. It deliberately parses nothing: an unrecognized blocked screen stays
 * the raw `PendingInput.text` card, exactly as before.
 */
import type { AgentPrompt, TerminalPromptContext } from '../types.js';

export interface TerminalFallback {
  detectPrompt(screen: string, context: TerminalPromptContext): AgentPrompt | null;
  isNoise(screen: string): boolean;
}

export const genericTerminal: TerminalFallback = {
  detectPrompt: (_screen: string, _context: TerminalPromptContext) => null,
  isNoise: () => false,
};
