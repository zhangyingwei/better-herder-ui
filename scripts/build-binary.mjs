import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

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

await mkdir(join(root, 'release'), { recursive: true });
const outputs = targets.length
  ? targets.map(target => ({ target, outfile: join(root, 'release', outputName(target)) }))
  : [{ target: undefined, outfile: join(root, 'release', 'better-herdr') }];

for (const { target, outfile } of outputs) {
  const command = ['build', join(root, 'build/server.mjs'), '--compile', '--outfile', outfile];
  if (target) command.push(`--target=${target}`);
  execFileSync('bun', command, { stdio: 'inherit' });
  await chmod(outfile, 0o755);
  const bytes = (await stat(outfile)).size;
  console.log(`${outfile}  ${(bytes / 1058576).toFixed(1)} MiB  sha256=${await sha256(outfile)}`);
}
