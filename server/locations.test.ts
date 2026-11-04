import assert from 'node:assert/strict';
import test from 'node:test';
import { listLocations } from './locations.js';
import { isWithinRoot } from './trust.js';

/**
 * Every test injects the filesystem view: a map from the requested path to its
 * canonical path (missing means unreadable or absent). That keeps the Windows
 * and Linux branches runnable on a macOS host.
 */
function fakeFs(directories: Record<string, string | null | Promise<string | null>>, options: {
  names?: Record<string, string[]>;
  text?: Record<string, string>;
} = {}) {
  return {
    resolveDirectory: async (path: string): Promise<string | null> => {
      const value = directories[path];
      return value === undefined ? null : value;
    },
    listNames: async (path: string): Promise<string[]> => {
      const value = options.names?.[path];
      if (!value) throw new Error(`unreadable: ${path}`);
      return value;
    },
    readText: async (path: string): Promise<string> => {
      const value = options.text?.[path];
      if (value === undefined) throw new Error(`missing: ${path}`);
      return value;
    },
  };
}

function posixTrust(windows = false) {
  return async (path: string, roots: string[]) => roots.some(root => isWithinRoot(root, path, windows));
}

test('Windows enumerates readable drive letters, skips unreadable and timed-out probes', async () => {
  const hanging = new Promise<string | null>(() => { /* never answers */ });
  const late = new Promise<string | null>(resolve => { setTimeout(() => resolve('F:\\'), 40); });
  const fs = fakeFs({
    'C:\\': 'C:\\',
    'D:\\': 'D:\\',
    'C:\\Users\\me': 'C:\\Users\\me',
    'E:\\': null,
    'F:\\': late,
    'G:\\': hanging,
  });
  const result = await listLocations([], {
    platform: 'win32',
    home: 'C:\\Users\\me',
    systemDrive: 'D:',
    driveTimeoutMs: 10,
    canonicalRoots: async roots => roots,
    isTrusted: posixTrust(true),
    readMounts: async () => { throw new Error('not linux'); },
    ...fs,
  });
  assert.equal(result.platform, 'win32');
  const volumes = result.locations.filter(entry => entry.group === 'volumes');
  assert.deepEqual(volumes.map(entry => entry.name), ['D:', 'C:'], '系统盘在前，其余按名称；不可读、超时和迟到的探测都跳过');
  assert.deepEqual(volumes.map(entry => entry.kind), ['drive', 'drive']);
  assert.deepEqual(result.locations.filter(entry => entry.group === 'places').map(entry => entry.name), ['主目录'], '缺失的常用位置静默跳过');
});

test('Windows falls back to the home drive when SystemDrive is missing', async () => {
  const fs = fakeFs({ 'C:\\': 'C:\\', 'C:\\Users\\me': 'C:\\Users\\me' });
  const result = await listLocations([], {
    platform: 'win32', home: 'C:\\Users\\me', systemDrive: undefined,
    canonicalRoots: async roots => roots, isTrusted: posixTrust(true), readMounts: async () => { throw new Error('no mounts'); }, ...fs,
  });
  assert.deepEqual(result.locations.filter(entry => entry.group === 'volumes').map(entry => entry.path), ['C:\\']);
});

test('Windows realpath drive roots regain their separator', async () => {
  // Node's realpath returns `D:` for `D:\` on Windows; the picker must still
  // receive an absolute root or the next browse request is rejected.
  const fs = fakeFs({ 'D:\\': 'D:', 'C:\\Users\\me': 'C:\\Users\\me' });
  const result = await listLocations([], {
    platform: 'win32', home: 'C:\\Users\\me', systemDrive: 'D:',
    canonicalRoots: async roots => roots, isTrusted: posixTrust(true), readMounts: async () => { throw new Error('no mounts'); }, ...fs,
  });
  assert.deepEqual(result.locations.filter(entry => entry.group === 'volumes').map(entry => [entry.name, entry.path]), [
    ['D:', 'D:\\'],
  ]);
});

