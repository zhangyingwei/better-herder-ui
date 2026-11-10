import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import type { Agent, Panel, Project } from '../shared/types';
import { AttentionBanner } from '../src/components/AttentionBanner';

const projects: Project[] = [{ id: 'proj1', name: '项目一', path: '/tmp/one', createdAt: '2026-10-29T00:00:00.000Z', browserUrl: '' }];
const panels: Panel[] = [{ id: 'p1', projectId: 'proj1', sessionId: 'proj1', title: '会话一', branch: '', createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z' }];

function waiting(id: string, seq: number, text: string): Agent {
  return { id, panelId: 'p1', parentAgentId: null, kind: 'claude', name: 'Claude', status: 'queued', model: '', reasoning: '', attentionSeq: seq, pendingInput: { text } };
}

function render(agents: Agent[]) {
  return renderToStaticMarkup(createElement(AttentionBanner, { agents, projects, panels, onJump: () => {} }));
}

test('a single waiting Agent renders one compact row with a live status', () => {
  const html = render([waiting('a1', 1, 'Approve this command?')]);
  assert.match(html, /attention-item-single/, 'single row variant');
  assert.match(html, /Approve this command\?/);
  assert.match(html, /role="status"/);
  assert.doesNotMatch(html, /attention-banner-toggle/, 'no expand control for one Agent');
});

test('multiple waiting Agents render a counted header and an expand control', () => {
  const html = render([waiting('a1', 1, 'First?'), waiting('a2', 2, 'Second?')]);
  assert.match(html, /2 个 Agent 在等你/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /First\?/);
  assert.doesNotMatch(html, /Second\?/, 'collapsed by default');
});

test('no waiting Agents render nothing', () => {
  assert.equal(render([]), '');
});
