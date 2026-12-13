import type { TeamMemberView, TeamView } from '../shared/types';
import { formatDuration } from './activity';

/** One derived state per member. The weeco protocol state wins; a blocked live
 * Agent is surfaced as attention even when its workflow state still says
 * running, because nothing moves until a person answers it. */
export type TeamMemberTone = 'running' | 'blocked' | 'failed' | 'submitted' | 'accepted' | 'rework' | 'closed' | 'unknown' | 'unbound';
export type TeamGroupKey = 'attention' | 'running' | 'submitted' | 'accepted' | 'closed' | 'unknown' | 'unbound';
export type TeamFilter = 'all' | 'attention' | 'submitted' | 'accepted' | 'closed';

export interface TeamMemberStatus {
  key: TeamMemberTone;
  label: string;
  group: TeamGroupKey;
}

export interface TeamGroup {
  key: TeamGroupKey;
  label: string;
  members: TeamMemberView[];
}

export interface TeamCounts {
  total: number;
  active: number;
  blocked: number;
  failed: number;
  submitted: number;
  accepted: number;
  rework: number;
  closed: number;
  unknown: number;
  unbound: number;
  attention: number;
}

export interface TeamMemberDuration {
  label: '已运行' | '用时';
  value: string;
}

const GROUP_LABEL: Record<TeamGroupKey, string> = {
  attention: '需要你处理',
  running: '进行中',
  submitted: '已提交 · 等待验收',
  accepted: '已验收 · 等待关闭',
  closed: '已结束',
  unknown: '状态未知',
  unbound: '未绑定',
};

const GROUP_ORDER: TeamGroupKey[] = ['attention', 'running', 'submitted', 'accepted', 'closed', 'unknown', 'unbound'];

/** Only a proved native session is readable. A pane id is not identity. */
export function isMemberBound(member: TeamMemberView): boolean {
  return member.identity === 'session' && member.canRead && Boolean(member.agentId);
}

export function teamMemberStatus(member: TeamMemberView, teamClosed = false): TeamMemberStatus {
  const bound = isMemberBound(member);
  if (teamClosed) {
    return bound
      ? { key: 'closed', label: '已结束', group: 'closed' }
      : { key: 'unbound', label: '未绑定', group: 'unbound' };
  }
  // A failure stays visible even when its session is gone: it is still the
  // thing the lead has to act on, and the row explains why it cannot open.
  if (member.state === 'failed') return { key: 'failed', label: '运行失败', group: 'attention' };
  if (!bound) return { key: 'unbound', label: '未绑定', group: 'unbound' };
  if (member.blocked) return { key: 'blocked', label: '等待你处理', group: 'attention' };
  if (member.state === 'submitted' && member.acceptance === 'pass') return { key: 'accepted', label: '已验收（等待关闭）', group: 'accepted' };
  if (member.state === 'submitted' && member.acceptance === 'fail') return { key: 'rework', label: '验收未通过（待返工）', group: 'attention' };
  if (member.state === 'submitted') return { key: 'submitted', label: '已提交（等待验收）', group: 'submitted' };
  if (member.state === 'running') return { key: 'running', label: '进行中', group: 'running' };
  if (member.state === 'closed') return { key: 'closed', label: '已结束', group: 'closed' };
  return { key: 'unknown', label: '状态未知', group: 'unknown' };
}

/** Partition, not filter-by-filter: every member lands in exactly one group, so
 * the capsule counts add up to the roster size. */
export function teamGroups(team: TeamView): TeamGroup[] {
  const buckets = new Map<TeamGroupKey, TeamMemberView[]>();
  for (const member of team.members) {
    const { group } = teamMemberStatus(member, team.closed);
    const list = buckets.get(group) ?? [];
    list.push(member);
    buckets.set(group, list);
  }
  return GROUP_ORDER
    .map(key => ({ key, label: GROUP_LABEL[key], members: buckets.get(key) ?? [] }))
    .filter(group => group.members.length > 0);
}

