import test from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, BrowserPane, Panel, Run, Snapshot, TerminalPane } from '../shared/types.js';
import { conversationCards, paneTone, primaryAgent, sessionStats } from '../src/conversations.js';
import { mergePaneEntries } from '../src/panes.js';

function panel(id: string, sessionId = 's1', projectId = 'p1'): Panel {
  return { id, projectId, sessionId, title: id, branch: 'main', createdAt: '', updatedAt: '' };
}

function agent(id: string, panelId: string, patch: Partial<Agent> = {}): Agent {
  return { id, panelId, parentAgentId: null, kind: 'claude', name: id, status: 'idle', model: '', reasoning: '', ...patch };
}

function browser(id: string, panelId: string): BrowserPane {
  return { id, panelId, title: id, url: 'http://127.0.0.1:4310/', cdpPort: 9222, order: 0 };
}

function terminal(id: string, panelId: string): TerminalPane {
  return { id, panelId, title: id, cwd: '/work', order: 0 };
}

const ui = (panels: Snapshot['ui']['panels'] = {}): Snapshot['ui'] => ({
  collapsed: [], collapsedSessions: [], lastPanels: {}, panels, drafts: {}, suggestionsDismissed: [],
  completionSeen: {}, attentionSeen: {}, archivedProjects: [],
});

const base = {
  agents: [] as Agent[], browsers: [] as BrowserPane[], terminals: [] as TerminalPane[],
  paneOrder: [] as string[], runs: [] as Run[], completionSeen: {}, attentionSeen: {},
};

test('one card per conversation keeps Herdr pane order and puts the current pane first in the facepile', () => {
  const agents = [agent('p2', 't1'), agent('p4', 't1'), agent('p9', 't2')];
  const browsers = [browser('p1', 't1')];
  const cards = conversationCards({
    ...base, panels: [panel('t1'), panel('t2')], agents, browsers,
    paneOrder: ['p1', 'p2', 'p4', 'p9'], ui: ui({ t1: { activePaneId: 'p4', toolOpen: false, toolTab: 'browser', toolWidth: 420, selectedFile: '', browserUrl: '', viewport: '375x812', zoom: 100 } }),
  });
  assert.deepEqual(cards.map(card => card.panel.id), ['t1', 't2'], 'cards follow conversation order');
  assert.deepEqual(cards[0].entries.map(entry => entry.id), ['p1', 'p2', 'p4'], 'the conversation carries its whole pane set');
  assert.equal(cards[0].activePaneId, 'p4', 'the remembered pane is current');
  assert.deepEqual(cards[0].facepile.map(entry => entry.id), ['p4', 'p1', 'p2'], 'the current pane leads the facepile');
  assert.equal(cards[1].activePaneId, 'p9', 'a conversation without an explicit choice falls back to its Agent');
});

test('the facepile shows four panes and counts the rest', () => {
  const agents = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => agent(id, 't1'));
  const cards = conversationCards({ ...base, panels: [panel('t1')], agents, paneOrder: agents.map(item => item.id), ui: ui(), activePanelId: 't1', activePaneOverride: 'p6' });
  assert.equal(cards[0].facepile.length, 4);
  assert.deepEqual(cards[0].facepile.map(entry => entry.id), ['p6', 'p1', 'p2', 'p3'], 'the current pane is first and the rest keep pane order');
  assert.equal(cards[0].overflow, 2, 'the hidden panes become +N');
});

test('the card tone follows attention, then running, then unread', () => {
  const agents = [
    agent('done', 't1', { status: 'done', completedSeq: 2 }),
    agent('run', 't1', { status: 'running' }),
  ];
  const cards = conversationCards({ ...base, panels: [panel('t1')], agents, ui: ui() });
  assert.equal(cards[0].tone, 'running', 'running outranks unread');
  assert.equal(cards[0].unread, 1);

  const waiting = conversationCards({
    ...base, panels: [panel('t1')],
    agents: [...agents, agent('ask', 't1', { status: 'queued', attentionSeq: 3 })],
    attentionSeen: {},
    ui: ui(),
  });
  assert.equal(waiting[0].tone, 'attention', 'a waiting Agent outranks everything');
  assert.equal(waiting[0].attention, true);
});

test('pane tones distinguish unread, waiting, error and idle', () => {
  const entries = mergePaneEntries(
    [
      agent('idle', 't1'),
      agent('unread', 't1', { status: 'done', completedSeq: 4 }),
      agent('ask', 't1', { status: 'queued', attentionSeq: 2 }),
      agent('bad', 't1', { status: 'error' }),
    ],
    [browser('web', 't1')],
    [],
    ['idle', 'unread', 'ask', 'bad', 'web'],
  );
  assert.deepEqual(entries.map(entry => paneTone(entry, {}, {})), ['idle', 'unread', 'attention', 'error', 'idle']);
  assert.equal(paneTone(entries[1], { unread: 4 }, {}), 'idle', 'a seen completion is quiet');
});

test('session stats count conversations, panes, waiting and unread', () => {
  const panels = [panel('t1'), panel('t2')];
  const agents = [
    agent('a1', 't1', { status: 'running' }),
    agent('a2', 't1', { status: 'queued', attentionSeq: 2 }),
    agent('a3', 't2', { status: 'done', completedSeq: 1 }),
    agent('child', 't1', { parentAgentId: 'a1' }),
  ];
  const runs = [
    { id: 'r1', panelId: 't1', agentId: 'a1', status: 'running' as const, steps: [], startedAt: '', requestId: '', prompt: '', contexts: [], userMessageId: '' },
    { id: 'r2', panelId: 't2', agentId: 'a3', status: 'running' as const, steps: [], startedAt: '', requestId: '', prompt: '', contexts: [], userMessageId: '' },
  ];
  const stats = sessionStats(panels, agents, [browser('b1', 't2')], [terminal('x1', 't2')], runs, {}, {});
  assert.deepEqual(stats, { conversations: 2, panes: 5, waiting: 1, running: 2, unread: 1 });
});

test('the primary Agent is the first top-level Agent of the conversation', () => {
  const agents = [agent('child', 't1', { parentAgentId: 'a1' }), agent('a1', 't1'), agent('a2', 't1')];
  assert.equal(primaryAgent(agents, 't1')?.id, 'a1');
  assert.equal(primaryAgent(agents, 't2'), undefined);
});
