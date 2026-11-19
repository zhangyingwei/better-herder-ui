import assert from 'node:assert/strict';
import test from 'node:test';
import { agentAdapter, agentTerminal } from './index.js';
import { genericTerminal } from './generic/index.js';
import { resetAdapters } from './registry.js';
import type { AgentPrompt } from './types.js';

const question: AgentPrompt = {
  id: 'unknown-screen', kind: 'question', title: 'Pick', allowCancel: false, source: 'native', confidence: 'fallback',
  questions: [{ question: 'Pick one', options: [{ label: 'A' }] }],
};

test('an unknown kind resolves to the generic terminal fallback instead of nothing', () => {
  for (const kind of ['other', 'generic', '']) {
    const terminal = agentTerminal(kind);
    assert.equal(terminal, genericTerminal, `${kind} uses the generic fallback object`);
    assert.equal(terminal.detectPrompt('Do you want to proceed?\n  1. Yes\n  2. No', { agentStatus: 'queued', inputReady: false }), null,
      `${kind} never fabricates a question card`);
    assert.equal(terminal.isNoise('Queued follow-up inputs'), false, `${kind} claims no Agent-specific noise`);
    assert.equal(terminal.blocksInput?.('Trust project folder?'), undefined, `${kind} never blocks input on its own`);
    assert.equal(terminal.showsPrompt?.('Trust project folder?', question), undefined, `${kind} claims no Agent-specific matcher`);
  }
  // The transcript side stays strict: an unknown kind is an unsupported parse, not a guess.
  assert.equal(agentAdapter('other'), undefined, 'transcript parsing reports an unsupported kind');
});

test('a registered kind keeps its own terminal parser', () => {
  for (const kind of ['claude', 'codex', 'omp', 'pi'] as const) {
    assert.equal(agentTerminal(kind), agentAdapter(kind)?.terminal, `${kind} has its adapter terminal`);
  }
});

test('the generic fallback is still available after a registry reset', () => {
  resetAdapters();
  assert.equal(agentTerminal('other'), genericTerminal, 'the fallback does not depend on registration');
  assert.equal(agentTerminal('codex'), agentAdapter('codex')?.terminal, 'defaults are re-registered before lookup');
});
