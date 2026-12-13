import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPathSync, expandHomePath, isAbsolutePath, isHomePath, normalizeRelativePath, restoreWindowsRoot, samePath, sameRealPath } from './native-path.js';

const winHome = String.raw`C:\Users\me`;

test('home expansion accepts both separator styles on Windows and only POSIX on Unix', () => {
  assert.equal(expandHomePath('~', '/home/me', false), '/home/me');
  assert.equal(expandHomePath('~/project', '/home/me', false), '/home/me/project');
  assert.equal(expandHomePath('~', winHome, true), winHome);
  assert.equal(expandHomePath(String.raw`~\project`, winHome, true), String.raw`C:\Users\me\project`);
  assert.equal(expandHomePath('~/project', winHome, true), String.raw`C:\Users\me\project`);
  assert.equal(isHomePath(String.raw`~\project`, true), true);
  assert.equal(isHomePath(String.raw`~\project`, false), false);
});

test('absolute detection follows the platform', () => {
  assert.equal(isAbsolutePath(String.raw`C:\project`, true), true);
  assert.equal(isAbsolutePath(String.raw`\\server\share`, true), true);
  assert.equal(isAbsolutePath('/project', true), true);
  assert.equal(isAbsolutePath(String.raw`C:\project`, false), false);
  assert.equal(isAbsolutePath('/project', false), true);
});

test('a Windows drive root always regains its trailing separator', () => {
  assert.equal(restoreWindowsRoot('D:', true), 'D:\\');
  assert.equal(restoreWindowsRoot('d:', true), 'd:\\');
  assert.equal(restoreWindowsRoot('D:\\', true), 'D:\\');
  assert.equal(restoreWindowsRoot('\\\\server\\share', true), '\\\\server\\share');
  assert.equal(restoreWindowsRoot('D:', false), 'D:', 'POSIX keeps the spelling untouched');
});

test('relative results leave the server with forward slashes', () => {
  assert.equal(normalizeRelativePath(String.raw`src\nested\file.ts`, true), 'src/nested/file.ts');
  assert.equal(normalizeRelativePath('src/nested/file.ts', false), 'src/nested/file.ts');
});

test('path equality is case-insensitive and separator-insensitive only on Windows', () => {
  assert.equal(samePath(winHome, String.raw`c:\users\me`, true), true);
  assert.equal(samePath('C:\\Users\\me\\', 'c:/users/me', true), true);
  assert.equal(samePath(winHome, String.raw`c:\users\me`, false), false);
  assert.equal(samePath('/Users/Me', '/Users/me', false), false);
});

test('a symlinked spelling and its target compare as one path', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-native-path-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const directory = join(base, 'project');
  const link = join(base, 'linked-project');
  mkdirSync(join(directory, 'nested'), { recursive: true });
  try { symlinkSync(directory, link, 'dir'); } catch { t.skip('symlinks are not available'); return; }
  assert.equal(samePath(link, directory, false), false, 'literal comparison stays literal');
  assert.equal(sameRealPath(link, directory, false), true, 'the target and its symlink are one path');
  assert.equal(sameRealPath(join(link, 'nested'), join(directory, 'nested'), false), true, 'a path below the symlink resolves too');
  assert.equal(canonicalPathSync(link), restoreWindowsRoot(realpathSync(directory)), 'canonicalPathSync follows the link');
  assert.equal(canonicalPathSync(join(base, 'missing')), join(base, 'missing'), 'a missing path keeps its spelling');
});

test('a path created after a failed comparison is resolved on the next call', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-native-path-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const target = join(base, 'target');
  const later = join(base, 'later');
  mkdirSync(target);
  assert.equal(canonicalPathSync(later), later, 'a missing path keeps its spelling and must not be cached');
  try { symlinkSync(target, later, 'dir'); } catch { t.skip('symlinks are not available'); return; }
  assert.equal(canonicalPathSync(later), restoreWindowsRoot(realpathSync(target)), 'the newly created symlink is resolved');

  assert.equal(sameRealPath(later, target, false), true, 'and path identity follows it');
});
