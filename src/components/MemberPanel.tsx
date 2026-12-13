import type { Agent, TeamMemberView, TeamView } from '../../shared/types';
import { formatDuration } from '../activity';
import { Icon } from '../ui';
import { AgentMark } from './AgentMark';
import type { ConversationProps } from './Conversation';
import Conversation from './Conversation';
import './member-panel.css';

export interface MemberPanelProps {
  team: TeamView;
  member: TeamMemberView;
  /** The member's own Agent; only present when identity === 'session'. */
  agent?: Agent;
  /** Data and actions already filtered to the member's agent/panel by App. */
  conversation: ConversationProps;
  mobile: boolean;
  onExit: () => void;
}

type MemberTone = 'running' | 'waiting' | 'submitted' | 'accepted' | 'rework' | 'failed' | 'closed' | 'unknown';

/** One derived status: the weeco protocol state first, live terminal state second.
 * `submitted` never collapses into "done" — the member has reported, not been accepted.
 * A matching acceptance verdict is separate from the workflow state: pass still
 * needs close, and fail needs rework. */
function memberStatus(member: TeamMemberView, agent?: Agent): { text: string; tone: MemberTone } {
  if (member.state === 'submitted' && member.acceptance === 'pass') return { text: '已验收（等待关闭）', tone: 'accepted' };
  if (member.state === 'submitted' && member.acceptance === 'fail') return { text: '验收未通过（待返工）', tone: 'rework' };
  if (member.state === 'submitted') return { text: '已提交（等待验收）', tone: 'submitted' };
  if (member.state === 'failed') return { text: '运行失败', tone: 'failed' };
  if (member.state === 'closed') return { text: '已结束', tone: 'closed' };
  if (member.state === 'running') {
    const kind = agent?.pendingInput?.kind;
    if (kind === 'approval' || kind === 'trust') return { text: '等待审批', tone: 'waiting' };
    if (kind === 'question') return { text: '等待回答', tone: 'waiting' };
    if (kind === 'terminal') return { text: '等待处理', tone: 'waiting' };
    const live = agent?.status ?? member.status;
    if (live === 'queued') return { text: '等待中', tone: 'waiting' };
    if (live === 'error') return { text: '出错', tone: 'failed' };
    return { text: '进行中', tone: 'running' };
  }
  return { text: '状态未知', tone: 'unknown' };
}

/** No `closed:false` guessing and no live clocks: a duration needs a start and a
 * defensible end. A running member measures to now; anything finished without an
 * accepted end shows nothing rather than a fabricated number. `lastActivityAt`
 * records an attempt start, not an end, so it is never used here. */
function memberDuration(member: TeamMemberView): { label: string; value: string } | null {
  if (!member.startedAt) return null;
  const start = Date.parse(member.startedAt);
  if (!Number.isFinite(start)) return null;
  if (member.state !== 'running' && !member.endedAt) return null;
  const end = member.endedAt ? Date.parse(member.endedAt) : Date.now();
  if (!Number.isFinite(end)) return null;
  const value = formatDuration(Math.max(0, (end - start) / 1000));
  return value ? { label: member.endedAt ? '用时' : '已运行', value } : null;
}

/**
 * The right rail's member conversation. It owns only the member context and the
 * fixed header; the body is the same `Conversation` the main column mounts, so
 * sending, queueing, retrying, stopping, answering, attachments and file links
 * keep one implementation. Without a verified member session the panel degrades
 * to status-only and renders no composer at all.
 */
export function MemberPanel(props: MemberPanelProps) {
  const { team, member, agent, conversation, mobile, onExit } = props;
  const readable = Boolean(agent && member.canRead);
  const status = memberStatus(member, agent);
  const duration = memberDuration(member);
  const teamName = team.title ?? team.runId;
  const reason = member.reason ?? (agent ? '成员的会话身份尚未验证。' : '成员的 Agent 当前不在线。');
  const backLabel = `返回团队：${teamName}`;

  return <section className={`member-panel${mobile ? ' is-mobile' : ''}`} aria-label={`与 ${member.name} 的成员会话`}>
    <header className="member-panel-head">
      <button type="button" className="member-panel-back" title={backLabel} aria-label={backLabel} onClick={onExit}>
        <Icon name="back" size={mobile ? 18 : 15} />
        <span>团队</span>
      </button>
      <div className="member-panel-identity">
        <span className="member-panel-mark" aria-hidden="true"><AgentMark kind={member.kind ?? agent?.kind ?? 'omp'} size={mobile ? 18 : 16} /></span>
        <div className="member-panel-copy">
          <div className="member-panel-title-row">
            <h2 className="member-panel-title">
              <span className="member-panel-kicker">成员会话</span>
              <span className="member-panel-sep" aria-hidden="true">·</span>
              <span className="member-panel-name" title={member.name}>{member.name}</span>
            </h2>
            {member.level && <span className="member-panel-chip is-level">{member.level}</span>}
            {duration && <span className="member-panel-time" title={`${duration.label} ${duration.value}`}><Icon name="clock" size={11} />{duration.value}</span>}
          </div>
          <p className="member-panel-meta">
            <span className={`member-panel-status is-${status.tone}`}><i aria-hidden="true" />{status.text}</span>
            {member.role && <span className="member-panel-role" title={member.role}>{member.role}</span>}
            {member.turn !== undefined && <span className="member-panel-chip">第 {member.turn} 轮</span>}
          </p>
        </div>
      </div>
    </header>
    <div className="member-panel-body">
      {readable
        ? <Conversation {...conversation} />
        : <div className="member-panel-fallback" role="status">
          <div className="member-panel-fallback-card">
            <span className="member-panel-fallback-mark" aria-hidden="true"><AgentMark kind={member.kind ?? 'omp'} size={28} /></span>
            <h3>{member.name}</h3>
            {member.role && <p className="member-panel-fallback-role">{member.role}</p>}
            <span className={`member-panel-status is-${status.tone}`}><i aria-hidden="true" />{status.text}</span>
            <p className="member-panel-reason">{reason}</p>
            <p className="member-panel-hint">只能查看状态，不能打开对话。</p>
          </div>
        </div>}
    </div>
  </section>;
}
