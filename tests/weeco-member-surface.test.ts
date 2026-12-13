/**
 * Independent acceptance checks for the weeco member surface.
 *
 * These tests encode the hard conditions from the decision record, not the
 * implementation. Pure resolver checks use real temp `run.json` files; the two
 * rendering checks compile the components with esbuild and use static markup
 * (the same technique as tests/conversation.test.ts) so no DOM is required.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent, Panel, Session, TeamMemberView, TeamView } from '../shared/types.js';
import { discoverTeam, resolveMemberClaim, weecoRunsRoot } from '../server/weeco-runs.js';
import { teamCounts, teamGroups, teamMemberDuration, teamMemberStatus, visibleTeamGroups } from '../src/team-capsule.js';

const LEAD = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const LEAD_PANE = 'w1:p1';
const MEMBER_PANE = 'w1:p2';
const LEAD_PANEL = 'w1:t1';
const MEMBER_PANEL = 'w1:t2';

function agent(id: string, panelId: string, sessionId?: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    panelId,
    parentAgentId: null,
    kind: 'claude',
    name: id,
    status: 'done',
    model: 'claude-sonnet-5-5',
    reasoning: 'high',
    ...(sessionId ? { sessionId } : {}),
    ...extra,
  };
}

const leadAgent = agent(LEAD_PANE, LEAD_PANEL, LEAD);
const panel: Panel = { id: LEAD_PANEL, projectId: 'project', sessionId: 'session', title: 'Tab 1', branch: 'main', createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z' };
const session: Session = { id: 'session', projectId: 'project', title: '工作区', branch: 'main', createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z' };

function snapshot(agents: Agent[] = [leadAgent], panels: Panel[] = [panel]) {
  return { agents, panels, sessions: [session] };
}

const memberPanel: Panel = { ...panel, id: MEMBER_PANEL, projectId: 'project' };

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'herdr-weeco-surface-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeRun(root: string, id: string, run: object, mtime?: Date) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'run.json');
  await writeFile(path, JSON.stringify(run));
  if (mtime) await utimes(path, mtime, mtime);
}

function run(members: Record<string, object> = {}, extra: object = {}) {
  return {
    id: 'r-test',
    lead_pane: LEAD_PANE,
    lead_session: LEAD,
    tab_id: LEAD_PANEL,
    dir: '/Users/me/code/team-project',
    team_workspace: 'session',
    members,
    ...extra,
  };
}

// --- resolver: identity and fail-closed rules -----------------------------

test('a non-lead Agent id never resolves the team, even with a live session', async t => {
  const root = await fixture(t);
  const memberAgent = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER);
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }));
  assert.equal(await discoverTeam(memberAgent, snapshot([leadAgent, memberAgent]), root), null);
});

test('a member that only matches a subagent is not bound', async t => {
  const root = await fixture(t);
  const child = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { parentAgentId: LEAD_PANE });
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, child]), root);
  assert.ok(team);
  assert.equal(team!.members[0].identity, 'none');
  assert.equal(team!.members[0].canRead, false);
  assert.equal(team!.members[0].canSend, false);
});

test('a reused pane is a hint only: the session match in another pane wins', async t => {
  const root = await fixture(t);
  // pane_id still names the original pane, but that pane now hosts OTHER. The
  // member's real conversation lives in a new pane; only the session may bind.
  const reused = agent(MEMBER_PANE, MEMBER_PANEL, OTHER);
  const moved = agent('w1:p9', 'w1:t9', MEMBER);
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', pane_id: MEMBER_PANE, session: MEMBER, state: 'running' } }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, reused, moved]), root);
  assert.ok(team);
  assert.equal(team!.members[0].identity, 'session');
  assert.equal(team!.members[0].agentId, 'w1:p9');
  assert.equal(team!.members[0].canRead, true);
});

test('an empty member session is never writable, even while its pane is live', async t => {
  const root = await fixture(t);
  const live = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { status: 'running', pendingInput: { kind: 'approval' } });
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', pane_id: MEMBER_PANE, session: '', state: 'running' } }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, live]), root);
  assert.ok(team);
  const view = team!.members[0];
  assert.equal(view.identity, 'pane-only');
  assert.equal(view.live, true);
  assert.equal(view.canRead, false);
  assert.equal(view.canSend, false);
  assert.match(view.reason ?? '', /未记录/);
});

test('a run tie cannot be resolved by mtime and must not offer writes', async t => {
  const root = await fixture(t);
  const tie = new Date('2026-11-20T00:10:00.000Z');
  const member = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { status: 'running' });
  await writeRun(root, 'old', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }, { id: 'old' }), tie);
  await writeRun(root, 'new', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }, { id: 'new' }), tie);
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  // Same lead pane/session and identical mtime: mtime cannot name the newest run.
  // The decision record says an unresolvable run is not shown and never merged.
  if (team) {
    assert.equal(team.members.every(view => !view.canSend), true, 'unresolvable run: no member write may be offered');
  } else {
    assert.equal(team, null);
  }
});

test('malformed JSON after a good parse does not drop a live team', async t => {
  const root = await fixture(t);
  const path = join(root, 'r-test');
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }));
  const first = await discoverTeam(leadAgent, snapshot([leadAgent, agent(MEMBER_PANE, MEMBER_PANEL, MEMBER)]), root);
  assert.ok(first);
  // weeco rewrites run.json in place; a torn write must not hide the team.
  await writeFile(join(path, 'run.json'), '{ "id": "r-test", "members":');
  await utimes(join(path, 'run.json'), new Date(), new Date());
  const second = await discoverTeam(leadAgent, snapshot([leadAgent, agent(MEMBER_PANE, MEMBER_PANEL, MEMBER)]), root);
  assert.ok(second, 'the last good parse survives a torn rewrite');
  assert.equal(second!.runId, 'r-test');
});

// --- DTO: no session, task, report or directory paths ---------------------

test('the team DTO carries no native session and no task, report or directory path', async t => {
  const root = await fixture(t);
  await writeRun(root, 'r-test', run({
    member: {
      kind: 'claude',
      pane_id: MEMBER_PANE,
      session: MEMBER,
      state: 'running',
      task: '/Users/me/.weeco/runs/r-test/members/member/task-1.md',
      report: '/Users/me/.weeco/runs/r-test/members/member/report-1.md',
      dir: '/Users/me/.weeco/runs/r-test',
      workspace: '/Users/me/code/team-project',
    },
  }, { dir: '/Users/me/code/team-project', report_path: '/Users/me/.weeco/runs/r-test/report.md' }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, agent(MEMBER_PANE, MEMBER_PANEL, MEMBER)]), root);
  assert.ok(team);
  const wire = JSON.stringify(team);
  for (const secret of [LEAD, MEMBER, '/Users/me', '.weeco', 'task-1.md', 'report', '/Users/me/.weeco/runs']) {
    assert.equal(wire.includes(secret), false, `DTO leaks ${secret}`);
  }
  assert.equal(weecoRunsRoot('/home/me'), join('/home/me', '.weeco', 'runs'));
});

// --- member claim: server-side proof for a write --------------------------

test('a member claim binds run, member key, live session and panel', async t => {
  const root = await fixture(t);
  const live = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { status: 'running' });
  await writeRun(root, 'r-claim', run({ coder: { kind: 'claude', pane_id: MEMBER_PANE, session: MEMBER, state: 'running' } }));
  const snap = snapshot([leadAgent, live], [panel, memberPanel]);
  assert.deepEqual(await resolveMemberClaim('r-claim', 'coder', snap, root), {
    runId: 'r-claim',
    memberKey: 'coder',
    agentId: MEMBER_PANE,
    panelId: MEMBER_PANEL,
    projectId: 'project',
    session: MEMBER,
  });
  // A different live conversation in the same pane is not the member.
  const replaced = agent(MEMBER_PANE, MEMBER_PANEL, OTHER, { status: 'running' });
  assert.equal(await resolveMemberClaim('r-claim', 'coder', snapshot([leadAgent, replaced], [panel, memberPanel]), root), null);
  // The member's session moved to another pane: the claim follows the session, never the pane id.
  const moved = agent('w1:p9', 'w1:t9', MEMBER, { status: 'running' });
  const movedPanel: Panel = { ...panel, id: 'w1:t9', projectId: 'project' };
  const movedClaim = await resolveMemberClaim('r-claim', 'coder', snapshot([leadAgent, replaced, moved], [panel, memberPanel, movedPanel]), root);
  assert.equal(movedClaim?.agentId, 'w1:p9');
  // Wrong run, wrong member, missing member, missing session.
  assert.equal(await resolveMemberClaim('other-run', 'coder', snap, root), null);
  assert.equal(await resolveMemberClaim('r-claim', 'nobody', snap, root), null);
  assert.equal(await resolveMemberClaim('r-claim', '', snap, root), null);
});

test('a claim re-reads run.json, so closing the run after the roster poll refuses the write', async t => {
  const root = await fixture(t);
  const live = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { status: 'running' });
  const snap = snapshot([leadAgent, live], [panel, memberPanel]);
  await writeRun(root, 'r-claim', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }));
  assert.ok(await resolveMemberClaim('r-claim', 'coder', snap, root));
  // The client can still hold a four-second-old team view; the server must not.
  await writeRun(root, 'r-claim', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }, { closed: true }));
  assert.equal(await resolveMemberClaim('r-claim', 'coder', snap, root), null);
  // The lead leaving also invalidates every member write.
  await writeRun(root, 'r-claim', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }));
  assert.equal(await resolveMemberClaim('r-claim', 'coder', snapshot([live], [panel, memberPanel]), root), null);
});

test('a claim refuses an unowned panel, an empty session and path-shaped run ids', async t => {
  const root = await fixture(t);
  const live = agent(MEMBER_PANE, MEMBER_PANEL, MEMBER, { status: 'running' });
  await writeRun(root, 'r-claim', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }));
  // No panel owns the matched Agent, so its project cannot be trusted.
  assert.equal(await resolveMemberClaim('r-claim', 'coder', snapshot([leadAgent, live], [panel]), root), null);
  // An empty session is never a claim, even with a live pane.
  await writeRun(root, 'empty', run({ coder: { kind: 'claude', pane_id: MEMBER_PANE, session: '', state: 'running' } }));
  assert.equal(await resolveMemberClaim('empty', 'coder', snapshot([leadAgent, live], [panel, memberPanel]), root), null);
  for (const bad of ['..', '.', '../runs', 'a/b', '/tmp/x', '..\\x', 'r'.repeat(129)]) {
    assert.equal(await resolveMemberClaim(bad, 'coder', snapshot([leadAgent, live], [panel, memberPanel]), root), null, `run id ${bad}`);
  }
});

// --- rendered surface ------------------------------------------------------

type Component = (props: Record<string, unknown>) => unknown;
const compiled = new Map<string, Component>();

async function component(name: 'MemberPanel' | 'TeamCapsule' | 'TeamCapsuleBody'): Promise<Component> {
  const cached = compiled.get(name);
  if (cached) return cached;
  const source = name === 'TeamCapsuleBody' ? 'TeamCapsule' : name;
  const filename = fileURLToPath(new URL(`../src/components/${source}.tsx`, import.meta.url));
  assert.equal(existsSync(filename), true, `${source}.tsx exists`);
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  const mod: { exports: Record<string, Component> } = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const componentExport = mod.exports[name];
  assert.equal(typeof componentExport, 'function');
  compiled.set(name, componentExport);
  return componentExport;
}

function teamView(members: TeamMemberView[]): TeamView {
  return { runId: 'r-test', leadPaneId: LEAD_PANE, leadPanelId: LEAD_PANEL, title: '团队项目', closed: false, updatedAt: '2026-11-20T00:00:00.000Z', members };
}

function memberView(patch: Partial<TeamMemberView> = {}): TeamMemberView {
  return {
    key: 'member',
    name: '成员甲',
    role: '实现',
    level: 'senior',
    kind: 'claude',
    state: 'submitted',
    live: true,
    identity: 'session',
    agentId: MEMBER_PANE,
    panelId: MEMBER_PANEL,
    canRead: true,
    canSend: false,
    ...patch,
  };
}

test('MemberPanel says 已提交（等待验收）, never 已完成, and renders no composer without a session', async () => {
  const MemberPanel = await component('MemberPanel');
  const member = memberView({ canRead: false, identity: 'none', state: 'submitted', startedAt: '2026-11-20T01:00:00.000Z', reason: '找不到这个成员的实时 Agent' });
  const html = renderToStaticMarkup(createElement(MemberPanel as never, {
    team: teamView([member]),
    member,
    conversation: {},
    mobile: false,
    onExit: () => {},
  }));
  assert.match(html, /已提交（等待验收）/);
  assert.equal(html.includes('已完成'), false);
  assert.equal(html.includes('<textarea'), false, 'a degraded member has no composer');
  assert.match(html, /只能查看状态，不能打开对话/);
  assert.match(html, /找不到这个成员的实时 Agent/);
  // `submitted` without a defensible end must not invent a duration.
  assert.equal(html.includes('已运行'), false);
});

test('MemberPanel measures a finished member to its recorded end', async () => {
  const MemberPanel = await component('MemberPanel');
  const member = memberView({
    canRead: false,
    identity: 'none',
    state: 'submitted',
    startedAt: '2026-11-20T01:00:00.000Z',
    endedAt: '2026-11-20T02:30:00.000Z',
    lastActivityAt: '2026-11-20T02:30:00.000Z',
  });
  const html = renderToStaticMarkup(createElement(MemberPanel as never, {
    team: teamView([member]),
    member,
    conversation: {},
    mobile: false,
    onExit: () => {},
  }));
  assert.match(html, /1 小时 30 分/);
});

test('the team capsule body never turns an accepted end into a live clock, nor invents one', async () => {
  const TeamCapsuleBody = await component('TeamCapsuleBody');
  const finished = memberView({
    key: 'finished',
    name: '已结束成员',
    state: 'closed',
    // Far in the past so a now-based duration is unmistakably fabricated.
    startedAt: '2020-01-01T00:00:00.000Z',
    endedAt: '2020-01-01T01:30:00.000Z',
  });
  const running = memberView({
    key: 'running',
    name: '运行中成员',
    state: 'running',
    startedAt: new Date(Date.now() - 90 * 60_000 - 30_000).toISOString(),
    lastActivityAt: new Date().toISOString(),
  });
  const html = renderToStaticMarkup(createElement(TeamCapsuleBody as never, {
    team: teamView([finished, running]),
    mobile: false,
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.match(html, /用时 1 小时 30 分/, 'a finished member measures to its accepted end');
  assert.match(html, /已运行 1 小时 30 分/, 'a running member measures to now');
  assert.equal(html.includes('总用时'), false, 'the capsule has no fabricated team total');
});

test('MemberPanel never treats an attempt start as a finish', async () => {
  const MemberPanel = await component('MemberPanel');
  const member = memberView({
    canRead: false,
    identity: 'none',
    state: 'submitted',
    // `lastActivityAt` is the start of a later attempt, not the accepted end.
    startedAt: '2020-01-01T00:00:00.000Z',
    lastActivityAt: '2020-01-01T03:00:00.000Z',
  });
  const html = renderToStaticMarkup(createElement(MemberPanel as never, {
    team: teamView([member]),
    member,
    conversation: {},
    mobile: false,
    onExit: () => {},
  }));
  assert.equal(html.includes('用时'), false);
  assert.equal(html.includes('已运行'), false);
});

// --- C: team capsule / roster overlay ---------------------------------------

function capsuleTeam(): TeamView {
  const at = '2026-11-20T09:20:00.000Z';
  const ended = '2026-11-20T10:00:00.000Z';
  return teamView([
    memberView({ key: 'arch', name: '架构', state: 'running', startedAt: at }),
    memberView({ key: 'backend', name: '后端', state: 'running', blocked: true, startedAt: at }),
    memberView({ key: 'frontend', name: '前端', state: 'running', startedAt: at }),
    memberView({ key: 'qa', name: '测试', state: 'submitted', startedAt: at, endedAt: ended }),
    memberView({ key: 'accept', name: '验收', state: 'submitted', startedAt: at, endedAt: ended }),
    memberView({ key: 'docs', name: '文档', state: 'submitted', startedAt: at, endedAt: ended }),
    memberView({ key: 'ux', name: '交互', state: 'submitted', startedAt: at, endedAt: ended }),
    memberView({ key: 'ops', name: '运维', state: 'failed', reason: '成员运行失败：构建步骤退出 1', startedAt: at, endedAt: ended }),
    memberView({ key: 'security', name: '安全', state: 'closed', startedAt: at, endedAt: ended }),
    memberView({ key: 'performance', name: '性能', state: 'closed', startedAt: at, endedAt: ended }),
    memberView({ key: 'migration', name: '迁移', state: 'closed', startedAt: at, endedAt: ended }),
    memberView({ key: 'release', name: '发布', state: 'closed', startedAt: at, endedAt: ended }),
    memberView({ key: 'contract', name: '契约', identity: 'pane-only', canRead: false, agentId: undefined, reason: 'weeco 未记录这个成员的会话，无法绑定' }),
    memberView({ key: 'observer', name: '观察员', identity: 'mismatch', canRead: false, agentId: undefined, reason: '成员会话已被另一个窗口占用，已停止绑定' }),
  ]);
}

function stressTeam(): TeamView {
  const states = ['running', 'submitted', 'closed', 'submitted', 'running', 'failed'] as const;
  return teamView(Array.from({ length: 40 }, (_, index) => {
    const state = states[index % states.length];
    return memberView({
      key: `member-${index + 1}`,
      name: `成员${String(index + 1).padStart(2, '0')}`,
      state,
      blocked: index % 9 === 0,
      ...(state === 'closed' ? { startedAt: '2026-11-20T09:00:00.000Z', endedAt: '2026-11-20T10:00:00.000Z' } : {}),
      ...(state === 'failed' ? { reason: '成员运行失败' } : {}),
    });
  }));
}

test('the capsule partition is additive: every member lands in exactly one group', () => {
  const team = capsuleTeam();
  const counts = teamCounts(team);
  assert.deepEqual(
    { total: counts.total, active: counts.active, blocked: counts.blocked, failed: counts.failed, submitted: counts.submitted, closed: counts.closed, unknown: counts.unknown, unbound: counts.unbound, attention: counts.attention },
    { total: 14, active: 2, blocked: 1, failed: 1, submitted: 4, closed: 4, unknown: 0, unbound: 2, attention: 2 },
  );
  assert.equal(teamGroups(team).map(group => group.key).join(','), 'attention,running,submitted,closed,unbound');
  assert.equal(teamGroups(team).reduce((total, group) => total + group.members.length, 0), 14);
  assert.equal(new Set(teamGroups(team).flatMap(group => group.members.map(member => member.key))).size, 14, 'no member is listed twice');
});

test('blocked outranks running, a closed team is closed, and an unbound member stays unbound', () => {
  const team = capsuleTeam();
  const byKey = new Map(team.members.map(member => [member.key, member]));
  assert.equal(teamMemberStatus(byKey.get('backend')!).key, 'blocked');
  assert.equal(teamMemberStatus(byKey.get('qa')!).key, 'submitted');
  assert.equal(teamMemberStatus(byKey.get('contract')!).key, 'unbound');
  const closed = { ...team, closed: true };
  const closedByKey = new Map(closed.members.map(member => [member.key, member]));
  assert.equal(teamMemberStatus(closedByKey.get('arch')!, true).key, 'closed');
  assert.equal(teamMemberStatus(closedByKey.get('contract')!, true).key, 'unbound');
});

test('a submitted member without a recorded end gets no duration; lastActivityAt is never a finish', () => {
  const member = memberView({
    key: 'submitted',
    state: 'submitted',
    startedAt: '2026-11-20T09:00:00.000Z',
    lastActivityAt: '2026-11-20T09:20:00.000Z',
  });
  assert.equal(teamMemberDuration(member, Date.parse('2026-11-20T10:00:00.000Z')), null);
  const finished = memberView({ ...member, endedAt: '2026-11-20T10:00:00.000Z' });
  assert.deepEqual(teamMemberDuration(finished, Date.parse('2026-11-20T10:30:00.000Z')), { label: '用时', value: '1 小时' });
});

test('the 40-member roster is complete and search finds member 39', () => {
  const team = stressTeam();
  const groups = teamGroups(team);
  assert.equal(teamCounts(team).total, 40);
  assert.equal(groups.reduce((total, group) => total + group.members.length, 0), 40);
  const found = visibleTeamGroups(groups, 'all', '成员39');
  assert.equal(found.reduce((total, group) => total + group.members.length, 0), 1);
  assert.equal(found[0].members[0].key, 'member-39');
});

test('accepted members leave the pending-acceptance count, and a failed acceptance needs rework', () => {
  const at = '2026-11-20T09:20:00.000Z';
  const ended = '2026-11-20T10:00:00.000Z';
  const team = teamView([
    memberView({ key: 'waiting', name: '待验收', state: 'submitted', startedAt: at }),
    memberView({ key: 'accepted', name: '已验收', state: 'submitted', acceptance: 'pass', startedAt: at, endedAt: ended }),
    memberView({ key: 'rework', name: '待返工', state: 'submitted', acceptance: 'fail', startedAt: at, endedAt: ended }),
  ]);
  const counts = teamCounts(team);
  assert.equal(counts.submitted, 1);
  assert.equal(counts.accepted, 1);
  assert.equal(counts.rework, 1);
  assert.equal(counts.attention, 1);
  assert.deepEqual(teamGroups(team).map(group => group.key), ['attention', 'submitted', 'accepted']);
  const byKey = new Map(team.members.map(member => [member.key, member]));
  assert.equal(teamMemberStatus(byKey.get('waiting')!).key, 'submitted');
  assert.equal(teamMemberStatus(byKey.get('accepted')!).key, 'accepted');
  assert.equal(teamMemberStatus(byKey.get('accepted')!).label, '已验收（等待关闭）');
  assert.equal(teamMemberStatus(byKey.get('rework')!).key, 'rework');
  assert.equal(teamMemberStatus(byKey.get('rework')!).label, '验收未通过（待返工）');
});

test('the capsule renders accepted members as waiting to close, not waiting for acceptance', async () => {
  const TeamCapsuleBody = await component('TeamCapsuleBody');
  const at = '2026-11-20T09:20:00.000Z';
  const team = teamView([
    memberView({ key: 'waiting', name: '待验收', state: 'submitted', startedAt: at }),
    memberView({ key: 'accepted', name: '已验收', state: 'submitted', acceptance: 'pass', startedAt: at, endedAt: '2026-11-20T10:00:00.000Z' }),
  ]);
  const html = renderToStaticMarkup(createElement(TeamCapsuleBody as never, {
    team,
    mobile: false,
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.match(html, /1 待验收/);
  assert.match(html, /1 待关闭/);
  assert.match(html, /已验收（等待关闭）/);
  assert.match(html, /data-state="accepted"/);
});

test('MemberPanel distinguishes accepted-pending-close from rework', async () => {
  const MemberPanel = await component('MemberPanel');
  for (const [acceptance, expected] of [['pass', '已验收（等待关闭）'], ['fail', '验收未通过（待返工）']] as const) {
    const member = memberView({ state: 'submitted', acceptance, startedAt: '2026-11-20T01:00:00.000Z', endedAt: '2026-11-20T02:30:00.000Z' });
    const html = renderToStaticMarkup(createElement(MemberPanel as never, {
      team: teamView([member]),
      member,
      conversation: {},
      mobile: false,
      onExit: () => {},
    }));
    assert.match(html, new RegExp(expected));
    assert.equal(html.includes('已提交（等待验收）'), false);
  }
});

test('the capsule body renders all 14 rows, the submitted wording and the unbound reason', async () => {
  const TeamCapsuleBody = await component('TeamCapsuleBody');
  const html = renderToStaticMarkup(createElement(TeamCapsuleBody as never, {
    team: capsuleTeam(),
    mobile: false,
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.equal((html.match(/data-member=/g) ?? []).length, 14);
  assert.match(html, /已提交（等待验收）/);
  assert.equal(html.includes('已完成'), false);
  assert.match(html, /未绑定/);
  assert.match(html, /weeco 未记录这个成员的会话，无法绑定/);
  assert.match(html, /data-state="unbound"/);
  assert.match(html, /data-state="blocked"/);
});

test('the capsule body keeps 40 rows in the DOM while the ended group starts collapsed', async () => {
  const TeamCapsuleBody = await component('TeamCapsuleBody');
  const html = renderToStaticMarkup(createElement(TeamCapsuleBody as never, {
    team: stressTeam(),
    mobile: false,
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.equal((html.match(/data-member=/g) ?? []).length, 40, 'search and row identity must not depend on virtualization');
  assert.match(html, /team-rows[^>]*hidden/);
});

test('a closed team is read-only and never says 运行中', async () => {
  const TeamCapsuleBody = await component('TeamCapsuleBody');
  const html = renderToStaticMarkup(createElement(TeamCapsuleBody as never, {
    team: { ...capsuleTeam(), closed: true },
    mobile: false,
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.match(html, /团队已关闭 · 仅可查看状态/);
  assert.equal(html.includes('运行中'), false);
  assert.match(html, /已结束/);
});

test('a failed member without a session stays in attention instead of disappearing into unbound', () => {
  const failed = memberView({
    key: 'failed-orphan',
    name: '失败成员',
    identity: 'none',
    canRead: false,
    agentId: undefined,
    state: 'failed',
    reason: '成员运行失败',
  });
  const status = teamMemberStatus(failed);
  assert.equal(status.key, 'failed');
  assert.equal(status.group, 'attention');
  const counts = teamCounts(teamView([failed]));
  assert.equal(counts.failed, 1);
  assert.equal(counts.attention, 1);
  assert.equal(counts.unbound, 0);
});

test('the capsule itself is a dialog trigger with the additive summary', async () => {
  const TeamCapsule = await component('TeamCapsule');
  const html = renderToStaticMarkup(createElement(TeamCapsule as never, {
    team: capsuleTeam(),
    onOpenMember: () => {},
    onUnavailable: () => {},
  }));
  assert.match(html, /data-team-ui/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /2<\/b> 进行中/);
  assert.match(html, /1<\/b> 待处理/);
  assert.match(html, /1<\/b> 失败/);
  assert.match(html, /4<\/b> 待验收/);
});
