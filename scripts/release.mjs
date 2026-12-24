import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

// Publishes every release artifact to GitHub. `build:all` is the separate,
// offline half: this script only builds when asked to, so an existing
// release/ directory can be verified and re-uploaded without rebuilding.
const root = process.cwd();
const args = process.argv.slice(2);
const has = name => args.includes(name);
const valueOf = name => {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} 缺少参数值`);
  return value;
};

const dryRun = has('--dry-run');
const draft = has('--draft');
const skipBuild = has('--skip-build');
const allowDirty = has('--allow-dirty');
const notesFileArg = valueOf('--notes-file');

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = String(valueOf('--version') ?? pkg.version).replace(/^v/, '');
const tag = valueOf('--tag') ?? `v${version}`;
const releaseDir = join(root, 'release');
const desktopDir = join(root, 'desktop');
const KEY_PATH = join(homedir(), '.config', 'better-herdr', 'mygo-update.key');
const MIB = 1048576;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const digestCache = new Map();

const RAW_BINARIES = [
  ['better-herdr-darwin-arm64', '裸二进制', 'macOS Apple Silicon'],
  ['better-herdr-darwin-x64', '裸二进制', 'macOS Intel'],
  ['better-herdr-linux-x64', '裸二进制', 'Linux glibc x86-64'],
  ['better-herdr-linux-arm64', '裸二进制', 'Linux glibc ARM64'],
  ['better-herdr-linux-x64-musl', '裸二进制', 'Linux musl x86-64'],
  ['better-herdr-linux-arm64-musl', '裸二进制', 'Linux musl ARM64'],
  ['better-herdr-windows-x64.exe', '裸二进制', 'Windows x86-64'],
  ['better-herdr-windows-arm64.exe', '裸二进制', 'Windows ARM64'],
];

const UPDATE_TARGETS = [
  ['darwin-universal', 'macOS', 'Universal'],
  ['windows-amd64', 'Windows', 'x86-64'],
  ['windows-arm64', 'Windows', 'ARM64'],
  ['linux-amd64', 'Linux', 'x86-64'],
  ['linux-arm64', 'Linux', 'ARM64'],
];

const DESKTOP_PACKAGES = [
  [`Better-Herdr-${version}-universal.zip`, 'macOS 桌面', 'Universal（App）'],
  [`Better-Herdr-${version}-windows-x64.zip`, 'Windows 桌面', 'x86-64 便携版'],
  [`Better-Herdr-${version}-windows-arm64.zip`, 'Windows 桌面', 'ARM64 便携版'],
];

const OPTIONAL_INSTALLERS = [
  [`better-herdr-setup-${version}-amd64.exe`, 'Windows 安装包', 'x86-64（NSIS）'],
  [`better-herdr-setup-${version}-arm64.exe`, 'Windows 安装包', 'ARM64（NSIS）'],
];

const OPTIONAL_SCRIPTS = [
  ['install.sh', '安装脚本', 'macOS / Linux'],
  ['install.ps1', '安装脚本', 'Windows'],
  ['SHA256SUMS', '校验和', 'sha256sum 清单'],
];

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

  const mygo = await validateMygoConfig();
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty && !allowDirty) {
    throw new Error(`工作区有未提交改动，打出来的包和 tag 会对不上：\n${dirty}\n先提交并推送，或加 --allow-dirty。`);
  }

  if (!skipBuild) {
    await ensureBuildKey();
    run(process.execPath, ['scripts/build-desktop.mjs', '--all', '--binaries', '--version', version]);
  }
  const assets = await collectAssets(mygo);
  const notes = notesFileArg ? await readFile(notesFileArg, 'utf8') : await buildNotes(assets);
  if (!notes.trim()) throw new Error(notesFileArg ? `发布说明文件为空：${notesFileArg}` : '生成的发布说明为空');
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
      console.log(`[dry-run] 资产 ${assets.length} 个，tag ${tag}，版本 ${version}\n`);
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

async function validateMygoConfig() {
  let config;
  try {
    config = JSON.parse(await readFile(join(desktopDir, 'mygo.json'), 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 desktop/mygo.json：${error instanceof Error ? error.message : error}`, { cause: error });
  }
  const updates = config.updates;
  if (!updates || typeof updates !== 'object') throw new Error('desktop/mygo.json 缺少 updates 配置');
  if (typeof updates.publicKey !== 'string' || !updates.publicKey.trim()) {
    throw new Error('desktop/mygo.json 的 updates.publicKey 为空');
  }
  const raw = Buffer.from(updates.publicKey.trim(), 'base64');
  if (raw.length !== 32) throw new Error('desktop/mygo.json 的 updates.publicKey 不是有效的 Ed25519 公钥（应为 32 字节 base64）');
  if (typeof config.identifier !== 'string' || !config.identifier.trim()) {
    throw new Error('desktop/mygo.json 缺少 identifier，无法校验更新签名');
  }
  if (typeof updates.github !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(updates.github)) {
    throw new Error('desktop/mygo.json 的 updates.github 必须是 owner/name');
  }
  if (config.version && config.version !== version) {
    console.warn(`Better Herdr: 注意 desktop/mygo.json version（${config.version}）与发布版本（${version}）不同；构建通过 -version 覆盖。`);
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
  return { github: updates.github, publicKey, identifier: config.identifier.trim() };
}

