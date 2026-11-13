import test from 'node:test';
import assert from 'node:assert/strict';
import { breadcrumbs, folderName, forgetRecentProject, isWithin, loadLastFolder, loadRecentProjects, mergeRecentProjects, parentPath, rememberLastFolder, rememberRecentProject, type RecentProject } from '../src/recent-projects.js';

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}
const project = (path: string, at = 1, name = folderName(path)): RecentProject => ({ name, path, at });

test('recent projects ignore malformed storage and keep the newest unique path', () => {
  assert.deepEqual(loadRecentProjects(storage({ 'better-herdr:recent-projects': 'not json' })), []);
  assert.deepEqual(loadRecentProjects(storage({ 'better-herdr:recent-projects': '{"path":"/x"}' })), []);
  const raw = JSON.stringify([
    project('/b', 1), project('/a', 3), project('/b', 4), { name: '', path: '/bad', at: 5 },
    { name: 'relative', path: 'relative', at: 6 }, { name: 'bad\u0000name', path: '/nul', at: 7 },
  ]);
  assert.deepEqual(loadRecentProjects(storage({ 'better-herdr:recent-projects': raw })).map(item => [item.path, item.at]), [['/b', 4], ['/a', 3]]);
});

test('remember moves an existing path to the front and caps the list', () => {
  const store = storage();
  for (let index = 0; index < 10; index++) rememberRecentProject(`p${index}`, `/p${index}`, index, store);
  rememberRecentProject('  p3  ', '/p3', 100, store);
  const loaded = loadRecentProjects(store);
  assert.equal(loaded.length, 8);
  assert.deepEqual(loaded[0], { name: 'p3', path: '/p3', at: 100 });
  assert.equal(loaded.filter(item => item.path === '/p3').length, 1);
});

test('forgetting a purged project removes only that path', () => {
  const store = storage();
  rememberRecentProject('one', '/one', 1, store);
  rememberRecentProject('two', '/two', 2, store);
  assert.deepEqual(forgetRecentProject('/one', store).map(item => item.path), ['/two']);
  assert.deepEqual(loadRecentProjects(store).map(item => item.path), ['/two']);
});

test('invalid entries never replace a good recent list', () => {
  const store = storage();
  rememberRecentProject('good', '/good', 1, store);
  rememberRecentProject('', '/bad', 2, store);
  rememberRecentProject('bad', 'relative', 3, store);
  assert.deepEqual(loadRecentProjects(store).map(item => item.path), ['/good']);
});

test('storage failures stay silent', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.deepEqual(loadRecentProjects(broken), []);
  assert.deepEqual(rememberRecentProject('x', '/x', 1, broken), [{ name: 'x', path: '/x', at: 1 }]);
  assert.equal(loadLastFolder(broken), '');
  assert.doesNotThrow(() => rememberLastFolder('/x', broken));
});

test('last folder only accepts absolute paths', () => {
  const store = storage({ 'better-herdr:last-folder': 'relative' });
  assert.equal(loadLastFolder(store), '');
  rememberLastFolder('/Users/me/Developer', store);
  assert.equal(loadLastFolder(store), '/Users/me/Developer');
  rememberLastFolder('relative', store);
  assert.equal(loadLastFolder(store), '/Users/me/Developer');
});

test('folder names and parents survive roots and trailing slashes', () => {
  assert.equal(folderName('/Users/me/Developer/my-project'), 'my-project');
  assert.equal(folderName('/Users/me/Developer/my-project/'), 'my-project');
  assert.equal(folderName('/'), '/');
  assert.equal(parentPath('/Users/me/Developer/my-project/'), '/Users/me/Developer');
  assert.equal(parentPath('/one'), '/');
  assert.equal(parentPath('/'), '/');
});

test('root containment rejects sibling prefixes', () => {
  assert.equal(isWithin('/Users/me/Developer', '/Users/me/Developer/app'), true);
  assert.equal(isWithin('/Users/me/Developer', '/Users/me/Developer'), true);
  assert.equal(isWithin('/Users/me/Developer', '/Users/me/Developer-other/app'), false);
  assert.equal(isWithin('/', '/anything'), true);
  assert.equal(isWithin('/Users/me/Developer', 'relative'), false);
});

