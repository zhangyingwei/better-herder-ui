import test from 'node:test';
import assert from 'node:assert/strict';
const geometry = await import('../src/components/terminal-geometry.js').catch(() => ({} as typeof import('../src/components/terminal-geometry.js')));

test('scroll metrics follow the terminal geometry authority rather than host-height guesses', () => {
  assert.equal(typeof geometry.installTerminalGeometryAccess, 'function', 'the terminal geometry bridge must exist');
  const host = {} as HTMLElement;
  let opens = 0;
  const metrics = { width: 8, height: 18, baseline: 14 };
  class FakeTerminal {
    geometryAuthority = { metrics };
    open(parent: HTMLElement) { assert.equal(parent, host); opens++; }
  }
  geometry.installTerminalGeometryAccess(FakeTerminal as unknown as Parameters<typeof geometry.installTerminalGeometryAccess>[0]);
  geometry.installTerminalGeometryAccess(FakeTerminal as unknown as Parameters<typeof geometry.installTerminalGeometryAccess>[0]);
  assert.equal(geometry.terminalGeometry(host), undefined);
  new FakeTerminal().open(host);
  assert.equal(opens, 1, 'reinstalling does not chain duplicate wrappers');
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 18);
  metrics.height = 22;
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 22, 'font changes use fresh geometry');
});
