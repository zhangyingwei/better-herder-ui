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

async function component(name: 'MemberPanel' | 'TeamRoster'): Promise<Component> {
  const cached = compiled.get(name);
  if (cached) return cached;
  const filename = fileURLToPath(new URL(`../src/components/${name}.tsx`, import.meta.url));
  assert.equal(existsSync(filename), true, `${name}.tsx exists`);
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

test('the team strip does not report a running clock for a team whose members all finished', async () => {
  const TeamRoster = await component('TeamRoster');
  const finished = memberView({
    canRead: false,
    identity: 'none',
    // Far in the past so a now-based duration is unmistakably fabricated.
    startedAt: '2020-01-01T00:00:00.000Z',
    endedAt: '2020-01-01T01:30:00.000Z',
    lastActivityAt: '2020-01-01T01:30:00.000Z',
  });
  const html = renderToStaticMarkup(createElement(TeamRoster as never, { team: teamView([finished]), onOpenMember: () => {} }));
  assert.equal(html.includes('已运行'), false, 'no member is running, so the strip must not show a live elapsed time');
  assert.match(html, /总用时 1 小时 30 分/, 'the total comes from the accepted end');
  assert.equal(html.includes('0/1 进行中'), true);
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
