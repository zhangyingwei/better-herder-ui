/**
 * Discovery for terminal-browser panes that live inside Herdr tabs.
 *
 * `terminal-browser ls --all --json` is the only source of the CDP port; the
 * Herdr snapshot decides which of those panes are still part of a live tab.
 * Discovery is best-effort: a missing binary, a timeout, or malformed output
 * yields an empty list so the rest of the snapshot keeps working.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BrowserPane } from '../shared/types.js';

const exec = promisify(execFile);

/** The parts of a Herdr pane discovery needs; the service passes its native panes. */
export interface HerdrPaneRef { pane_id: string; tab_id: string }

/** One terminal-browser instance, normalised from the CLI output. */
export interface BrowserPaneSource {
  paneId: string;
  panelId: string;
  cdpPort: number;
  title: string;
  url: string;
}

export type BrowserPaneRunner = (bin: string, args: string[]) => Promise<{ stdout: string }>;

/** Resolves the live browser panes for the given Herdr panes. */
export type BrowserPaneDiscovery = (panes: readonly HerdrPaneRef[]) => Promise<BrowserPane[]>;

export interface BrowserPaneDiscoveryOptions {
  /** Defaults to `TERMINAL_BROWSER_BIN`, then `terminal-browser`. */
  bin?: string;
  /** Test seam; the real runner uses `execFile`. */
  run?: BrowserPaneRunner;
  ttlMs?: number;
  now?: () => number;
}

export const BROWSER_PANE_DISCOVERY = {
  ttlMs: 2000,
  timeoutMs: 1500,
  maxBufferBytes: 2 * 1024 * 1024,
} as const;

const defaultRun: BrowserPaneRunner = async (bin, args) => {
  const result = await exec(bin, args, {
    timeout: BROWSER_PANE_DISCOVERY.timeoutMs,
    maxBuffer: BROWSER_PANE_DISCOVERY.maxBufferBytes,
    encoding: 'utf8',
  });
  return { stdout: String(result.stdout ?? '') };
};

function instanceList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const browsers = (value as { browsers?: unknown } | null)?.browsers;
  return Array.isArray(browsers) ? browsers : [];
}

function port(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535 ? value : 0;
}

/**
 * Normalise the CLI's `browsers[]`. The active tab supplies the title and URL;
 * without one the pane is still mirrored (a fresh browser may not paint yet).
 */
export function parseBrowserPaneSources(value: unknown): BrowserPaneSource[] {
  const sources: BrowserPaneSource[] = [];
  const seen = new Set<string>();
  for (const item of instanceList(value)) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { cdpPort?: unknown; pane?: { pane?: unknown; tab?: unknown } | null; tabs?: unknown };
    const paneId = typeof entry.pane?.pane === 'string' ? entry.pane.pane.trim() : '';
    const panelId = typeof entry.pane?.tab === 'string' ? entry.pane.tab.trim() : '';
    const cdpPort = port(entry.cdpPort);
    if (!paneId || !panelId || !cdpPort || seen.has(paneId)) continue;
    const tabs = (Array.isArray(entry.tabs) ? entry.tabs : [])
      .filter((tab): tab is { title?: unknown; url?: unknown; active?: unknown } => Boolean(tab) && typeof tab === 'object');
    const tab = tabs.find(candidate => candidate.active === true) ?? tabs[0];
    seen.add(paneId);
    sources.push({
      paneId,
      panelId,
      cdpPort,
      title: typeof tab?.title === 'string' ? tab.title : '',
      url: typeof tab?.url === 'string' ? tab.url : '',
    });
  }
  return sources;
}

/**
 * Keep only instances whose pane and tab still exist in the Herdr snapshot.
 * `order` is the pane's index in Herdr's own visual order.
 */
export function selectBrowserPanes(sources: readonly BrowserPaneSource[], panes: readonly HerdrPaneRef[]): BrowserPane[] {
  const live = new Map(panes.map((pane, index) => [pane.pane_id, { pane, index }]));
  const result: BrowserPane[] = [];
  for (const source of sources) {
    const entry = live.get(source.paneId);
    // A pane ID belongs to exactly one tab; a mismatched tab means the output is stale.
    if (!entry || entry.pane.tab_id !== source.panelId) continue;
    result.push({
      id: source.paneId,
      panelId: source.panelId,
      title: source.title,
      url: source.url,
      cdpPort: source.cdpPort,
      order: entry.index,
    });
  }
  return result.sort((a, b) => a.order - b.order);
}

/** Parse one CLI response and filter it against the live Herdr panes. */
export function parseBrowserPaneOutput(output: string, panes: readonly HerdrPaneRef[]): BrowserPane[] {
  let value: unknown;
  try { value = JSON.parse(output); } catch { return []; }
  return selectBrowserPanes(parseBrowserPaneSources(value), panes);
}

/**
 * Create a cached discovery function. The raw CLI result is cached for two
 * seconds, while filtering against Herdr runs on every call so a closed pane
 * disappears from the very next snapshot. Failures are cached as "no panes"
 * for the same window instead of retrying on every refresh.
 */
export function createBrowserPaneDiscovery(options: BrowserPaneDiscoveryOptions = {}): BrowserPaneDiscovery {
  const bin = options.bin ?? process.env.TERMINAL_BROWSER_BIN ?? 'terminal-browser';
  const run = options.run ?? defaultRun;
  const ttlMs = options.ttlMs ?? BROWSER_PANE_DISCOVERY.ttlMs;
  const now = options.now ?? Date.now;
  let cache: { at: number; sources: BrowserPaneSource[] } | undefined;
  let inflight: Promise<BrowserPaneSource[]> | undefined;

  async function sources(): Promise<BrowserPaneSource[]> {
    if (cache && now() - cache.at < ttlMs) return cache.sources;
    if (!inflight) {
      const task = run(bin, ['ls', '--all', '--json'])
        .then(result => parseBrowserPaneSources(JSON.parse(result.stdout)))
        .catch(() => [] as BrowserPaneSource[]);
      inflight = task;
      void task.finally(() => { if (inflight === task) inflight = undefined; });
    }
    const fresh = await inflight;
    cache = { at: now(), sources: fresh };
    return fresh;
  }

  return async panes => selectBrowserPanes(await sources(), panes);
}
