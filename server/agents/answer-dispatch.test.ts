import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnswerExecution, AnswerExecutionState, AnswerStep } from './types.js';
import { dispatchAnswer, type AnswerDispatchHooks } from './answer-dispatch.js';

type Verdict = 'applied' | 'pending' | 'stale';

function execution(options: {
  next: (state: AnswerExecutionState) => AnswerStep | undefined;
  verify?: (before: string, after: string) => Verdict;
  maxSteps?: number;
  timeoutMs?: number;
}): AnswerExecution {
  return {
    next: options.next,
    verify: options.verify ?? ((_before, after) => (after.includes('asking') ? 'pending' : 'applied')),
    maxSteps: options.maxSteps ?? 16,
    timeoutMs: options.timeoutMs ?? 5_000,
    expect: { kind: 'prompt-gone' },
  };
}

/** A transport double: screens are read in order, the last one sticks. */
function harness(screens: string[], options: { failReadAt?: number; failSend?: boolean } = {}) {
  const reads: number[] = [];
  const keys: string[][] = [];
  const texts: string[] = [];
  let index = 0;
  const hooks: AnswerDispatchHooks = {
    async read() {
      reads.push(index);
      if (options.failReadAt !== undefined && reads.length > options.failReadAt) throw new Error('read failed');
      const screen = screens[Math.min(index, screens.length - 1)] ?? '';
      index += 1;
      return screen;
    },
    async sendKeys(_paneId, value) {
      if (options.failSend) throw new Error('send failed');
      keys.push(value);
    },
    async sendText(_paneId, value) {
      if (options.failSend) throw new Error('send failed');
      texts.push(value);
    },
  };
  return { hooks, reads, keys, texts };
}

