import test from 'node:test';
import assert from 'node:assert/strict';
import { fileInsideDirectory, isExternalFilePath } from '../src/file-tree.js';

test('a file belongs to every directory on its project-relative path', () => {
  const file = 'src/components/Tools.tsx';
  assert.equal(fileInsideDirectory('', file), true);
  assert.equal(fileInsideDirectory('src', file), true);
  assert.equal(fileInsideDirectory('src/components', file), true);
  assert.equal(fileInsideDirectory('src/component', file), false);
  assert.equal(fileInsideDirectory('src/components/Conversation.tsx', file), false);
  assert.equal(fileInsideDirectory('', ''), false);
});

test('absolute preview paths sit outside the project tree', () => {
  for (const path of ['/Users/me/a.ts', '~/notes.md', '~/', 'C:\\Users\\me\\a.ts', 'C:/Users/me/a.ts', '\\\\server\\share\\a.ts', '~\\notes.md']) assert.equal(isExternalFilePath(path), true, path);
  for (const path of ['src/App.tsx', './src/App.tsx', '~notes.md', 'file-a.ts', 'src\\App.tsx']) assert.equal(isExternalFilePath(path), false, path);
});

test('parent-relative previews are outside the project tree', () => {
  for (const path of ['../other/a.ts', '..\\other\\a.ts', 'src/../README.md']) assert.equal(isExternalFilePath(path), true, path);
});
