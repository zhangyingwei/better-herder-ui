import test from 'node:test';
import assert from 'node:assert/strict';
import { initialMobilePane, projectCardExpanded, sessionCardExpanded, sessionRowIsCurrent, shouldPopPane } from '../src/mobile-pane.js';

test('the phone starts on the list unless a notification names an agent', () => {
  assert.equal(initialMobilePane(''), 'list');
  assert.equal(initialMobilePane('?panel=p'), 'list');
  assert.equal(initialMobilePane('?agent=a1'), 'conversation');
  assert.equal(initialMobilePane('?agent='), 'list');
});

test('phone project cards follow the active project until the user opens one', () => {
  assert.equal(projectCardExpanded(undefined, ['a'], 'a'), true, 'default opens the active project');
  assert.equal(projectCardExpanded(undefined, ['b'], 'a'), false, 'default keeps other projects closed');
  assert.equal(projectCardExpanded(undefined, ['a'], undefined), false, 'no active project opens nothing');
  assert.equal(projectCardExpanded(null, ['a'], 'a'), false, 'null collapses every card');
  assert.equal(projectCardExpanded('b', ['a', 'b'], 'a'), true, 'an explicit project opens');
  assert.equal(projectCardExpanded('b', ['a'], 'a'), false, 'an explicit project closes the others');
});

test('a worktree keeps its parent card open, and closing a session stays inside it', () => {
  // A worktree project id belongs to the same group as its parent.
  assert.equal(projectCardExpanded('wt', ['main', 'wt'], 'main'), true, 'a worktree pins the parent card');
  // The close handler selects a sibling panel, so the active project never
  // leaves the group and the card stays open.
  assert.equal(projectCardExpanded(undefined, ['main', 'wt'], 'wt'), true);
});

test('only the desktop sidebar marks the session it is showing', () => {
  assert.equal(sessionRowIsCurrent(false, true), true, 'the desktop sidebar highlights the open session');
  assert.equal(sessionRowIsCurrent(false, false), false, 'other desktop rows stay plain');
  assert.equal(sessionRowIsCurrent(true, true), false, 'the phone list is an index page with no current row');
});

test('one session per project card shows its conversations by default', () => {
  assert.equal(sessionCardExpanded(undefined, ['s1'], 's1'), true, 'the active session opens by default');
  assert.equal(sessionCardExpanded(undefined, ['s2'], 's1'), false, 'other sessions stay collapsed');
  assert.equal(sessionCardExpanded(undefined, ['s1'], undefined), false, 'no active session opens nothing');
  assert.equal(sessionCardExpanded(null, ['s1'], 's1'), false, 'null collapses every session');
  assert.equal(sessionCardExpanded('s2', ['s1', 's2'], 's1'), true, 'an explicit session opens');
  assert.equal(sessionCardExpanded('s2', ['s1'], 's1'), false, 'an explicit session closes the others');
});

test('shouldPopPane pops on rightward distance or rightward velocity', () => {
  assert.equal(shouldPopPane(120, 360, 0), true);
  assert.equal(shouldPopPane(50, 360, 0), false);
  assert.equal(shouldPopPane(10, 360, 0.5), true);
  assert.equal(shouldPopPane(10, 360, -0.5), false);
  assert.equal(shouldPopPane(0, 0, 1), false);
  assert.equal(shouldPopPane(Number.NaN, 360, 1), false);
});
