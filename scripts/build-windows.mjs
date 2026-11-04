import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';

// Pairs the Bun server build for each Windows architecture with a native tray
// launcher. The launcher stays a separate executable so the server can still be
// run directly from a terminal or a service manager.
const ARCHES = [
  { arch: 'x64', goarch: 'amd64' },
  { arch: 'arm64', goarch: 'arm64' },
];

const README = `Better Herdr（Windows）

1. 双击「Better Herdr.exe」启动。托盘出现图标后会自动打开浏览器。
2. 托盘菜单可以重新打开工作台、复制访问地址、打开数据目录和退出。
3. 数据保存在 %USERPROFILE%\\.better-herdr，可用 BETTER_HERDR_DATA 指定其他目录。
4. 需要本机运行 Herdr。默认连接 %APPDATA%\\herdr\\herdr.sock 对应的命名管道；命名会话或自定义位置时，用 BETTER_HERDR_SOCKET 指向「herdr status」输出的 socket（裸路径会自动补 \\\\.\\pipe\\ 前缀）。
5. 如果浏览器没有自动打开，用托盘菜单「复制访问地址」粘贴到浏览器。
6. 首次启动会在数据目录生成 HTTPS 证书；其他设备访问时，在工作台「设置 → 文件与访问 → HTTPS 证书」下载根证书并安装。
`;

const root = process.cwd();
const release = join(root, 'release');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

try {
  execFileSync('go', ['version'], { stdio: 'ignore' });
} catch {
  throw new Error('找不到 go。请先安装 Go 1.24+（https://go.dev/dl/）再打包 Windows 托盘。');
}

for (const { arch } of ARCHES) {
  const server = join(release, `better-herdr-windows-${arch}.exe`);
  if (!existsSync(server)) {
    throw new Error(`缺少 ${server}，请先运行 node scripts/build-binary.mjs --target=bun-windows-x64 --target=bun-windows-arm64`);
  }
}

for (const { arch, goarch } of ARCHES) {
  const directory = join(release, `Better Herdr-windows-${arch}`);
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });

  const tray = join(release, `.windows-tray-${arch}.exe`);
  await rm(tray, { force: true });
  execFileSync(
    'go',
    ['-C', join('scripts', 'windows-tray'), 'build', '-trimpath', '-ldflags', `-H windowsgui -s -w -X main.version=${pkg.version}`, '-o', tray, '.'],
    { cwd: root, stdio: 'inherit', env: { ...process.env, GOOS: 'windows', GOARCH: goarch, CGO_ENABLED: '0' } },
  );
  await chmod(tray, 0o755);

  await cp(tray, join(directory, 'Better Herdr.exe'));
  await rm(tray, { force: true });
  await cp(join(release, `better-herdr-windows-${arch}.exe`), join(directory, 'better-herdr-server.exe'));
  await writeFile(join(directory, 'README.txt'), README);

  // `zip` keeps the archive free of macOS AppleDouble files; an ASCII file name
  // avoids the CP437/UTF-8 naming differences between unzip and Explorer.
  const zip = join(release, `Better-Herdr-${pkg.version}-windows-${arch}.zip`);
  await rm(zip, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zip, basename(directory)], { cwd: release });

  const serverSize = (await stat(join(directory, 'better-herdr-server.exe'))).size;
  const traySize = (await stat(join(directory, 'Better Herdr.exe'))).size;
  const zipSize = (await stat(zip)).size;
  console.log(
    `Better Herdr: ${directory}（服务 ${(serverSize / 1058576).toFixed(1)} MiB，托盘 ${(traySize / 1058576).toFixed(1)} MiB）`,
  );
  console.log(`Better Herdr: 已生成 ${zip}（${(zipSize / 1058576).toFixed(1)} MiB）`);
}
