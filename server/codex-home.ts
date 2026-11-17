import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const CACHE_MS = 30_000;
const cache = new Map<string, { home: string | null; at: number }>();

/**
 * The CODEX_HOME in a process's environment.
 *
 * A launcher can keep one Codex store per profile; the pane's own foreground process is
 * the only reliable place to learn which store it writes. `/proc` is exact on Linux.
 * macOS exposes the environment with `ps -E` to the same user, after the arguments.
 */
export async function codexHomeForProcess(pid: number, argv: readonly string[] = []): Promise<string | null> {
  const key = `${pid}\0${argv.join('\0')}`;
  const known = cache.get(key);
  if (known && Date.now() - known.at < CACHE_MS) return known.home;
  const home = await read(pid);
  cache.delete(key);
  cache.set(key, { home, at: Date.now() });
  if (cache.size > 128) cache.delete(cache.keys().next().value!);
  return home;
}

async function read(pid: number): Promise<string | null> {
  let home: string | null = null;
  try {
    if (process.platform === 'linux') {
      const environment = await readFile(`/proc/${pid}/environ`, 'utf8');
      home = environment.split('\0').find(entry => entry.startsWith('CODEX_HOME='))?.slice('CODEX_HOME='.length) || null;
    } else if (process.platform === 'darwin') {
      const { stdout } = await exec('/bin/ps', ['-E', '-ww', '-p', String(pid), '-o', 'command='], { timeout: 3000 });
      home = codexHomeFromPsLine(stdout);
    }
  } catch { home = null; }
  return home !== null && isAbsolute(home) && await isDirectory(home) ? home : null;
}

async function isDirectory(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

/**
 * CODEX_HOME in one `ps -E -o command=` line. The environment follows the arguments,
 * space-separated, so the last assignment wins; a path may contain spaces, so its value
 * runs to the next `NAME=`. An argument spelled `CODEX_HOME=/path` is taken only when the
 * environment has none, which the directory check narrows.
 */
export function codexHomeFromPsLine(text: string): string | null {
  return [...text.matchAll(/(?:^|\s)CODEX_HOME=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/g)].at(-1)?.[1] || null;
}
