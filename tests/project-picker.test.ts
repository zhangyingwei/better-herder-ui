import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PickerLocation, Project } from '../shared/types.js';
import type { ProjectPickerProps } from '../src/components/ProjectPicker.js';

const filename = fileURLToPath(new URL('../src/components/ProjectPicker.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

const project = (id: string, name: string, path: string): Project => ({ id, name, path, createdAt: '', browserUrl: '' });
const place = (name: string, path: string, patch: Partial<PickerLocation> = {}): PickerLocation => ({
  name, path, group: 'places', kind: 'home', trusted: false, ...patch,
});

function render(patch: Partial<ProjectPickerProps> = {}) {
  assert.equal(typeof compiled.exports.ProjectPicker, 'function', 'ProjectPicker must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.ProjectPicker, {
    busy: false,
    error: '',
    projects: [project('p1', 'working-project', '/Users/me/Developer/working-project')],
    activeProjectId: 'p1',
    onSubmit: () => {},
    onCancel: () => {},
    ...patch,
  }));
}

test('the default picker is click-first: browse is selected, the path field only appears on demand', () => {
  const html = render();
  assert.match(html, /最近项目/);
  assert.match(html, /working-project/);
  assert.match(html, /当前/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>浏览/);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>输入路径/);
  assert.doesNotMatch(html, /aria-label="文件夹路径"/);
  assert.doesNotMatch(html, /aria-label="新文件夹名称"/);
  assert.doesNotMatch(html, /项目名称/);
  assert.doesNotMatch(html, /本地路径/);
});

test('the commit button names the folder and waits for the listing', () => {
  const html = render();
  assert.match(html, /正在读取…/);
  const commit = html.match(/<button[^>]*picker-commit[^>]*>/)?.[0] ?? '';
  assert.notEqual(commit, '', 'the commit button must render');
  assert.match(commit, /\bdisabled\b/, 'the commit button waits for the listing');
});

test('picker errors surface without closing the dialog', () => {
  const html = render({ error: '项目路径不在允许访问的目录内' });
  assert.match(html, /项目路径不在允许访问的目录内/);
  assert.match(html, /role="alert"/);
});

test('the picker starts with no trust prompt; it only appears after a refusal', () => {
  const html = render();
  assert.doesNotMatch(html, /信任此目录/);
  assert.doesNotMatch(html, /正在信任/);
});

test('trust copy promises only what each action will do', () => {
  assert.equal(typeof compiled.exports.trustPromptCopy, 'function', 'trustPromptCopy must be exported');
  const project = compiled.exports.trustPromptCopy('project');
  const folder = compiled.exports.trustPromptCopy('folder');
  assert.match(project, /创建 Workspace/);
  assert.match(project, /读取这个项目内的文件/);
  assert.match(folder, /新建文件夹/);
  assert.doesNotMatch(folder, /Workspace/);
});

const home = place('me', '/Users/me');
const trustedHome = place('me', '/Users/me', { trusted: true });
const developer = place('Developer', '/Users/me/Developer', { trusted: true });

test('a quick location anchors the breadcrumb even before it is trusted', () => {
  assert.equal(typeof compiled.exports.breadcrumbTrail, 'function', 'breadcrumbTrail must be exported');
  const trail = compiled.exports.breadcrumbTrail([home], '/Users/me/Developer/scratch');
  assert.deepEqual(trail, [
    { name: 'me', path: '/Users/me' },
    { name: 'Developer', path: '/Users/me/Developer' },
    { name: 'scratch', path: '/Users/me/Developer/scratch' },
  ]);
  assert.deepEqual(compiled.exports.breadcrumbTrail([home], '/Users/me').map((crumb: { name: string }) => crumb.name), ['me']);
});

