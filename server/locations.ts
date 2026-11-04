import { constants } from 'node:fs';
import { access, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, posix, win32, type PlatformPath } from 'node:path';
import type { DirectoryPlatform, LocationKind, LocationsResponse, PickerLocation } from '../shared/types.js';
import { restoreWindowsRoot, samePath } from './native-path.js';
import { canonicalRoots as canonicalizeRoots, isTrusted as pathIsTrusted } from './trust.js';

/**
 * Locations answer "where can I go?" for the project picker: home and the
 * well-known folders, every readable drive or volume, and the trusted roots.
 * Each source is a best-effort probe, so a missing folder, an unreadable mount
 * or a disconnected drive only removes that entry. Platform, home, probes and
 * file sources are injectable so Windows and Linux branches are testable on
 * any host.
 */
export interface LocationDeps {
  platform?: string;
  home?: string;
  /** `C:`; defaults to `process.env.SystemDrive` and then to the home drive. */
  systemDrive?: string;
  /** Canonical path when it is a readable directory, otherwise null. */
  resolveDirectory?: (path: string) => Promise<string | null>;
  /** Entry names of a directory. */
  listNames?: (path: string) => Promise<string[]>;
  readText?: (path: string) => Promise<string>;
  readMounts?: () => Promise<string>;
  driveTimeoutMs?: number;
  canonicalRoots?: (roots: string[]) => Promise<string[]>;
  isTrusted?: (path: string, roots: string[]) => Promise<boolean>;
}

const DRIVE_TIMEOUT_MS = 400;
const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const MOUNT_BASES = ['/mnt', '/media', '/run/media'];
/** The mount point itself and everything below it is part of the base system. */
const SYSTEM_MOUNTS = ['/boot', '/proc', '/sys', '/dev', '/run', '/var', '/usr', '/etc', '/tmp', '/snap'];

interface ResolvedProbes {
  platform: DirectoryPlatform;
  home: string;
  impl: PlatformPath;
  systemDrive?: string;
  driveTimeoutMs: number;
  resolve: (path: string) => Promise<string | null>;
  names: (path: string) => Promise<string[]>;
  text: (path: string) => Promise<string>;
  mounts: () => Promise<string>;
}

interface PlaceSpec { name: string; kind: LocationKind; path: string }
interface VolumeSpec { name: string; path: string; kind: LocationKind }

function directoryPlatform(value: string): DirectoryPlatform {
  return value === 'win32' || value === 'darwin' || value === 'linux' ? value : 'other';
}

async function readableDirectory(path: string): Promise<string | null> {
  try {
    const canonical = restoreWindowsRoot(await realpath(path));
    if (!(await stat(canonical)).isDirectory()) return null;
    await access(canonical, constants.R_OK | constants.X_OK);
    return canonical;
  } catch { return null; }
}

/** Resolve to null on timeout; a probe that answers later is discarded. */
async function within<T>(probe: Promise<T>, milliseconds: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), Math.max(1, milliseconds)); });
  try { return await Promise.race([probe.catch(() => null), timeout]); }
  finally { if (timer) clearTimeout(timer); }
}

type XdgKey = 'desktop' | 'documents' | 'downloads';

/** `URL`-free parsing of `user-dirs.dirs`; only absolute `$HOME` paths count. */
async function xdgDirectories(probes: ResolvedProbes): Promise<Partial<Record<XdgKey, string>>> {
  let content: string;
  try { content = await probes.text(probes.impl.join(probes.home, '.config', 'user-dirs.dirs')); }
  catch { return {}; }
  const found: Partial<Record<XdgKey, string>> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^XDG_(DESKTOP|DOCUMENTS|DOWNLOAD)_DIR\s*=\s*(.+)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    value = value.replace(/^\$(?:HOME|\{HOME\})/, probes.home);
    if (!value || !probes.impl.isAbsolute(value)) continue;
    const key: XdgKey = match[1] === 'DESKTOP' ? 'desktop' : match[1] === 'DOCUMENTS' ? 'documents' : 'downloads';
    found[key] = value;
  }
  return found;
}

