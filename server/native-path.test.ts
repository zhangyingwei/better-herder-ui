import test from 'node:test';
import assert from 'node:assert/strict';
import { expandHomePath, isAbsolutePath, isHomePath, normalizeRelativePath, restoreWindowsRoot, samePath } from './native-path.js';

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
