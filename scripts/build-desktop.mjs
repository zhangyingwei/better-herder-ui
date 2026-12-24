import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

// Builds the mygo desktop apps and collects their installers and update assets
// into release/. The Bun server binaries are compiled once by build-binary.mjs
// and copied into desktop/resources/<platform>/bin/ for mygo to merge and sign.

const DESKTOP_PLATFORMS = {
  'darwin/universal': {
    target: 'darwin-universal',
    bun: [
      { target: 'bun-darwin-arm64', raw: 'better-herdr-darwin-arm64', resource: 'darwin-arm64/bin/better-herdr-server' },
      { target: 'bun-darwin-x64', raw: 'better-herdr-darwin-x64', resource: 'darwin-amd64/bin/better-herdr-server' },
    ],
  },
  'windows/amd64': {
    target: 'windows-amd64',
    bun: [{ target: 'bun-windows-x64', raw: 'better-herdr-windows-x64.exe', resource: 'windows-amd64/bin/better-herdr-server.exe' }],
  },
  'windows/arm64': {
    target: 'windows-arm64',
    bun: [{ target: 'bun-windows-arm64', raw: 'better-herdr-windows-arm64.exe', resource: 'windows-arm64/bin/better-herdr-server.exe' }],
  },
  'linux/amd64': {
    target: 'linux-amd64',
    bun: [{ target: 'bun-linux-x64', raw: 'better-herdr-linux-x64', resource: 'linux-amd64/bin/better-herdr-server' }],
  },
  'linux/arm64': {
    target: 'linux-arm64',
    bun: [{ target: 'bun-linux-arm64', raw: 'better-herdr-linux-arm64', resource: 'linux-arm64/bin/better-herdr-server' }],
  },
};

const ALL_PLATFORMS = Object.keys(DESKTOP_PLATFORMS);
const KNOWN_TARGETS = Object.values(DESKTOP_PLATFORMS).map(platform => platform.target).sort((a, b) => b.length - a.length);
const TARGET_PATTERN = KNOWN_TARGETS.join('|');
const MIB = 1048576;
const RAW_TARGETS = [
  'bun-darwin-arm64',
  'bun-darwin-x64',
  'bun-linux-x64',
  'bun-linux-arm64',
  'bun-linux-x64-musl',
  'bun-linux-arm64-musl',
  'bun-windows-x64',
  'bun-windows-arm64',
];
const KEY_PATH = join(homedir(), '.config', 'better-herdr', 'mygo-update.key');

const root = process.cwd();
const desktopDir = join(root, 'desktop');
const releaseDir = join(root, 'release');
const buildDir = join(desktopDir, 'build');
const resourcesDir = join(desktopDir, 'resources');
const startedAt = Date.now();

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(`用法：node scripts/build-desktop.mjs [选项]

  --all                    构建全部桌面平台（默认）
  --platforms <列表>       逗号分隔：${ALL_PLATFORMS.join('、')}
  --skip-bun               复用 desktop/resources/<平台>/bin/ 下已有的服务端二进制，跳过前端与 Bun 编译
  --binaries               同时保证 8 个平台的裸二进制都在 release/（build:all 使用）
  --version <版本>         覆盖 package.json 的版本（传给 mygo build -version）

需要 Bun、Go（go tool mygo）、macOS 的 ditto、Windows 打包用的 zip；
构建 Windows 目标还需要 NSIS（makensis）。更新签名私钥优先取环境变量
MYGO_UPDATER_PRIVATE_KEY，否则读取 ${KEY_PATH}。`);
  process.exit(0);
}

function fail(message) {
  throw new Error(message);
}

function run(command, commandArgs, options = {}) {
  execFileSync(command, commandArgs, { cwd: root, stdio: 'inherit', ...options });
}

function survives(command, commandArgs, options = {}) {
  try {
    execFileSync(command, commandArgs, { stdio: 'ignore', ...options });
    return true;
  } catch {
    return false;
  }
}

function hasCommand(name) {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const extensions = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE').split(';') : [''];
  return dirs.some(dir => extensions.some(extension => existsSync(join(dir, name + extension))));
}

async function fileSize(path) {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() ? info.size : 0;
}

