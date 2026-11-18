import type { Message } from '../../../shared/types.js';

/**
 * Match a Codex pane's visible screen to one of its candidate rollouts.
 *
 * Herdr's Codex integration can lose the per-pane session when Codex runs through a
 * shared app-server daemon. The pane's screen is then the only pane-specific evidence:
 * it is rendered in that TUI, so it cannot belong to another pane. Directory recency is
 * never used: several panes legitimately share one cwd.
 *
 * All comparisons run on letters and digits only. Codex hard-wraps its own transcript
 * at a fixed column width, so the same answer on screen contains spaces/newlines that
 * the rollout does not.
 */

export interface CodexScreenCandidate {
  path: string;
  /** First real user prompt (synthetic AGENTS/environment messages must be filtered first). */
  firstUser: string;
  /** The assistant text that follows firstUser. */
  firstAssistant: string;
  /** Assistant prose, newest last. */
  answers: string[];
  /** Every real user prompt; a long, unique one is also pane-specific evidence. */
  prompts: string[];
}

export interface CodexFirstExchange {
  user: string;
  assistant: string;
}

export function normalizeDisplay(text: string): string {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
}

const messageText = (message: Message): string => message.blocks
  .flatMap(block => block.type === 'text' ? [block.text] : [])
  .join('\n');

/** Build the screen-matching facts from already-filtered messages. */
export function codexScreenCandidate(path: string, messages: readonly Message[]): CodexScreenCandidate | null {
  const userIndex = messages.findIndex(message => message.role === 'user' && messageText(message).trim());
  if (userIndex < 0) return null;
  const firstUser = messageText(messages[userIndex]!);
  const firstAssistantMessage = messages.slice(userIndex + 1).find(message => message.role === 'assistant' && messageText(message).trim());
  if (!firstAssistantMessage) return null;
  const answers = messages
    .filter(message => message.role === 'assistant')
    .flatMap(message => message.blocks.flatMap(block => block.type === 'text' ? [block.text] : []))
    .filter(text => text.trim());
  const prompts = messages
    .filter(message => message.role === 'user')
    .map(messageText)
    .filter(text => text.trim());
  return { path, firstUser, firstAssistant: messageText(firstAssistantMessage), answers, prompts };
}

/** The first top-level prompt and its following assistant output, after this TUI's header. */
export function displayedFirstExchange(screen: string, keepCompletionFooter = false): CodexFirstExchange | null {
  const header = screen.lastIndexOf('OpenAI Codex (v');
  if (header < 0) return null;
  const lines = screen.slice(header).split(/\r?\n/);
  let promptAt = -1;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (/^• (?:Model changed|Unrecognized command|Working directory changed)(?:[ \t]|$)/.test(line)) continue;
    if (/^•(?:[ \t]|$)/.test(line)) return null;
    if (/^›[ \t]+/.test(line)) { promptAt = index; break; }
  }
  if (promptAt < 0) return null;
  let answerAt = -1;
  for (let index = promptAt + 1; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (/^›[ \t]+/.test(line)) return null;
    if (/^•(?:[ \t]|$)/.test(line)) { answerAt = index; break; }
  }
  if (answerAt < 0) return null;
  const user = lines.slice(promptAt, answerAt).map((line, index) => index === 0 ? line.slice(1) : line).join('\n');
  const nextPrompt = lines.findIndex((line, index) => index > answerAt && /^›(?:[ \t]|$)/.test(line));
  const responseLines = lines.slice(answerAt, nextPrompt < 0 ? undefined : nextPrompt);
  // Codex's completed-turn footer is terminal chrome, after a blank line and before the composer.
  const footer = responseLines.findIndex((line, index) => index > 0 && responseLines[index - 1]!.trim() === ''
    && /^[ \t]*Worked for <?\d+(?:ms|s|m|h)(?: \d+(?:ms|s|m|h))*(?: • \d{1,2}:\d{2}(?: [AP]M)?)?[ \t]*$/.test(line)
    && responseLines.slice(index + 1).every(after => after.trim() === ''));
  const response = (footer < 0 || keepCompletionFooter ? responseLines : responseLines.slice(0, footer))
    .map(line => /^•/.test(line) ? line.slice(1) : line).join('\n');
  return { user, assistant: response };
}

