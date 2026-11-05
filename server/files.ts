import { constants } from 'node:fs';
import { access, lstat, open, opendir, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import type { Readable } from 'node:stream';
import type { FileContent, FileEntry, FilePreview, PreviewScope } from '../shared/types.js';
import { FILE_SEARCH_RESULT_LIMIT } from '../shared/file-search.js';
import { expandHomePath, isAbsolutePath, isHomePath, normalizeRelativePath, restoreWindowsRoot, samePath } from './native-path.js';
import { createZipStream, type ZipEntry } from './zip.js';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
// Large text files stream back one chunk at a time; the viewer appends them as it scrolls.
const MAX_PREVIEW_CHUNK_BYTES = 256 * 1024;
// A name search must reach the project's own files before dependency and build
// output fills the result cap, so those directories are skipped while traversing.
// This follows the editor convention that a quick-open never lists dependencies.
const SEARCH_IGNORED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', '.better-herdr',
  'node_modules', 'vendor', 'Pods',
  'dist', 'build', 'out', 'coverage', 'target',
  '.next', '.nuxt', '.cache', '.turbo', '.gradle',
  '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ruff_cache',
]);
const MAX_SEARCH_RESULTS = FILE_SEARCH_RESULT_LIMIT;
// Directories are skipped before they count, so the budget covers real project entries.
const MAX_SCANNED_ENTRIES = 10_000;
const MAX_SEARCH_DIRECTORIES = 2048;
const MAX_SEARCH_DEPTH = 16;
// Windows does not implement O_NOFOLLOW/O_NONBLOCK; keep the read flags portable.
const READ_ONLY_FLAGS = constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));

export class FileServiceError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'FileServiceError';
  }
}

function sanitizedError(error: unknown): FileServiceError {
  if (error instanceof FileServiceError) return error;
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': return new FileServiceError('项目路径或文件不存在', 404);
    case 'EACCES':
    case 'EPERM': return new FileServiceError('没有读取项目路径或文件的权限', 403);
    case 'ELOOP': return new FileServiceError('不允许访问此符号链接', 403);
    case 'ENOTDIR': return new FileServiceError('路径必须指向目录', 400);
    case 'ENAMETOOLONG': return new FileServiceError('路径过长', 400);
    default: return new FileServiceError('无法读取项目路径或文件', 500);
  }
}

async function withSafeErrors<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) { throw sanitizedError(error); }
}