async function requireFile(path, message) {
  const size = await fileSize(path);
  if (size === 0) fail(message ?? `缺少文件或文件为空：${path}`);
  return size;
}

async function parseOptions() {
  const all = args.includes('--all');
  const skipBun = args.includes('--skip-bun');
  const binaries = args.includes('--binaries');
  const requested = [];
  let explicitVersion;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--platforms' || arg.startsWith('--platforms=')) {
      const value = arg.includes('=') ? arg.slice('--platforms='.length) : args[++i];
      if (!value || value.startsWith('--')) fail('--platforms 缺少平台列表');
      requested.push(...value.split(',').map(item => item.trim()).filter(Boolean));
    } else if (arg === '--version' || arg.startsWith('--version=')) {
      const value = arg.includes('=') ? arg.slice('--version='.length) : args[++i];
      if (!value || value.startsWith('--')) fail('--version 缺少版本号');
      explicitVersion = value;
    } else if (['--all', '--skip-bun', '--binaries'].includes(arg)) {
      // handled above
    } else {
      fail(`未知参数：${arg}（node scripts/build-desktop.mjs --help 查看用法）`);
    }
  }
  if (all && requested.length) fail('不能同时使用 --all 与 --platforms');
  const platforms = requested.length ? [...new Set(requested)] : ALL_PLATFORMS;
  for (const platform of platforms) {
    if (!DESKTOP_PLATFORMS[platform]) {
      fail(`不支持的桌面平台：${platform}（可选：${ALL_PLATFORMS.join('、')}）`);
    }
  }
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const version = String(explicitVersion ?? pkg.version).replace(/^v/, '');
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) fail(`无效的版本号：${version}`);
  return { platforms, skipBun, binaries, version, explicitVersion: explicitVersion !== undefined };
}

async function resolveUpdaterKey(env) {
  if (env.MYGO_UPDATER_PRIVATE_KEY?.trim()) return { source: 'env' };
  let text;
  try {
    text = await readFile(KEY_PATH, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { source: 'none' };
    fail(`无法读取更新签名私钥 ${KEY_PATH}：${error instanceof Error ? error.message : error}`);
  }
  if (!text.trim()) fail(`更新签名私钥文件为空：${KEY_PATH}`);
  env.MYGO_UPDATER_PRIVATE_KEY = text;
  return { source: 'file', path: KEY_PATH };
}

function checkTools(platforms, skipBun) {
  if (!skipBun) {
    if (!survives('bun', ['--version'])) fail('找不到 bun。请先安装 https://bun.sh/ 再构建桌面应用。');
  }
  if (!survives('go', ['version'], { cwd: desktopDir })) {
    fail('找不到 go。请先安装 Go 1.27+（https://go.dev/dl/）再构建桌面应用。');
  }
  if (platforms.includes('darwin/universal') && !hasCommand('ditto')) {
    fail('找不到 ditto，无法在非 macOS 上打包 macOS 应用 zip。');
  }
  const buildsWindows = platforms.some(platform => platform.startsWith('windows/'));
  if (buildsWindows) {
    if (!hasCommand('zip')) fail('找不到 zip，无法打包 Windows 便携版 zip。');
    if (process.platform !== 'win32' && !hasCommand('makensis')) {
      fail('找不到 makensis（NSIS）。Windows 安装包需要先安装 NSIS（macOS：brew install makensis），或仅构建非 Windows 平台。');
    }
  }
}

async function prepareBunBinaries(platforms, { skipBun, binaries, version }) {
  const entries = [];
  const seen = new Set();
  for (const platform of platforms) {
    for (const entry of DESKTOP_PLATFORMS[platform].bun) {
      if (seen.has(entry.resource)) continue;
      seen.add(entry.resource);
      entries.push(entry);
    }
  }
  const resourceDirs = new Set(entries.map(entry => entry.resource.split('/')[0]));

  if (skipBun) {
    for (const entry of entries) {
      const dest = join(resourcesDir, entry.resource);
      await requireFile(dest, `缺少 ${dest}。去掉 --skip-bun 重新构建，或先完成一次完整构建。`);
    }
    if (binaries) {
      for (const target of RAW_TARGETS) {
        const raw = rawName(target);
        await requireFile(join(releaseDir, raw), `缺少裸二进制 release/${raw}。去掉 --skip-bun 重新构建。`);
      }
    }
    console.log(`Better Herdr: 复用已有服务端二进制（${entries.length} 个平台资源）`);
    return;
  }

  console.log('Better Herdr: 构建前端与服务端 bundle…');
  run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
    env: { ...process.env, BETTER_HERDR_BUILD_VERSION: version },
  });

  const rawTargets = binaries ? [...RAW_TARGETS] : [...new Set(entries.map(entry => entry.target))];
  console.log(`Better Herdr: 编译 Bun 服务端（${rawTargets.join('、')}）…`);
  run(process.execPath, ['scripts/build-binary.mjs', ...rawTargets.map(target => `--target=${target}`)]);

  // Remove stale platform resources before copying so an old version cannot mix in.
  for (const dir of resourceDirs) {
    await rm(join(resourcesDir, dir, 'bin'), { recursive: true, force: true });
  }
  for (const entry of entries) {
    const src = join(releaseDir, entry.raw);
    await requireFile(src, `Bun 产物缺失：${src}`);
    const dest = join(resourcesDir, entry.resource);
    await mkdir(join(dest, '..'), { recursive: true });
    await copyFile(src, dest);
    await chmod(dest, 0o755);
  }
}

