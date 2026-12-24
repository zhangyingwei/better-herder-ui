import test from 'node:test';
import assert from 'node:assert/strict';
import { herdrSocketEnvPath, resolveHerdrSocketPath } from './herdr-socket.js';

const home = String.raw`C:\Users\admin`;
const appData = String.raw`C:\Users\admin\AppData\Roaming`;
const defaultWindowsSocket = String.raw`C:\Users\admin\AppData\Roaming\herdr\herdr.sock`;

test('Windows uses the Herdr named pipe under APPDATA by default', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: { APPDATA: appData }, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
  );
});

test('Windows falls back to USERPROFILE\\AppData\\Roaming when APPDATA is missing', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: {}, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
  );
});

test('Windows mirrors Herdr by checking XDG_CONFIG_HOME before APPDATA', () => {
  assert.equal(
    resolveHerdrSocketPath({
      platform: 'win32',
      env: { XDG_CONFIG_HOME: String.raw`D:\config`, APPDATA: appData },
      home,
    }),
    String.raw`\\.\pipe\D:\config\herdr\herdr.sock`,
  );
});

test('a bare Windows socket path from herdr status gains the named-pipe prefix', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', socketPath: defaultWindowsSocket, env: {}, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
  );
});

test('an already-prefixed Windows socket path is left unchanged', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', socketPath: String.raw`\\.\pipe\custom`, env: {}, home }),
    String.raw`\\.\pipe\custom`,
  );
});

test('BETTER_HERDR_SOCKET wins over HERDR_SOCKET_PATH', () => {
  assert.equal(
    resolveHerdrSocketPath({
      platform: 'win32',
      env: {
        BETTER_HERDR_SOCKET: String.raw`C:\better\herdr.sock`,
        HERDR_SOCKET_PATH: String.raw`C:\herdr\herdr.sock`,
      },
      home,
    }),
    String.raw`\\.\pipe\C:\better\herdr.sock`,
  );
});

test('HERDR_SOCKET_PATH is used when the app-specific variable is absent', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: { HERDR_SOCKET_PATH: String.raw`C:\herdr\herdr.sock` }, home }),
    String.raw`\\.\pipe\C:\herdr\herdr.sock`,
  );
});

test('a named Herdr session resolves to its session directory', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: { APPDATA: appData, HERDR_SESSION: 'review' }, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\sessions\review\herdr.sock`,
  );
});

test('an invalid HERDR_SESSION falls back to the default session', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: { APPDATA: appData, HERDR_SESSION: '../escape' }, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
  );
});

test('POSIX defaults to the Herdr config directory', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'darwin', env: {}, home: '/Users/me' }),
    '/Users/me/.config/herdr/herdr.sock',
  );
});

test('POSIX honors XDG_CONFIG_HOME like Herdr', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'linux', env: { XDG_CONFIG_HOME: '/var/config' }, home: '/home/me' }),
    '/var/config/herdr/herdr.sock',
  );
});

test('POSIX explicit socket paths are not rewritten', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'linux', socketPath: '/tmp/custom.sock', env: {}, home: '/home/me' }),
    '/tmp/custom.sock',
  );
});

test('empty overrides fall back to the platform default', () => {
  assert.equal(
    resolveHerdrSocketPath({ platform: 'win32', env: { APPDATA: appData, BETTER_HERDR_SOCKET: '  ' }, home }),
    String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`,
  );
});

test('the Herdr CLI env value strips the Windows named-pipe prefix', () => {
  assert.equal(
    herdrSocketEnvPath(String.raw`\\.\pipe\C:\Users\admin\AppData\Roaming\herdr\herdr.sock`, 'win32'),
    defaultWindowsSocket,
  );
});

test('the Herdr CLI env value keeps an already-bare Windows path', () => {
  assert.equal(herdrSocketEnvPath(defaultWindowsSocket, 'win32'), defaultWindowsSocket);
});

test('the Herdr CLI env value is unchanged on POSIX', () => {
  assert.equal(herdrSocketEnvPath('/tmp/custom.sock', 'linux'), '/tmp/custom.sock');
});
