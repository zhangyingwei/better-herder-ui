import type { ArchivedProject } from '../shared/types';

/** New archive records count workspaces in `sessionCount`; old ones only have the legacy `sessions`. */
export function archivedSessionCount(item: Pick<ArchivedProject, 'sessions' | 'sessionCount'>): number {
  return item.sessionCount ?? item.sessions;
}

/** Archive rows need a rough age only; the section title already says these are archived. */
export function archiveAgeLabel(archivedAt: string, now = Date.now()) {
  const at = Date.parse(archivedAt);
  if (!Number.isFinite(at)) return '';
  const days = Math.max(0, Math.floor((now - at) / 86_400_000));
  if (days < 1) return '今天';
  if (days < 7) return `${days} 天前`;
  // Weeks stop being readable once the count leaves the first month.
  if (days < 35) return `${Math.floor(days / 7)} 周前`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? '' : `${date.getFullYear()} 年 `}${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** One quiet metadata line: age, sessions, and the worktrees that will reopen with it. */
export function archiveMeta(item: ArchivedProject, now = Date.now()) {
  return [
    archiveAgeLabel(item.archivedAt, now),
    `${archivedSessionCount(item)} 个工作区`,
    // Keep "1 个 Worktree" together: a wrapped line should never split a count from its noun.
    item.worktrees.length > 0 ? `${item.worktrees.length} 个 Worktree` : '',
  ].filter(Boolean).join(' · ');
}

export interface RestoreOutcomeNotice {
  tone: 'info' | 'error';
  text: string;
}

/**
 * A restore can recreate empty sessions and can fail on individual checkouts.
 * Both are consequences the user must see, but neither is the original
 * conversation coming back, so the wording never says "restored".
 */
export function restoreOutcomeNotice(input: {
  createdSessions?: number;
  failedCheckouts?: { path: string; error: string }[];
}): RestoreOutcomeNotice | undefined {
  const created = input.createdSessions ?? 0;
  const failed = input.failedCheckouts ?? [];
  if (created <= 0 && failed.length === 0) return undefined;
  const parts: string[] = [];
  if (created > 0) parts.push(`已补建 ${created} 个空工作区；不会恢复原 Agent 对话。`);
  if (failed.length > 0) {
    const detail = failed
      .map(item => `${item.path}：${item.error || '未知错误'}`)
      .join('；');
    parts.push(`${failed.length} 个 checkout 未能补建：${detail}。`);
  }
  return { tone: failed.length > 0 ? 'error' : 'info', text: parts.join(' ') };
}
