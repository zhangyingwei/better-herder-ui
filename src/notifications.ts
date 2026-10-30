/** Inline notices still show success, progress and info; the top banner is reserved for failures. */
export type NoticeTone = 'success' | 'info' | 'progress' | 'error';

/** A banner interrupts whatever the user is doing, so only failures may raise one. */
export interface NoticeInput {
  /** Notices sharing a key replace each other instead of stacking. */
  key?: string;
  message: string;
}

export interface Notice {
  key: string;
  message: string;
  updatedAt: number;
  /** Bumped when a key is reused, so the card remounts and screen readers re-announce it. */
  revision: number;
}

export const NOTICE_STORE_LIMIT = 5;
export const DESKTOP_VISIBLE = 3;
export const MOBILE_VISIBLE = 2;

export function noticeKey(input: NoticeInput): string {
  return input.key ?? input.message;
}

export function addNotice(list: Notice[], input: NoticeInput, now: number): Notice[] {
  const key = noticeKey(input);
  const existing = list.find(notice => notice.key === key);
  const next = existing
    ? list.map(notice => notice.key === key
      ? { ...notice, message: input.message, updatedAt: now, revision: notice.revision + 1 }
      : notice)
    : [{ key, message: input.message, updatedAt: now, revision: 0 }, ...list];
  return next.length > NOTICE_STORE_LIMIT ? next.slice(0, NOTICE_STORE_LIMIT) : next;
}

/** Dismissing by key also clears a notice that a later success was meant to resolve. */
export function dismissNotice(list: Notice[], key: string): Notice[] {
  return list.filter(notice => notice.key !== key);
}

/** Newest first. Phones have room for two, desktop for three. */
export function visibleNotices(list: Notice[], mobile: boolean): Notice[] {
  return list.slice(0, mobile ? MOBILE_VISIBLE : DESKTOP_VISIBLE);
}
