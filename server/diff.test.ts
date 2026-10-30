import test from 'node:test';
import assert from 'node:assert/strict';
import { capChange, changeFromApplyPatch, changeFromTexts, changeFromTool, changeFromUnified, normalizeHunks } from './diff.js';

test('old and new text become one hunk with context and no file positions', () => {
  const change = changeFromTexts('a\nb\nc\nd\ne', 'a\nb\nC\nd\ne');
  assert.ok(change, 'a visible edit produces a change');
  assert.equal(change!.located, undefined);
  assert.equal(change!.added, 1);
  assert.equal(change!.removed, 1);
  assert.deepEqual(change!.hunks[0].lines, [' a', ' b', '-c', '+C', ' d', ' e']);
  assert.deepEqual([change!.hunks[0].oldStart, change!.hunks[0].newStart], [1, 1]);
});

test('an identical excerpt produces no change, and a new file is marked created', () => {
  assert.equal(changeFromTexts('same', 'same'), undefined);
  const created = changeFromTexts('', 'one\ntwo');
  assert.ok(created);
  assert.equal(created!.created, true);
  assert.deepEqual(created!.hunks[0].lines, ['+one', '+two']);
});

test('a long edit keeps only the changed middle instead of echoing the whole excerpt', () => {
  const old = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
  const fresh = old.replace('line 100', 'changed 100');
  const change = changeFromTexts(old, fresh);
  assert.ok(change);
  assert.equal(change!.added, 1);
  assert.equal(change!.removed, 1);
  assert.equal(change!.hunks.length, 1);
  assert.ok(change!.hunks[0].lines.length <= 9);
  assert.ok(change!.hunks[0].lines.includes('-line 100'));
  assert.ok(change!.hunks[0].lines.includes('+changed 100'));
});

test('standard unified text keeps its hunk positions', () => {
  const change = changeFromUnified('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -10,3 +10,3 @@ fn\n a\n-b\n+B\n c\n');
  assert.ok(change);
  assert.equal(change!.located, true);
  assert.deepEqual(change!.hunks[0], { oldStart: 10, oldLines: 3, newStart: 10, newLines: 3, lines: [' a', '-b', '+B', ' c'] });
  assert.deepEqual([change!.added, change!.removed], [1, 1]);
});

test('apply_patch picks only the requested file and marks additions', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Update File: src/b.ts\n@@\n-x\n+y\n*** End Patch';
  const a = changeFromApplyPatch(patch, 'src/a.ts');
  assert.ok(a);
  assert.equal(a!.located, undefined);
  assert.deepEqual(a!.hunks[0].lines, ['-old', '+new']);
  assert.equal(a!.removed, 1);
  const added = changeFromApplyPatch('*** Begin Patch\n*** Add File: src/new.ts\n+hello\n+world\n*** End Patch', 'src/new.ts');
  assert.ok(added);
  assert.equal(added!.created, true);
  assert.deepEqual([added!.added, added!.removed], [2, 0]);
});

test('tool inputs cover Edit, MultiEdit, Write and pi edit', () => {
  const edit = changeFromTool('Edit', { file_path: 'a.ts', old_string: 'one', new_string: 'two', replace_all: true });
  assert.ok(edit);
  assert.equal(edit!.replacedAll, true);
  assert.deepEqual(edit!.hunks[0].lines, ['-one', '+two']);

  const multi = changeFromTool('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'A' }, { old_string: 'b', new_string: 'B' }] });
  assert.ok(multi);
  assert.equal(multi!.hunks.length, 2);
  assert.deepEqual([multi!.added, multi!.removed], [2, 2]);

  const write = changeFromTool('write', { path: 'a.ts', content: 'hello\nworld\n' });
  assert.ok(write);
  assert.equal(write!.added, 2, 'a trailing newline is not an extra empty line');

  const pi = changeFromTool('edit', { path: 'a.ts', edits: [{ oldText: 'x', newText: 'y' }] });
  assert.ok(pi);
  assert.deepEqual(pi!.hunks[0].lines, ['-x', '+y']);
});

test('structured patches are validated before use', () => {
  assert.equal(normalizeHunks('nope'), undefined);
  assert.equal(normalizeHunks([{ oldStart: 1 }]), undefined);
  assert.deepEqual(normalizeHunks([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }]), [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] },
  ]);
});

test('the size cap drops whole hunks but keeps the full counts', () => {
  const hunks = Array.from({ length: 4 }, (_, index) => ({ oldStart: index + 1, oldLines: 1, newStart: index + 1, newLines: 1, lines: ['-a', '+b'] }));
  const capped = capChange({ hunks, added: 0, removed: 0, located: true }, 60);
  assert.ok(capped.hunks.length < hunks.length, 'the change is truncated to the budget');
  assert.equal(capped.truncated, true);
  assert.deepEqual([capped.added, capped.removed], [4, 4], 'counts describe the whole change');
  assert.equal(capped.located, true);
});
