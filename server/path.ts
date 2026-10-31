import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Finder launches an app with launchd's minimal PATH, not the user's shell
 * configuration. The server discovers `claude`, `codex`, `pi` and `herdr` by
 * name, so those directories have to be present before discovery runs.
 *
 * Explicit `BETTER_HERDR_PATH` entries come first; the caller's existing PATH
 * order is preserved and only missing common locations are appended.
 */
export function enrichPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  const explicit = (env.BETTER_HERDR_PATH ?? '').split(delimiter).map(value => value.trim()).filter(Boolean);
  const candidates = [
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.asdf', 'shims'),
    join(home, '.local', 'share', 'mise', 'shims'),
    join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  if (env.APPDATA) candidates.push(join(env.APPDATA, 'npm'));

  // nvm keeps one bin directory per installed Node version.
  const nvm = join(home, '.nvm', 'versions', 'node');
  try {
    for (const version of readdirSync(nvm).sort().reverse()) {
      const bin = join(nvm, version, 'bin');
      if (existsSync(bin)) candidates.push(bin);
    }
  } catch { /* nvm is optional */ }

  const entries = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const present = new Set(entries);
  const extra: string[] = [];
  for (const dir of candidates) {
    if (present.has(dir) || !existsSync(dir)) continue;
    present.add(dir);
    extra.push(dir);
  }

  const explicitDirs = explicit.filter((dir, index) => explicit.indexOf(dir) === index && existsSync(dir));
  const explicitSet = new Set(explicitDirs);
  const rest = entries.filter(dir => !explicitSet.has(dir));
  env.PATH = [...explicitDirs, ...rest, ...extra].join(delimiter);
}
