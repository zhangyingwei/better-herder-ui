import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { TeamMemberView, TeamView } from '../../shared/types';
import { useIsMobile } from '../modal';
import { Icon, Popover } from '../ui';
import {
  isMemberBound,
  teamCapsuleSummary,
  teamCounts,
  teamFilterCounts,
  teamGroups,
  teamMemberMeta,
  teamMemberStatus,
  visibleTeamGroups,
  type TeamFilter,
  type TeamMemberStatus,
} from '../team-capsule';
import './team-capsule.css';

export interface TeamCapsuleProps {
  team: TeamView;
  onOpenMember: (key: string) => void;
  /** A member row that cannot be bound still explains itself; the parent owns
   * the app-wide error surface so the explanation does not disappear with the
   * overlay. */
  onUnavailable: (message: string) => void;
}

export interface TeamCapsuleBodyProps {
  team: TeamView;
  mobile: boolean;
  onOpenMember: (key: string) => void;
  onUnavailable: (message: string) => void;
}

const FILTERS: Array<{ key: TeamFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'attention', label: '待处理' },
  { key: 'submitted', label: '待验收' },
  { key: 'accepted', label: '待关闭' },
  { key: 'closed', label: '已结束' },
];

function summaryText(team: TeamView): string {
  const counts = teamCounts(team);
  const parts = teamCapsuleSummary(counts).map(item => `${item.value} ${item.label}`);
  return [`${counts.total} 名成员`, ...parts].join(' · ');
}

function statusReason(member: TeamMemberView, status: TeamMemberStatus): string {
  if (status.key === 'unbound') return member.reason ?? '没有可绑定的原生会话';
  return member.reason ?? '';
}

function toneFor(member: TeamMemberView, teamClosed: boolean): TeamMemberStatus['key'] {
  return teamMemberStatus(member, teamClosed).key;
}

function CapsuleAvatar({ member, closed }: { member: TeamMemberView; closed: boolean }) {
  return <span className={`team-cap-ava is-${toneFor(member, closed)}`} aria-hidden="true">{member.name.slice(0, 1)}</span>;
}

/**
 * The lead conversation's team capsule, sitting directly above the composer.
 * It is a summary, not a second roster: the overlay owns the full grouped list,
 * and every readable row still delegates to the one member surface in the rail.
 */
export function TeamCapsule({ team, onOpenMember, onUnavailable }: TeamCapsuleProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const mobile = useIsMobile();
  const counts = useMemo(() => teamCounts(team), [team]);
  const summary = useMemo(() => teamCapsuleSummary(counts), [counts]);
  const avatars = useMemo(() => {
    const rank: Record<string, number> = { blocked: 0, failed: 0, rework: 0, running: 1, submitted: 2, accepted: 2, closed: 3, unknown: 4, unbound: 5 };
    return [...team.members]
      .filter(isMemberBound)
      .sort((left, right) => rank[teamMemberStatus(left, team.closed).key] - rank[teamMemberStatus(right, team.closed).key])
      .slice(0, 3);
  }, [team.members, team.closed]);
  const label = team.closed
    ? `团队：${team.title ?? team.runId}，已关闭，只读，共 ${counts.total} 名成员。${open ? '收起' : '展开'}团队名册`
    : `团队：${team.title ?? team.runId}，共 ${counts.total} 名成员，${summary.map(item => `${item.value} ${item.label}`).join('，')}。${open ? '收起' : '展开'}团队名册`;

  return <div className="team-capsule-slot" data-team-ui>
    <button
      ref={anchorRef}
      type="button"
      className={`team-capsule${team.closed ? ' is-closed' : ''}${counts.attention ? ' has-attention' : ''}`}
      aria-label={label}
      aria-expanded={open}
      aria-haspopup="dialog"
      title={open ? '收起团队名册' : '查看团队成员'}
      onClick={() => setOpen(value => !value)}
    >
      {avatars.length > 0 && <span className="team-cap-stack" aria-hidden="true">
        {avatars.map(member => <CapsuleAvatar key={member.key} member={member} closed={team.closed} />)}
      </span>}
      <span className="team-cap-kicker">团队</span>
      <span className="team-cap-total">{counts.total}</span>
      {team.closed
        ? <span className="team-cap-closed"><span className="team-cap-sep" aria-hidden="true">·</span><Icon name="lock" size={10} />已关闭</span>
        : summary.map(item => <span className={`team-cap-item is-${item.key}`} key={item.key}>
          <span className="team-cap-sep" aria-hidden="true">·</span>
          <b>{item.value}</b> {item.label}
        </span>)}
      {team.ambiguous && <span className="team-cap-ambiguous" title="同一 lead 会话记录了多个未关闭的团队，只显示最新一个">多团队</span>}
      <Icon name={open ? 'chevron-down' : 'chevron'} size={11} className="team-cap-caret" />
    </button>

    <Popover
      open={open}
      onClose={() => setOpen(false)}
      title="团队"
      className="team-capsule-overlay"
      anchor={anchorRef.current}
      align="start"
      placement="above"
      width={360}
      gap={8}
      minSpace={180}
      navAction={mobile ? 'cancel' : 'close'}
      initialFocus={mobile ? 'self' : 'input'}
      draggable={mobile}
      data-team-popover
    >
      <TeamCapsuleBody
        team={team}
        mobile={mobile}
        onOpenMember={key => {
          setOpen(false);
          onOpenMember(key);
        }}
        onUnavailable={onUnavailable}
      />
    </Popover>
  </div>;
}

