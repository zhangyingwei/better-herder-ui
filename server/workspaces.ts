import { execFile } from 'node:child_process';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Status, WorkspaceInfo } from '../shared/types.js';

const TIMEOUT_MS = 3000;
const CACHE_MS = 2000;
type Metadata = Record<string, unknown>;
type SnapshotOptions = { timeout: number; killSignal: 'SIGKILL'; maxBuffer: number; encoding: 'utf8' };
export type SnapshotRunner = (command: string, args: string[], options: SnapshotOptions) => Promise<string>;

function object(value: unknown): Metadata {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : {};
}
function records(value: unknown): Metadata[] { return Array.isArray(value) ? value.map(object) : []; }
function text(value: unknown): string { return typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : ''; }
function cwd(value: unknown): string {
  const path = text(value);
  return path && isAbsolute(path) ? resolve(path) : '';
}
function within(root: string, path: string): boolean {
  const rest = relative(root, path);
  return !rest || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}
function status(value: unknown): Status {
  const state = text(value).toLowerCase();
  if (state === 'working') return 'running';
  if (['idle', 'running', 'queued', 'done', 'error', 'cancelled'].includes(state)) return state as Status;
  return 'idle';
}

/** Project only the documented metadata fields; terminal and session contents never leave this parser. */
export function parseWorkspaces(value: unknown): WorkspaceInfo[] {
  const snapshot = object(object(object(value).result).snapshot);
  const panes = records(snapshot.panes), agents = records(snapshot.agents);
  const result: WorkspaceInfo[] = [];
  for (const workspace of records(snapshot.workspaces)) {
    const id = text(workspace.workspace_id), name = text(workspace.label);
    if (!id || !name || result.some(item => item.id === id)) continue;
    const owned = panes.filter(pane => pane.workspace_id === id);
    const paths = [...new Set(owned.map(pane => cwd(pane.cwd) || cwd(pane.foreground_cwd)).filter(Boolean))];
    // Prefer a real root pane over a pane working in a temporary subdirectory.
    paths.sort((a, b) => Number(basename(b) === name) - Number(basename(a) === name)
      || paths.filter(path => within(b, path)).length - paths.filter(path => within(a, path)).length
      || a.split(sep).length - b.split(sep).length);
    if (!paths.length) continue;
    const identified = new Map<string, WorkspaceInfo['agents'][number]>();
    for (const pane of [...owned, ...agents.filter(agent => agent.workspace_id === id)]) {
      const agentId = text(pane.pane_id), kind = text(pane.agent).toLowerCase();
      if (!agentId || !kind || ['none', 'unknown', 'shell'].includes(kind)) continue;
      const tabId = text(pane.tab_id);
      identified.set(agentId, { id: agentId, name: kind === 'claude' ? 'Claude Code' : kind === 'codex' ? 'Codex' : kind === 'pi' ? 'Pi' : kind === 'omp' ? 'OMP' : kind,
        kind, status: status(pane.agent_status), ...(tabId ? { tabId } : {}) });
    }
    result.push({ id, name, path: paths[0], agents: [...identified.values()] });
  }
  return result;
}

const runSnapshot: SnapshotRunner = (command, args, options) => new Promise((resolve, reject) => {
  execFile(command, args, options, (error, stdout) => error ? reject(error) : resolve(stdout));
});

/** Injection keeps tests independent of the user's Herdr process and environment. */
export function createWorkspaceDiscovery(run: SnapshotRunner = runSnapshot, now = Date.now): () => Promise<WorkspaceInfo[]> {
  let cached: WorkspaceInfo[] | undefined, expires = 0, pending: Promise<WorkspaceInfo[]> | undefined;
  async function load(): Promise<WorkspaceInfo[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Workspace discovery timed out')), TIMEOUT_MS);
      });
      const output = await Promise.race([run('herdr', ['--session', 'default', 'api', 'snapshot'],
        { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }), deadline]);
      return parseWorkspaces(JSON.parse(output));
    } catch { return []; }
    finally { clearTimeout(timer); }
  }
  return async () => {
    if (cached && now() < expires) return structuredClone(cached);
    if (!pending) pending = load().then(result => {
      cached = result; expires = now() + CACHE_MS; return result;
    }).finally(() => { pending = undefined; });
    return structuredClone(await pending);
  };
}

export const discoverWorkspaces: () => Promise<WorkspaceInfo[]> = createWorkspaceDiscovery();