function absolutePath(input: string): string {
  if (typeof input !== 'string' || !input || input.includes('\0')) {
    throw new FileServiceError('请提供有效的项目绝对路径', 400);
  }
  const expanded = restoreWindowsRoot(expandHomePath(input));
  if (!isAbsolutePath(expanded)) throw new FileServiceError('项目路径必须是绝对路径，可使用 ~ 表示主目录', 400);
  return resolve(expanded);
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

function projectRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

async function directoryRoot(input: string, requireCanonical = false): Promise<string> {
  const expandedRoot = absolutePath(input);
  const root = restoreWindowsRoot(await realpath(expandedRoot));
  if (requireCanonical && !samePath(root, expandedRoot)) {
    throw new FileServiceError('项目根目录已变化，请重新接入', 403);
  }
  if (!(await stat(root)).isDirectory()) throw new FileServiceError('项目路径必须是目录', 400);
  await access(root, constants.R_OK | constants.X_OK);
  return root;
}

async function targetWithin(root: string, path: string): Promise<string> {
  if (typeof path !== 'string' || path.includes('\0')) {
    throw new FileServiceError('文件相对路径无效', 400);
  }
  // On POSIX a backslash is an ordinary filename character, but the API only
  // accepts `/`-separated project-relative paths there. Windows treats it as a
  // separator and normalizes it below.
  if (process.platform !== 'win32' && path.includes('\\')) {
    throw new FileServiceError('文件相对路径无效', 400);
  }
  const relativePath = normalizeRelativePath(path);
  if (isAbsolutePath(relativePath) || win32.isAbsolute(relativePath) || relativePath.split('/').includes('..')) {
    throw new FileServiceError('文件路径必须位于项目目录内', 403);
  }
  const target = restoreWindowsRoot(await realpath(resolve(root, relativePath)));
  if (!isWithin(root, target)) throw new FileServiceError('文件路径必须位于项目目录内', 403);
  return target;
}

export interface FileAccess {
  scope: PreviewScope;
  /** Canonical roots outside the project that "roots" scope may read. */
  allowedRoots: string[];
}

function isAbsoluteInput(path: string): boolean {
  return isHomePath(path) || isAbsolutePath(path);
}

async function allowedByRoots(target: string, access?: FileAccess): Promise<boolean> {
  for (const input of access?.allowedRoots ?? []) {
    let allowed: string;
    try { allowed = restoreWindowsRoot(await realpath(input)); } catch { continue; }
    if (isWithin(allowed, target)) return true;
  }
  return false;
}

/**
 * Resolve a preview path. Relative paths normally stay inside the project. When the
 * canonical target leaves it — through `..` or a symlink — the preview scope decides:
 * "project" rejects, "roots" checks the preview roots, and "any" permits it.
 */
async function resolveTarget(root: string, path: string, access?: FileAccess): Promise<{ target: string; display: string }> {
  if (typeof path !== 'string') throw new FileServiceError('文件相对路径无效', 400);
  if (!isAbsoluteInput(path)) {
    if (!path || path.includes('\0')) throw new FileServiceError('文件相对路径无效', 400);
    // On POSIX a backslash is an ordinary filename character, but the API only
    // accepts `/`-separated project-relative paths there.
    if (process.platform !== 'win32' && path.includes('\\')) {
      throw new FileServiceError('文件相对路径无效', 400);
    }
    const relativePath = normalizeRelativePath(path);
    if (isAbsolutePath(relativePath) || win32.isAbsolute(relativePath)) {
      throw new FileServiceError('文件路径必须位于项目目录内', 403);
    }
    const target = restoreWindowsRoot(await realpath(resolve(root, relativePath)));
    // Keep the caller's project-relative spelling (including symlink aliases) for display.
    if (isWithin(root, target)) return { target, display: projectRelative(root, resolve(root, relativePath)) };
    const scope = access?.scope ?? 'project';
    if (scope === 'project') throw new FileServiceError('文件路径必须位于项目目录内', 403);
    if (scope === 'roots' && !(await allowedByRoots(target, access))) {
      throw new FileServiceError('文件路径不在允许访问的目录内', 403);
    }
    return { target, display: target };
  }
  const scope = access?.scope ?? 'project';
  if (scope === 'project') throw new FileServiceError('文件路径必须位于项目目录内', 403);
  const target = restoreWindowsRoot(await realpath(absolutePath(path)));
  if (scope === 'roots' && !(await allowedByRoots(target, access))) {
    throw new FileServiceError('文件路径不在允许访问的目录内', 403);
  }
  return { target, display: target };
}

/**
 * Reference files only appear as a path in the prompt; the Agent reads them itself.
 * Do not decode here: images, PDFs and archives are legitimate project references.
 */
export async function validateProjectFile(root: string, path: string): Promise<void> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const target = await targetWithin(canonicalRoot, path);
    if (!(await stat(target)).isFile()) throw new FileServiceError('只能添加文件作为参考', 400);
  });
}

/** Resolve an existing project directory without applying a creation-trust boundary. */
export async function resolveProjectPath(input: string): Promise<string> {
  return withSafeErrors(() => directoryRoot(input));
}

export async function validateProjectPath(input: string, allowedRoots: string[]): Promise<string> {
  return withSafeErrors(async () => {
    if (!Array.isArray(allowedRoots)) throw new FileServiceError('项目路径配置无效', 400);
    const project = await directoryRoot(input);
    for (const configuredRoot of allowedRoots) {
      let allowed: string;
      try { allowed = await directoryRoot(configuredRoot); }
      catch (error) {
        if (sanitizedError(error).statusCode === 500) throw error;
        continue;
      }
      if (isWithin(allowed, project)) return project;
    }
    throw new FileServiceError('项目路径不在允许访问的目录内', 403);
  });
}

