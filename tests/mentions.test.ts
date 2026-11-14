import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, Panel, Project, Run } from '../shared/types.js';
import { buildMentionTargets, matchMentionTargets, mentionText } from '../src/mentions.js';

function project(id: string, worktree?: Project['worktree']): Project {
  return { id, name: id, path: `/tmp/${id}`, createdAt: '', browserUrl: '', ...(worktree ? { worktree } : {}) };
}

function panel(id: string, projectId: string, title: string, createdAt = '2026-11-01T00:00:00.000Z'): Panel {
  return { id, projectId, sessionId: `s-${projectId}`, title, branch: '', createdAt, updatedAt: createdAt };
}

function agent(id: string, panelId: string, patch: Partial<Agent> = {}): Agent {
  return { id, panelId, parentAgentId: null, kind: 'claude', name: `agent-${id}`, status: 'idle', model: '', reasoning: '', ...patch };
}

function run(id: string, panelId: string, startedAt: string): Run {
  return { id, panelId, agentId: '', status: 'done', steps: [], startedAt, requestId: '', prompt: '', contexts: [], userMessageId: '' };
}

const main = project('main', { repoKey: 'repo-1', repoName: 'repo', repoRoot: '/tmp/main', checkoutPath: '/tmp/main', isLinked: false });
const linked = project('linked', { repoKey: 'repo-1', repoName: 'repo', repoRoot: '/tmp/main', checkoutPath: '/tmp/linked', isLinked: true });
const other = project('other', { repoKey: 'repo-2', repoName: 'other', repoRoot: '/tmp/other', checkoutPath: '/tmp/other', isLinked: false });

test('mentions include the same project group and exclude other projects', () => {
  const targets = buildMentionTargets({
    projects: [main, linked, other],
    panels: [panel('tab-current', 'main', '当前'), panel('tab-linked', 'linked', '分支上的对话'), panel('tab-other', 'other', '别的项目')],
    agents: [agent('wA:p1', 'tab-current'), agent('wA:p2', 'tab-linked'), agent('wB:p1', 'tab-other')],
    runs: [],
    currentProjectId: 'main',
    currentPanelId: 'tab-current',
  });
  assert.deepEqual(targets.map(target => target.paneId), ['wA:p2']);
  assert.equal(targets[0].title, '分支上的对话');
  assert.equal(targets[0].panelId, 'tab-linked');
});

test('mentions never include the current conversation, agentless conversations or child agents', () => {
  const targets = buildMentionTargets({
    projects: [main],
    panels: [panel('tab-current', 'main', '当前'), panel('tab-empty', 'main', '只有终端'), panel('tab-child', 'main', '只有子 Agent'), panel('tab-ok', 'main', '可以引用')],
    agents: [agent('wA:p1', 'tab-current'), agent('wA:p2', 'tab-child', { parentAgentId: 'wA:p1' }), agent('wA:p3', 'tab-ok')],
    runs: [],
    currentProjectId: 'main',
    currentPanelId: 'tab-current',
  });
  assert.deepEqual(targets.map(target => target.paneId), ['wA:p3']);
});

test('only the primary agent of a conversation can be mentioned', () => {
  const targets = buildMentionTargets({
    projects: [main],
    panels: [panel('tab-current', 'main', '当前'), panel('tab-split', 'main', '分屏对话')],
    agents: [agent('wA:p1', 'tab-current'), agent('wA:p2', 'tab-split'), agent('wA:p3', 'tab-split')],
    runs: [],
    currentProjectId: 'main',
    currentPanelId: 'tab-current',
  });
  assert.deepEqual(targets.map(target => target.paneId), ['wA:p2']);
});

test('mentions sort by the latest run, then the panel creation time, then the title', () => {
  const targets = buildMentionTargets({
    projects: [main],
    panels: [
      panel('tab-current', 'main', '当前'),
      panel('tab-recent', 'main', '刚跑过', '2026-10-01T00:00:00.000Z'),
      panel('tab-quiet', 'main', '没跑过', '2026-11-10T00:00:00.000Z'),
      panel('tab-alpha', 'main', 'alpha', '2026-11-05T00:00:00.000Z'),
      panel('tab-beta', 'main', 'beta', '2026-11-05T00:00:00.000Z'),
    ],
    agents: [
      agent('wA:p1', 'tab-current'), agent('wA:p2', 'tab-recent'), agent('wA:p3', 'tab-quiet'),
      agent('wA:p4', 'tab-alpha'), agent('wA:p5', 'tab-beta'),
    ],
    runs: [run('r1', 'tab-recent', '2026-11-13T00:00:00.000Z')],
    currentProjectId: 'main',
    currentPanelId: 'tab-current',
  });
  // A conversation with no run falls back to its creation time, which here beats the older run.
  assert.deepEqual(targets.map(target => target.title), ['刚跑过', '没跑过', 'alpha', 'beta']);
});

test('mention titles collapse whitespace and fall back to the agent name', () => {
  const targets = buildMentionTargets({
    projects: [main],
    panels: [
      panel('tab-current', 'main', '当前'),
      panel('tab-clean', 'main', '  打包\n发布  ', '2026-11-02T00:00:00.000Z'),
      panel('tab-empty-title', 'main', '   ', '2026-11-01T00:00:00.000Z'),
    ],
    agents: [agent('wA:p1', 'tab-current'), agent('wA:p2', 'tab-clean'), agent('wA:p3', 'tab-empty-title', { name: 'web-claude-1' })],
    runs: [],
    currentProjectId: 'main',
    currentPanelId: 'tab-current',
  });
  assert.deepEqual(targets.map(target => target.title), ['打包 发布', 'web-claude-1']);
});

test('an unknown current project mentions nothing', () => {
  const targets = buildMentionTargets({
    projects: [main],
    panels: [panel('tab-a', 'main', 'A')],
    agents: [agent('wA:p1', 'tab-a')],
    runs: [], currentProjectId: 'missing', currentPanelId: 'tab-current',
  });
  assert.deepEqual(targets, []);
});

test('mentionText embeds the pane id beside the title', () => {
  assert.equal(mentionText({ title: '打包发布', paneId: 'wY:p8H' }), '@打包发布（wY:p8H）');
});

test('mention matching is a case-insensitive title substring, and an empty query keeps everything', () => {
  const targets = [
    { paneId: 'w:p1', panelId: 't1', title: 'Release 打包', kind: 'claude' as const, status: 'idle' as const, activeAt: '2026-11-13T00:00:00.000Z' },
    { paneId: 'w:p2', panelId: 't2', title: '前端修复', kind: 'codex' as const, status: 'running' as const, activeAt: '2026-11-12T00:00:00.000Z' },
  ];
  assert.deepEqual(matchMentionTargets(targets, '').map(target => target.paneId), ['w:p1', 'w:p2']);
  assert.deepEqual(matchMentionTargets(targets, 'rele').map(target => target.paneId), ['w:p1']);
  assert.deepEqual(matchMentionTargets(targets, '修复').map(target => target.paneId), ['w:p2']);
  assert.deepEqual(matchMentionTargets(targets, '  ').map(target => target.paneId), ['w:p1', 'w:p2']);
  assert.deepEqual(matchMentionTargets(targets, 'missing'), []);
});