export function teamCounts(team: TeamView): TeamCounts {
  const counts: TeamCounts = {
    total: team.members.length,
    active: 0,
    blocked: 0,
    failed: 0,
    submitted: 0,
    accepted: 0,
    rework: 0,
    closed: 0,
    unknown: 0,
    unbound: 0,
    attention: 0,
  };
  for (const member of team.members) {
    const status = teamMemberStatus(member, team.closed);
    if (status.key === 'blocked') { counts.blocked += 1; counts.attention += 1; }
    else if (status.key === 'failed') { counts.failed += 1; counts.attention += 1; }
    else if (status.key === 'rework') { counts.rework += 1; counts.attention += 1; }
    else if (status.key === 'running') counts.active += 1;
    else if (status.key === 'submitted') counts.submitted += 1;
    else if (status.key === 'accepted') counts.accepted += 1;
    else if (status.key === 'closed') counts.closed += 1;
    else if (status.key === 'unbound') counts.unbound += 1;
    else counts.unknown += 1;
  }
  return counts;
}

/** A start without a defensible end is not a duration. Closed teams and
 * finished members never get a now-based clock. */
export function teamMemberDuration(member: TeamMemberView, now = Date.now(), teamClosed = false): TeamMemberDuration | null {
  if (!member.startedAt) return null;
  const start = Date.parse(member.startedAt);
  if (!Number.isFinite(start)) return null;
  const running = member.state === 'running' && !teamClosed;
  if (!running && !member.endedAt) return null;
  const end = member.endedAt ? Date.parse(member.endedAt) : now;
  if (!Number.isFinite(end)) return null;
  const value = formatDuration(Math.max(0, (end - start) / 1000));
  if (!value) return null;
  return { label: member.endedAt ? '用时' : '已运行', value };
}

export function teamMemberMeta(member: TeamMemberView, now = Date.now(), teamClosed = false): string {
  const parts: string[] = [];
  if (member.turn !== undefined) parts.push(`第 ${member.turn} 轮`);
  const duration = teamMemberDuration(member, now, teamClosed);
  if (duration) parts.push(`${duration.label} ${duration.value}`);
  if (member.attempts !== undefined && member.attempts > 1) parts.push(`第 ${member.attempts} 次尝试`);
  return parts.join(' · ');
}

export function memberMatches(member: TeamMemberView, rawQuery: string): boolean {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return true;
  return `${member.name} ${member.role ?? ''} ${member.key}`.toLocaleLowerCase().includes(query);
}

/** `filter` is a triage lens, not a second roster: all still includes running,
 * closed and unbound members. A search overrides the ended-group collapse. */
export function visibleTeamGroups(groups: TeamGroup[], filter: TeamFilter, query: string): TeamGroup[] {
  return groups
    .filter(group => filter === 'all' || group.key === filter)
    .map(group => ({ ...group, members: group.members.filter(member => memberMatches(member, query)) }))
    .filter(group => group.members.length > 0);
}

export function teamFilterCounts(groups: TeamGroup[]): Record<TeamFilter, number> {
  const count = (key: TeamGroupKey) => groups.find(group => group.key === key)?.members.length ?? 0;
  return {
    all: groups.reduce((total, group) => total + group.members.length, 0),
    attention: count('attention'),
    submitted: count('submitted'),
    accepted: count('accepted'),
    closed: count('closed'),
  };
}

export function teamCapsuleSummary(counts: TeamCounts): Array<{ key: string; value: number; label: string }> {
  const items: Array<{ key: string; value: number; label: string }> = [];
  if (counts.active) items.push({ key: 'active', value: counts.active, label: '进行中' });
  if (counts.blocked) items.push({ key: 'blocked', value: counts.blocked, label: '待处理' });
  if (counts.failed) items.push({ key: 'failed', value: counts.failed, label: '失败' });
  if (counts.submitted) items.push({ key: 'submitted', value: counts.submitted, label: '待验收' });
  if (counts.accepted) items.push({ key: 'accepted', value: counts.accepted, label: '待关闭' });
  if (!items.length) {
    if (counts.closed) items.push({ key: 'closed', value: counts.closed, label: '已结束' });
    if (counts.unbound) items.push({ key: 'unbound', value: counts.unbound, label: '未绑定' });
  }
  return items;
}
