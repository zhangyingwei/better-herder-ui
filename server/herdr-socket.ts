import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

const WINDOWS_PIPE_PREFIX = '\\\\.\\pipe\\';
// Herdr rejects these in session names; ignoring an invalid value falls back to
// the default session instead of joining an arbitrary path.
const SESSION_NAME = /^[A-Za-z0-9._-]+$/;

export interface HerdrSocketOptions {
  /** An explicit socket path wins over every environment variable. */
  socketPath?: string;
  /** Injectable for tests. */
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

const joinFor = (platform: NodeJS.Platform, ...parts: string[]) =>
  platform === 'win32' ? win32.join(...parts) : posix.join(...parts);

const firstNonEmpty = (...values: (string | undefined)[]) => {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return '';
};

/**
 * Mirrors Herdr's own socket resolution: an explicit override, then its
 * HERDR_SOCKET_PATH override, then a named session, then the default endpoint.
 * On Windows the endpoint is a named pipe under %APPDATA%\\herdr; Node's
 * net.Socket requires the full \\.\pipe\ prefix, which a bare path from
 * `herdr status` does not include.
 */
export function resolveHerdrSocketPath(options: HerdrSocketOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const configured = firstNonEmpty(options.socketPath, env.BETTER_HERDR_SOCKET, env.HERDR_SOCKET_PATH);
  if (configured) return normalizeHerdrSocketPath(configured, platform);

  const configDir = herdrConfigDir(platform, env, home);
  const session = env.HERDR_SESSION?.trim();
  const socket = session && SESSION_NAME.test(session) && session !== '.' && session !== '..'
    ? joinFor(platform, configDir, 'sessions', session, 'herdr.sock')
    : joinFor(platform, configDir, 'herdr.sock');
  return normalizeHerdrSocketPath(socket, platform);
}

/** Herdr checks XDG_CONFIG_HOME first on every platform, then %APPDATA% on Windows. */
export function herdrConfigDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return joinFor(platform, xdg, 'herdr');
  if (platform === 'win32') {
    const roaming = env.APPDATA?.trim() || joinFor(platform, home, 'AppData', 'Roaming');
    return joinFor(platform, roaming, 'herdr');
  }
  return joinFor(platform, home, '.config', 'herdr');
}

export function normalizeHerdrSocketPath(socketPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || socketPath.startsWith('\\\\')) return socketPath;
  return `${WINDOWS_PIPE_PREFIX}${socketPath}`;
}

/**
 * The value Herdr expects in `HERDR_SOCKET_PATH`: a bare Windows path.
 * Herdr's CLI derives its `-client.sock` path from this value and then adds
 * `\\.\pipe\` itself via `GenericNamespaced`; handing it the Node-form path
 * would produce `\\.\pipe\\\.\pipe\...` and miss the running server.
 */
export function herdrSocketEnvPath(socketPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || !socketPath.startsWith(WINDOWS_PIPE_PREFIX)) return socketPath;
  return socketPath.slice(WINDOWS_PIPE_PREFIX.length);
}