/** The fixed order is 主目录 → 桌面 → 文档 → 下载; names never use localized folder names. */
async function placeSpecs(probes: ResolvedProbes): Promise<PlaceSpec[]> {
  const { impl, home } = probes;
  const xdg = probes.platform === 'linux' ? await xdgDirectories(probes) : {};
  return [
    { name: '主目录', kind: 'home', path: home },
    { name: '桌面', kind: 'desktop', path: xdg.desktop ?? impl.join(home, 'Desktop') },
    { name: '文档', kind: 'documents', path: xdg.documents ?? impl.join(home, 'Documents') },
    { name: '下载', kind: 'downloads', path: xdg.downloads ?? impl.join(home, 'Downloads') },
  ];
}

function driveLetter(value: string | undefined): string | null {
  const match = /^([A-Za-z]):/.exec((value ?? '').trim());
  return match ? match[1].toUpperCase() : null;
}

async function windowsVolumes(probes: ResolvedProbes): Promise<VolumeSpec[]> {
  const system = driveLetter(probes.systemDrive) ?? driveLetter(probes.home);
  const probed = await Promise.all(DRIVE_LETTERS.map(async letter => {
    const root = `${letter}:\\`;
    const canonical = await within(probes.resolve(root), probes.driveTimeoutMs);
    return canonical ? { letter, path: canonical, name: `${letter}:`, kind: 'drive' as const } : null;
  }));
  return probed
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => {
      if (a.letter === system && b.letter !== system) return -1;
      if (b.letter === system && a.letter !== system) return 1;
      return a.name.localeCompare(b.name, 'zh');
    })
    .map(({ name, path, kind }) => ({ name, path, kind }));
}

function sortVolumes(volumes: VolumeSpec[]): VolumeSpec[] {
  const roots = volumes.filter(entry => entry.kind === 'root');
  const rest = volumes.filter(entry => entry.kind !== 'root').sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return [...roots, ...rest];
}

async function macVolumes(probes: ResolvedProbes): Promise<VolumeSpec[]> {
  const volumes: VolumeSpec[] = [];
  const seen: string[] = [];
  const add = (name: string, path: string, kind: LocationKind) => {
    if (seen.includes(path)) return;
    seen.push(path);
    volumes.push({ name, path, kind });
  };
  const root = await probes.resolve('/').catch(() => null);
  if (root) add('启动磁盘', root, 'root');
  let entries: string[] = [];
  try { entries = await probes.names('/Volumes'); } catch { /* Without /Volumes the disk root still stands. */ }
  for (const entry of entries) {
    if (!entry || entry.startsWith('.')) continue;
    const canonical = await probes.resolve(probes.impl.join('/Volumes', entry)).catch(() => null);
    if (!canonical) continue;
    add(entry, canonical, 'volume');
  }
  return sortVolumes(volumes);
}

/** `/proc/self/mounts` escapes spaces, tabs and backslashes as octal. */
function decodeMount(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));
}

function mountEntries(content: string): { device: string; path: string }[] {
  const entries: { device: string; path: string }[] = [];
  for (const line of content.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 2 || !fields[0] || !fields[1].startsWith('/')) continue;
    entries.push({ device: decodeMount(fields[0]), path: decodeMount(fields[1]) });
  }
  return entries;
}