async function ensureBuildKey() {
  if (process.env.MYGO_UPDATER_PRIVATE_KEY?.trim()) return;
  let text;
  try {
    text = await readFile(KEY_PATH, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`发布构建必须提供更新签名私钥：设置 MYGO_UPDATER_PRIVATE_KEY 或把私钥放到 ${KEY_PATH}。否则已安装应用无法更新到这个版本。`, { cause: error });
    }
    throw new Error(`无法读取更新签名私钥 ${KEY_PATH}：${error instanceof Error ? error.message : error}`, { cause: error });
  }
  if (!text.trim()) throw new Error(`更新签名私钥文件为空：${KEY_PATH}`);
}

function findRelease(tagName) {
  try {
    execFileSync('gh', ['release', 'view', tagName, '--json', 'url'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function statFile(path) {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() && info.size > 0 ? info : undefined;
}

async function collectAssets(mygo) {
  const names = (await readdir(releaseDir, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isFile())
    .map(entry => entry.name);
  const nameSet = new Set(names);
  const missing = [];
  const required = [
    ...RAW_BINARIES.map(([name]) => name),
    ...DESKTOP_PACKAGES.map(([name]) => name),
    ...UPDATE_TARGETS.flatMap(([target]) => [`update-${target}.json`, `better-herdr-${version}-${target}.tar.gz`]),
  ];
  for (const name of required) {
    if (!nameSet.has(name)) missing.push(name);
  }
  if (missing.length) {
    throw new Error(`release/ 缺少 ${missing.join('、')}。先运行 \`npm run build:all\`，或去掉 --skip-build。`);
  }

  const ordered = [];
  const labels = new Map();
  const add = async (name, description, requiredNonEmpty = true) => {
    if (ordered.some(entry => entry === name)) return;
    const file = join(releaseDir, name);
    const info = requiredNonEmpty ? await statFile(file) : await stat(file).catch(() => undefined);
    if (!info || (!requiredNonEmpty && !info.isFile())) {
      if (requiredNonEmpty) throw new Error(`release/${name} 不存在或为空`);
      return;
    }
    ordered.push(name);
    labels.set(name, description);
  };

  for (const [target, platform, arch] of UPDATE_TARGETS) {
    const manifestName = `update-${target}.json`;
    const archiveName = `better-herdr-${version}-${target}.tar.gz`;
    const manifestPath = join(releaseDir, manifestName);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(`无法解析 release/${manifestName}：${error instanceof Error ? error.message : error}`, { cause: error });
    }
    if (manifest.version !== version) {
      throw new Error(`release/${manifestName} 的版本是 ${manifest.version}，不是 ${version}`);
    }
    if (typeof manifest.signature !== 'string' || !manifest.signature.trim()) {
      throw new Error(`release/${manifestName} 缺少签名（构建时没有更新签名私钥）`);
    }
    const expectedPrefix = `https://github.com/${mygo.github}/releases/download/${tag}/`;
    if (manifest.url !== `${expectedPrefix}${archiveName}`) {
      throw new Error(`release/${manifestName} 的更新地址 ${manifest.url} 与资产 ${archiveName} 或 tag ${tag} 不匹配（应为 ${expectedPrefix}${archiveName}）`);
    }
    const archiveInfo = await statFile(join(releaseDir, archiveName));
    if (!archiveInfo) throw new Error(`release/${archiveName} 不存在或为空`);
    if (manifest.size !== archiveInfo.size) {
      throw new Error(`release/${manifestName} 记录的归档大小 ${manifest.size} 与 ${archiveName} 实际大小 ${archiveInfo.size} 不一致`);
    }
    const archiveDigest = await sha256Digest(join(releaseDir, archiveName));
    verifyUpdateSignatures(
      mygo.publicKey,
      mygo.identifier,
      { kind: 'archive', target, version: manifest.version, from: '' },
      archiveDigest,
      manifest,
      `release/${manifestName} 的归档 ${archiveName}`,
    );
    await add(manifestName, ['更新清单', `${platform} ${arch}`]);
    await add(archiveName, ['更新归档', `${platform} ${arch}`]);
    for (const delta of manifest.deltas ?? []) {
      if (typeof delta.url !== 'string' || !delta.url.startsWith(expectedPrefix)) {
        throw new Error(`release/${manifestName} 的增量更新地址 ${delta.url} 不在 ${expectedPrefix} 下`);
      }
      const deltaName = basename(delta.url);
      if (delta.url !== `${expectedPrefix}${deltaName}`) {
        throw new Error(`release/${manifestName} 的增量更新地址 ${delta.url} 与 tag ${tag} 或资产名 ${deltaName} 不匹配`);
      }
      if (typeof delta.from !== 'string' || !delta.from.trim()) {
        throw new Error(`release/${manifestName} 的增量更新 ${deltaName} 缺少 from 版本`);
      }
      const deltaInfo = await statFile(join(releaseDir, deltaName));
      if (!deltaInfo) throw new Error(`release/${manifestName} 引用了增量更新 ${deltaName}，但 release/${deltaName} 不存在或为空`);
      if (delta.size !== deltaInfo.size) {
        throw new Error(`release/${manifestName} 记录的增量更新大小 ${delta.size} 与 ${deltaName} 实际大小 ${deltaInfo.size} 不一致`);
      }
      const deltaDigest = await sha256Digest(join(releaseDir, deltaName));
      verifyUpdateSignatures(
        mygo.publicKey,
        mygo.identifier,
        { kind: 'delta', target, version: manifest.version, from: delta.from },
        deltaDigest,
        delta,
        `release/${manifestName} 的增量更新 ${deltaName}`,
      );
      await add(deltaName, ['更新增量', `${platform} ${arch}（来自 ${delta.from}）`]);
    }
  }

  for (const [name, platform, arch] of DESKTOP_PACKAGES) {
    await add(name, [platform, arch]);
  }
  for (const [name, platform, arch] of OPTIONAL_INSTALLERS) {
    if (nameSet.has(name)) await add(name, [platform, arch]);
  }
  for (const [name, platform, arch] of RAW_BINARIES) {
    await add(name, [platform, arch]);
  }
  for (const [name, platform, arch] of OPTIONAL_SCRIPTS) {
    if (nameSet.has(name)) await add(name, [platform, arch]);
  }

  const assets = [];
  for (const name of ordered) {
    const file = join(releaseDir, name);
    const info = await statFile(file);
    if (!info) throw new Error(`release/${name} 不存在或为空`);
    assets.push({ file, name, size: info.size, sha256: await sha256(file), description: labels.get(name) });
  }
  return assets;
}

function sha256Digest(file) {
  const cached = digestCache.get(file);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => {
        const digest = hash.digest();
        digestCache.set(file, digest);
        resolve(digest);
      })
      .on('error', reject);
  });
}

async function sha256(file) {
  return (await sha256Digest(file)).toString('hex');
}

function verifyEd25519(publicKey, message, signatureBase64, label) {
  if (typeof signatureBase64 !== 'string' || !signatureBase64.trim()) {
    throw new Error(`${label} 缺少签名`);
  }
  const signature = Buffer.from(signatureBase64.trim(), 'base64');
  if (signature.length !== 64) {
    throw new Error(`${label} 不是有效的 Ed25519 签名（base64 解码后应为 64 字节）`);
  }
  if (!verifySignature(null, message, publicKey, signature)) {
    throw new Error(`${label} 校验失败：与 desktop/mygo.json 的 publicKey 不匹配或文件/清单被篡改`);
  }
}

function updateStatement(identifier, meta, digest) {
  return Buffer.from(
    `mygo-update-file-2\napp ${identifier}\nkind ${meta.kind}\ntarget ${meta.target}\nversion ${meta.version}\nfrom ${meta.from}\nsha256 ${digest.toString('hex')}\n`,
    'utf8',
  );
}

function verifyUpdateSignatures(publicKey, identifier, meta, digest, entry, label) {
  if (typeof entry.signature2 !== 'string' || !entry.signature2.trim()) {
    throw new Error(`${label} 缺少 signature2（mygo 运行时要求 v2 文件签名）`);
  }
  verifyEd25519(publicKey, digest, entry.signature, `${label} 的 signature（v1 摘要签名）`);
  verifyEd25519(publicKey, updateStatement(identifier, meta, digest), entry.signature2, `${label} 的 signature2（v2 statement 签名）`);
}

async function buildNotes(assets) {
  const rows = assets.map(({ name, size, sha256: digest, description }) => {
    const [platform, detail] = description;
    return `| \`${name}\` | ${platform} | ${detail} | ${(size / MIB).toFixed(1)} MiB | \`${digest}\` |`;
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
    '| 文件 | 平台 | 架构 / 说明 | 大小 | SHA-256 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 安装与更新',
    '',
    `- macOS：解压 \`Better-Herdr-${version}-universal.zip\`，打开 \`Better Herdr.app\`。应用常驻菜单栏（不占 Dock），从菜单栏图标可打开工作台、复制访问地址、退出，以及通过「检查更新…」在线更新。应用位于项目的 \`release/\` 时，首次启动会自动迁移项目内的 \`.better-herdr\`。`,
    '- Windows：便携版解压 `Better-Herdr-*-windows-x64.zip`（ARM64 用 `-windows-arm64.zip`）后双击 `Better Herdr.exe`；或运行 `better-herdr-setup-*.exe` 安装。应用常驻托盘，内含 `bin\\better-herdr-server.exe`，托盘菜单提供「检查更新…」在线更新。',
    '- Linux：运行 `install.sh` 可把应用安装到 `~/.local` 并创建桌面条目；也可解压 `better-herdr-*-linux-*.tar.gz` 后直接运行 `better-herdr`。托盘菜单提供「检查更新…」在线更新。',
    '- 已安装应用通过各自平台的 `update-<target>.json`、对应 `.tar.gz` 归档与 `.delta` 增量更新；发布时请保留完整更新资产，历史版本的归档供后续增量更新使用。',
    '- 首次启动会在数据目录自动生成 HTTPS 证书；其他设备通过 HTTPS 访问时，在工作台「设置 → 文件与访问 → HTTPS 证书」下载根证书并安装。',
    '- 其他平台可直接运行对应的裸二进制（`musl` 版适配 Alpine 等非 glibc 环境），数据目录默认为 `~/.better-herdr`；不提供 32 位版本。',
    '',
    '## 本次变更',
    '',
    commits || '- 无提交记录',
    '',
  ].join('\n');
}