test('macOS lists the startup disk and real /Volumes directories once', async () => {
  const fs = fakeFs({
    '/': '/',
    '/Users/me': '/Users/me',
    '/Users/me/Desktop': '/Users/me/Desktop',
    '/Volumes/Data': '/Volumes/Data',
    '/Volumes/backup-link': '/Volumes/Data',
    '/Volumes/.hidden': '/Volumes/.hidden',
  }, { names: { '/Volumes': ['Data', 'backup-link', '.hidden', 'Missing'] } });
  const result = await listLocations([], {
    platform: 'darwin', home: '/Users/me', canonicalRoots: async roots => roots, isTrusted: posixTrust(), ...fs,
  });
  assert.equal(result.platform, 'darwin');
  assert.deepEqual(result.locations.filter(entry => entry.group === 'places').map(entry => [entry.name, entry.path]), [
    ['主目录', '/Users/me'], ['桌面', '/Users/me/Desktop'],
  ]);
  assert.deepEqual(result.locations.filter(entry => entry.group === 'volumes').map(entry => [entry.name, entry.path, entry.kind]), [
    ['启动磁盘', '/', 'root'],
    ['Data', '/Volumes/Data', 'volume'],
  ], '同名卷的别名指向同一真实路径时只保留一次');
});

test('Linux reads XDG directories and falls back for missing keys', async () => {
  const fs = fakeFs({
    '/home/me': '/home/me',
    '/home/me/桌面': '/home/me/桌面',
    '/home/me/Downloads': '/home/me/Downloads',
    '/home/me/Documents': '/home/me/Documents',
  }, {
    text: {
      '/home/me/.config/user-dirs.dirs': [
        '# written by xdg-user-dirs-update',
        'XDG_DESKTOP_DIR="$HOME/桌面"',
        'XDG_DOWNLOAD_DIR="${HOME}/Downloads"',
      ].join('\n'),
    },
  });
  const result = await listLocations([], {
    platform: 'linux', home: '/home/me', canonicalRoots: async roots => roots, isTrusted: posixTrust(),
    readMounts: async () => { throw new Error('no mounts'); }, ...fs,
  });
  assert.deepEqual(result.locations.filter(entry => entry.group === 'places').map(entry => [entry.name, entry.path]), [
    ['主目录', '/home/me'],
    ['桌面', '/home/me/桌面'],
    ['文档', '/home/me/Documents'],
    ['下载', '/home/me/Downloads'],
  ], '缺少 XDG_DOCUMENTS_DIR 时回退 ~/Documents');
});

test('Linux filters the mount table and decodes escaped mount points', async () => {
  const fs = fakeFs({
    '/': '/',
    '/mnt/data': '/mnt/data',
    '/media/usb': '/media/usb',
    '/run/media/me/stick': '/run/media/me/stick',
    '/srv/extra': '/srv/extra',
    '/mnt/my disk': '/mnt/my disk',
  });
  const result = await listLocations([], {
    platform: 'linux', home: '/home/me', canonicalRoots: async roots => roots, isTrusted: posixTrust(),
    readMounts: async () => [
      '/dev/sda1 / ext4 rw 0 0',
      '/dev/sdb1 /mnt/data ext4 rw 0 0',
      '/dev/sdc1 /media/usb vfat rw 0 0',
      'overlay /var/lib/docker/overlay2/abc overlay rw 0 0',
      '/dev/sdd1 /boot/efi vfat rw 0 0',
      'tmpfs /run/user/1000 tmpfs rw 0 0',
      '/dev/sde1 /run/media/me/stick ext4 rw 0 0',
      '/dev/sdf1 /srv/extra ext4 rw 0 0',
      '/dev/sdg1 /mnt/my\\040disk ext4 rw 0 0',
      '/dev/sdh1 /mnt/stale ext4 rw 0 0',
    ].join('\n'),
    ...fs,
  });
  const volumes = result.locations.filter(entry => entry.group === 'volumes');
  assert.deepEqual(volumes.map(entry => entry.path), [
    '/',
    '/mnt/data',
    '/srv/extra',
    '/mnt/my disk',
    '/run/media/me/stick',
    '/media/usb',
  ], '系统根在前，其余按名称；/var、/boot、/run 内的伪挂载被过滤，过期挂载点跳过');
  assert.deepEqual(volumes.map(entry => entry.name), ['根目录', 'data', 'extra', 'my disk', 'stick', 'usb']);
});

