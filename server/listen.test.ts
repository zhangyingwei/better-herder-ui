import test from 'node:test';
import assert from 'node:assert/strict';
import { listenWithFallback } from './listen.js';

test('listenWithFallback advances past EADDRINUSE', async () => {
  const tried: number[] = [];
  const port = await listenWithFallback(async candidate => {
    tried.push(candidate);
    if (candidate < 5527) throw Object.assign(new Error('in use'), { code: 'EADDRINUSE' });
  }, 5525, { attempts: 5 });
  assert.equal(port, 5527);
  assert.deepEqual(tried, [5525, 5526, 5527]);
});

test('non-EADDRINUSE errors are not masked', async () => {
  await assert.rejects(
    listenWithFallback(async () => { throw new Error('permission denied'); }, 5525, { attempts: 5 }),
    /permission denied/,
  );
});

test('exhausting attempts reports the last EADDRINUSE', async () => {
  await assert.rejects(
    listenWithFallback(async () => { throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' }); }, 5525, { attempts: 3 }),
    /busy/,
  );
});

test('a single attempt stays on the configured port', async () => {
  const tried: number[] = [];
  await assert.rejects(
    listenWithFallback(async candidate => {
      tried.push(candidate);
      throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' });
    }, 4310, { attempts: 1 }),
    /busy/,
  );
  assert.deepEqual(tried, [4310]);
});

test('the fallback stops at the maximum TCP port', async () => {
  const tried: number[] = [];
  await assert.rejects(
    listenWithFallback(async candidate => {
      tried.push(candidate);
      throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' });
    }, 65_534, { attempts: 5 }),
    /busy/,
  );
  assert.deepEqual(tried, [65_534, 65_535]);
});
