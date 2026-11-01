import test from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE_PERMISSION_MODES, isClaudePermissionMode, permissionModeArgs } from '../shared/permission-modes.js';

test('Claude permission modes are the CLI choices', () => {
  assert.deepEqual(CLAUDE_PERMISSION_MODES.map(mode => mode.id), ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
  assert.equal(isClaudePermissionMode('plan'), true);
  assert.equal(isClaudePermissionMode('default'), true);
  assert.equal(isClaudePermissionMode('yolo'), false);
  assert.equal(isClaudePermissionMode(undefined), false);
  assert.equal(isClaudePermissionMode(3), false);
});

test('permission mode arguments only apply to Claude and skip the default', () => {
  assert.deepEqual(permissionModeArgs('claude', 'plan'), ['--permission-mode', 'plan']);
  assert.deepEqual(permissionModeArgs('claude', 'default'), []);
  assert.deepEqual(permissionModeArgs('claude', undefined), []);
  assert.deepEqual(permissionModeArgs('codex', 'plan'), []);
});
