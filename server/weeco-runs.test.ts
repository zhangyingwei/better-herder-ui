import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Agent, Panel, Session } from '../shared/types.js';
import { discoverTeam, resolveMemberClaim, sameSession, weecoRunsRoot } from './weeco-runs.js';

const LEAD = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const LEAD_PANE = 'w1:p1';
const MEMBER_PANE = 'w1:p2';
const LEAD_PANEL = 'w1:t1';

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

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'herdr-weeco-')));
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

test('weecoRunsRoot uses the home directory', () => {
  assert.equal(weecoRunsRoot('/home/me'), join('/home/me', '.weeco', 'runs'));
});

test('sameSession compares UUIDs case-insensitively and paths exactly', () => {
  assert.equal(sameSession(LEAD, LEAD.toUpperCase()), true);
  assert.equal(sameSession(LEAD, MEMBER), false);
  assert.equal(sameSession('/tmp/a.jsonl', '/tmp/a.jsonl'), true);
  assert.equal(sameSession('/tmp/a.jsonl', '/tmp/b.jsonl'), false);
  assert.equal(sameSession('', LEAD), false);
});

test('no lead session never matches a run', async t => {
  const root = await fixture(t);
  await writeRun(root, 'r-test', run());
  assert.equal(await discoverTeam(agent(LEAD_PANE, LEAD_PANEL), snapshot([agent(LEAD_PANE, LEAD_PANEL)]), root), null);
});

test('closed runs are ignored', async t => {
  const root = await fixture(t);
  await writeRun(root, 'r-test', run({}, { closed: true }));
  assert.equal(await discoverTeam(leadAgent, snapshot(), root), null);
});

test('run must match pane, session and tab', async t => {
  const root = await fixture(t);
  await writeRun(root, 'wrong-pane', run({}, { lead_pane: 'w9:p1' }));
  await writeRun(root, 'wrong-session', run({}, { lead_session: MEMBER }));
  await writeRun(root, 'wrong-tab', run({}, { tab_id: 'w1:t9' }));
  assert.equal(await discoverTeam(leadAgent, snapshot(), root), null);
});

test('a run without tab_id still matches its lead pane and session', async t => {
  const root = await fixture(t);
  await writeRun(root, 'r-test', run({}, { tab_id: undefined }));
  const team = await discoverTeam(leadAgent, snapshot(), root);
  assert.ok(team, 'team is discovered');
  assert.equal(team!.runId, 'r-test');
});

test('the newest open run wins and ambiguity is reported', async t => {
  const root = await fixture(t);
  await writeRun(root, 'old', run({}, { id: 'old' }), new Date('2026-11-20T00:00:00.000Z'));
  await writeRun(root, 'new', run({}, { id: 'new' }), new Date('2026-11-20T00:10:00.000Z'));
  const team = await discoverTeam(leadAgent, snapshot(), root);
  assert.ok(team, 'team is discovered');
  assert.equal(team!.runId, 'new');
  assert.equal(team!.ambiguous, true);
});

test('a closed newer run does not shadow an older open one', async t => {
  const root = await fixture(t);
  await writeRun(root, 'open', run({}, { id: 'open' }), new Date('2026-11-20T00:00:00.000Z'));
  await writeRun(root, 'closed', run({}, { id: 'closed', closed: true }), new Date('2026-11-20T00:10:00.000Z'));
  const team = await discoverTeam(leadAgent, snapshot(), root);
  assert.equal(team?.runId, 'open');
  assert.equal(team?.ambiguous, undefined);
});

test('title comes from the team workspace, else the run directory', async t => {
  const withWorkspace = await fixture(t);
  await writeRun(withWorkspace, 'r-test', run());
  assert.equal((await discoverTeam(leadAgent, snapshot(), withWorkspace))?.title, '工作区');
  // A separate root keeps the two-second directory cache from answering for a
  // run this test removed after its first read.
  const withoutWorkspace = await fixture(t);
  await writeRun(withoutWorkspace, 'r-test', run({}, { team_workspace: undefined }));
  assert.equal((await discoverTeam(leadAgent, snapshot(), withoutWorkspace))?.title, 'team-project');
});