async function describe(root: string, path: string): Promise<FileEntry | null> {
  try {
    const target = await targetWithin(root, path);
    const info = await stat(target);
    if (!info.isFile() && !info.isDirectory()) return null;
    return {
      name: basename(path), path: projectRelative(root, resolve(root, path)),
      type: info.isDirectory() ? 'directory' : 'file', size: info.isFile() ? info.size : 0,
    };
  } catch (error) {
    const safe = sanitizedError(error);
    if ([400, 403, 404].includes(safe.statusCode)) return null;
    throw safe;
  }
}

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.path.localeCompare(b.path, 'en');
  });
}

// File APIs take the project root returned by validateProjectPath at the HTTP boundary.
export async function listFiles(root: string, path = ''): Promise<FileEntry[]> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const target = await targetWithin(canonicalRoot, path);
    if (!(await stat(target)).isDirectory()) throw new FileServiceError('只能列出目录中的文件', 400);
    const entries: FileEntry[] = [];
    const directory = await opendir(target);
    for await (const item of directory) {
      const entry = await describe(canonicalRoot, path ? `${path}/${item.name}` : item.name);
      if (entry) entries.push(entry);
    }
    return sortEntries(entries);
  });
}

const LANGUAGES: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript',
  '.mjs': 'javascript', '.cjs': 'javascript', '.json': 'json', '.md': 'markdown',
  '.mdx': 'markdown', '.markdown': 'markdown', '.html': 'html', '.htm': 'html', '.css': 'css', '.scss': 'scss', '.py': 'python',
  '.sh': 'shell', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'toml', '.sql': 'sql',
  '.xml': 'xml', '.svg': 'xml', '.go': 'go', '.rs': 'rust', '.java': 'java',
};

async function readProjectBytes(root: string, path: string, maxBytes: number, access?: FileAccess): Promise<{ path: string; size: number; buffer: Buffer }> {
  return withSafeErrors(async () => {
    const tooLarge = () => new FileServiceError(`文件超过 ${maxBytes / (1024 * 1024)} MiB，无法预览`, 413);
    const canonicalRoot = await directoryRoot(root, true);
    const resolved = await resolveTarget(canonicalRoot, path, access);
    const before = await stat(resolved.target);
    if (!before.isFile()) throw new FileServiceError('只能读取常规文件', 400);
    if (before.size > maxBytes) throw tooLarge();
    // NOFOLLOW blocks a swapped leaf symlink; NONBLOCK avoids waiting on a swapped FIFO.
    const file = await open(resolved.target, READ_ONLY_FLAGS);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new FileServiceError('只能读取常规文件', 400);
      const checkedTarget = (await resolveTarget(canonicalRoot, path, access)).target;
      const checkedInfo = await stat(checkedTarget);
      if (checkedTarget !== resolved.target || info.dev !== checkedInfo.dev || info.ino !== checkedInfo.ino) {
        throw new FileServiceError('文件路径已变化，请重试', 403);
      }
      if (info.size > maxBytes) throw tooLarge();
      const chunks: Buffer[] = [];
      let size = 0;
      // Read one extra byte to catch files that grow after stat, without retaining 25 MiB for a tiny image.
      while (size <= maxBytes) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1 - size));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        chunks.push(chunk.subarray(0, bytesRead));
        size += bytesRead;
      }
      if (size > maxBytes) throw tooLarge();
      return { path: resolved.display, size, buffer: Buffer.concat(chunks, size) };
    } finally { await file.close(); }
  });
}

function decodeText(bytes: Buffer): string {
  if (bytes.some(byte => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)) {
    throw new FileServiceError('二进制文件不能作为文本预览', 415);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new FileServiceError('文件不是有效的 UTF-8 文本，请转换为 UTF-8 后重试', 415); }
}

