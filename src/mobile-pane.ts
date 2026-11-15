import { parseAgentDeepLink } from './deep-link';
import { isIosDevice } from './push-client';
import { isStandaloneNow } from './pwa';

/** The phone starts on the project list; a notification deep link starts in its conversation. */
export type MobilePane = 'list' | 'conversation';

export function initialMobilePane(search: string): MobilePane {
  return parseAgentDeepLink(search) ? 'conversation' : 'list';
}

/**
 * The custom edge pop is safe only where the OS does not own the left edge.
 * iOS Home Screen apps have no browser back gesture; a Safari tab and Android
 * gesture navigation keep their edge, so those fall back to the visible back
 * button and the system back entry.
 */
export function usesEdgeBackGesture(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isIosDevice(navigator.userAgent, navigator.maxTouchPoints) && isStandaloneNow();
}

/**
 * The phone list shows one project card at a time: an explicit choice pins a
 * card, `null` collapses every card, and the default follows the active
 * project. Keeping this rule in one place is what lets closing a session fall
 * back to a sibling without collapsing the card that contains it.
 */
export function projectCardExpanded(
  openProject: string | null | undefined,
  groupProjectIds: string[],
  activeProjectId: string | undefined,
): boolean {
  if (openProject === null) return false;
  if (openProject === undefined) return Boolean(activeProjectId && groupProjectIds.includes(activeProjectId));
  return groupProjectIds.includes(openProject);
}

/**
 * Inside an open project card only one session shows its conversations: an
 * explicit choice pins that session, `null` collapses all of them, and the
 * default follows the active session. The conversation page pushes over this
 * list, so returning from it keeps the session that was being read open.
 *
 * `sessionId` is this row's own id, never every id in the project: a shared
 * list would answer "is the open session somewhere in this project", which is
 * true for every sibling row and opens the whole card at once.
 */
export function sessionCardExpanded(
  openSession: string | null | undefined,
  sessionId: string,
  activeSessionId: string | undefined,
): boolean {
  if (openSession === null) return false;
  if (openSession === undefined) return Boolean(activeSessionId && sessionId === activeSessionId);
  return openSession === sessionId;
}

/**
 * Only the desktop sidebar can mark a row: it sits beside the conversation and
 * has to say which session the main column shows. On a phone the list is an
 * index page, the conversation is pushed over it, and coming back leaves no
 * current row to highlight.
 */
export function sessionRowIsCurrent(mobile: boolean, isCurrentPanel: boolean): boolean {
  return !mobile && isCurrentPanel;
}

/**
 * Mirror of the old drawer close gesture: the conversation pops once the finger
 * has travelled a third of the screen, or flicks back to the right.
 */
export function shouldPopPane(offset: number, width: number, velocity: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(width) || width <= 0) return false;
  return offset >= width * 0.32 || velocity >= 0.45;
}