test('breadcrumbs stay below the root and build clickable cumulative paths', () => {
  assert.deepEqual(breadcrumbs('/Users/me/Developer', '/Users/me/Developer'), []);
  assert.deepEqual(breadcrumbs('/Users/me/Developer', '/Users/me/Developer/app/src'), [
    { name: 'app', path: '/Users/me/Developer/app' },
    { name: 'src', path: '/Users/me/Developer/app/src' },
  ]);
  assert.deepEqual(breadcrumbs('/', '/app/src'), [
    { name: 'app', path: '/app' },
    { name: 'src', path: '/app/src' },
  ]);
  assert.deepEqual(breadcrumbs('/Users/me/Developer', '/Users/me/Elsewhere/app'), []);
});

test('open projects lead recents, duplicates collapse, and roots filter stored paths', () => {
  const merged = mergeRecentProjects(
    [{ name: 'Open', path: '/Users/me/Developer/open' }, { name: 'Open', path: '/Users/me/Developer/open' }],
    [project('/Users/me/Developer/open', 9), project('/Users/me/Developer/recent', 2), project('/tmp/outside', 3)],
    { roots: ['/Users/me/Developer'], activePath: '/Users/me/Developer/open' },
  );
  assert.deepEqual(merged, [
    { name: 'Open', path: '/Users/me/Developer/open', open: true, active: true },
    { name: 'recent', path: '/Users/me/Developer/recent', open: false, active: false },
  ]);
  assert.equal(mergeRecentProjects([], [project('/a/1'), project('/a/2'), project('/a/3')], { limit: 2 }).length, 2);
  assert.equal(mergeRecentProjects([], [project('/x', 1, 'Stored name')])[0].name, 'Stored name');
});

test('an empty roots list never filters recents', () => {
  const merged = mergeRecentProjects([], [project('/tmp/outside', 3), project('/Users/me/Developer/app', 2)], { roots: [] });
  assert.deepEqual(merged.map(item => item.path), ['/tmp/outside', '/Users/me/Developer/app']);
});

test('Windows recents, roots, folder names and breadcrumbs keep working', () => {
  const store = storage();
  rememberRecentProject('项目', 'C:\\Users\\me\\Developer\\project', 1, store);
  rememberLastFolder('C:\\Users\\me\\Developer', store);
  assert.equal(loadLastFolder(store), 'C:\\Users\\me\\Developer');
  assert.deepEqual(loadRecentProjects(store).map(item => item.path), ['C:\\Users\\me\\Developer\\project']);
  assert.equal(folderName('C:\\Users\\me\\Developer\\project\\'), 'project');
  assert.equal(parentPath('C:\\Users\\me\\Developer\\project'), 'C:\\Users\\me\\Developer');
  assert.equal(isWithin('C:\\Users\\me', 'c:\\users\\me\\project'), true);
  assert.equal(isWithin('C:\\Users\\me', 'C:\\Users\\me-other\\project'), false);
  assert.deepEqual(breadcrumbs('C:\\Users\\me', 'C:\\Users\\me\\project\\src'), [
    { name: 'project', path: 'C:\\Users\\me\\project' },
    { name: 'src', path: 'C:\\Users\\me\\project\\src' },
  ]);
  const merged = mergeRecentProjects(
    [{ name: 'Open', path: 'C:\\Users\\me\\Developer\\project' }],
    [project('c:\\users\\me\\developer\\project', 2), project('C:\\Users\\me\\Developer\\other', 1)],
    { roots: ['C:\\Users\\me'], activePath: 'c:\\users\\me\\developer\\project' },
  );
  assert.deepEqual(merged.map(item => [item.path, item.active]), [
    ['C:\\Users\\me\\Developer\\project', true],
    ['C:\\Users\\me\\Developer\\other', false],
  ]);
});
