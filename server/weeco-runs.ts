import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Agent, Panel, Session, TeamMemberIdentity, TeamMemberState, TeamMemberView, TeamView } from '../shared/types.js';
import { isAbsolutePath, samePath } from './native-path.js';

/**
 * `run.json` belongs to weeco, not this workbench: it has no schema version and
 * members can be written by an older build. Parse it defensively and never let
 * a malformed team file break the snapshot or the team endpoint.
 */
interface WeecoAttempt { at?: unknown }
interface WeecoMemberRecord {
  name?: unknown;
  kind?: unknown;
  pane_id?: unknown;
  session?: unknown;
  role?: unknown;
  level?: unknown;
  model?: unknown;
  effort?: unknown;
  state?: unknown;
  turn?: unknown;
  revision?: unknown;
  attempts?: unknown;
  verdict?: unknown;
  accepted_turn?: unknown;
  accepted_revision?: unknown;
  accepted_at?: unknown;
}
interface WeecoRunRecord {
  id?: unknown;
  closed?: unknown;
  lead_pane?: unknown;
  lead_session?: unknown;
  tab_id?: unknown;
  dir?: unknown;
  team_workspace?: unknown;
  members?: unknown;
}

export interface TeamSnapshot {
  agents: Agent[];
  panels: Panel[];
  sessions: Session[];
}

const MEMBER_STATES: Record<Exclude<TeamMemberState, 'unknown'>, true> = {
  running: true,
  submitted: true,
  failed: true,
  closed: true,
};
const RUN_FILE_CACHE_TTL_MS = 2000;
const runCache = new Map<string, { mtimeMs: number; run: WeecoRunRecord | null }>();
let directoryCache: { root: string; at: number; paths: string[] } | null = null;

export function weecoRunsRoot(home = homedir()): string {
  return join(home, '.weeco', 'runs');
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isoValue(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/**
 * A weeco session is a Claude/Codex UUID or an OMP/Pi absolute transcript path.
 * UUIDs are case-insensitive; paths go through the platform's path rule so a
 * Windows workbench does not miss its own team.
 */
export function sameSession(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  if (isAbsolutePath(a) || isAbsolutePath(b)) return a === b || samePath(a, b);
  return a.toLowerCase() === b.toLowerCase();
}

function memberState(value: unknown): TeamMemberState {
  const raw = stringValue(value).toLowerCase();
  return raw && Object.hasOwn(MEMBER_STATES, raw) ? raw as TeamMemberState : 'unknown';
}

async function readRunRecords(root: string): Promise<Array<{ path: string; mtimeMs: number; dir: string; run: WeecoRunRecord }>> {
  const now = Date.now();
  let paths: string[];
  if (directoryCache && directoryCache.root === root && now - directoryCache.at < RUN_FILE_CACHE_TTL_MS) {
    paths = directoryCache.paths;
  } else {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      paths = entries.filter(entry => entry.isDirectory()).map(entry => join(root, entry.name));
    } catch {
      paths = [];
    }
    directoryCache = { root, at: now, paths };
  }
  const records: Array<{ path: string; mtimeMs: number; dir: string; run: WeecoRunRecord }> = [];
  for (const dir of paths) {
    const path = join(dir, 'run.json');
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(path)).mtimeMs;
    } catch {
      continue;
    }
    const cached = runCache.get(path);
    if (cached && cached.mtimeMs === mtimeMs) {
      if (cached.run) records.push({ path, mtimeMs, dir, run: cached.run });
      continue;
    }
    // A team file can be read while weeco rewrites it. Keep the last good parse
    // instead of dropping a live team for one poll.
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as WeecoRunRecord;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      runCache.set(path, { mtimeMs, run: parsed });
      records.push({ path, mtimeMs, dir, run: parsed });
    } catch {
      if (cached?.run) records.push({ path, mtimeMs, dir, run: cached.run });
    }
  }
  return records;
}

function findLeadAgent(snapshot: TeamSnapshot, lead: Agent): Agent | undefined {
  // A subagent can share a pane id with its parent; it is never a team lead.
  if (lead.parentAgentId) return undefined;
  return snapshot.agents.find(agent => agent.id === lead.id && !agent.parentAgentId && agent.panelId === lead.panelId);
}