function rawName(target) {
  const platform = target.slice('bun-'.length);
  return `better-herdr-${platform}${target.includes('windows') ? '.exe' : ''}`;
}

async function runMygoBuild(platforms, version, env) {
  await rm(buildDir, { recursive: true, force: true });
  const command = [
    'tool', 'mygo', 'build',
    '-platform', platforms.join(','),
    '-version', version,
    '-o', 'build',
    '-skip-build-command',
  ];
  if (platforms.includes('darwin/universal')) {
    // macOS keeps the existing zip distribution; the dmg is not published.
    command.push('-skip-dmg');
  }
  console.log(`Better Herdr: go tool mygo build -platform ${platforms.join(',')} -version ${version}`);
  execFileSync('go', command, { cwd: desktopDir, env, stdio: 'inherit' });
}

async function listReleaseNames() {
  return (await readdir(releaseDir, { withFileTypes: true }).catch(() => [])).map(entry => entry.name);
}

async function cleanTargetAssets(platforms, version) {
  const names = await listReleaseNames();
  const remove = new Set();
  const rebuiltTargets = new Set(platforms.map(platform => DESKTOP_PLATFORMS[platform].target));

  // Drop current-version deliverables for the platforms being rebuilt and
  // deliverables of every other version; other platforms' current assets stay.
  for (const name of names) {
    if (/^Better-Herdr-.*\.zip$/.test(name) && !name.includes(`-${version}-`)) remove.add(name);
    if (/^better-herdr-setup-.*\.exe$/.test(name) && !name.includes(`-${version}-`)) remove.add(name);
  }
  if (platforms.includes('darwin/universal')) remove.add('Better Herdr.app');
  if (platforms.some(platform => platform.startsWith('windows/'))) remove.add('install.ps1');
  if (platforms.some(platform => platform === 'darwin/universal' || platform.startsWith('linux/'))) remove.add('install.sh');

  const archivePattern = new RegExp(`^better-herdr-(.+)-(${TARGET_PATTERN})\\.tar\\.gz$`);
  const deltaPattern = new RegExp(`^better-herdr-(.+)-to-(.+)-(${TARGET_PATTERN})\\.delta$`);
  for (const name of names) {
    const manifestMatch = /^update-(.+)\.json$/.exec(name);
    if (manifestMatch) {
      const target = manifestMatch[1];
      if (rebuiltTargets.has(target)) {
        remove.add(name);
      } else {
        let manifestVersion;
        try {
          manifestVersion = JSON.parse(await readFile(join(releaseDir, name), 'utf8')).version;
        } catch {
          manifestVersion = undefined;
        }
        if (manifestVersion !== version) remove.add(name);
      }
      continue;
    }
    const archiveMatch = archivePattern.exec(name);
    if (archiveMatch) {
      const [, fileVersion, target] = archiveMatch;
      if (rebuiltTargets.has(target) || fileVersion !== version) remove.add(name);
      continue;
    }
    const deltaMatch = deltaPattern.exec(name);
    if (deltaMatch) {
      const [, , toVersion, target] = deltaMatch;
      if (rebuiltTargets.has(target) || toVersion !== version) remove.add(name);
      continue;
    }
  }

  for (const name of names) {
    if (platforms.includes('darwin/universal') && /^Better-Herdr-.*-universal\.zip$/.test(name)) remove.add(name);
    if (platforms.includes('windows/amd64') && (/^Better-Herdr-.*-windows-x64\.zip$/.test(name) || /^better-herdr-setup-.*-amd64\.exe$/.test(name))) remove.add(name);
    if (platforms.includes('windows/arm64') && (/^Better-Herdr-.*-windows-arm64\.zip$/.test(name) || /^better-herdr-setup-.*-arm64\.exe$/.test(name))) remove.add(name);
  }
  for (const name of remove) await rm(join(releaseDir, name), { recursive: true, force: true });
}

