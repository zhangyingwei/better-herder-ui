export type ShareOutcome = 'shared' | 'cancelled' | 'unavailable';

export function canShare(navigatorLike: Partial<Navigator> = navigator): boolean {
  return typeof (navigatorLike as Navigator).share === 'function';
}

/**
 * Web Share is a user-gesture API and may reject because the user closed the
 * sheet. Treat that as a normal outcome, not an error the UI should report.
 */
export async function shareText(
  data: { title?: string; text: string },
  navigatorLike: Partial<Navigator> = navigator,
): Promise<ShareOutcome> {
  const share = (navigatorLike as Navigator).share;
  if (typeof share !== 'function') return 'unavailable';
  try {
    await share.call(navigatorLike, data);
    return 'shared';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    throw error;
  }
}
