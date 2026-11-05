export const MAX_PROMPT_HISTORY = 50;

const HISTORY_KEY_PREFIX = 'better-herdr-prompt-history:';

export function promptHistoryKey(agentId: string): string {
  return `${HISTORY_KEY_PREFIX}${agentId}`;
}

/** Newest first. Repeating the previous message does not create a duplicate. */
export function addPromptHistory(entries: readonly string[], text: string): string[] {
  const value = text.trim();
  if (!value || entries[0] === value) return [...entries];
  return [value, ...entries].slice(0, MAX_PROMPT_HISTORY);
}

/** Reads whatever a previous version stored; anything malformed is ignored. */
export function parsePromptHistory(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && !!item.trim()).slice(0, MAX_PROMPT_HISTORY)
      : [];
  } catch { return []; }
}

/** History is per Agent and stays on this device; storage may be unavailable. */
export function loadPromptHistory(agentId: string): string[] {
  try { return parsePromptHistory(localStorage.getItem(promptHistoryKey(agentId))); }
  catch { return []; }
}

export function savePromptHistory(agentId: string, entries: readonly string[]): void {
  try { localStorage.setItem(promptHistoryKey(agentId), JSON.stringify(entries)); }
  catch { /* Private mode or a full quota: the in-memory list still works this session. */ }
}
