import type { Terminal } from '@gkoreli/ghostty-vt-js/browser-terminal';
import type { TerminalGeometry } from '@gkoreli/ghostty-vt-js/geometry';

const terminals = new WeakMap<HTMLElement, Terminal>();
const registered = new WeakMap<HTMLElement, TerminalGeometry>();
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

/**
 * Register a geometry owner whose DOM host is not a main-thread `Terminal`
 * (the worker host keeps its geometry on the main thread). Returns the
 * unregister function for effect cleanup.
 */
export function registerTerminalGeometry(host: HTMLElement, geometry: TerminalGeometry): () => void {
  registered.set(host, geometry);
  return () => {
    if (registered.get(host) === geometry) registered.delete(host);
  };
}

/** Gestures read one owner regardless of which engine is painting. */
export function terminalGeometry(host: HTMLElement | null | undefined): TerminalGeometry | undefined {
  if (!host) return undefined;
  return registered.get(host) ?? terminals.get(host)?.geometryAuthority;
}