/** Read at most `maxBytes` from `start`, with the same symlink and swap checks as a full read. */
async function readProjectSlice(root: string, path: string, start: number, maxBytes: number, access?: FileAccess): Promise<{ path: string; size: number; start: number; bytes: Buffer }> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const resolved = await resolveTarget(canonicalRoot, path, access);
    const before = await stat(resolved.target);
    if (!before.isFile()) throw new FileServiceError('只能读取常规文件', 400);
    // NOFOLLOW blocks a swapped leaf symlink; NONBLOCK avoids waiting on a swapped FIFO.
    const file = await open(resolved.target, READ_ONLY_FLAGS);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new FileServiceError('只能读取常规文件', 400);
      const checkedTarget = (await resolveTarget(canonicalRoot, path, access)).target;
      const checkedInfo = await stat(checkedTarget);
      if (checkedTarget !== resolved.target || info.dev !== checkedInfo.dev || info.ino !== checkedInfo.ino) {
        throw new FileServiceError('文件路径已变化，请重试', 403);
      }
      const from = Math.max(0, Math.min(info.size, Math.floor(start)));
      const length = Math.min(maxBytes, info.size - from);
      const bytes = Buffer.allocUnsafe(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await file.read(bytes, read, length - read, from + read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      return { path: resolved.display, size: info.size, start: from, bytes: bytes.subarray(0, read) };
    } finally { await file.close(); }
  });
}

/** The length of `bytes` that ends on a complete UTF-8 character. */
function completeUtf8Length(bytes: Buffer): number {
  let last = bytes.length - 1, continuation = 0;
  while (last >= 0 && (bytes[last] & 0xc0) === 0x80) { last--; continuation++; }
  if (last < 0) return 0;
  const lead = bytes[last];
  const expected = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return expected === continuation + 1 ? bytes.length : last;
}

/**
 * Text preview, paged once the file is larger than MAX_FILE_BYTES. Every returned chunk
 * starts and ends on UTF-8 character boundaries, so the viewer can concatenate them.
 */
async function loadTextPreview(root: string, path: string, offset: number | undefined, access?: FileAccess): Promise<FilePreview> {
  const extension = typeof path === 'string' ? extname(path).toLowerCase() : '';
  const language = LANGUAGES[extension] ?? 'plaintext';
  const kind = language === 'markdown' ? 'markdown' : language === 'html' ? 'html' : 'text';
  const mime = kind === 'markdown' ? 'text/markdown' : kind === 'html' ? 'text/html'
    : extension === '.json' ? 'application/json' : extension === '.css' ? 'text/css'
    : extension === '.xml' ? 'application/xml' : 'text/plain';
  // Peek at one chunk first: a large file never needs to be fully loaded just to find out
  // that it is large, and most files are small enough to come back whole.
  let slice = await readProjectSlice(root, path, offset ?? 0, MAX_PREVIEW_CHUNK_BYTES, access);
  if (offset === undefined && slice.size <= MAX_FILE_BYTES && slice.bytes.length < slice.size) {
    slice = await readProjectSlice(root, path, 0, MAX_FILE_BYTES, access);
  }
  const paged = offset !== undefined || slice.size > MAX_FILE_BYTES;
  let bytes = slice.bytes;
  let start = slice.start;
  // Callers normally pass back nextOffset, but tolerate any byte offset by skipping into
  // the next complete character instead of emitting a replacement glyph.
  if (offset !== undefined) {
    let skip = 0;
    while (skip < 3 && skip < bytes.length && (bytes[skip] & 0xc0) === 0x80) skip++;
    bytes = bytes.subarray(skip);
    start += skip;
  }
  if (paged) bytes = bytes.subarray(0, completeUtf8Length(bytes.subarray(0, MAX_PREVIEW_CHUNK_BYTES)));
  const atEnd = start + bytes.length >= slice.size;
  const nextOffset = paged && !atEnd && bytes.length ? start + bytes.length : undefined;
  let content: string;
  try { content = decodeText(bytes); }
  catch (error) { return { path: slice.path, size: slice.size, kind: 'unsupported', mime: 'application/octet-stream', reason: sanitizedError(error).message }; }
  return { path: slice.path, size: slice.size, kind, mime, language, encoding: 'utf-8', content, ...(paged ? { paged: true } : {}), ...(nextOffset !== undefined ? { nextOffset } : {}) };
}

