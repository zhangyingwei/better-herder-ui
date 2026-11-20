import type { TeamMemberState, TeamView } from '../../shared/types';
import { formatDuration } from '../activity';
import { KIND_LABELS } from '../agent-kind';
import { STATUS_TEXT } from '../status-copy';
import { AgentMark } from './AgentMark';
import './team-roster.css';

const STATE_TEXT: Record<TeamMemberState, string> = {
  running: '进行中',
  submitted: '已提交',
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
 */
export function TeamRoster({ team, onOpenMember }: { team: TeamView; onOpenMember: (key: string) => void }) {
  const running = team.members.filter(member => member.state === 'running').length;
  const starts = team.members.map(member => member.startedAt).filter(Boolean).map(value => Date.parse(value!)).filter(Number.isFinite);
  const total = starts.length ? elapsed(new Date(Math.min(...starts)).toISOString()) : '';
  return <section className={`team-roster${team.closed ? ' is-closed' : ''}`} aria-label="weeco 团队">
    <div className="team-roster-head">
      <span className="team-roster-kicker">weeco 团队</span>
      <span className="team-roster-title" title={team.title ?? team.runId}>{team.title ?? team.runId}</span>
      <span className="team-roster-meta">{running}/{team.members.length} 进行中{total ? ` · 已运行 ${total}` : ''}</span>
      {team.ambiguous && <span className="team-roster-warning" title="同一 lead 会话记录了多个未关闭的团队，只显示最新的一个">存在多个未关闭团队</span>}
    </div>
    <ul className="team-roster-members">
      {team.members.map(member => {
        const available = member.canRead && Boolean(member.agentId);
        const duration = elapsed(member.startedAt, member.endedAt);
        const label = [member.kind ? KIND_LABELS[member.kind] : undefined, member.role, STATE_TEXT[member.state], member.status ? STATUS_TEXT[member.status] : ''].filter(Boolean).join('，');
        return <li key={member.key}>
          <button type="button" className={`team-member is-${member.state}`} aria-label={`${member.name}，${label}`} aria-disabled={!available} title={member.reason ?? (available ? `打开 ${member.name} 的会话` : '成员暂不可用')} onClick={() => { if (available) onOpenMember(member.key); }}>
            <span className="team-member-mark" aria-hidden="true">{member.kind ? <AgentMark kind={member.kind} size={14} /> : <i />}</span>
            <span className="team-member-copy">
              <span className="team-member-line">
                <span className="team-member-name">{member.name}</span>
                <span className={`team-member-state is-${member.state}`}>{STATE_TEXT[member.state]}</span>
                {!available && <span className="team-member-lock" aria-hidden="true">未绑定</span>}
              </span>
              <span className="team-member-sub">
                {member.role && <span className="team-member-role">{member.role}</span>}
                {member.level && <span className="team-member-chip">{member.level}</span>}
                {member.turn !== undefined && <span className="team-member-chip">第 {member.turn} 轮</span>}
                {member.attempts !== undefined && member.attempts > 1 && <span className="team-member-chip">{member.attempts} 次尝试</span>}
                {duration && <span className="team-member-time">{member.endedAt ? '用时' : '已运行'} {duration}</span>}
              </span>
            </span>
          </button>
        </li>;
      })}
    </ul>
    {team.members.some(member => !member.canRead) && <p className="team-roster-note">灰色成员没有可绑定的原生会话（weeco 未记录 session 或 pane 已复用），只显示状态，不能打开对话。</p>}
  </section>;
}
