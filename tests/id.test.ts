import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestId } from '../src/id.js';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function withCrypto<T>(value: unknown, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(globalThis, 'crypto', original); else delete (globalThis as { crypto?: unknown }).crypto;
  }
}

test('createRequestId uses crypto.randomUUID when available', () => {
  let calls = 0;
  const id = withCrypto({ randomUUID: () => { calls++; return '11111111-1111-4111-8111-111111111111'; } }, createRequestId);
  assert.equal(id, '11111111-1111-4111-8111-111111111111');
  assert.equal(calls, 1);
});

test('createRequestId falls back to getRandomValues outside a secure context', () => {
  const getRandomValues = (bytes: Uint8Array) => { for (let index = 0; index < bytes.length; index++) bytes[index] = index; return bytes; };
  assert.match(withCrypto({ getRandomValues }, createRequestId), uuidV4);
});

test('createRequestId falls back to Math.random when no crypto exists', () => {
  assert.match(withCrypto(undefined, createRequestId), uuidV4);
  assert.match(withCrypto(undefined, createRequestId), uuidV4);
});
