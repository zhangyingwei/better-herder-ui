import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Bun 1.4 has no 32-bit targets. musl builds cover Alpine and other non-glibc images.
const ALL_TARGETS = [
  'bun-darwin-arm64',
  'bun-darwin-x64',
  'bun-linux-x64',
  'bun-linux-arm64',
  'bun-linux-x64-musl',
  'bun-linux-arm64-musl',
  'bun-windows-x64',
  'bun-windows-arm64',
];

const root = process.cwd();
const args = process.argv.slice(2);
const all = args.includes('--all');
const requested = args.filter(arg => arg.startsWith('--target=')).map(arg => arg.slice('--target='.length));
const targets = all ? ALL_TARGETS : requested;
let outDirArg;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--out-dir' || arg.startsWith('--out-dir=')) {
    const value = arg.includes('=') ? arg.slice('--out-dir='.length) : args[++i];
    if (!value || value.startsWith('--')) throw new Error('--out-dir 缺少目录');
    outDirArg = value;
  }
}
const outDir = outDirArg ? resolve(root, outDirArg) : join(root, 'release');

try {
  execFileSync('bun', ['--version'], { stdio: 'ignore' });
} catch {
  throw new Error('找不到 bun。请先安装 https://bun.sh/，或改用 `npm start` 运行 build/server.mjs。');
}

for (const target of targets) {
  if (!/^bun-[a-z0-9-]+$/.test(target)) throw new Error(`无效的编译目标：${target}`);
}

function outputName(target) {
  const platform = target.slice('bun-'.length);
  return `better-herdr-${platform}${target.includes('windows') ? '.exe' : ''}`;
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

await mkdir(outDir, { recursive: true });
const outputs = targets.length
  ? targets.map(target => ({ target, outfile: join(outDir, outputName(target)) }))
  : [{ target: undefined, outfile: join(outDir, 'better-herdr') }];

for (const { target, outfile } of outputs) {
  const command = ['build', join(root, 'build/server.mjs'), '--compile', '--outfile', outfile];
  if (target) command.push(`--target=${target}`);
  execFileSync('bun', command, { stdio: 'inherit' });
  await chmod(outfile, 0o755);
  const bytes = (await stat(outfile)).size;
  console.log(`${outfile}  ${(bytes / 1048576).toFixed(1)} MiB  sha256=${await sha256(outfile)}`);
}