test('a multi-step plan sends exactly one key per read and stops when the asking leaves', async () => {
  const transport = harness(['asking', 'asking', 'done']);
  const result = await dispatchAnswer({
    execution: execution({ next: state => state.sent.length === 0 ? { kind: 'key', value: 'down' } : state.sent.length === 1 ? { kind: 'key', value: 'enter' } : undefined }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'applied', 'the prompt leaving the screen confirms the answer');
  assert.deepEqual(transport.keys, [['down'], ['enter']], 'each key is sent on its own');
  assert.deepEqual(result.sent, [{ kind: 'key', value: 'down' }, { kind: 'key', value: 'enter' }]);
  assert.ok(transport.reads.length >= 2, 'the dispatcher re-reads after every send');
});

test('text goes through the text channel and keys through the key channel', async () => {
  const transport = harness(['drafting', 'done']);
  const result = await dispatchAnswer({
    execution: execution({
      next: state => state.sent.some(step => step.kind === 'text') ? (state.sent.some(step => step.kind === 'key') ? undefined : { kind: 'key', value: 'enter' }) : { kind: 'text', value: '自定义方案' },
      // The draft replaces the custom row, so the pre-send shape is gone; only a finished
      // plan may treat that as a stale asking.
      verify: (_before, after) => after === 'drafting' ? 'stale' : after === 'done' ? 'applied' : 'pending',
    }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'applied', 'the submit key after the draft still runs');
  assert.deepEqual(transport.texts, ['自定义方案'], 'text is typed through pane.send_text');
  assert.deepEqual(transport.keys, [['enter']], 'the submit key goes through send_keys');
});

test('an exhausted plan that the screen never confirms is unknown, never delivered', async () => {
  const transport = harness(['asking']);
  const started = Date.now();
  const result = await dispatchAnswer({
    execution: execution({ next: () => undefined, verify: () => 'pending' }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
    verifyMs: 60,
    pollMs: 10,
  });
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(result.sent, [], 'nothing was sent');
  assert.deepEqual(transport.keys, [], 'next() undefined never sends a key');
  assert.deepEqual(transport.texts, []);
  assert.ok(Date.now() - started < 2_000, 'the verification window bounds the wait');
});

test('a replaced prompt stops the loop as stale without sending the remaining steps', async () => {
  const transport = harness(['asking', 'different prompt']);
  const result = await dispatchAnswer({
    execution: execution({
      next: state => state.sent.length === 0 ? { kind: 'key', value: 'enter' } : undefined,
      verify: (_before, after) => after === 'different prompt' ? 'stale' : 'pending',
    }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'stale');
  assert.deepEqual(transport.keys, [['enter']], 'the second Enter is never sent to the new prompt');
});

test('a plan that never produces a step sends nothing and reports unknown', async () => {
  const transport = harness(['asking']);
  const result = await dispatchAnswer({
    execution: execution({ next: () => undefined, verify: () => 'pending' }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
    verifyMs: 40,
    pollMs: 10,
  });
  assert.equal(result.outcome, 'unknown');
  assert.equal(transport.keys.length + transport.texts.length, 0, 'an unsupported plan never types or presses');
});

test('the step budget stops a plan that never finishes', async () => {
  const transport = harness(['asking']);
  const result = await dispatchAnswer({
    execution: execution({ next: () => ({ kind: 'key', value: 'down' }), verify: () => 'pending', maxSteps: 2 }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(transport.keys, [['down'], ['down']], 'no key beyond maxSteps is sent');
});

test('a failed send is unknown instead of a fake success', async () => {
  const transport = harness(['asking'], { failSend: true });
  const result = await dispatchAnswer({
    execution: execution({ next: () => ({ kind: 'key', value: 'enter' }) }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(result.sent, [], 'an unconfirmed send is not recorded as sent');
});

test('an unreadable frame is unknown, not applied', async () => {
  const transport = harness(['asking', 'asking'], { failReadAt: 0 });
  const result = await dispatchAnswer({
    execution: execution({ next: () => ({ kind: 'key', value: 'enter' }) }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
  });
  assert.equal(result.outcome, 'unknown');
});

test('the validated identity is echoed back to the route', async () => {
  const transport = harness(['asking', 'done']);
  const result = await dispatchAnswer({
    execution: execution({ next: state => state.sent.length ? undefined : { kind: 'key', value: 'enter' } }),
    paneId: 'pane-1',
    before: 'asking',
    hooks: transport.hooks,
    promptId: 'prompt-1',
    questionIndex: 2,
  });
  assert.equal(result.outcome, 'applied');
  assert.equal(result.promptId, 'prompt-1');
  assert.equal(result.questionIndex, 2);
});

test('a slow TUI repaint is absorbed by the default settle instead of repeating a move', async () => {
  // Claude's render loop paints a moved cursor a few frames after the key. Reading at once
  // returns the previous frame, the plan repeats the move, and the cursor overshoots the
  // submit row onto "Chat about this" (seen in the live 2.1.332 run).
  let cursor = 0;
  let paintAt = 0;
  const keysSent: string[][] = [];
  const transport: AnswerDispatchHooks = {
    async read() {
      await new Promise(resolve => setTimeout(resolve, 1));
      // Repaint lag: until paintAt, the old cursor is still on screen.
      return `asking cursor=${Date.now() >= paintAt ? cursor : Math.max(0, cursor - 1)}`;
    },
    async sendKeys(_paneId, keys) {
      keysSent.push(keys);
      if (keys[0] === 'down') cursor += 1;
      else if (keys[0] === 'enter') cursor = 3;
      paintAt = Date.now() + 30;
    },
    async sendText() {},
  };
  const result = await dispatchAnswer({
    execution: execution({
      next: state => {
        const shown = Number(/cursor=(\d+)/.exec(state.current ?? '')?.[1] ?? 0);
        if (shown < 2) return { kind: 'key', value: 'down' };
        if (shown === 2) return { kind: 'key', value: 'enter' };
        return undefined;
      },
      verify: (_before, after) => after === 'asking cursor=3' ? 'applied' : 'pending',
    }),
    paneId: 'pane-1',
    before: 'asking cursor=0',
    hooks: transport,
  });
  assert.equal(result.outcome, 'applied', 'the answer completes once the submit row is reached');
  assert.deepEqual(keysSent, [['down'], ['down'], ['enter']], 'each move is sent once, never repeated from a stale frame');
});
