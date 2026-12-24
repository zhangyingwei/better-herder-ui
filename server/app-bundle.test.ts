import test from 'node:test';
import assert from 'node:assert/strict';
import { appMigrationSource, isAppBundleExecutable, shouldOpenBrowser } from './app-bundle.js';

const NEW_LAYOUT = '/repo/release/Better Herdr.app/Contents/Resources/bin/better-herdr-server';
const OLD_LAYOUT = '/repo/release/Better Herdr.app/Contents/MacOS/better-herdr-server';

test('appMigrationSource resolves the project root for the mygo Resources/bin layout', () => {
  assert.equal(appMigrationSource(NEW_LAYOUT, 'darwin'), '/repo/.better-herdr', 'new layout must migrate the project .better-herdr');
});

test('appMigrationSource keeps the legacy MacOS layout behavior', () => {
  assert.equal(appMigrationSource(OLD_LAYOUT, 'darwin'), '/repo/.better-herdr', 'legacy layout must migrate the same project directory');
});

test('appMigrationSource recognizes a bundle nested deeper than release/', () => {
  const path = '/Users/me/work/project/dist/mac/Better Herdr.app/Contents/Resources/bin/better-herdr-server';
  assert.equal(appMigrationSource(path, 'darwin'), '/Users/me/work/project/dist/.better-herdr', 'grandparent of the bundle is the migration root');
});

test('appMigrationSource ignores non-macOS, non-bundle and malformed paths', () => {
  assert.equal(appMigrationSource(NEW_LAYOUT, 'linux'), undefined, 'non-darwin platforms must not migrate');
  assert.equal(appMigrationSource('/repo/release/better-herdr-server', 'darwin'), undefined, 'bare executables must not migrate');
  assert.equal(appMigrationSource('release/Better Herdr.app/Contents/Resources/bin/better-herdr-server', 'darwin'), undefined, 'relative paths must not migrate');
  assert.equal(appMigrationSource('/repo/release/.app/Contents/Resources/bin/better-herdr-server', 'darwin'), undefined, 'an unnamed bundle name must not migrate');
  assert.equal(appMigrationSource('/repo/release/Better Herdr.app/Contents/MacOS/sub/server', 'darwin'), undefined, 'extra path segments must not match a layout');
  assert.equal(appMigrationSource('/repo/release/Better Herdr.app/Contents/Resources/bin/../../../.better-herdr', 'darwin'), undefined, 'traversal out of the layout must not match');
  assert.equal(appMigrationSource('/Better Herdr.app/Contents/MacOS/server', 'darwin'), undefined, 'a bundle directly under / has no project directory');
});

test('appMigrationSource never returns a path inside the bundle', () => {
  const path = '/repo/release/Better Herdr.app/Contents/Resources/bin/better-herdr-server';
  const source = appMigrationSource(path, 'darwin');
  assert.ok(source !== undefined, 'the fixture must resolve to a source directory');
  assert.ok(!source.startsWith('/repo/release/Better Herdr.app/'), `source ${source} must stay outside the bundle`);
});

test('isAppBundleExecutable matches both supported layouts only', () => {
  assert.equal(isAppBundleExecutable(NEW_LAYOUT), true, 'new layout must be detected');
  assert.equal(isAppBundleExecutable(OLD_LAYOUT), true, 'legacy layout must be detected');
  assert.equal(isAppBundleExecutable('/repo/release/better-herdr-server'), false, 'bare binary is not a bundle');
});

test('shouldOpenBrowser honors the bundle layout and BETTER_HERDR_NO_OPEN', () => {
  const base = { platform: 'darwin' as const, execPath: NEW_LAYOUT };
  assert.equal(shouldOpenBrowser(false, { ...base, env: {} }), true, 'new mygo bundle opens the browser like the legacy bundle');
  assert.equal(shouldOpenBrowser(false, { ...base, env: { BETTER_HERDR_NO_OPEN: '1' } }), false, 'the desktop shell disables the server browser launch');
  assert.equal(shouldOpenBrowser(false, { platform: 'darwin', execPath: '/opt/better-herdr', env: {} }), false, 'bare binaries keep their old behavior');
  assert.equal(shouldOpenBrowser(true, { platform: 'darwin', execPath: '/opt/better-herdr', env: {} }), true, '--open still works for bare binaries');
  assert.equal(shouldOpenBrowser(true, { platform: 'linux', execPath: '/opt/better-herdr', env: {} }), false, 'only macOS opens the browser');
});
