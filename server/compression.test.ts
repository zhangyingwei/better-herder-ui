import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setImmediate as immediate } from 'node:timers/promises';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { compress, preferredEncoding } from './compression.js';

test('preferredEncoding keeps brotli first but honours explicit weights', () => {
  assert.equal(preferredEncoding('gzip, deflate, br'), 'br');
  assert.equal(preferredEncoding('gzip'), 'gzip');
  assert.equal(preferredEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(preferredEncoding('identity'), undefined);
  assert.equal(preferredEncoding(undefined), undefined);
});

test('compress round-trips brotli and gzip', async () => {
  const body = Buffer.from(JSON.stringify({ messages: Array.from({ length: 2000 }, (_, index) => ({ id: index, text: `第 ${index} 条消息` })) }));
  const brotli = await compress(body, 'br');
  assert.deepEqual(brotliDecompressSync(brotli), body);
  const gzip = await compress(body, 'gzip');
  assert.deepEqual(gunzipSync(gzip), body);
});

test('compress yields the event loop while a large body is packed', { timeout: 10_000 }, async () => {
  // High entropy makes quality 11 take long enough that a blocked loop would swallow the tick.
  const body = randomBytes(2 * 1024 * 1024);
  let settled = false;
  const pending = compress(body, 'br', 11).then(() => { settled = true; });
  await immediate();
  assert.equal(settled, false, 'compression must not finish on the main thread before an immediate runs');
  await pending;
});