export async function readProjectFile(root: string, path: string, access?: FileAccess): Promise<FileContent> {
  const { buffer, ...metadata } = await readProjectBytes(root, path, MAX_FILE_BYTES, access);
  return {
    ...metadata, content: decodeText(buffer),
    language: LANGUAGES[extname(path).toLowerCase()] ?? 'plaintext', encoding: 'utf-8',
  };
}

function signature(bytes: Buffer, value: string, offset = 0): boolean {
  return bytes.toString('latin1', offset, offset + value.length) === value;
}

function ftypBrand(bytes: Buffer, brands: string[]): boolean {
  if (bytes.length < 16 || !signature(bytes, 'ftyp', 4)) return false;
  const end = bytes.readUInt32BE(0);
  if (end < 16 || end > bytes.length || end % 4 !== 0) return false;
  if (brands.includes(bytes.toString('latin1', 8, 12))) return true;
  for (let offset = 16; offset < end; offset += 4) {
    if (brands.includes(bytes.toString('latin1', offset, offset + 4))) return true;
  }
  return false;
}

function mp3Signature(bytes: Buffer): boolean {
  let offset = 0;
  if (signature(bytes, 'ID3')) {
    if (bytes.length < 10 || ![2, 3, 4].includes(bytes[3]) || bytes.subarray(6, 10).some(byte => byte > 127)) return false;
    offset = 10 + (bytes[6] << 21) + (bytes[7] << 14) + (bytes[8] << 7) + bytes[9];
    if (bytes[3] === 4 && (bytes[5] & 0x10)) offset += 10;
  }
  return bytes.length >= offset + 4 && bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0
    && (bytes[offset + 1] & 0x18) !== 0x08 && (bytes[offset + 1] & 0x06) !== 0
    && (bytes[offset + 2] & 0xf0) !== 0xf0 && (bytes[offset + 2] & 0x0c) !== 0x0c;
}

function svgSignature(bytes: Buffer): boolean {
  let text: string;
  try { text = decodeText(bytes); }
  catch { return false; }
  const body = text.replace(/^\s*(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg[^>]*>)\s*)*/i, '');
  return /^<svg(?:\s|\/?>)/.test(body);
}

type MediaFormat = { kind: 'image' | 'pdf' | 'audio' | 'video'; mime: string; matches: (bytes: Buffer) => boolean };
const JPEG: MediaFormat = { kind: 'image', mime: 'image/jpeg', matches: b => b.length >= 4 && signature(b, '\xff\xd8\xff') };
// These are container/signature checks; codec support and rendering belong to the browser.
const MEDIA_FORMATS: Record<string, MediaFormat> = {
  '.png': { kind: 'image', mime: 'image/png', matches: b => b.length >= 24 && signature(b, '\x89PNG\r\n\x1a\n') && signature(b, 'IHDR', 12) },
  '.jpg': JPEG, '.jpeg': JPEG,
  '.gif': { kind: 'image', mime: 'image/gif', matches: b => b.length >= 13 && (signature(b, 'GIF87a') || signature(b, 'GIF89a')) },
  '.webp': { kind: 'image', mime: 'image/webp', matches: b => b.length >= 16 && signature(b, 'RIFF') && signature(b, 'WEBP', 8) && ['VP8 ', 'VP8L', 'VP8X'].some(tag => signature(b, tag, 12)) },
  '.bmp': { kind: 'image', mime: 'image/bmp', matches: b => b.length >= 26 && signature(b, 'BM') },
  '.avif': { kind: 'image', mime: 'image/avif', matches: b => ftypBrand(b, ['avif', 'avis']) },
  '.ico': { kind: 'image', mime: 'image/x-icon', matches: b => b.length >= 22 && signature(b, '\0\0\x01\0') && b.readUInt16LE(4) > 0 },
  '.svg': { kind: 'image', mime: 'image/svg+xml', matches: svgSignature },
  '.pdf': { kind: 'pdf', mime: 'application/pdf', matches: b => /^%PDF-\d\.\d(?:\s|$)/.test(b.toString('latin1', 0, 16)) },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg', matches: mp3Signature },
  '.wav': { kind: 'audio', mime: 'audio/wav', matches: b => b.length >= 12 && (signature(b, 'RIFF') || signature(b, 'RF64')) && signature(b, 'WAVE', 8) },
  '.m4a': { kind: 'audio', mime: 'audio/mp4', matches: b => ftypBrand(b, ['M4A ', 'M4B ', 'isom', 'iso2', 'mp41', 'mp42']) },
  '.ogg': { kind: 'audio', mime: 'audio/ogg', matches: b => b.length >= 27 && signature(b, 'OggS') && b[4] === 0 },
  '.flac': { kind: 'audio', mime: 'audio/flac', matches: b => b.length >= 8 && signature(b, 'fLaC') },
  '.mp4': { kind: 'video', mime: 'video/mp4', matches: b => !ftypBrand(b, ['avif', 'avis', 'heic', 'heix', 'mif1']) && ftypBrand(b, ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'MSNV', 'dash']) },
  '.webm': { kind: 'video', mime: 'video/webm', matches: b => signature(b, '\x1a\x45\xdf\xa3') && b.subarray(4, 4096).includes(Buffer.from([0x42, 0x82, 0x84, ...Buffer.from('webm')])) },
  '.mov': { kind: 'video', mime: 'video/quicktime', matches: b => ftypBrand(b, ['qt  ']) || (b.length >= 8 && ['moov', 'mdat', 'wide'].some(tag => signature(b, tag, 4)) && (b.readUInt32BE(0) === 0 || (b.readUInt32BE(0) >= 8 && b.readUInt32BE(0) <= b.length))) },
};