test('the most specific location anchors the breadcrumb', () => {
  const trail = compiled.exports.breadcrumbTrail([home, developer], '/Users/me/Developer/scratch/src');
  assert.deepEqual(trail, [
    { name: 'Developer', path: '/Users/me/Developer' },
    { name: 'scratch', path: '/Users/me/Developer/scratch' },
    { name: 'src', path: '/Users/me/Developer/scratch/src' },
  ]);
  assert.deepEqual(compiled.exports.breadcrumbTrail([trustedHome], '/Users/me/Developer').map((crumb: { name: string }) => crumb.name), ['me', 'Developer']);
});

test('an untrusted Windows home shortcut also anchors the breadcrumb', () => {
  const trail = compiled.exports.breadcrumbTrail([place('me', 'C:\\Users\\me')], 'C:\\Users\\me\\project');
  assert.deepEqual(trail, [
    { name: 'me', path: 'C:\\Users\\me' },
    { name: 'project', path: 'C:\\Users\\me\\project' },
  ]);
});

test('only a trusted root allows creating in the current folder', () => {
  assert.equal(typeof compiled.exports.isTrustedLocation, 'function', 'isTrustedLocation must be exported');
  assert.equal(compiled.exports.isTrustedLocation([home, developer], '/Users/me/Developer/scratch'), true);
  assert.equal(compiled.exports.isTrustedLocation([home, developer], '/Users/me/Documents'), false);
  assert.equal(compiled.exports.isTrustedLocation([home], '/Users/me/Developer'), false);
});

test('location sections keep their documented order and drop empty groups', () => {
  assert.equal(typeof compiled.exports.pickerSections, 'function', 'pickerSections must be exported');
  const places = [place('主目录', '/Users/me'), place('桌面', '/Users/me/Desktop', { kind: 'desktop' })];
  const volumes = [place('C:', 'C:\\', { group: 'volumes', kind: 'drive' })];
  const trusted = [place('work', '/Users/me/work', { group: 'trusted', kind: 'trusted', trusted: true })];
  const locations = [...places, ...volumes, ...trusted];

  const phone = compiled.exports.pickerSections(locations, { mobile: true, hasRecents: true });
  assert.deepEqual(phone.map((section: { key: string }) => section.key), ['recent', 'places', 'volumes', 'trusted']);
  assert.deepEqual(phone.map((section: { title: string }) => section.title), ['最近使用', '位置', '驱动器与卷', '已信任目录']);
  assert.deepEqual(phone[0].locations, [], 'the recents section carries no locations');

  const withoutVolumes = compiled.exports.pickerSections([...places, ...trusted], { mobile: true, hasRecents: false });
  assert.deepEqual(withoutVolumes.map((section: { key: string }) => section.key), ['places', 'trusted'], 'empty groups are not rendered');

  const desktop = compiled.exports.pickerSections(locations, { mobile: false, hasRecents: true });
  assert.deepEqual(desktop.map((section: { key: string }) => section.key), ['places', 'volumes', 'trusted', 'recent']);
  assert.equal(desktop[desktop.length - 1].title, '最近项目');
});

test('the phone returns to locations at a drive root while the desktop disables back', () => {
  assert.equal(typeof compiled.exports.pickerBackAction, 'function', 'pickerBackAction must be exported');
  assert.equal(compiled.exports.BACK_TO_LOCATIONS_LABEL, '位置');
  assert.equal(compiled.exports.pickerBackAction(null, true), 'locations');
  assert.equal(compiled.exports.pickerBackLabel('locations'), '返回位置');
  assert.equal(compiled.exports.pickerBackAction(null, false), 'none');
  assert.equal(compiled.exports.pickerBackLabel('none'), '已在最上层');
  assert.equal(compiled.exports.pickerBackAction('/Users/me', true), 'up');
  assert.equal(compiled.exports.pickerBackLabel('up'), '返回上一级');
});