test('Linux falls back to the standard mount directories when the mount table is unreadable', async () => {
  const fs = fakeFs({
    '/': '/',
    '/mnt/data': '/mnt/data',
    '/media/cdrom': '/media/cdrom',
  }, { names: { '/mnt': ['data'], '/media': ['cdrom'] } });
  const result = await listLocations([], {
    platform: 'linux', home: '/home/me', canonicalRoots: async roots => roots, isTrusted: posixTrust(),
    readMounts: async () => { throw new Error('no /proc'); }, ...fs,
  });
  assert.deepEqual(result.locations.filter(entry => entry.group === 'volumes').map(entry => entry.path), [
    '/', '/media/cdrom', '/mnt/data',
  ], '读取失败时退回 /mnt、/media 下的目录');
});

test('trusted roots are deduplicated against places and volumes and marked trusted', async () => {
  const fs = fakeFs({
    '/': '/',
    '/Users/me': '/Users/me',
    '/Users/me/Desktop': '/Users/me/Desktop',
    '/opt/alpha': '/opt/alpha',
    '/opt/zeta': '/opt/zeta',
    '/Volumes/Data': '/Volumes/Data',
    '/Users/me/Downloads': Promise.reject(new Error('unreadable')),
  }, { names: { '/Volumes': ['Data'] } });
  const result = await listLocations(['/Users/me', '/Users/me/Desktop', '/opt/zeta', '/opt/alpha'], {
    platform: 'darwin', home: '/Users/me', canonicalRoots: async roots => roots, isTrusted: posixTrust(), ...fs,
  });
  const byPath = new Map(result.locations.map(entry => [entry.path, entry]));
  assert.equal(byPath.get('/Users/me')?.group, 'places');
  assert.equal(byPath.get('/Users/me')?.trusted, true);
  assert.equal(byPath.get('/Users/me/Desktop')?.trusted, true);
  assert.equal(byPath.get('/')?.trusted, false, '系统根不在信任根内');
  assert.deepEqual(result.locations.filter(entry => entry.group === 'trusted').map(entry => [entry.name, entry.path]), [
    ['alpha', '/opt/alpha'], ['zeta', '/opt/zeta'],
  ], '已出现在常用位置/卷里的信任根不重复出现，并按名称排序');
  assert.equal(result.locations.filter(entry => entry.group === 'trusted').every(entry => entry.trusted && entry.kind === 'trusted'), true);
  assert.equal(byPath.get('/Users/me/Downloads'), undefined, '不可读的常用位置静默跳过');
  assert.equal(new Set(result.locations.map(entry => entry.path)).size, result.locations.length, '同一真实路径只出现一次');
});

test('a failing trust probe only marks that entry untrusted', async () => {
  const fs = fakeFs({ '/Users/me': '/Users/me' });
  let calls = 0;
  const result = await listLocations(['/opt/root'], {
    platform: 'darwin', home: '/Users/me',
    canonicalRoots: async roots => roots,
    isTrusted: async (path, roots) => { calls += 1; if (calls === 1) throw new Error('probe failed'); return posixTrust()(path, roots); },
    ...fs,
  });
  assert.equal(result.locations.find(entry => entry.path === '/Users/me')?.trusted, false, '探测异常不阻断整个列表');
  assert.deepEqual(result.locations.filter(entry => entry.group === 'trusted').map(entry => entry.path), ['/opt/root']);
});