function underOrEqual(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/**
 * `/mnt`, `/media` and `/run/media` are user-facing by convention (including
 * WSL's `/mnt/c`). Everything else must be a device mount outside the base
 * system directories, which keeps overlay/tmpfs pseudo mounts out.
 */
function linuxMountAllowed(path: string, device: string): boolean {
  if (path === '/') return false;
  if (MOUNT_BASES.some(base => path.startsWith(`${base}/`))) return true;
  if (!device.startsWith('/dev/')) return false;
  return !SYSTEM_MOUNTS.some(dir => underOrEqual(path, dir));
}

async function linuxVolumes(probes: ResolvedProbes): Promise<VolumeSpec[]> {
  const volumes: VolumeSpec[] = [];
  const seen: string[] = [];
  const add = (name: string, path: string, kind: LocationKind) => {
    if (seen.includes(path)) return;
    seen.push(path);
    volumes.push({ name, path, kind });
  };
  const root = await probes.resolve('/').catch(() => null);
  if (root) add('根目录', root, 'root');
  let entries: { device: string; path: string }[] | null = null;
  try { entries = mountEntries(await probes.mounts()); } catch { /* Fall back to the standard mount directories. */ }
  if (entries) {
    for (const entry of entries) {
      if (!linuxMountAllowed(entry.path, entry.device)) continue;
      const canonical = await probes.resolve(entry.path).catch(() => null);
      if (!canonical) continue;
      add(probes.impl.basename(entry.path) || entry.path, canonical, 'volume');
    }
  } else {
    for (const base of MOUNT_BASES) {
      let names: string[] = [];
      try { names = await probes.names(base); } catch { continue; }
      for (const name of names) {
        if (!name || name.startsWith('.')) continue;
        const canonical = await probes.resolve(probes.impl.join(base, name)).catch(() => null);
        if (!canonical) continue;
        add(name, canonical, 'volume');
      }
    }
  }
  return sortVolumes(volumes);
}

async function volumeSpecs(probes: ResolvedProbes): Promise<VolumeSpec[]> {
  if (probes.platform === 'win32') return windowsVolumes(probes);
  if (probes.platform === 'linux') return linuxVolumes(probes);
  if (probes.platform === 'darwin') return macVolumes(probes);
  const root = await probes.resolve('/').catch(() => null);
  return root ? [{ name: '根目录', path: root, kind: 'root' }] : [];
}

/**
 * Places, then volumes (system root first), then trusted roots. The first
 * entry for a canonical path wins, so a trusted root that is also a well-known
 * folder is not repeated. Trust is always computed against the canonical roots.
 */
export async function listLocations(trustedRoots: string[], deps: LocationDeps = {}): Promise<LocationsResponse> {
  const platform = directoryPlatform(deps.platform ?? process.platform);
  const probes: ResolvedProbes = {
    platform,
    home: deps.home ?? homedir(),
    impl: platform === 'win32' ? win32 : posix,
    systemDrive: deps.systemDrive ?? process.env.SystemDrive,
    driveTimeoutMs: deps.driveTimeoutMs ?? DRIVE_TIMEOUT_MS,
    resolve: deps.resolveDirectory ?? readableDirectory,
    names: deps.listNames ?? (async path => readdir(path)),
    text: deps.readText ?? (async path => readFile(path, 'utf8')),
    mounts: deps.readMounts ?? (async () => readFile('/proc/self/mounts', 'utf8')),
  };
  const windows = platform === 'win32';
  const roots = await (deps.canonicalRoots ?? canonicalizeRoots)(Array.isArray(trustedRoots) ? trustedRoots : []);
  const trusted = deps.isTrusted ?? pathIsTrusted;
  const locations: PickerLocation[] = [];
  const seen: string[] = [];

  const trustOf = async (path: string): Promise<boolean> => {
    try { return await trusted(path, roots); } catch { return false; }
  };
  const add = async (entry: { name: string; path: string; group: PickerLocation['group']; kind: LocationKind }): Promise<void> => {
    const path = restoreWindowsRoot(entry.path, windows);
    if (seen.some(item => samePath(item, path, windows))) return;
    seen.push(path);
    locations.push({ name: entry.name, path, group: entry.group, kind: entry.kind, trusted: await trustOf(path) });
  };

  for (const spec of await placeSpecs(probes)) {
    const canonical = await probes.resolve(spec.path).catch(() => null);
    if (canonical) await add({ name: spec.name, path: canonical, group: 'places', kind: spec.kind });
  }
  for (const volume of await volumeSpecs(probes)) {
    await add({ name: volume.name, path: volume.path, group: 'volumes', kind: volume.kind });
  }

  const extra: PickerLocation[] = [];
  for (const root of roots) {
    if (seen.some(item => samePath(item, root, windows))) continue;
    seen.push(root);
    extra.push({ name: probes.impl.basename(root) || root, path: root, group: 'trusted', kind: 'trusted', trusted: true });
  }
  extra.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  locations.push(...extra);
  return { platform, locations };
}
