export type NoticeTone = 'success' | 'info' | 'progress' | 'error';

export interface NoticeInput {
  /** Notices sharing a key replace each other, so a running task can turn into its result. */
  key?: string;
  tone: NoticeTone;
  message: string;
}

export interface Notice {
  id: string;
  key: string;
  tone: NoticeTone;
  message: string;
  updatedAt: number;
  /** Bumped when a key is reused, so the card remounts and screen readers re-announce it. */
  revision: number;
}

export const NOTICE_STORE_LIMIT = 5;
export const DESKTOP_VISIBLE = 3;
export const MOBILE_VISIBLE = 2;
const CONFIRMATION_MS = 3500;

export function noticeKey(input: NoticeInput): string {
  return input.key ?? `${input.tone}:${input.message}`;
}

/** Confirmations fade on their own; ongoing work and failures wait for a result or a dismissal. */
export function noticeLifetime(tone: NoticeTone): number | null {
  return tone === 'success' || tone === 'info' ? CONFIRMATION_MS : null;
}

export function addNotice(list: Notice[], input: NoticeInput, now: number): Notice[] {
  const key = noticeKey(input);
  const existing = list.find(notice => notice.key === key);
  const next = existing
    ? list.map(notice => notice.key === key
      ? { ...notice, tone: input.tone, message: input.message, updatedAt: now, revision: notice.revision + 1 }
      : notice)
    : [{ id: key, key, tone: input.tone, message: input.message, updatedAt: now, revision: 0 }, ...list];
  return trim(next);
}

export function dismissNotice(list: Notice[], id: string): Notice[] {
  return list.filter(notice => notice.id !== id);
}

export function resolveKey(list: Notice[], key: string): Notice[] {
  return list.filter(notice => notice.key !== key);
}

/** Newest first. Phones have room for two, and an error always keeps its place. */
export function visibleNotices(list: Notice[], mobile: boolean): Notice[] {
  if (!mobile) return list.slice(0, DESKTOP_VISIBLE);
  const errors = list.filter(notice => notice.tone === 'error').slice(0, MOBILE_VISIBLE);
  const rest = list.filter(notice => notice.tone !== 'error').slice(0, MOBILE_VISIBLE - errors.length);
  return [...errors, ...rest].sort((a, b) => b.updatedAt - a.updatedAt);
}

function trim(list: Notice[]): Notice[] {
  if (list.length <= NOTICE_STORE_LIMIT) return list;
  const next = [...list];
  while (next.length > NOTICE_STORE_LIMIT) {
    let index = lastIndexWhere(next, notice => notice.tone === 'success' || notice.tone === 'info');
    if (index < 0) index = lastIndexWhere(next, notice => notice.tone === 'progress');
    // Never drop the notice the user just triggered; give up the oldest failure instead.
    if (index <= 0) index = next.length - 1;
    next.splice(index, 1);
  }
  return next;
}

function lastIndexWhere(list: Notice[], predicate: (notice: Notice) => boolean): number {
  for (let index = list.length - 1; index >= 0; index -= 1) if (predicate(list[index])) return index;
  return -1;
}