function chooseRun(records: Array<{ mtimeMs: number; dir: string; run: WeecoRunRecord }>, lead: Agent): { selected: { mtimeMs: number; dir: string; run: WeecoRunRecord }; ambiguous: boolean } | null {
  if (!lead.sessionId) return null;
  const candidates = records.filter(({ run }) => {
    if (run.closed === true) return false;
    if (stringValue(run.lead_pane) !== lead.id) return false;
    if (!sameSession(stringValue(run.lead_session), lead.sessionId)) return false;
    const tabId = stringValue(run.tab_id);
    return !tabId || tabId === lead.panelId;
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  // Identical mtimes cannot name the newest run. Fail closed: showing one of
  // them would let a write land in a team the person did not choose.
  if (candidates.length > 1 && candidates[0].mtimeMs === candidates[1].mtimeMs) return null;
  return { selected: candidates[0], ambiguous: candidates.length > 1 };
}

function memberView(
  key: string,
  member: WeecoMemberRecord,
  snapshot: TeamSnapshot,
  closed: boolean,
): TeamMemberView {
  const session = stringValue(member.session);
  const paneId = stringValue(member.pane_id);
  const kind = stringValue(member.kind);
  const agents = snapshot.agents.filter(agent => !agent.parentAgentId);
  const pane = paneId ? agents.find(agent => agent.id === paneId) : undefined;
  let identity: TeamMemberIdentity = 'none';
  let matched: Agent | undefined;
  if (session) {
    const candidates = agents.filter(agent => agent.sessionId && sameSession(agent.sessionId, session)
      && (!kind || agent.kind === kind));
    if (candidates.length === 1) {
      identity = 'session';
      matched = candidates[0];
    } else if (candidates.length > 1) {
      identity = 'none';
    } else if (pane) {
      identity = 'mismatch';
    }
  } else if (pane) {
    identity = 'pane-only';
  }
  // The pane can explain what the user sees, but it never proves the member's
  // identity: a closed pane id is routinely reused by another Agent.
  const liveAgent = matched ?? pane;
  const state = memberState(member.state);
  const canRead = identity === 'session' && Boolean(matched);
  const blocked = Boolean(liveAgent?.pendingInput) || liveAgent?.status === 'queued';
  const canSend = canRead && !closed && state === 'running' && matched?.inputReady !== false && !liveAgent?.pendingInput && matched?.status !== 'queued';
  const attempts = Array.isArray(member.attempts) ? member.attempts as WeecoAttempt[] : [];
  const startedAt = isoValue(attempts[0]?.at);
  const lastActivityAt = isoValue(attempts[attempts.length - 1]?.at);
  const acceptedAt = isoValue(member.accepted_at);
  const turn = positiveInt(member.turn);
  const revision = positiveInt(member.revision);
  const verdict = stringValue(member.verdict).toLowerCase();
  const acceptedTurn = positiveInt(member.accepted_turn);
  const acceptedRevision = positiveInt(member.accepted_revision);
  // A verdict only describes the current report. A later report or turn makes
  // it stale; the member is waiting for a fresh acceptance again.
  const acceptance = state === 'submitted' && turn !== undefined && turn > 0 && revision !== undefined
    && acceptedTurn === turn && acceptedRevision === revision && (verdict === 'pass' || verdict === 'fail')
    ? verdict
    : undefined;
  let reason: string | undefined;
  if (!canRead) {
    if (!session) reason = 'weeco 未记录这个成员的会话，无法绑定';
    else if (identity === 'mismatch') reason = '成员会话已被另一个窗口占用，已停止绑定';
    else if (identity === 'none') reason = '找不到这个成员的实时 Agent';
  } else if (!canSend) {
    if (closed) reason = '团队已结束';
    else if (state === 'submitted') {
      reason = acceptance === 'pass' ? '成员已验收，等待关闭' : acceptance === 'fail' ? '验收未通过，等待返工' : '成员已提交，等待验收';
    } else if (state === 'failed') reason = '成员运行失败';
    else if (state === 'closed') reason = '成员已结束';
    else if (state !== 'running') reason = '成员状态未知';
    else if (blocked) reason = '成员正在等待审批或回答';
    else if (matched?.inputReady === false) reason = '成员暂时不能接收消息';
  }
  return {
    key,
    name: stringValue(member.name) || key,
    ...(stringValue(member.role) ? { role: stringValue(member.role) } : {}),
    ...(stringValue(member.level) ? { level: stringValue(member.level) } : {}),
    ...(kind ? { kind: kind as Agent['kind'] } : {}),
    ...(stringValue(member.model) ? { model: stringValue(member.model) } : {}),
    ...(stringValue(member.effort) ? { effort: stringValue(member.effort) } : {}),
    state,
    ...(turn !== undefined ? { turn } : {}),
    ...(acceptance ? { acceptance } : {}),
    ...(attempts.length ? { attempts: attempts.length } : {}),
    live: Boolean(liveAgent),
    identity,
    ...(matched ? { agentId: matched.id, panelId: matched.panelId, projectId: snapshot.panels.find(panel => panel.id === matched!.panelId)?.projectId } : {}),
    ...(liveAgent ? { status: liveAgent.status, inputReady: liveAgent.inputReady, blocked } : {}),
    canRead,
    canSend,
    ...(reason ? { reason } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(lastActivityAt ? { lastActivityAt } : {}),
    ...(acceptedAt ? { endedAt: acceptedAt } : {}),
  };
}

/** A write path's proof that this Agent is the member the caller opened. */
export interface MemberClaim {
  runId: string;
  memberKey: string;
  agentId: string;
  panelId: string;
  projectId: string;
  /** The member's native session, compared to the caller's claim. Never sent to clients. */
  session: string;
}

/**
 * Re-read one run.json and bind `memberKey` to the live Agent whose native
 * session it recorded. This is the server-side half of the member surface:
 * a pane id captured a moment ago is not proof, only the session is. Any
 * ambiguity (closed run, dead lead, empty session, reused pane, two matches)
 * returns null and the caller refuses the write.
 */
export async function resolveMemberClaim(
  runId: string,
  memberKey: string,
  snapshot: TeamSnapshot,
  root = weecoRunsRoot(),
): Promise<MemberClaim | null> {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(runId) || runId === '.' || runId === '..') return null;
  if (!memberKey || memberKey.length > 200) return null;
  let run: WeecoRunRecord;
  try {
    const parsed = JSON.parse(await readFile(join(root, runId, 'run.json'), 'utf8')) as WeecoRunRecord;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    run = parsed;
  } catch {
    return null;
  }
  if (run.closed === true) return null;
  const leadPaneId = stringValue(run.lead_pane);
  const leadSession = stringValue(run.lead_session);
  const lead = snapshot.agents.find(agent => agent.id === leadPaneId && !agent.parentAgentId);
  if (!lead || !sameSession(leadSession, lead.sessionId)) return null;
  const members = run.members && typeof run.members === 'object' && !Array.isArray(run.members)
    ? run.members as Record<string, WeecoMemberRecord>
    : {};
  const member = members[memberKey];
  if (!member || typeof member !== 'object' || Array.isArray(member)) return null;
  const session = stringValue(member.session);
  const kind = stringValue(member.kind);
  if (!session) return null;
  const candidates = snapshot.agents.filter(agent => !agent.parentAgentId && agent.sessionId
    && sameSession(agent.sessionId, session) && (!kind || agent.kind === kind));
  if (candidates.length !== 1) return null;
  const live = candidates[0];
  const owner = snapshot.panels.find(panel => panel.id === live.panelId);
  if (!owner) return null;
  return { runId, memberKey, agentId: live.id, panelId: live.panelId, projectId: owner.projectId, session };
}

/** Resolve the open weeco team whose lead is this exact live Agent. */
export async function discoverTeam(lead: Agent, snapshot: TeamSnapshot, root = weecoRunsRoot()): Promise<TeamView | null> {
  const currentLead = findLeadAgent(snapshot, lead);
  if (!currentLead) return null;
  const records = await readRunRecords(root);
  const chosen = chooseRun(records, currentLead);
  if (!chosen) return null;
  const { run, mtimeMs } = chosen.selected;
  const runId = stringValue(run.id) || basename(chosen.selected.dir);
  const membersRecord = run.members && typeof run.members === 'object' && !Array.isArray(run.members)
    ? run.members as Record<string, WeecoMemberRecord>
    : {};
  const members = Object.entries(membersRecord)
    .filter(([, member]) => member && typeof member === 'object' && !Array.isArray(member))
    .map(([key, member]) => memberView(key, member, snapshot, run.closed === true));
  const teamWorkspace = stringValue(run.team_workspace);
  const workspaceTitle = teamWorkspace ? snapshot.sessions.find(session => session.id === teamWorkspace)?.title : undefined;
  const dirName = stringValue(run.dir) ? basename(stringValue(run.dir)) : '';
  return {
    runId,
    leadPaneId: currentLead.id,
    leadPanelId: currentLead.panelId,
    ...(workspaceTitle || dirName ? { title: workspaceTitle || dirName } : {}),
    closed: run.closed === true,
    ...(chosen.ambiguous ? { ambiguous: true } : {}),
    updatedAt: new Date(mtimeMs).toISOString(),
    members,
  };
}
