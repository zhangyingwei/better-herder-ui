import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

if (process.platform !== 'darwin') throw new Error('build:app 只支持 macOS');

const root = process.cwd();
const release = join(root, 'release');
const arm = join(release, 'better-herdr-darwin-arm64');
const intel = join(release, 'better-herdr-darwin-x64');
for (const file of [arm, intel]) {
  if (!existsSync(file)) {
    throw new Error(`缺少 ${file}，请先运行 node scripts/build-binary.mjs --target=bun-darwin-arm64 --target=bun-darwin-x64`);
  }
}

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const app = join(release, 'Better Herdr.app');
const contents = join(app, 'Contents');
const macos = join(contents, 'MacOS');
const resources = join(contents, 'Resources');
await rm(app, { recursive: true, force: true });
await mkdir(macos, { recursive: true });
await mkdir(resources, { recursive: true });

const universal = join(release, '.better-herdr-universal');
await rm(universal, { force: true });
execFileSync('lipo', ['-create', arm, intel, '-output', universal]);
await cp(universal, join(macos, 'better-herdr-server'));
await rm(universal, { force: true });
await chmod(join(macos, 'better-herdr-server'), 0o755);

// The menu bar launcher is a tiny AppKit program. It owns the status item and
// supervises the actual server binary; keeping them separate means the server
// stays a plain command-line executable that can also run on its own.
const sdk = execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim();
const swift = join(root, 'scripts', 'menubar.swift');
const launcherArm = join(release, '.Better Herdr-arm64');
const launcherX64 = join(release, '.Better Herdr-x64');
for (const [target, out] of [['arm64-apple-macos13', launcherArm], ['x86_64-apple-macos13', launcherX64]]) {
  execFileSync('swiftc', ['-O', '-swift-version', '5', '-sdk', sdk, '-target', target, swift, '-o', out], { stdio: 'inherit' });
}
const launcher = join(macos, 'Better Herdr');
execFileSync('lipo', ['-create', launcherArm, launcherX64, '-output', launcher]);
await chmod(launcher, 0o755);
await rm(launcherArm, { force: true });
await rm(launcherX64, { force: true });

const iconset = join(release, '.AppIcon.iconset');
await rm(iconset, { recursive: true, force: true });
await mkdir(iconset, { recursive: true });
const iconSizes = [
  ['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64],
  ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512],
  ['512x512', 512], ['512x512@2x', 1024],
];
for (const [name, size] of iconSizes) {
  execFileSync('sips', ['-z', String(size), String(size), join(root, 'public', 'icon-512.png'), '--out', join(iconset, `icon_${name}.png`)], { stdio: 'ignore' });
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(resources, 'AppIcon.icns')]);
await rm(iconset, { recursive: true, force: true });

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Better Herdr</string>
  <key>CFBundleDisplayName</key><string>Better Herdr</string>
  <key>CFBundleIdentifier</key><string>dev.better-herdr.app</string>
  <key>CFBundleExecutable</key><string>Better Herdr</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>${pkg.version}</string>
  <key>CFBundleVersion</key><string>${pkg.version}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
await writeFile(join(contents, 'Info.plist'), plist);

execFileSync('xattr', ['-cr', app]);
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);

const zip = join(release, `Better-Herdr-${pkg.version}-universal.zip`);
await rm(zip, { force: true });
execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]);

const binarySize = (await stat(join(macos, 'better-herdr-server'))).size;
const zipSize = (await stat(zip)).size;
console.log(`Better Herdr: 已生成 ${app}（universal，可执行文件 ${(binarySize / 1058576).toFixed(1)} MiB）`);
console.log(`Better Herdr: 已生成 ${zip}（${(zipSize / 1058576).toFixed(1)} MiB）`);