/**
 * The overlay body is exported for static rendering tests and for the app's
 * own future surfaces. It owns triage state only; opening a member is a prop.
 */
export function TeamCapsuleBody({ team, mobile, onOpenMember, onUnavailable }: TeamCapsuleBodyProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TeamFilter>('all');
  const [endedOpen, setEndedOpen] = useState(() => team.members.length <= 20);
  const [scroll, setScroll] = useState({ scrollable: false, atBottom: true });
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const now = Date.now();
  const groups = useMemo(() => teamGroups(team), [team]);
  const filterCounts = useMemo(() => teamFilterCounts(groups), [groups]);
  const visible = useMemo(() => visibleTeamGroups(groups, filter, query), [groups, filter, query]);
  const matches = visible.reduce((total, group) => total + group.members.length, 0);
  const searching = query.trim().length > 0;
  const forcedEnded = filter === 'closed' || searching;

  const syncScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const scrollable = list.scrollHeight > list.clientHeight + 1;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= 2;
    setScroll(previous => previous.scrollable === scrollable && previous.atBottom === atBottom ? previous : { scrollable, atBottom });
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(syncScroll);
    return () => cancelAnimationFrame(frame);
  }, [syncScroll, query, filter, endedOpen, team.runId, team.members.length]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query, filter]);

  function openMember(member: TeamMemberView) {
    if (team.closed) { onUnavailable('团队已关闭，无法打开成员会话'); return; }
    if (isMemberBound(member)) { onOpenMember(member.key); return; }
    onUnavailable(statusReason(member, teamMemberStatus(member, team.closed)));
  }

  return <div className="team-pop" data-team-popover>
    <div className="team-pop-summary">
      <div className="team-pop-title-row">
        <span className="team-pop-title" title={team.title ?? team.runId}>{team.title ?? team.runId}</span>
        {team.ambiguous && <span className="team-pop-flag" title="同一 lead 会话记录了多个未关闭的团队，只显示最新一个">多团队</span>}
      </div>
      <p className="team-pop-counts">{summaryText(team)}</p>
    </div>

    {team.closed && <div className="team-pop-closed" role="status"><Icon name="lock" size={12} />团队已关闭 · 仅可查看状态</div>}

    <div className="team-search" role="search">
      <Icon name="search" size={13} className="team-search-icon" />
      <input
        ref={searchRef}
        type="search"
        value={query}
        placeholder="搜索成员或角色"
        aria-label="搜索团队成员"
        autoComplete="off"
        spellCheck={false}
        onChange={event => setQuery(event.target.value)}
      />
      {searching && <button type="button" className="team-search-clear" aria-label="清除搜索" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>
        <Icon name="close" size={12} />
      </button>}
      {searching && <span className="team-search-count" role="status">{matches} 名</span>}
    </div>

    <div className="team-filters" role="group" aria-label="筛选团队成员">
      {FILTERS.map(item => {
        const count = filterCounts[item.key];
        return <button
          key={item.key}
          type="button"
          className="team-filter"
          aria-pressed={filter === item.key}
          disabled={count === 0 && filter !== item.key}
          onClick={() => setFilter(item.key)}
        >
          {item.label}<span>{count}</span>
        </button>;
      })}
    </div>

    <div className={`team-list-wrap${scroll.scrollable ? ' is-scrollable' : ''}${scroll.atBottom ? ' is-at-bottom' : ''}`}>
      <div className="team-list" ref={listRef} id={listId} onScroll={syncScroll} aria-label="团队成员">
        {visible.length === 0 && <p className="team-empty" role="status">没有找到成员</p>}
        {visible.map(group => {
          const collapsible = group.key === 'closed' && !forcedEnded;
          const expanded = collapsible ? endedOpen : true;
          const groupId = `${listId}-${group.key}`;
          const header = <><span className="team-group-label">{group.label}</span><span className="team-group-count">{group.members.length}</span></>;
          return <section className="team-group" data-group={group.key} key={group.key}>
            {collapsible
              ? <button type="button" className="team-group-head is-toggle" aria-expanded={expanded} aria-controls={groupId} onClick={() => setEndedOpen(value => !value)}>
                {header}<Icon name={expanded ? 'chevron-down' : 'chevron'} size={11} />
              </button>
              : <div className="team-group-head">{header}</div>}
            <div className="team-rows" id={groupId} hidden={!expanded}>
              {group.members.map(member => {
                const status = teamMemberStatus(member, team.closed);
                const bound = isMemberBound(member);
                const openable = bound && !team.closed;
                const meta = teamMemberMeta(member, now, team.closed);
                const reason = statusReason(member, status);
                const subtitle = status.key === 'unbound' || status.key === 'failed' ? (reason || member.role || '没有可绑定的原生会话') : (member.role ?? '成员会话');
                const closedReason = team.closed ? '团队已关闭，无法打开成员会话' : reason;
                const aria = [member.name, member.role, status.label, meta, openable ? '' : `不可打开：${closedReason}`].filter(Boolean).join('，');
                return <button
                  type="button"
                  key={member.key}
                  className={`team-row is-${status.key}`}
                  data-member={member.key}
                  data-state={status.key}
                  aria-label={aria}
                  title={openable ? `打开 ${member.name} 的成员会话` : closedReason}
                  onClick={() => openMember(member)}
                >
                  <span className={`team-row-ava is-${status.key}`} aria-hidden="true">{member.name.slice(0, 1)}</span>
                  <span className="team-row-main">
                    <span className="team-row-title">
                      <strong>{member.name}</strong>
                      {member.level && <span className="team-row-level">{member.level}</span>}
                    </span>
                    <span className="team-row-sub" title={subtitle}>{subtitle}</span>
                  </span>
                  <span className="team-row-side">
                    <span className={`team-row-status is-${status.key}`}><i aria-hidden="true" />{status.label}</span>
                    {meta && <span className="team-row-meta" title={meta}>{meta}</span>}
                    {!openable && <span className="team-row-lock" aria-hidden="true"><Icon name="lock" size={10} /></span>}
                  </span>
                  {openable && <Icon name="chevron" size={12} className="team-row-caret" />}
                </button>;
              })}
            </div>
          </section>;
        })}
      </div>
      <div className="team-list-fade" aria-hidden="true" />
    </div>
    {mobile && <span className="team-sheet-hint">点成员会打开它的原生会话</span>}
  </div>;
}
