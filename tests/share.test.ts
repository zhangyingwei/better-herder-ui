import test from 'node:test';
import assert from 'node:assert/strict';
import { canShare, shareText } from '../src/share.js';

test('shareText reports unavailable instead of throwing when Web Share is absent', async () => {
  assert.equal(canShare({} as Partial<Navigator>), false);
  assert.equal(await shareText({ text: 'x' }, {} as Partial<Navigator>), 'unavailable');
});

test('shareText passes the payload and treats a dismissed sheet as cancelled', async () => {
  let received: ShareData | undefined;
  const navigatorLike = {
    share: async (data: ShareData) => { received = data; },
  } as unknown as Partial<Navigator>;
  assert.equal(canShare(navigatorLike), true);
  assert.equal(await shareText({ title: '项目', text: '/tmp/project' }, navigatorLike), 'shared');
  assert.deepEqual(received, { title: '项目', text: '/tmp/project' });

  const cancelled = {
    share: async () => { throw new DOMException('cancelled', 'AbortError'); },
  } as unknown as Partial<Navigator>;
  assert.equal(await shareText({ text: 'x' }, cancelled), 'cancelled');
});
