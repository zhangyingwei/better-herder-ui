import test from 'node:test';
import assert from 'node:assert/strict';

const module = await import('../src/terminal-scroll-queue.js').catch(() => ({} as typeof import('../src/terminal-scroll-queue.js')));
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  assert.equal(typeof module.TerminalScrollQueue, 'function', 'the scroll request queue must be implemented');
  const calls: number[] = [];
  const states: number[] = [];
  const errors: string[] = [];
  const replies: ReturnType<typeof pending<number>>[] = [];
  const queue = new module.TerminalScrollQueue<number>({
    send: (lines: number) => { calls.push(lines); const reply = pending<number>(); replies.push(reply); return reply.promise; },
    onState: (value: number) => states.push(value),
    onError: (error: unknown) => errors.push(String(error)),
  });
  return { queue, calls, states, errors, replies };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('one request is in flight and pending motion is merged including reversals', async () => {
  const f = fixture();
  f.queue.enqueue(-1); f.queue.enqueue(-3); f.queue.enqueue(-4); f.queue.enqueue(2);
  assert.deepEqual(f.calls, [-1]);
  f.replies[0].resolve(1); await settle();
  assert.deepEqual(f.calls, [-1, -5], 'pending motion is one net intent, not a request per wheel event');
  f.replies[1].resolve(6); await settle();
  assert.deepEqual(f.states, [1, 6]);
  f.queue.dispose();
});

test('large motion respects the endpoint limit without discarding earned rows', async () => {
  const f = fixture();
  f.queue.enqueue(-2500);
  assert.deepEqual(f.calls, [-2000]);
  f.replies[0].resolve(2000); await settle();
  assert.deepEqual(f.calls, [-2000, -500]);
  f.queue.dispose();
});

test('failed application input is not retried or followed by queued stale input', async () => {
  const f = fixture();
  f.queue.enqueue(-1); f.queue.enqueue(-4);
  f.replies[0].reject(new Error('response lost')); await settle();
  f.queue.enqueue(-2);
  assert.deepEqual(f.calls, [-1], 'a failed queue stays paused until explicit state refresh');
  assert.equal(f.errors.length, 1);
  f.queue.resume(); f.queue.enqueue(1);
  assert.deepEqual(f.calls, [-1, 1], 'refresh does not replay old movement');
  f.queue.dispose();
});

test('a history boundary drops outward backlog but preserves the new reverse gesture', async () => {
  const f = fixture();
  f.queue.enqueue(-1); f.queue.enqueue(3);
  f.queue.cancelPending(-1);
  f.replies[0].resolve(500); await settle();
  assert.deepEqual(f.calls, [-1, 3], 'reaching the top must not discard newer downward input');
  f.queue.enqueue(2); f.queue.cancelPending(1);
  f.replies[1].resolve(0); await settle();
  assert.deepEqual(f.calls, [-1, 3], 'outward input at the bottom must be discarded');
  f.queue.dispose();
});

test('cancellation drops pending motion and disposal ignores late responses', async () => {
  const f = fixture();
  f.queue.enqueue(-1); f.queue.enqueue(-4); f.queue.cancelPending();
  f.replies[0].resolve(1); await settle();
  assert.deepEqual(f.calls, [-1]);
  f.queue.enqueue(-2); f.queue.dispose(); f.replies[1].resolve(3); await settle();
  f.queue.enqueue(-3);
  assert.deepEqual(f.calls, [-1, -2]);
  assert.deepEqual(f.states, [1], 'a closed pane cannot receive stale state');
});