test('a phone browse failure offers retry and a way back to locations', () => {
  assert.equal(typeof compiled.exports.pickerBrowseErrorActions, 'function', 'pickerBrowseErrorActions must be exported');
  const phone = compiled.exports.pickerBrowseErrorActions(true);
  assert.deepEqual(phone.map((action: { label: string }) => action.label), ['重试', '返回位置']);
  assert.deepEqual(phone.map((action: { key: string }) => action.key), ['retry', 'locations']);
  assert.deepEqual(
    compiled.exports.pickerBrowseErrorActions(false).map((action: { label: string }) => action.label),
    ['重试'],
    'desktop keeps retry only; the sidebar changes drives',
  );
});

test('the phone location page follows the live breakpoint, not the width the dialog opened at', () => {
  const hadWindow = 'window' in globalThis;
  const previous = (globalThis as any).window;
  (globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) };
  try {
    const html = render();
    assert.match(html, /picker-locations/, 'a phone render starts on the locations page');
    assert.match(html, /最近使用/, 'the recents group uses the phone title');
    assert.doesNotMatch(html, /最近项目/);
    assert.doesNotMatch(html, /picker-sidebar/, 'the desktop sidebar stays out of the phone layout');
    const recentIndex = html.indexOf('最近使用');
    const projectIndex = html.indexOf('working-project');
    assert.ok(recentIndex >= 0 && projectIndex > recentIndex, 'recents render before the location groups');
  } finally {
    if (hadWindow) (globalThis as any).window = previous;
    else delete (globalThis as any).window;
  }
});

test('the primary button names open, trusted and untrusted folders', () => {
  assert.equal(typeof compiled.exports.pickerCommitLabel, 'function', 'pickerCommitLabel must be exported');
  const label = compiled.exports.pickerCommitLabel;
  assert.equal(label({ listing: true, submitting: false, open: true, trusted: false, name: 'proj' }), '打开「proj」');
  assert.equal(label({ listing: true, submitting: false, open: false, trusted: true, name: 'proj' }), '接入「proj」');
  assert.equal(label({ listing: true, submitting: false, open: false, trusted: false, name: 'proj' }), '选择此文件夹');
  assert.equal(label({ listing: false, submitting: false, open: false, trusted: false, name: 'proj' }), '正在读取…');
  assert.equal(label({ listing: true, submitting: true, open: false, trusted: true, name: 'proj' }), '正在接入…');
});

test('a failed locations refresh still adds the newly trusted root locally', () => {
  assert.equal(typeof compiled.exports.withTrustedLocation, 'function', 'withTrustedLocation must be exported');
  const before = [place('主目录', '/Users/me'), place('C:', 'C:\\', { group: 'volumes', kind: 'drive' })];
  const after = compiled.exports.withTrustedLocation(before, '/Users/me/Developer');
  const added = after.find((location: PickerLocation) => location.path === '/Users/me/Developer');
  assert.equal(added?.group, 'trusted');
  assert.equal(added?.trusted, true);
  assert.equal(after.length, before.length + 1);
  assert.equal(compiled.exports.withTrustedLocation(after, '/Users/me/Developer').length, after.length, 'the fallback is idempotent');

  const nested = [place('Developer', '/Users/me/Developer', { group: 'trusted', kind: 'trusted', trusted: true })];
  const widened = compiled.exports.withTrustedLocation(nested, '/Users/me');
  assert.deepEqual(widened.map((location: PickerLocation) => location.path), ['/Users/me'], 'a wider root replaces the nested trusted entry');
});

test('trusting a whole drive explains the wider scope', () => {
  assert.equal(typeof compiled.exports.trustScopeNote, 'function', 'trustScopeNote must be exported');
  const volumes = [place('D:', 'D:\\', { group: 'volumes', kind: 'drive' })];
  assert.match(compiled.exports.trustScopeNote(volumes, 'D:\\'), /整个驱动器/);
  assert.equal(compiled.exports.trustScopeNote(volumes, 'D:\\Projects'), '');
});
