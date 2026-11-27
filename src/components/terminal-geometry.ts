import type { Terminal } from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { TerminalGeometry } from '@gkoreli/ghostty-vt-js/geometry';

const terminals = new WeakMap<HTMLElement, Terminal>();
const installed = new WeakSet<typeof Terminal>();

/** Share the live public geometry without guessing from the container size. */
export function installTerminalGeometryAccess(TerminalClass: typeof Terminal): void {
  if (installed.has(TerminalClass)) return;
  installed.add(TerminalClass);
  const open = TerminalClass.prototype.open;
  TerminalClass.prototype.open = function (parent: HTMLElement) {
    open.call(this, parent);
    terminals.set(parent, this);
  };
}

export function terminalGeometry(host: HTMLElement | null | undefined): TerminalGeometry | undefined {
  return host ? terminals.get(host)?.geometryAuthority : undefined;
}