async function copyIfPresent(from, to, required, message) {
  const size = await fileSize(from);
  if (size === 0) {
    if (required) fail(message ?? `缺少文件或文件为空：${from}`);
    return false;
  }
  await copyFile(from, to);
  return true;
}

async function copyGeneratedFiles(targetDir, destinationNames, { requiredArchive }) {
  for (const name of destinationNames) {
    await copyIfPresent(join(targetDir, name), join(releaseDir, name), requiredArchive && name.endsWith('.tar.gz'), undefined);
  }
  // Delta files only exist when an earlier release was available.
  const entries = await readdir(targetDir).catch(() => []);
  for (const name of entries) {
    if (name.startsWith('better-herdr-') && name.includes('-to-') && name.endsWith('.delta')) {
      await copyIfPresent(join(targetDir, name), join(releaseDir, name), true);
    }
  }
}

async function writeWindowsPortableZip(arch, targetDir, version) {
  const amd = arch === 'x64' ? 'amd64' : 'arm64';
  const zipName = `Better-Herdr-${version}-windows-${arch}.zip`;
  const folderName = `Better Herdr-windows-${arch}`;
  const stageRoot = join(buildDir, `.portable-${arch}`);
  const folder = join(stageRoot, folderName);
  await rm(stageRoot, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const skip = new Set([
    `better-herdr-${version}-windows-${amd}.tar.gz`,
    `update-windows-${amd}.json`,
    'install.ps1',
    `better-herdr-setup-${version}-${amd}.exe`,
  ]);
  for (const entry of await readdir(targetDir, { withFileTypes: true })) {
    if (skip.has(entry.name) || entry.name.endsWith('.delta')) continue;
    await cp(join(targetDir, entry.name), join(folder, entry.name), { recursive: true });
  }
  await writeFile(join(folder, 'README.txt'), `Better Herdr（Windows 便携版）

1. 双击「Better Herdr.exe」启动；托盘出现图标后会自动打开浏览器。
2. 托盘菜单可以重新打开工作台、复制访问地址、打开数据目录、检查更新…和退出。
3. 数据保存在 %USERPROFILE%\\.better-herdr，可用 BETTER_HERDR_DATA 指定其他目录。
4. 需要本机运行 Herdr。默认连接 %APPDATA%\\herdr\\herdr.sock 对应的命名管道；命名会话或自定义位置时，用 BETTER_HERDR_SOCKET 指向「herdr status」输出的 socket（裸路径会自动补 \\\\.\\pipe\\ 前缀）。
5. 首次启动会在数据目录生成 HTTPS 证书；其他设备访问时，在工作台「设置 → 文件与访问 → HTTPS 证书」下载根证书并安装。
`);
  const zipPath = join(releaseDir, zipName);
  await rm(zipPath, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zipPath, folderName], { cwd: stageRoot, stdio: 'inherit' });
  await rm(stageRoot, { recursive: true, force: true });
  return zipPath;
}