/** Prompts currently rendered in the transcript, in screen order. The composer uses `»`, not `›`. */
export function displayedPrompts(screen: string): string[] {
  const lines = screen.split(/\r?\n/);
  const prompts: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (!/^›[ \t]+/.test(line)) continue;
    const parts = [line.replace(/^›[ \t]+/, '')];
    for (let next = index + 1; next < lines.length; next++) {
      const more = lines[next] ?? '';
      if (/^[›•»]/.test(more) || more.trim() === '') break;
      parts.push(more);
      index = next;
    }
    prompts.push(parts.join('\n'));
  }
  return prompts;
}

/** A visible prompt reduced to letters/digits, with whether Codex collapsed its tail. */
export interface ScreenPromptAnchor {
  text: string;
  truncated: boolean;
}

/** Prompts long enough to be pane-specific. A collapsed prompt needs more prefix to stay safe. */
export function screenPromptAnchors(screen: string): ScreenPromptAnchor[] {
  return displayedPrompts(screen).flatMap(prompt => {
    const trimmed = prompt.trim();
    if (!trimmed) return [];
    const truncated = /(?:…|\.\.\.)$/.test(trimmed);
    const text = normalizeDisplay(trimmed);
    return text.length >= (truncated ? 16 : 8) ? [{ text, truncated }] : [];
  });
}

/** Does a rollout prompt explain this visible prompt? A collapsed tail is a unique prefix. */
export function promptMatchesScreenAnchor(prompt: string, anchor: ScreenPromptAnchor): boolean {
  const value = normalizeDisplay(prompt);
  if (value.length < 8) return false;
  return anchor.truncated ? value.startsWith(anchor.text) : value === anchor.text;
}

/**
 * What of an answer to look for: its last 160 letters and digits. Short answers have no
 * anchor, so they are left to the first-exchange rule.
 */
function answerAnchor(text: string): string | null {
  const anchor = normalizeDisplay(text).slice(-160);
  return anchor.length >= 64 && new Set(anchor).size >= 12 ? anchor : null;
}

function firstExchangeMatches(screen: string, candidate: CodexScreenCandidate): boolean {
  const shown = displayedFirstExchange(screen);
  return shown !== null
    && normalizeDisplay(candidate.firstUser) !== ''
    && normalizeDisplay(candidate.firstUser) === normalizeDisplay(shown.user)
    && normalizeDisplay(candidate.firstAssistant) !== ''
    && normalizeDisplay(candidate.firstAssistant) === normalizeDisplay(shown.assistant);
}

/** Whether this screen visibly shows the candidate's answer or first exchange. */
export function codexCandidateShown(screen: string, candidate: CodexScreenCandidate): boolean {
  const display = normalizeDisplay(screen);
  if (candidate.answers.some(answer => {
    const anchor = answerAnchor(answer);
    return anchor !== null && display.includes(anchor);
  })) return true;
  return firstExchangeMatches(screen, candidate);
}

/**
 * The unique rollout this pane's screen shows, or null when nothing (or more than one)
 * explains it. A candidate shown by another same-cwd pane is never assigned here.
 */
export function matchCodexScreen(
  screen: string,
  candidates: readonly CodexScreenCandidate[],
  peerScreens: readonly string[] = [],
): string | null {
  if (!screen.trim()) return null;
  const available = candidates.filter(candidate => !peerScreens.some(peer => codexCandidateShown(peer, candidate)));
  const display = normalizeDisplay(screen);
  const long = available.filter(candidate => candidate.answers.some(answer => {
    const anchor = answerAnchor(answer);
    return anchor !== null && display.includes(anchor);
  }));
  if (long.length === 1) return long[0]!.path;
  if (long.length > 1) return null;
  const first = available.filter(candidate => firstExchangeMatches(screen, candidate));
  if (first.length === 1) return first[0]!.path;
  if (first.length > 1) return null;
  // A long conversation can scroll its first exchange away; a visible long prompt is still
  // pane-specific. Only a unique candidate may claim it, or two panes could swap histories.
  const shownPrompts = screenPromptAnchors(screen);
  if (!shownPrompts.length) return null;
  const byPrompt = available.filter(candidate => candidate.prompts.some(prompt =>
    shownPrompts.some(anchor => promptMatchesScreenAnchor(prompt, anchor))));
  return byPrompt.length === 1 ? byPrompt[0]!.path : null;
}