async function loadProjectPreview(root: string, path: string, access?: FileAccess): Promise<{ preview: FilePreview; buffer: Buffer }> {
  return withSafeErrors(async () => {
    const extension = typeof path === 'string' ? extname(path).toLowerCase() : '';
    const format = MEDIA_FORMATS[extension];
    const { buffer, ...metadata } = await readProjectBytes(root, path, format ? MAX_ASSET_BYTES : MAX_FILE_BYTES, access);
    const unsupported = (reason: string): FilePreview => ({ ...metadata, kind: 'unsupported', mime: 'application/octet-stream', reason });
    if (format) {
      const detected = format.matches(buffer) ? format : format.kind === 'image'
        ? Object.values(MEDIA_FORMATS).find(candidate => candidate.kind === 'image' && candidate.matches(buffer))
        : undefined;
      const preview: FilePreview = detected
        ? { ...metadata, kind: detected.kind, mime: detected.mime }
        : unsupported('文件内容与扩展名不匹配或格式已损坏，无法预览');
      return { preview, buffer };
    }
    let content: string;
    try { content = decodeText(buffer); }
    catch (error) { return { preview: unsupported(sanitizedError(error).message), buffer }; }
    const language = LANGUAGES[extension] ?? 'plaintext';
    const kind = language === 'markdown' ? 'markdown' : language === 'html' ? 'html' : 'text';
    const mime = kind === 'markdown' ? 'text/markdown' : kind === 'html' ? 'text/html'
      : extension === '.json' ? 'application/json' : extension === '.css' ? 'text/css'
      : extension === '.xml' ? 'application/xml' : 'text/plain';
    return { preview: { ...metadata, kind, mime, content, language, encoding: 'utf-8' }, buffer };
  });
}

export async function getFilePreview(root: string, path: string, access?: FileAccess, offset?: number): Promise<FilePreview> {
  const extension = typeof path === 'string' ? extname(path).toLowerCase() : '';
  if (MEDIA_FORMATS[extension]) {
    if (offset !== undefined) throw new FileServiceError('媒体文件不支持分页预览', 400);
    return (await loadProjectPreview(root, path, access)).preview;
  }
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new FileServiceError('无效的文件偏移', 400);
  return loadTextPreview(root, path, offset, access);
}