async function collectScript(name, candidates) {
  let content;
  for (const candidate of candidates) {
    const file = join(candidate, name);
    const size = await fileSize(file);
    if (size === 0) continue;
    const data = await readFile(file);
    if (content && !content.equals(data)) fail(`多个平台生成的 ${name} 内容不一致，无法合并到 release/${name}`);
    content = data;
  }
  if (!content) return false;
  await writeFile(join(releaseDir, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
  return true;
}

async function mergeChecksums(version) {
  const generated = join(buildDir, 'SHA256SUMS');
  if ((await fileSize(generated)) === 0) return false;
  const sums = new Map();
  const existing = join(releaseDir, 'SHA256SUMS');
  const parse = (text, filterOldVersion) => {
    for (const line of text.split('\n')) {
      const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
      if (!match) continue;
      const name = match[2];
      // A partial rebuild drops checksums of other versions, keeping deltas to this version.
      if (filterOldVersion && /-\d+\.\d+\.\d+[^-/]*-/.test(name) && !name.includes(`-${version}-`)) continue;
      sums.set(name, match[1]);
    }
  };
  if ((await fileSize(existing)) > 0) parse(await readFile(existing, 'utf8'), true);
  parse(await readFile(generated, 'utf8'), false);
  const body = [...sums.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, sum]) => `${sum}  ${name}`).join('\n') + '\n';
  await writeFile(existing, body, { mode: 0o644 });
  return true;
}

