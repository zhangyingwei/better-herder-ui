import test from 'node:test';
import assert from 'node:assert/strict';
import type { Panel, Project } from '../shared/types.js';
import { groupProjects, projectBranch, suggestWorktreeBranch } from '../src/worktree.js';

function project(id: string, name: string, worktree?: Project['worktree']): Project {
  return { id, name, path: `/tmp/${id}`, createdAt: '', browserUrl: '', ...(worktree ? { worktree } : {}) };
}
function panel(id: string, projectId: string, branch: string): Panel {
  return { id, projectId, sessionId: projectId, title: id, branch, createdAt: '', updatedAt: '' };
}
const repo = { repoKey: '/tmp/repo/.git', repoName: 'repo', repoRoot: '/tmp/repo' };
const main = project('m', 'repo', { ...repo, checkoutPath: '/tmp/repo', isLinked: false });
const feature = project('f', 'feature-login', { ...repo, checkoutPath: '/tmp/repo-feature', isLinked: true });
const other = project('o', 'other');
const orphan = project('w', 'feature-orphan', { ...repo, checkoutPath: '/tmp/repo-orphan', isLinked: true });

test('worktrees nest under their repo while unrelated projects keep their place', () => {
  const groups = groupProjects([feature, main, other]);
  assert.deepEqual(groups.map(group => group.main.id), ['m', 'o']);
  assert.deepEqual(groups[0].worktrees.map(item => item.id), ['f']);
  assert.deepEqual(groups[1].worktrees, []);
});

test('a worktree whose main checkout is closed stays visible as its own project', () => {
  const secondOrphan = project('w2', 'fix-orphan', { ...repo, checkoutPath: '/tmp/repo-orphan-2', isLinked: true });
  const groups = groupProjects([orphan, secondOrphan, other]);
  assert.deepEqual(groups.map(group => group.main.id), ['w', 'w2', 'o']);
  assert.equal(new Set(groups.map(group => group.key)).size, 3, 'orphan worktrees must not collide on the repo key');
  assert.equal(groups[0].worktrees.length, 0);
});

test('the project branch comes from the checkout, not the display label', () => {
  const panels = [panel('p1', 'm', 'main'), panel('p2', 'f', 'feature/login')];
  assert.equal(projectBranch(main, panels), 'main');
  assert.equal(projectBranch(feature, panels), 'feature/login');
  assert.equal(projectBranch(other, panels), '');
});

test('branch suggestions are prefilled and editable, with a safe fallback for Chinese topics', () => {
  assert.equal(suggestWorktreeBranch('Fix login redirect', new Date(2026, 9, 31, 14, 26)), 'feature/fix-login-redirect');
  assert.equal(suggestWorktreeBranch('登录跳转修复', new Date(2026, 9, 31, 14, 26)), 'worktree/1031-1426');
  assert.equal(suggestWorktreeBranch('登录跳转修复', new Date(2026, 9, 31, 14, 26), 1), 'worktree/1031-1426-2');
  assert.equal(suggestWorktreeBranch('', new Date(2026, 0, 2, 3, 4)), 'worktree/0102-0304');
});
