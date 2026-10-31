import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { resolveRuntimeConfig } from './runtime-config.js';

declare const __BH_VERSION__: string | undefined;

export const VERSION = typeof __BH_VERSION__ === 'string' ? __BH_VERSION__ : '0.0.0-dev';

export type CliCommand =
  | { command: 'serve' }
  | { command: 'url' }
  | { command: 'version' }
  | { command: 'help' };

export function parseCli(argv: string[]): CliCommand {
  const [first] = argv;
  if (!first || first === 'serve') return { command: 'serve' };
  if (first === 'url') return { command: 'url' };
  if (first === '--version' || first === '-v') return { command: 'version' };
  if (first === '--help' || first === '-h') return { command: 'help' };
  throw new Error(`未知命令：${first}`);
}

export function usage(): string {
  return [
    '用法：better-herdr [命令]',
    '',
    '命令：',
    '  serve                      启动服务（默认）',
    '  url                        打印当前数据目录的访问地址',
    '  --version, -v              显示版本',
    '  --help, -h                 显示帮助',
  ].join('\n');
}

export async function printUrl(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<void> {
  const runtime = resolveRuntimeConfig(env, cwd, { production: true });
  const token = (await readFile(join(runtime.dataDir, 'access-token'), 'utf8')).trim();
  // A production start may have walked past an occupied port; the server
  // records the port it actually bound so `url` and the running service agree.
  const recorded = Number((await readFile(join(runtime.dataDir, 'port'), 'utf8').catch(() => '')).trim());
  const port = Number.isInteger(recorded) && recorded >= 1 && recorded <= 65_535 ? recorded : runtime.port;
  const scheme = runtime.tlsRequested ? 'https' : 'http';
  console.log(`${scheme}://127.0.0.1:${port}/#token=${token}`);
}
