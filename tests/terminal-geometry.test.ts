import test from 'node:test';
import assert from 'node:assert/strict';
import type { TerminalGeometry } from '@gkoreli/ghostty-vt-js/geometry';
const geometry = await import('../src/components/terminal-geometry.js').catch(() => ({} as typeof import('../src/components/terminal-geometry.js')));
type TerminalClass = Parameters<typeof geometry.installTerminalGeometryAccess>[0];

function fakeGeometry(height: number): TerminalGeometry {
  return { metrics: { width: 8, height, baseline: 14 } } as unknown as TerminalGeometry;
}

test('scroll metrics follow the terminal geometry authority rather than host-height guesses', () => {
  assert.equal(typeof geometry.installTerminalGeometryAccess, 'function', 'the terminal geometry bridge must exist');
  const host = {} as HTMLElement;
  let opens = 0;
  const metrics = { width: 8, height: 18, baseline: 14 };
  class FakeTerminal {
    geometryAuthority = { metrics };
    open(parent: HTMLElement) { assert.equal(parent, host); opens++; }
  }
  geometry.installTerminalGeometryAccess(FakeTerminal as unknown as TerminalClass);
  geometry.installTerminalGeometryAccess(FakeTerminal as unknown as TerminalClass);
  assert.equal(geometry.terminalGeometry(host), undefined);
  new FakeTerminal().open(host);
  assert.equal(opens, 1, 'reinstalling does not chain duplicate wrappers');
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 18);
  metrics.height = 22;
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 22, 'font changes use fresh geometry');
});

test('registerTerminalGeometry serves hosts without a main-thread Terminal and unregisters cleanly', () => {
  assert.equal(typeof geometry.registerTerminalGeometry, 'function', 'the worker geometry registry must exist');
  const host = {} as HTMLElement;
  const registered = fakeGeometry(21);
  const release = geometry.registerTerminalGeometry(host, registered);
  assert.equal(geometry.terminalGeometry(host), registered, 'a registered owner answers for the host');
  release();
  assert.equal(geometry.terminalGeometry(host), undefined, 'unregistering removes the owner');
  release();
  assert.equal(geometry.terminalGeometry(host), undefined, 'a second cleanup is a no-op');
});

test('a registered worker geometry wins over a main-thread terminal on the same host', () => {
  const host = {} as HTMLElement;
  class FakeTerminal {
    geometryAuthority = fakeGeometry(18);
    open(parent: HTMLElement) { assert.equal(parent, host); }
  }
  geometry.installTerminalGeometryAccess(FakeTerminal as unknown as TerminalClass);
  const terminal = new FakeTerminal();
  terminal.open(host);
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 18, 'the main-thread terminal provides a fallback');
  const registered = fakeGeometry(26);
  const release = geometry.registerTerminalGeometry(host, registered);
  assert.equal(geometry.terminalGeometry(host), registered, 'the explicit registration has priority');
  release();
  assert.equal(geometry.terminalGeometry(host)?.metrics.height, 18, 'the terminal fallback returns after unregistering');
});
