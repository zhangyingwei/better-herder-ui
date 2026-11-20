import type { TeamMemberState, TeamView } from '../../shared/types';
import { formatDuration } from '../activity';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { AgentMark } from './AgentMark';
import './team-roster.css';

const STATE_TEXT: Record<TeamMemberState, string> = {
  running: '进行中',
  submitted: '已提交（等待验收）',
  failed: '失败',
  closed: '已结束',
  unknown: '未知',
};

function elapsed(startedAt?: string, endedAt?: string): string {
  if (!startedAt) return '';
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return '';
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  if (!Number.isFinite(end)) return '';
  return formatDuration(Math.max(0, (end - start) / 1000));
}

/**
 * The lead conversation's team strip. It is a shortcut into a member's native
 * conversation, not a second roster: members weeco cannot bind to a live
 * session stay visible but disabled, with the reason attached.
 *
 * One 32–44px row: summary first, member chips scroll horizontally on overflow.
 */
export function TeamRoster({ team, onOpenMember }: { team: TeamView; onOpenMember: (key: string) => void }) {
  const running = team.members.filter(member => member.state === 'running').length;
  const starts = team.members.map(member => member.startedAt).filter(Boolean).map(value => Date.parse(value!)).filter(Number.isFinite);
  const minStart = starts.length ? new Date(Math.min(...starts)).toISOString() : '';
  // A live clock belongs only to a team that still has a running member. Once
  // every member stopped, "已运行" would keep counting time nobody worked; use
  // the weeco-accepted ends instead. "Last activity" is an attempt start, not an
  // end, so a team with any unaccepted member shows no total rather than a
  // shorter-than-real duration.
  const ends = team.members.map(member => member.endedAt).filter((value): value is string => Boolean(value)).map(value => Date.parse(value)).filter(Number.isFinite);
  const allTerminal = team.members.length > 0 && running === 0;
  const total = minStart && running > 0
    ? { label: '已运行', value: elapsed(minStart) }
    : minStart && allTerminal && ends.length === team.members.length
      ? { label: '总用时', value: elapsed(minStart, new Date(Math.max(...ends)).toISOString()) }
      : null;
  return <section className={`team-roster${team.closed ? ' is-closed' : ''}`} aria-label="weeco 团队">
    <div className="team-roster-row">
      <span className="team-roster-kicker">团队</span>
      <span className="team-roster-title" title={team.title ?? team.runId}>{team.title ?? team.runId}</span>
      <span className="team-roster-meta">{running}/{team.members.length} 进行中{total ? ` · ${total.label} ${total.value}` : ''}</span>
      {team.ambiguous && <span className="team-roster-warning" title="同一 lead 会话记录了多个未关闭的团队，只显示最新的一个">多团队</span>}
      <ul className="team-roster-members" aria-label="团队成员">
        {team.members.map(member => {
          const available = member.canRead && Boolean(member.agentId);
          const reason = available ? undefined : member.reason ?? '没有可绑定的原生会话';
          const label = [member.kind ? KIND_LABELS[member.kind] : undefined, member.role, STATE_TEXT[member.state], member.turn !== undefined ? `第 ${member.turn} 轮` : undefined, member.status ? STATUS_TEXT[member.status] : ''].filter(Boolean).join('，');
          return <li key={member.key}>
            <button
              type="button"
              className={`team-member is-${member.state}${available ? '' : ' is-unavailable'}`}
              aria-label={`${member.name}，${label}${reason ? `，不可打开：${reason}` : ''}`}
              aria-disabled={!available}
              title={reason ?? `打开 ${member.name} 的会话`}
              onClick={() => { if (available) onOpenMember(member.key); }}
            >
              <span className="team-member-mark" aria-hidden="true">{member.kind ? <AgentMark kind={member.kind} size={13} /> : <i />}</span>
              <span className="team-member-name">{member.name}</span>
              {member.level && <span className="team-member-chip">{member.level}</span>}
              <span className={`team-member-state is-${member.state}`}>{STATE_TEXT[member.state]}</span>
              {!available && <span className="team-member-lock">未绑定</span>}
            </button>
          </li>;
        })}
      </ul>
    </div>
  </section>;
}
