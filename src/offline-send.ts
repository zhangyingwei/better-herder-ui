export interface DraftLike {
  text: string;
  contexts: string[];
}

/** A retry is only safe while the user has not changed what was queued. */
export function sameDraft(a: DraftLike | null | undefined, b: DraftLike | null | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.text !== b.text || a.contexts.length !== b.contexts.length) return false;
  return a.contexts.every((context, index) => context === b.contexts[index]);
}

/**
 * HTTP errors arrive as ApiError; a dropped LAN/VPN connection surfaces as a
 * TypeError from fetch. Only the latter should enter the offline retry queue.
 */
export function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  // api() turns an AbortController timeout into a typed error: the request may have reached
  // the server, so it belongs in the same idempotent retry queue as a dropped connection.
  if ((error as { code?: unknown })?.code === 'timeout') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /Failed to fetch|NetworkError|Load failed|network error/i.test(message);
}

/**
 * Typing offline still schedules a draft PATCH, which must fail. The draft is
 * already local and the reconnect effect syncs every draft, so that failure
 * needs no banner; only a server rejection while online is actionable.
 */
export function shouldReportDraftSyncError(error: unknown, online: boolean): boolean {
  return online && !isNetworkError(error);
}
