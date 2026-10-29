import test from 'node:test';
import assert from 'node:assert/strict';
import { wakeLockSupported } from '../src/use-wake-lock.js';

test('wakeLockSupported requires a callable request function', () => {
  assert.equal(wakeLockSupported({} as Partial<Navigator>), false);
  assert.equal(wakeLockSupported({ wakeLock: {} } as unknown as Partial<Navigator>), false);
  assert.equal(wakeLockSupported({ wakeLock: { request: () => Promise.resolve({}) } } as unknown as Partial<Navigator>), true);
});
