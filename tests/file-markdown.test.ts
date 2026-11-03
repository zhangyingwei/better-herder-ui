import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project } from '../shared/types.js';
import { fileLinkReference, resolveFileLink } from '../src/file-markdown.js';

const windowsProject = { path: String.raw`C:\Users\me\project` } as Project;
const posixProject = { path: '/Users/me/project' } as Project;

test('Windows absolute, drive-relative and file URL links resolve inside the project', () => {
  assert.equal(resolveFileLink(String.raw`C:\Users\me\project\src\file.md`, windowsProject), 'src/file.md');
  assert.equal(resolveFileLink('file:///C:/Users/me/project/src/file.md#L12', windowsProject), 'src/file.md');
  assert.equal(resolveFileLink(String.raw`src\file.md`, windowsProject, String.raw`docs\index.md`), 'docs/src/file.md');
  assert.equal(fileLinkReference(String.raw`C:\Users\me\project\src\file.md:12`, windowsProject), 'src/file.md:12');
});

test('Windows links outside the project and escaping relative links are rejected', () => {
  assert.equal(resolveFileLink(String.raw`C:\Windows\file.md`, windowsProject), null);
  assert.equal(resolveFileLink(String.raw`..\..\escape.md`, windowsProject, String.raw`docs\index.md`), null);
});

test('POSIX root-relative links keep their existing project-root meaning', () => {
  assert.equal(resolveFileLink('/Users/me/project/src/file.md', posixProject), 'src/file.md');
  assert.equal(resolveFileLink('/src/file.md', posixProject, 'docs/index.md'), 'src/file.md');
  assert.equal(resolveFileLink('../../escape.md', posixProject, 'docs/index.md'), null);
});