async function collectRelease(platforms, version, key) {
  await mkdir(releaseDir, { recursive: true });
  await cleanTargetAssets(platforms, version);

  const scripts = { 'install.sh': [], 'install.ps1': [] };
  const copied = [];

  for (const platform of platforms) {
    const { target } = DESKTOP_PLATFORMS[platform];
    const targetDir = join(buildDir, target);
    if (!existsSync(targetDir)) fail(`mygo 构建缺少目标目录：${targetDir}`);
    const updateName = `update-${target}.json`;
    const archiveName = `better-herdr-${version}-${target}.tar.gz`;
    const hasKey = key.source !== 'none';

    if (platform === 'darwin/universal') {
      const sourceApp = join(targetDir, 'Better Herdr.app');
      const server = join(sourceApp, 'Contents', 'Resources', 'bin', 'better-herdr-server');
      await requireFile(server, `mygo 应用内缺少服务端二进制：${server}`);
      await chmod(server, 0o755);
      const app = join(releaseDir, 'Better Herdr.app');
      await cp(sourceApp, app, { recursive: true });
      // Finder/Ditto would otherwise add AppleDouble (._*) files to the zip.
      if (process.platform === 'darwin' && hasCommand('xattr')) {
        execFileSync('xattr', ['-cr', app], { stdio: 'inherit' });
      }
      const zip = join(releaseDir, `Better-Herdr-${version}-universal.zip`);
      await rm(zip, { force: true });
      execFileSync('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', app, zip], { stdio: 'inherit' });
      copied.push(zip);
      if (await copyIfPresent(join(targetDir, archiveName), join(releaseDir, archiveName), hasKey)) copied.push(join(releaseDir, archiveName));
      if (await copyIfPresent(join(targetDir, updateName), join(releaseDir, updateName), hasKey)) copied.push(join(releaseDir, updateName));
      await copyGeneratedFiles(targetDir, [], { requiredArchive: false });
      scripts['install.sh'].push(targetDir);
      console.log(`Better Herdr: 已生成 ${app} 与 ${zip}`);
    } else if (platform.startsWith('windows/')) {
      const amd = platform.endsWith('/amd64') ? 'amd64' : 'arm64';
      const arch = platform.endsWith('/amd64') ? 'x64' : 'arm64';
      const exe = join(targetDir, 'Better Herdr.exe');
      await requireFile(exe, `mygo Windows 构建缺少 ${exe}`);
      const server = join(targetDir, 'bin', 'better-herdr-server.exe');
      await requireFile(server, `mygo Windows 应用缺少服务端：${server}`);
      const installer = `better-herdr-setup-${version}-${amd}.exe`;
      await requireFile(join(targetDir, installer), `Windows 安装包未生成（${installer}）。请确认已安装 NSIS（makensis）并重新构建。`);
      const zip = await writeWindowsPortableZip(arch, targetDir, version);
      copied.push(zip);
      if (await copyIfPresent(join(targetDir, archiveName), join(releaseDir, archiveName), hasKey)) copied.push(join(releaseDir, archiveName));
      if (await copyIfPresent(join(targetDir, updateName), join(releaseDir, updateName), hasKey)) copied.push(join(releaseDir, updateName));
      if (await copyIfPresent(join(targetDir, installer), join(releaseDir, installer), true)) copied.push(join(releaseDir, installer));
      await copyGeneratedFiles(targetDir, [], { requiredArchive: false });
      scripts['install.ps1'].push(targetDir);
      console.log(`Better Herdr: 已生成 ${zip} 与 ${installer}`);
    } else {
      const server = join(targetDir, 'bin', 'better-herdr-server');
      await requireFile(server, `mygo Linux 应用缺少服务端二进制：${server}`);
      await chmod(server, 0o755);
      if (await copyIfPresent(join(targetDir, archiveName), join(releaseDir, archiveName), true)) copied.push(join(releaseDir, archiveName));
      if (await copyIfPresent(join(targetDir, updateName), join(releaseDir, updateName), hasKey)) copied.push(join(releaseDir, updateName));
      await copyGeneratedFiles(targetDir, [], { requiredArchive: false });
      scripts['install.sh'].push(targetDir);
      console.log(`Better Herdr: 已收集 ${archiveName}`);
    }
  }

  for (const [name, candidates] of Object.entries(scripts)) {
    if (candidates.length === 0) continue;
    if (!(await collectScript(name, candidates))) {
      if (key.source === 'none') continue;
      fail(`构建产物中缺少 ${name}`);
    }
  }
  await mergeChecksums(version);

  if (key.source === 'none') {
    console.warn('Better Herdr: 未找到更新签名私钥（MYGO_UPDATER_PRIVATE_KEY 或 ~/.config/better-herdr/mygo-update.key）。本次构建不生成 update-*.json 与签名更新归档；发布前必须配置私钥重新构建。');
  } else {
    console.log(`Better Herdr: 更新签名私钥来源：${key.source === 'env' ? '环境变量 MYGO_UPDATER_PRIVATE_KEY' : key.path}`);
  }

  // Summary of release assets for the requested version and platforms.
  const names = await listReleaseNames();
  const relevant = names.filter(name => {
    if (/^Better-Herdr-.*\.zip$/.test(name)) return name.includes(`-${version}-`);
    if (/^better-herdr-setup-/.test(name)) return name.includes(`-${version}-`) && name.endsWith('.exe');
    if (/^update-/.test(name)) return name.endsWith('.json');
    if (name.includes(`-${version}-`)) return name.endsWith('.tar.gz') || name.endsWith('.delta');
    return false;
  }).sort();
  console.log(`\nBetter Herdr: release/ 当前版本资产（${relevant.length} 个）：`);
  for (const name of relevant) {
    const size = await fileSize(join(releaseDir, name));
    console.log(`  ${name}  ${(size / MIB).toFixed(1)} MiB`);
  }
  console.log(`Better Herdr: 桌面构建完成，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
}

try {
  const options = await parseOptions();
  const mygoConfig = JSON.parse(await readFile(join(desktopDir, 'mygo.json'), 'utf8'));
  if (!options.explicitVersion && mygoConfig.version && mygoConfig.version !== options.version) {
    console.warn(`Better Herdr: desktop/mygo.json version（${mygoConfig.version}）与 package.json（${options.version}）不一致；本次以 -version ${options.version} 构建。`);
  }
  checkTools(options.platforms, options.skipBun);
  const env = { ...process.env };
  const key = await resolveUpdaterKey(env);
  await prepareBunBinaries(options.platforms, options);
  await runMygoBuild(options.platforms, options.version, env);
  // Verify mygo produced the app artifacts before touching release/.
  for (const platform of options.platforms) {
    const { target } = DESKTOP_PLATFORMS[platform];
    const dir = join(buildDir, target);
    if (!existsSync(dir)) fail(`mygo build 没有产出 ${target} 目录；检查 desktop 代码与 mygo 配置。`);
  }
  await collectRelease(options.platforms, options.version, key);
} catch (error) {
  console.error(`Better Herdr 桌面构建失败：${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
