import test from 'node:test';
import assert from 'node:assert/strict';
import { breadcrumbs, filesystemRoot, folderName, isAbsolutePath, isWindowsPath, isWithin, parentPath, pathKey, samePath } from '../src/path-utils.js';

test('Windows paths are recognized without mistaking POSIX or relative paths', () => {
  for (const path of ['C:\\Users\\me', 'C:/Users/me', '\\\\server\\share']) assert.equal(isWindowsPath(path), true, path);
  for (const path of ['/Users/me', 'src/file.ts', './src', '~\\notes.md']) assert.equal(isWindowsPath(path), false, path);
  for (const path of ['C:\\Users\\me', '/Users/me', '\\\\server\\share']) assert.equal(isAbsolutePath(path), true, path);
  for (const path of ['src/file.ts', './src', '~\\notes.md', '~']) assert.equal(isAbsolutePath(path), false, path);
});

test('Windows containment and equality are case-insensitive while POSIX stays exact', () => {
  assert.equal(isWithin('C:\\Users\\Me', 'c:\\users\\me\\app'), true);
  assert.equal(isWithin('C:\\Users\\Me', 'C:\\Users\\Me-other\\app'), false);
  assert.equal(isWithin('C:\\Users\\Me', 'D:\\Users\\Me\\app'), false);
  assert.equal(isWithin('\\\\server\\share', '\\\\SERVER\\share\\folder'), true);
  assert.equal(isWithin('/Users/me', '/Users/me/app'), true);
  assert.equal(isWithin('/Users/me', '/users/me/app'), false);
  assert.equal(isWithin('/', '/anything'), true);
  assert.equal(samePath('C:\\Users\\Me', 'c:\\users\\me'), true);
  assert.equal(samePath('/Users/me', '/Users/Me'), false);
  assert.equal(pathKey('C:\\Users\\Me\\'), 'c:/users/me');
});

test('folder names and parents follow the path style', () => {
  assert.equal(folderName('/Users/me/Developer/my-project/'), 'my-project');
  assert.equal(folderName('/'), '/');
  assert.equal(folderName('C:\\Users\\me\\Developer\\my-project\\'), 'my-project');
  assert.equal(folderName('C:\\'), 'C:\\');
  assert.equal(folderName('\\\\server\\share\\folder'), 'folder');
  assert.equal(parentPath('/Users/me/Developer/my-project/'), '/Users/me/Developer');
  assert.equal(parentPath('/one'), '/');
  assert.equal(parentPath('C:\\Users\\me\\Developer\\my-project'), 'C:\\Users\\me\\Developer');
  assert.equal(parentPath('C:\\Users'), 'C:\\');
  assert.equal(parentPath('C:\\'), 'C:\\');
  assert.equal(parentPath('\\\\server\\share\\folder'), '\\\\server\\share');
  assert.equal(parentPath('\\\\server\\share'), '\\\\server\\share');
  assert.equal(parentPath('//server/share'), '//server/share');
  assert.equal(folderName('//server/share'), 'share');
});

test('filesystem roots cover POSIX, drives, UNC shares and relative fallbacks', () => {
  assert.equal(filesystemRoot('/Users/me/Developer'), '/');
  assert.equal(filesystemRoot('/'), '/');
  assert.equal(filesystemRoot('C:\\Users\\me\\Developer'), 'C:\\');
  assert.equal(filesystemRoot('C:\\'), 'C:\\');
  // A forward-slash drive keeps its own separator so the breadcrumb stays consistent.
  assert.equal(filesystemRoot('C:/Users/me'), 'C:/');
  assert.equal(filesystemRoot('\\\\server\\share\\folder'), '\\\\server\\share');
  assert.equal(filesystemRoot('\\\\server\\share'), '\\\\server\\share');
  assert.equal(filesystemRoot('//server/share/folder'), '//server/share');
  assert.equal(filesystemRoot('relative/path'), '/');
  assert.equal(filesystemRoot(''), '/');
  // Breadcrumbs climb from that root even when it is not a trust root.
  assert.deepEqual(breadcrumbs(filesystemRoot('/tmp/scratch'), '/tmp/scratch'), [
    { name: 'tmp', path: '/tmp' },
    { name: 'scratch', path: '/tmp/scratch' },
  ]);
});

test('breadcrumbs keep the native separator and cumulative paths', () => {
  assert.deepEqual(breadcrumbs('/Users/me/Developer', '/Users/me/Developer/app/src'), [
    { name: 'app', path: '/Users/me/Developer/app' },
    { name: 'src', path: '/Users/me/Developer/app/src' },
  ]);
  assert.deepEqual(breadcrumbs('C:\\Users\\Me', 'c:\\users\\me\\app\\src'), [
    { name: 'app', path: 'C:\\Users\\Me\\app' },
    { name: 'src', path: 'C:\\Users\\Me\\app\\src' },
  ]);
  assert.deepEqual(breadcrumbs('\\\\server\\share', '\\\\server\\share\\app\\src'), [
    { name: 'app', path: '\\\\server\\share\\app' },
    { name: 'src', path: '\\\\server\\share\\app\\src' },
  ]);
  assert.deepEqual(breadcrumbs('C:\\Users\\Me', 'C:\\Users\\Me-other\\app'), []);
});
