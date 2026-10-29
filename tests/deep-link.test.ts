import test from 'node:test';
import assert from 'node:assert/strict';
import { agentDeepLinkTarget, deepLinkUrl, parseAgentDeepLink } from '../src/deep-link.js';
import type { Snapshot } from '../shared/types.js';

test('parseAgentDeepLink reads a bounded agent id from the query string', () => {
  assert.equal(parseAgentDeepLink('?agent=a1'), 'a1');
  assert.equal(parseAgentDeepLink('agent=%20a1%20'), 'a1');
  assert.equal(parseAgentDeepLink('?agent='), null);
  assert.equal(parseAgentDeepLink('?agent=%20%20'), null);
  assert.equal(parseAgentDeepLink('?agent=' + 'x'.repeat(201)), null);
  assert.equal(parseAgentDeepLink('?other=a1'), null);
});

test('deepLinkUrl is the inverse of the parser', () => {
  assert.equal(parseAgentDeepLink(new URL(deepLinkUrl('a b'), 'https://example.test').search), 'a b');
});

test('agentDeepLinkTarget only accepts a live top-level Agent in a live panel', () => {
  const snapshot = {
    agents: [
      { id: 'a1', panelId: 'p1', parentAgentId: null },
      { id: 'child', panelId: 'p1', parentAgentId: 'a1' },
      { id: 'orphan', panelId: 'missing', parentAgentId: null },
    ],
    panels: [{ id: 'p1' }],
  } as unknown as Pick<Snapshot, 'agents' | 'panels'>;
  assert.equal(agentDeepLinkTarget(snapshot, 'a1')?.panel.id, 'p1');
  assert.equal(agentDeepLinkTarget(snapshot, 'child'), null);
  assert.equal(agentDeepLinkTarget(snapshot, 'orphan'), null);
  assert.equal(agentDeepLinkTarget(snapshot, 'missing'), null);
});