export async function readProjectAsset(root: string, path: string, access?: FileAccess): Promise<{ path: string; mime: string; size: number; buffer: Buffer }> {
  const { preview, buffer } = await loadProjectPreview(root, path, access);
  if (preview.kind === 'unsupported') throw new FileServiceError(preview.reason ?? '不支持预览此文件格式', 415);
  return { path: preview.path, mime: preview.mime, size: preview.size, buffer };
}

const SITE_TEXT_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json',
  '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.mdx': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

/**
 * Raw bytes for the site preview, served under a URL that mirrors the file's own path so
 * an HTML page can load its relative scripts, styles and images. Unlike `readProjectAsset`
 * this does not sniff media signatures or decode text; the browser needs the file exactly
 * as written.
 */
export async function readProjectSiteFile(root: string, path: string, access?: FileAccess): Promise<{ path: string; mime: string; size: number; buffer: Buffer }> {
  const extension = typeof path === 'string' ? extname(path).toLowerCase() : '';
  const { buffer, ...metadata } = await readProjectBytes(root, path, MAX_ASSET_BYTES, access);
  return { ...metadata, mime: SITE_TEXT_MIME[extension] ?? MEDIA_FORMATS[extension]?.mime ?? 'application/octet-stream', buffer };
}

export interface ProjectDownloadTarget {
  directory: boolean;
  /** Folder or file name used for the attachment. */
  name: string;
  /** Project-relative spelling, for messages and diagnostics. */
  display: string;
}

/** Resolve a download request without applying the preview size limits. */
export async function describeProjectDownload(root: string, path = ''): Promise<ProjectDownloadTarget> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const target = await targetWithin(canonicalRoot, path);
    const info = await stat(target);
    if (!info.isFile() && !info.isDirectory()) throw new FileServiceError('只能下载常规文件或文件夹', 400);
    return {
      directory: info.isDirectory(),
      name: basename(target),
      display: projectRelative(canonicalRoot, resolve(canonicalRoot, path)),
    };
  });
}

interface FileIdentity { size: number; dev: number; ino: number }

/**
 * Open a file for download without following a swapped leaf symlink. The identity check
 * rejects a file that was replaced between the directory listing and this open.
 */
async function verifiedFileStream(target: string, expected: FileIdentity): Promise<Readable> {
  const handle: FileHandle = await open(target, READ_ONLY_FLAGS);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new FileServiceError('只能下载常规文件', 400);
    if (info.size !== expected.size || info.dev !== expected.dev || info.ino !== expected.ino) {
      throw new FileServiceError('文件在下载期间已变化，请重试', 409);
    }
    return handle.createReadStream({ autoClose: true });
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

export interface ProjectFileDownload {
  name: string;
  size: number;
  stream: Readable;
}

/** Stream one project file as-is, with no preview size cap. */
export async function openProjectDownload(root: string, path: string): Promise<ProjectFileDownload> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const target = await targetWithin(canonicalRoot, path);
    const info = await stat(target);
    if (!info.isFile()) throw new FileServiceError('只能下载常规文件', 400);
    return { name: basename(target), size: info.size, stream: await verifiedFileStream(target, info) };
  });
}

export interface ProjectArchiveDownload {
  name: string;
  entries: number;
  stream: Readable;
}

const MAX_ARCHIVE_ENTRIES = 20_000;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_DEPTH = 64;

/** The selected folder itself becomes the archive root, so extracting it keeps its name. */
function archivePrefix(path: string, target: string): string {
  const requested = path.split(/[\\/]/).filter(segment => segment && segment !== '.').at(-1) ?? basename(target);
  const cleaned = requested.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim();
  return cleaned || 'archive';
}

/**
 * Zip a directory as a stream. Symlinks and special files are skipped so the archive can
 * never read outside the project or loop, and a bounded walk keeps one request from
 * consuming the whole machine.
 */