test('members bind by session, never by a reused pane', async t => {
  const root = await fixture(t);
  const member = agent(MEMBER_PANE, 'w1:t2', MEMBER, { status: 'running' });
  await writeRun(root, 'r-test', run({
    bound: { name: 'bound', kind: 'claude', pane_id: MEMBER_PANE, session: MEMBER, state: 'running', role: '实现', level: 'senior', turn: 2, attempts: [{ at: '2026-11-20T01:00:00+08:00' }, { at: '2026-11-20T01:05:00+08:00' }] },
    paneOnly: { name: 'paneOnly', kind: 'claude', pane_id: MEMBER_PANE, session: '', state: 'running' },
    mismatch: { name: 'mismatch', kind: 'claude', pane_id: MEMBER_PANE, session: '33333333-3333-4333-8333-333333333333', state: 'running' },
    missing: { name: 'missing', kind: 'claude', session: '', state: 'running' },
  }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  assert.ok(team, 'team is discovered');
  const byKey = new Map(team!.members.map(item => [item.key, item]));
  const bound = byKey.get('bound')!;
  assert.equal(bound.identity, 'session');
  assert.equal(bound.agentId, MEMBER_PANE);
  assert.equal(bound.canRead, true);
  assert.equal(bound.canSend, true);
  assert.equal(bound.role, '实现');
  assert.equal(bound.turn, 2);
  assert.equal(bound.attempts, 2);
  assert.equal(bound.panelId, 'w1:t2');
  const paneOnly = byKey.get('paneOnly')!;
  assert.equal(paneOnly.identity, 'pane-only');
  assert.equal(paneOnly.canRead, false);
  assert.match(paneOnly.reason ?? '', /未记录/);
  const mismatch = byKey.get('mismatch')!;
  assert.equal(mismatch.identity, 'mismatch');
  assert.equal(mismatch.canRead, false);
  assert.match(mismatch.reason ?? '', /已被另一个窗口占用/);
  const missing = byKey.get('missing')!;
  assert.equal(missing.identity, 'none');
  assert.equal(missing.canRead, false);
});

test('a matching member session binds even when its pane lives in another tab', async t => {
  const root = await fixture(t);
  const member = agent(MEMBER_PANE, 'w1:t2', MEMBER);
  await writeRun(root, 'r-test', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  assert.equal(team!.members[0].identity, 'session');
  assert.equal(team!.members[0].panelId, 'w1:t2');
});

test('kind filters duplicate session matches', async t => {
  const root = await fixture(t);
  const claude = agent('w1:p2', 'w1:t2', MEMBER, { kind: 'claude' });
  const codex = agent('w1:p3', 'w1:t3', MEMBER, { kind: 'codex' });
  await writeRun(root, 'r-test', run({ member: { kind: 'codex', session: MEMBER, state: 'running' } }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, claude, codex]), root);
  assert.equal(team!.members[0].identity, 'session');
  assert.equal(team!.members[0].agentId, 'w1:p3');
});

test('unfinished workflow states disable sending with a reason', async t => {
  const root = await fixture(t);
  const member = agent(MEMBER_PANE, 'w1:t2', MEMBER, { status: 'running' });
  await writeRun(root, 'r-test', run({
    running: { kind: 'claude', session: MEMBER, state: 'running' },
    submitted: { kind: 'claude', session: MEMBER, state: 'submitted', accepted_at: '2026-11-20T03:00:00.000Z' },
    failed: { kind: 'claude', session: MEMBER, state: 'failed' },
    closed: { kind: 'claude', session: MEMBER, state: 'closed' },
    unknown: { kind: 'claude', session: MEMBER },
  }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  const byKey = new Map(team!.members.map(item => [item.key, item]));
  assert.equal(byKey.get('running')!.canSend, true);
  for (const key of ['submitted', 'failed', 'closed', 'unknown']) {
    const view = byKey.get(key)!;
    assert.equal(view.canSend, false, `${key} cannot send`);
    assert.ok(view.reason, `${key} explains why`);
  }
  assert.equal(byKey.get('submitted')!.endedAt, '2026-11-20T03:00:00.000Z');
  assert.match(byKey.get('submitted')!.reason ?? '', /等待验收/);
});

test('a matching acceptance verdict is exposed, but a stale one is not', async t => {
  const root = await fixture(t);
  const member = agent(MEMBER_PANE, 'w1:t2', MEMBER, { status: 'running' });
  await writeRun(root, 'r-test', run({
    accepted: { kind: 'claude', session: MEMBER, state: 'submitted', turn: 2, revision: 3, verdict: 'pass', accepted_turn: 2, accepted_revision: 3, accepted_at: '2026-11-20T03:00:00.000Z' },
    rework: { kind: 'claude', session: MEMBER, state: 'submitted', turn: 2, revision: 1, verdict: 'fail', accepted_turn: 2, accepted_revision: 1, accepted_at: '2026-11-20T03:00:00.000Z' },
    stale: { kind: 'claude', session: MEMBER, state: 'submitted', turn: 3, revision: 1, verdict: 'pass', accepted_turn: 2, accepted_revision: 1, accepted_at: '2026-11-20T03:00:00.000Z' },
    pending: { kind: 'claude', session: MEMBER, state: 'submitted', turn: 1, revision: 1 },
  }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  const byKey = new Map(team!.members.map(item => [item.key, item]));
  assert.equal(byKey.get('accepted')!.acceptance, 'pass');
  assert.match(byKey.get('accepted')!.reason ?? '', /等待关闭/);
  assert.equal(byKey.get('rework')!.acceptance, 'fail');
  assert.match(byKey.get('rework')!.reason ?? '', /返工/);
  assert.equal(byKey.get('stale')!.acceptance, undefined);
  assert.match(byKey.get('stale')!.reason ?? '', /等待验收/);
  assert.equal(byKey.get('pending')!.acceptance, undefined);
});

test('a member waiting for input or queueing is not sendable', async t => {
  const root = await fixture(t);
  const pending = agent('w1:p2', 'w1:t2', MEMBER, { status: 'running', pendingInput: {} });
  const queued = agent('w1:p3', 'w1:t3', '33333333-3333-4333-8333-333333333333', { status: 'queued' });
  await writeRun(root, 'r-test', run({
    pending: { kind: 'claude', session: MEMBER, state: 'running' },
    queued: { kind: 'claude', session: '33333333-3333-4333-8333-333333333333', state: 'running' },
  }));
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, pending, queued]), root);
  assert.equal(team!.members[0].canSend, false);
  assert.equal(team!.members[0].blocked, true);
  assert.match(team!.members[0].reason ?? '', /等待审批/);
});

test('identical run mtimes cannot name a newest run and fail closed', async t => {
  const root = await fixture(t);
  const tie = new Date('2026-11-20T02:00:00.000Z');
  await writeRun(root, 'a', run({}, { id: 'a' }), tie);
  await writeRun(root, 'b', run({}, { id: 'b' }), tie);
  assert.equal(await discoverTeam(leadAgent, snapshot(), root), null);
});

test('a member claim binds the run, member key and native session', async t => {
  const root = await fixture(t);
  await writeRun(root, 'r-test', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }));
  const live = agent(MEMBER_PANE, 'w1:t2', MEMBER);
  const memberPanel: Panel = { ...panel, id: 'w1:t2', projectId: 'project' };
  const claim = await resolveMemberClaim('r-test', 'coder', snapshot([leadAgent, live], [panel, memberPanel]), root);
  assert.ok(claim);
  assert.equal(claim!.agentId, MEMBER_PANE);
  assert.equal(claim!.panelId, 'w1:t2');
  assert.equal(claim!.session, MEMBER);
  assert.equal(await resolveMemberClaim('../runs', 'coder', snapshot([leadAgent, live], [panel, memberPanel]), root), null);
  assert.equal(await resolveMemberClaim('r-test', 'missing', snapshot([leadAgent, live], [panel, memberPanel]), root), null);
});

test('a member claim refuses a reused pane, closed run, dead lead and empty session', async t => {
  const root = await fixture(t);
  const live = agent(MEMBER_PANE, 'w1:t2', MEMBER);
  await writeRun(root, 'reused', run({ coder: { kind: 'claude', pane_id: MEMBER_PANE, session: MEMBER, state: 'running' } }));
  const replacement = agent(MEMBER_PANE, 'w1:t2', '44444444-4444-4444-8444-444444444444');
  assert.equal(await resolveMemberClaim('reused', 'coder', snapshot([leadAgent, replacement]), root), null);
  await writeRun(root, 'closed', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }, { closed: true }));
  assert.equal(await resolveMemberClaim('closed', 'coder', snapshot([leadAgent, live]), root), null);
  await writeRun(root, 'dead-lead', run({ coder: { kind: 'claude', session: MEMBER, state: 'running' } }));
  assert.equal(await resolveMemberClaim('dead-lead', 'coder', { ...snapshot([live]), agents: [live] }, root), null);
  await writeRun(root, 'no-session', run({ coder: { kind: 'claude', session: '', state: 'running' } }));
  assert.equal(await resolveMemberClaim('no-session', 'coder', snapshot([leadAgent, live]), root), null);
  // Two live agents with the same session are ambiguous; do not guess.
  const twin = agent('w1:p9', 'w1:t9', MEMBER);
  assert.equal(await resolveMemberClaim('reused', 'coder', snapshot([leadAgent, live, twin]), root), null);
});

test('malformed and non-object run files are skipped', async t => {
  const root = await fixture(t);
  const bad = join(root, 'bad');
  await mkdir(bad, { recursive: true });
  await writeFile(join(bad, 'run.json'), '{ not json');
  const array = join(root, 'array');
  await mkdir(array, { recursive: true });
  await writeFile(join(array, 'run.json'), '[]');
  await writeRun(root, 'good', run({ member: { kind: 'claude', session: MEMBER, state: 'running' } }));
  const member = agent(MEMBER_PANE, 'w1:t2', MEMBER);
  const team = await discoverTeam(leadAgent, snapshot([leadAgent, member]), root);
  assert.equal(team!.members.length, 1);
});

test('a subagent pane with the same id never becomes the lead or a member', async t => {
  const root = await fixture(t);
  const child = agent(LEAD_PANE, LEAD_PANEL, LEAD, { parentAgentId: 'parent' });
  await writeRun(root, 'r-test', run());
  assert.equal(await discoverTeam(child, snapshot([leadAgent, child]), root), null);
});
