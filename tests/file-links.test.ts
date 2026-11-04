import test from 'node:test';
import assert from 'node:assert/strict';
import { findFileReferences, parseFileReference, previewReference } from '../src/file-links.js';

test('local references preserve the reference and separate line and column suffixes', () => {
  assert.deepEqual(parseFileReference('/Users/me/project/file.ts:12:3'), {
    reference: '/Users/me/project/file.ts:12:3', path: '/Users/me/project/file.ts', line: 12, column: 3,
  });
  assert.deepEqual(parseFileReference('src/main.ts#L12-L20'), {
    reference: 'src/main.ts#L12-L20', path: 'src/main.ts', line: 12, endLine: 20,
  });
  for (const path of ['src/main.ts', './README.md', '../src/main.ts', 'README.md', 'package.json', '.gitignore', 'src/Dockerfile', '/Users/me/My Project/文件.ts', 'example.ts', 'sample.ts', 'image.png', 'foo.png']) {
    assert.equal(parseFileReference(path)?.path, path, path);
  }
  assert.equal(parseFileReference('src/my%20file.ts%3A12')?.path, 'src/my file.ts');
  assert.equal(parseFileReference('src/main.ts#L12C4')?.column, 4);
  assert.deepEqual(parseFileReference('file:///Users/me/My%20Project/file.ts#L12'), {
    reference: '/Users/me/My Project/file.ts#L12', path: '/Users/me/My Project/file.ts', line: 12,
  });
  assert.equal(parseFileReference('file://localhost/Users/me/file.ts:12')?.line, 12);
});

test('URLs, prose, commands, malformed suffixes and executable syntax are not file references', () => {
  for (const value of ['hello', 'done', 'unknown.bin', 'BUILD']) assert.equal(parseFileReference(value), null, value);
  for (const value of [
    'https://example.com/src/main.ts:12', 'http://localhost:3000/src/main.ts', 'mailto:me@example.com',
    '//example.com/src/main.ts', 'example.com/src/main.ts', 'localhost/src/main.ts', 'www.example.com',
    'me@example.com/src/main.ts', 'file://remote-host/Users/me/file.ts', 'file:///Users/me/file.ts?download=1', 'javascript:alert(1)', 'data:text/plain,src/main.ts',
    'domain.com', 'example.org', 'example.net', 'localhost', 'Read README.md', 'cat src/main.ts', 'npm run test',
    'src/main.ts;whoami', './$(whoami).ts', './`whoami`.ts', 'src/*.ts', 'src/main.ts?raw=1',
    'src/main.ts#section', 'src/main.ts:0', 'src/main.ts#L0', 'src/main.ts:9007199254740992',
    'src/main.ts\n', 'src/%00main.ts', 'src/%zz.ts', '/src//main.ts',
  ]) {
    assert.equal(parseFileReference(value), null, value);
    assert.equal(parseFileReference(value, { explicit: true }), null, `explicit: ${value}`);
  }
});

test('explicit links relax only extension requirements and automatic recognition covers server media', () => {
  for (const path of ['unknown.bin', 'BUILD', 'src/unknown.custom', '/Users/me/unknown.custom', 'Dockerfile']) {
    assert.equal(parseFileReference(path, { explicit: true })?.path, path, path);
  }
  for (const path of ['image.avif', 'image.bmp', 'image.jpg', 'image.jpeg', 'image.png', 'image.gif', 'image.webp', 'image.ico', 'image.svg', 'doc.pdf', 'sound.mp3', 'sound.wav', 'sound.m4a', 'sound.ogg', 'sound.flac', 'video.mp4', 'video.webm', 'video.mov', 'notes.markdown']) {
    assert.equal(parseFileReference(path)?.path, path, path);
  }
  for (const path of ['', '/', './', '..', 'src/']) assert.equal(parseFileReference(path, { explicit: true }), null, path);
  assert.deepEqual(findFileReferences('foo.png sample.ts `image.avif` unknown.bin domain.com').map(match => match.reference.path), ['foo.png', 'sample.ts', 'image.avif']);
});

test('plain text extraction keeps source offsets and never harvests paths from URLs', () => {
  const text = '查看 src/main.ts:12、./README.md，网址 https://example.com/src/main.ts 和 mailto:a@example.com。';
  const matches = findFileReferences(text);
  assert.deepEqual(matches.map(match => match.reference.reference), ['src/main.ts:12', './README.md']);
  for (const match of matches) assert.equal(text.slice(match.start, match.end), match.reference.reference);
  assert.equal(findFileReferences('https://example.com/?file=src/main.ts https://example.com/(src/main.ts)').length, 0);
  assert.equal(findFileReferences('ordinary words example.com me@example.com').length, 0);
  assert.deepEqual(findFileReferences('查看 file:///Users/me/file.ts:12。').map(match => match.reference.path), ['/Users/me/file.ts']);
  assert.equal(findFileReferences('file://remote-host/Users/me/file.ts').length, 0);
});

test('preview references keep parent-relative paths for the server to authorize', () => {
  assert.deepEqual(previewReference('../other/README.md', '/Users/me/project'), { path: '../other/README.md' });
  assert.deepEqual(previewReference('/Users/me/other/file.ts:12', '/Users/me/project'), { path: '/Users/me/other/file.ts', line: 12 });
  assert.deepEqual(previewReference('/Users/me/project/src/main.ts#L8', '/Users/me/project'), { path: 'src/main.ts', line: 8 });
  assert.deepEqual(previewReference('file:///Users/me/project/README.md', '/Users/me/project'), { path: 'README.md' });
  assert.deepEqual(previewReference(String.raw`..\other\file.ts`, String.raw`C:\Users\me\project`), { path: '../other/file.ts' });
});

test('Windows drive, UNC and file URL references resolve without becoming URLs', () => {
  assert.deepEqual(parseFileReference(String.raw`C:\Users\me\project\file.ts:12:3`), {
    reference: String.raw`C:\Users\me\project\file.ts:12:3`, path: String.raw`C:\Users\me\project\file.ts`, line: 12, column: 3,
  });
  assert.equal(parseFileReference(String.raw`C:\Users\me\project\README.md`)?.path, String.raw`C:\Users\me\project\README.md`);
  assert.equal(parseFileReference(String.raw`\\server\share\src\main.ts`)?.path, String.raw`\\server\share\src\main.ts`);
  assert.equal(parseFileReference('file:///C:/Users/me/My%20Project/file.ts#L12')?.path, 'C:/Users/me/My Project/file.ts');
  assert.equal(parseFileReference('file://localhost/C:/Users/me/file.ts:12')?.line, 12);
  assert.deepEqual(findFileReferences(String.raw`打开 C:\Users\me\project\file.ts:12`).map(match => match.reference.path), [String.raw`C:\Users\me\project\file.ts`]);
  assert.equal(parseFileReference('https://example.com/C:/Users/me/file.ts'), null);
  assert.equal(parseFileReference('C:\\Users\\me\\project\\file.ts?download=1'), null);
});