export async function createProjectArchive(root: string, path = ''): Promise<ProjectArchiveDownload> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    const target = await targetWithin(canonicalRoot, path);
    const info = await stat(target);
    if (!info.isDirectory()) throw new FileServiceError('只能打包下载文件夹', 400);
    const prefix = archivePrefix(path, target);
    const entries: ZipEntry[] = [];
    let totalBytes = 0;
    const push = (entry: ZipEntry) => {
      if (entries.length >= MAX_ARCHIVE_ENTRIES) throw new FileServiceError('文件夹包含的条目过多，无法打包下载（最多 20000 项）', 413);
      totalBytes += entry.size;
      if (totalBytes > MAX_ARCHIVE_BYTES) throw new FileServiceError('文件夹超过 2 GiB，无法打包下载', 413);
      entries.push(entry);
    };
    async function walk(directory: string, zipDirectory: string, depth: number): Promise<void> {
      if (depth > MAX_ARCHIVE_DEPTH) throw new FileServiceError('文件夹层级过深，无法打包下载', 413);
      const directoryInfo = await stat(directory);
      push({ name: `${zipDirectory}/`, mtime: directoryInfo.mtime, size: 0, directory: true });
      const items = await readdir(directory, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name, 'en'));
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const absolute = join(directory, item.name);
        let entryInfo;
        try { entryInfo = await lstat(absolute); }
        catch (error) {
          if (sanitizedError(error).statusCode === 404) continue;
          throw error;
        }
        if (entryInfo.isSymbolicLink()) continue;
        if (entryInfo.isDirectory()) {
          // Re-resolve directories: a plain entry can still be swapped for a symlink.
          const canonical = restoreWindowsRoot(await realpath(absolute));
          if (!isWithin(canonicalRoot, canonical)) continue;
          await walk(canonical, `${zipDirectory}/${item.name}`, depth + 1);
        } else if (entryInfo.isFile()) {
          const expected: FileIdentity = { size: entryInfo.size, dev: entryInfo.dev, ino: entryInfo.ino };
          push({
            name: `${zipDirectory}/${item.name}`, mtime: entryInfo.mtime, size: entryInfo.size,
            open: callback => {
              void verifiedFileStream(absolute, expected).then(
                stream => callback(null, stream),
                error => callback(sanitizedError(error)),
              );
            },
          });
        }
      }
    }
    await walk(target, prefix, 0);
    return { name: `${prefix}.zip`, entries: entries.length, stream: createZipStream(entries) };
  });
}

export async function searchFiles(root: string, query: string): Promise<FileEntry[]> {
  return withSafeErrors(async () => {
    const canonicalRoot = await directoryRoot(root, true);
    if (typeof query !== 'string' || query.length > 200 || query.includes('\0')) {
      throw new FileServiceError('搜索内容无效，最多允许 200 个字符', 400);
    }
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const entries: FileEntry[] = [];
    const directories = [{ path: '', depth: 0 }];
    let scanned = 0;
    for (let index = 0; index < directories.length && index < MAX_SEARCH_DIRECTORIES; index++) {
      const current = directories[index];
      let directory;
      try { directory = await opendir(await targetWithin(canonicalRoot, current.path)); }
      catch (error) {
        const safe = sanitizedError(error);
        if (current.path && [400, 403, 404].includes(safe.statusCode)) continue;
        throw safe;
      }
      for await (const item of directory) {
        if (item.isDirectory() && SEARCH_IGNORED_DIRECTORIES.has(item.name.toLowerCase())) continue;
        if (++scanned > MAX_SCANNED_ENTRIES) return sortEntries(entries);
        const path = current.path ? `${current.path}/${item.name}` : item.name;
        if (!item.isDirectory() && !item.isSymbolicLink() && !path.toLowerCase().includes(needle)) continue;
        const entry = await describe(canonicalRoot, path);
        if (!entry) continue;
        if (entry.type === 'directory') {
          // Search real directories only: symlink aliases can loop or multiply traversal work.
          if (!item.isSymbolicLink() && current.depth < MAX_SEARCH_DEPTH && directories.length < MAX_SEARCH_DIRECTORIES) {
            directories.push({ path, depth: current.depth + 1 });
          }
        } else if (entry.path.toLowerCase().includes(needle)) {
          entries.push(entry);
          if (entries.length >= MAX_SEARCH_RESULTS) return sortEntries(entries);
        }
      }
    }
    return sortEntries(entries);
  });
}
