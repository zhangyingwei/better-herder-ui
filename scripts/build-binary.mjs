import { execFileSync } from 'node:child_process';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const target = args.find(arg => arg.startsWith('--target='))?.slice('--target='.length);
const outfile = join(root, 'release', 'better-herdr');

try {
  execFileSync('bun', ['--version'], { stdio: 'ignore' });
} catch {
  throw new Error('找不到 bun。请先安装 https://bun.sh/，或改用 `npm start` 运行 build/server.mjs。');
}

await mkdir(join(root, 'release'), { recursive: true });
const command = ['build', join(root, 'build/server.mjs'), '--compile', '--outfile', outfile];
if (target) command.push(`--target=${target}`);
execFileSync('bun', command, { stdio: 'inherit' });
await chmod(outfile, 0o755);
const size = (await stat(outfile)).size;
console.log(`Better Herdr: 已生成 ${outfile}（${(size / 1058576).toFixed(1)} MiB）`);
