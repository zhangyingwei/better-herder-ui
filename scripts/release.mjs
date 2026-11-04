import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Publishes every release artifact to GitHub. `npm run build:all` is the
// separate, offline half: this script only builds when asked to, so an existing
// release/ directory can be verified and re-uploaded without rebuilding.
const root = process.cwd();
const args = process.argv.slice(2);
const has = name => args.includes(name);
const valueOf = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const dryRun = has('--dry-run');
const draft = has('--draft');
const skipBuild = has('--skip-build');
const allowDirty = has('--allow-dirty');

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = valueOf('--version') ?? pkg.version;
const tag = valueOf('--tag') ?? `v${version}`;
const releaseDir = join(root, 'release');

const PLATFORMS = {
  'better-herdr-darwin-arm64': ['macOS', 'Apple Silicon'],
  'better-herdr-darwin-x64': ['macOS', 'Intel'],
  'better-herdr-linux-x64': ['Linux (glibc)', 'x86-64'],
  'better-herdr-linux-arm64': ['Linux (glibc)', 'ARM64'],
  'better-herdr-linux-x64-musl': ['Linux (musl)', 'x86-64'],
  'better-herdr-linux-arm64-musl': ['Linux (musl)', 'ARM64'],
  'better-herdr-windows-x64.exe': ['Windows', 'x86-64'],
  'better-herdr-windows-arm64.exe': ['Windows', 'ARM64'],
  [`Better-Herdr-${version}-universal.zip`]: ['macOS', 'Universal（App）'],
  [`Better-Herdr-${version}-windows-x64.zip`]: ['Windows', 'x86-64（托盘）'],
  [`Better-Herdr-${version}-windows-arm64.zip`]: ['Windows', 'ARM64（托盘）'],
};

try {
  await main();
} catch (error) {
  console.error(`Better Herdr 发布失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

async function main() {
  execFileSync('gh', ['--version'], { stdio: 'ignore' });
  try {
    execFileSync('gh', ['auth', 'status'], { stdio: 'ignore' });
  } catch {
    throw new Error('gh 未登录。先运行 `gh auth login`。');
  }

  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty && !allowDirty) {
    throw new Error(`工作区有未提交改动，打出来的包和 tag 会对不上：\n${dirty}\n先提交并推送，或加 --allow-dirty。`);
  }

  if (!skipBuild) run('npm', ['run', 'build:all']);
  const assets = await collectAssets();
  const notes = await buildNotes(assets);
  const notesDir = await mkdtemp(join(tmpdir(), 'better-herdr-release-'));
  const notesFile = join(notesDir, 'notes.md');
  await writeFile(notesFile, notes);

  try {
    const existing = findRelease(tag);
    if (existing) {
      const upload = ['release', 'upload', tag, ...assets.map(({ file }) => file), '--clobber'];
      if (dryRun) {
        console.log(`[dry-run] gh ${upload.join(' ')}`);
      } else {
        run('gh', upload);
      }
    } else {
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const create = [
        'release', 'create', tag,
        '--title', `Better Herdr ${tag}`,
        '--notes-file', notesFile,
        '--target', head,
        ...(draft ? ['--draft'] : []),
        ...assets.map(({ file }) => file),
      ];
      if (dryRun) {
        console.log(`[dry-run] gh ${create.join(' ')}`);
      } else {
        run('gh', create);
      }
    }

    if (dryRun) {
      console.log(`[dry-run] 资产 ${assets.length} 个，tag ${tag}\n`);
      console.log(notes);
      return;
    }
    const url = execFileSync('gh', ['release', 'view', tag, '--json', 'url', '-q', '.url'], { encoding: 'utf8' }).trim();
    console.log(`Better Herdr: 已发布 ${tag}${draft ? '（draft）' : ''} ${url}`);
  } finally {
    await rm(notesDir, { recursive: true, force: true });
  }
}

function run(command, commandArgs) {
  execFileSync(command, commandArgs, { cwd: root, stdio: 'inherit' });
}

function findRelease(tagName) {
  try {
    execFileSync('gh', ['release', 'view', tagName, '--json', 'url'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function collectAssets() {
  const names = (await readdir(releaseDir, { withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => entry.name);
  const missing = Object.keys(PLATFORMS).filter(name => !names.includes(name));
  if (missing.length) {
    throw new Error(`release/ 缺少 ${missing.join('、')}。先运行 \`npm run build:all\`，或去掉 --skip-build。`);
  }
  const assets = [];
  for (const name of Object.keys(PLATFORMS)) {
    const file = join(releaseDir, name);
    const info = await stat(file);
    assets.push({ file, name, size: info.size, sha256: await sha256(file) });
  }
  return assets;
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

async function buildNotes(assets) {
  const rows = assets.map(({ name, size, sha256: digest }) => {
    const [platform, arch] = PLATFORMS[name];
    return `| \`${name}\` | ${platform} | ${arch} | ${(size / 1058576).toFixed(1)} MiB | \`${digest}\` |`;
  });
  const previousTag = execFileSync('git', ['tag', '--sort=-v:refname'], { encoding: 'utf8' })
    .split('\n')
    .map(line => line.trim())
    .find(name => name && name !== tag);
  const commits = execFileSync(
    'git',
    ['log', '--pretty=- %s', '-20', previousTag ? `${previousTag}..HEAD` : 'HEAD'],
    { encoding: 'utf8' },
  ).trim();
  return [
    `Better Herdr ${tag}`,
    '',
    '## 资产',
    '',
    '| 文件 | 平台 | 架构 | 大小 | SHA-256 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 使用',
    '',
    '- macOS：解压 `Better-Herdr-*-universal.zip`，双击 `Better Herdr.app`（纯菜单栏应用，从菜单栏图标退出）。',
    '- Windows：解压对应 zip，双击 `Better Herdr.exe`（托盘启动器，需与本目录的 `better-herdr-server.exe` 放在一起）。',
    '- 首次启动会在数据目录自动生成 HTTPS 证书；其他设备通过 HTTPS 访问时，在工作台「设置 → 文件与访问 → HTTPS 证书」下载根证书并安装。',
    '- Linux 及其他平台：直接运行对应二进制；数据目录默认为 `~/.better-herdr`。',
    '- 不提供 32 位版本：Bun 没有 ia32 运行时。',
    '',
    '## 本次变更',
    '',
    commits || '- 无提交记录',
    '',
  ].join('\n');
}
