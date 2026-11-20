import { sameSession } from './weeco-runs.js';

export const SESSION_MISMATCH = '成员会话已变化，请重新打开团队';

/**
 * A member surface names the native conversation it was opened for. Herdr pane ids
 * survive a restart, so the id alone can silently point at another Agent; an empty
 * claim keeps legacy pane-only callers working.
 */
export function verifyExpectedSession(expectedSession: string, actualSession: string | undefined): void {
  if (!expectedSession || sameSession(expectedSession, actualSession)) return;
  throw Object.assign(new Error(SESSION_MISMATCH), { statusCode: 409, expose: true, code: 'session_mismatch' });
}
