import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REPLAY_CLEAR,
  REPLAY_TRUNCATED_NOTICE,
  TerminalReplay,
  type ReplayChunk,
} from './terminal-replay.js';

const chunk = (data: string, full = false): ReplayChunk => ({ data, bytes: Buffer.byteLength(data, 'utf8'), full });

test('clear and notice strings match the attach protocol', () => {
  assert.equal(REPLAY_CLEAR, '\x1b[0m\x1b[2J\x1b[H', 'clear sequence must reset attributes, clear and home');
  assert.equal(REPLAY_TRUNCATED_NOTICE, '（较早的终端输出已截断）\r\n', 'notice must end with CRLF');
});

test('append concatenates frames and reports their byte total', () => {
  const replay = new TerminalReplay(100);
  assert.deepEqual(replay.append(chunk('hello ')), { evicted: false, truncated: false, evictedBytes: 0 }, 'first frame needs no eviction');
  assert.deepEqual(replay.append(chunk('world')), { evicted: false, truncated: false, evictedBytes: 0 }, 'second frame needs no eviction');
  assert.equal(replay.text(), 'hello world', 'text is every frame in order');
  assert.equal(replay.bytes, 11, 'bytes is the byte total of both frames');
  assert.equal(replay.truncated, false, 'a fitting replay is complete');
});

test('a full frame replaces the replay instead of appending', () => {
  const replay = new TerminalReplay(100);
  replay.append(chunk('stale screen'));
  assert.deepEqual(replay.append(chunk('fresh screen', true)), { evicted: false, truncated: false, evictedBytes: 0 }, 'a full frame starts a new baseline without eviction');
  assert.equal(replay.text(), 'fresh screen', 'older frames are gone');
  assert.equal(replay.bytes, Buffer.byteLength('fresh screen'), 'bytes match the new baseline only');
});

test('over cap evicts the oldest frames until the replay fits', () => {
  const replay = new TerminalReplay(5);
  replay.append(chunk('abc'));
  assert.deepEqual(replay.append(chunk('defg')), { evicted: true, truncated: true, evictedBytes: 3 }, 'the first frame is evicted');
  assert.equal(replay.text(), 'defg', 'only the newest frame remains');
  assert.equal(replay.bytes, 4, 'retained bytes fit the cap');
  assert.equal(replay.truncated, true, 'eviction marks the replay incomplete');
});

test('eviction drops several frames and counts every dropped byte', () => {
  const replay = new TerminalReplay(5);
  replay.append(chunk('ab'));
  replay.append(chunk('cd'));
  assert.deepEqual(replay.append(chunk('ef')), { evicted: true, truncated: true, evictedBytes: 2 }, 'only the oldest frame is dropped');
  assert.equal(replay.text(), 'cdef', 'the remaining frames stay in order');
  assert.equal(replay.bytes, 4, 'retained bytes fit the cap');
});

test('a single frame larger than the cap is dropped whole, never tail-kept', () => {
  const replay = new TerminalReplay(4);
  assert.deepEqual(replay.append(chunk('abcde')), { evicted: true, truncated: true, evictedBytes: 5 }, 'an oversized frame is evicted entirely');
  assert.equal(replay.text(), '', 'no tail of the oversized frame remains');
  assert.equal(replay.bytes, 0, 'the buffer is empty after the drop');
  assert.equal(replay.truncated, true, 'dropping a frame marks the replay incomplete');

  const withHistory = new TerminalReplay(4);
  withHistory.append(chunk('ab'));
  assert.deepEqual(withHistory.append(chunk('abcde')), { evicted: true, truncated: true, evictedBytes: 7 }, 'history is evicted before the oversized frame');
  assert.equal(withHistory.text(), '', 'nothing survives an oversized frame');
  assert.equal(withHistory.bytes, 0, 'the buffer is empty after history and frame are dropped');
});

test('a full frame that cannot fit resets first and still marks truncation', () => {
  const replay = new TerminalReplay(3);
  replay.append(chunk('old'));
  assert.deepEqual(replay.append(chunk('abcdef', true)), { evicted: true, truncated: true, evictedBytes: 6 }, 'the oversized full frame is dropped');
  assert.equal(replay.text(), '', 'the reset baseline leaves no old content');
  assert.equal(replay.bytes, 0, 'the buffer is empty after the drop');
});

test('an exact-fit frame is kept', () => {
  const replay = new TerminalReplay(5);
  assert.deepEqual(replay.append(chunk('abcde')), { evicted: false, truncated: false, evictedBytes: 0 }, 'a frame exactly at the cap fits');
  assert.equal(replay.text(), 'abcde', 'the frame is retained');
  assert.equal(replay.bytes, 5, 'bytes equal the cap');
});

test('replay bytes are UTF-8 bytes, not JS character counts', () => {
  const text = '中文';
  const bytes = Buffer.byteLength(text, 'utf8');
  assert.equal(bytes, 6, 'two CJK characters are six UTF-8 bytes');
  assert.equal(text.length, 2, 'the same text is two JS characters');

  const exact = new TerminalReplay(bytes);
  exact.append(chunk(text));
  assert.equal(exact.bytes, 6, 'the replay counts six bytes');
  assert.equal(exact.truncated, false, 'six bytes fit a six-byte cap');
  assert.equal(exact.text(), text, 'the decoded text is returned unchanged');

  const oneByteShort = new TerminalReplay(bytes - 1);
  const result = oneByteShort.append(chunk(text));
  assert.equal(result.evicted, true, 'six bytes do not fit a five-byte cap');
  assert.equal(oneByteShort.bytes, 0, 'the oversized frame leaves the buffer empty');
  assert.equal(oneByteShort.truncated, true, 'the replay is marked incomplete');
});

test('invalid chunk byte counts fall back to the frame text in UTF-8', () => {
  const nan = new TerminalReplay(10);
  nan.append({ data: '中', bytes: Number.NaN, full: false });
  assert.equal(nan.bytes, 3, 'NaN falls back to the UTF-8 length');

  const negative = new TerminalReplay(10);
  negative.append({ data: 'é', bytes: -4, full: false });
  assert.equal(negative.bytes, 2, 'a negative byte count falls back to the UTF-8 length');

  const zero = new TerminalReplay(10);
  zero.append({ data: 'ab', bytes: 0, full: false });
  assert.equal(zero.bytes, 2, 'a zero byte count falls back to the UTF-8 length');
});

test('empty frames do not grow the buffer but an empty full frame still resets it', () => {
  const replay = new TerminalReplay(100);
  replay.append(chunk('keep'));
  assert.deepEqual(replay.append({ data: '', bytes: 0, full: false }), { evicted: false, truncated: false, evictedBytes: 0 }, 'an empty frame changes nothing');
  assert.equal(replay.text(), 'keep', 'the earlier frame is untouched');
  assert.equal(replay.bytes, 4, 'the byte total still counts only the earlier frame');

  replay.append({ data: '', bytes: 0, full: true });
  assert.equal(replay.text(), '', 'an empty full frame still resets the buffer');
  assert.equal(replay.bytes, 0, 'the reset buffer is empty');
  assert.equal(replay.truncated, false, 'the reset buffer is complete');
});

test('a non-positive or non-finite cap keeps at most one byte', () => {
  assert.equal(new TerminalReplay(0).maxBytes, 1, 'zero cap normalizes to one byte');
  assert.equal(new TerminalReplay(-10).maxBytes, 1, 'negative cap normalizes to one byte');
  assert.equal(new TerminalReplay(Number.NaN).maxBytes, 1, 'NaN cap normalizes to one byte');
  assert.equal(new TerminalReplay(Number.POSITIVE_INFINITY).maxBytes, 1, 'infinite cap normalizes to one byte');
  assert.equal(new TerminalReplay(4.9).maxBytes, 4, 'a fractional cap floors to whole bytes');

  const replay = new TerminalReplay(0);
  assert.deepEqual(replay.append(chunk('ab')), { evicted: true, truncated: true, evictedBytes: 2 }, 'a one-byte cap drops two-byte frames');
  assert.equal(replay.bytes, 0, 'nothing is retained under an impossible cap');
  assert.equal(replay.truncated, true, 'the replay is marked incomplete');
});

test('text stays correct across appends and reset', () => {
  const replay = new TerminalReplay(100);
  replay.append(chunk('abc'));
  assert.equal(replay.text(), 'abc', 'the first text evaluation sees one frame');
  replay.append(chunk('def'));
  assert.equal(replay.text(), 'abcdef', 'a later evaluation sees both frames');
  replay.reset();
  assert.equal(replay.text(), '', 'reset invalidates the cached text');
});

test('reset clears the buffer and the truncated flag', () => {
  const replay = new TerminalReplay(2);
  replay.append(chunk('abcd'));
  assert.equal(replay.truncated, true, 'the oversized frame marks truncation');
  replay.reset();
  assert.equal(replay.bytes, 0, 'reset empties the byte total');
  assert.equal(replay.text(), '', 'reset empties the text');
  assert.equal(replay.truncated, false, 'reset clears truncation');
});

test('truncation persists across later fitting appends', () => {
  const replay = new TerminalReplay(3);
  replay.append(chunk('abcd'));
  assert.equal(replay.truncated, true, 'the oversized frame marks truncation');
  assert.equal(replay.append(chunk('e')).truncated, true, 'a later fitting frame reports the existing truncation');
  assert.equal(replay.truncated, true, 'truncation is sticky until reset');
  assert.equal(replay.text(), 'e', 'the fitting frame is retained');
});

test('compaction after many small evictions keeps the replay aligned', () => {
  const maxBytes = 512;
  const total = 5000;
  const frameAt = (index: number) => String.fromCharCode(97 + (index % 26));
  const replay = new TerminalReplay(maxBytes);
  for (let index = 0; index < total; index++) replay.append({ data: frameAt(index), bytes: 1, full: false });

  let expected = '';
  for (let index = total - maxBytes; index < total; index++) expected += frameAt(index);

  assert.equal(replay.bytes, maxBytes, 'only the cap is retained after many evictions');
  assert.equal(replay.text(), expected, 'the text starts at the first live frame after compaction');
  assert.equal(replay.truncated, true, 'evicting small frames marks the replay incomplete');

  replay.append({ data: 'z', bytes: 1, full: false });
  assert.equal(replay.text(), expected.slice(1) + 'z', 'appends stay aligned after compaction');
  assert.equal(replay.bytes, maxBytes, 'compaction does not change the byte budget');
});

test('fallback text clears the screen and never leaks a partial replay', () => {
  const replay = new TerminalReplay(3);
  replay.append(chunk('secret'));
  assert.equal(replay.fallbackText(), REPLAY_CLEAR + REPLAY_TRUNCATED_NOTICE, 'fallback is clear plus notice only');
  assert.equal(replay.fallbackText().includes('secret'), false, 'fallback excludes retained frame data');
  assert.equal(replay.fallbackText().includes('sec'), false, 'fallback excludes even a prefix of the data');

  const clean = new TerminalReplay(100);
  clean.append(chunk('visible'));
  assert.equal(clean.fallbackText(), REPLAY_CLEAR + REPLAY_TRUNCATED_NOTICE, 'fallback ignores a complete replay too');
});

test('snapshotText clears first and leaves the snapshot bytes untouched', () => {
  const replay = new TerminalReplay(100);
  assert.equal(replay.snapshotText('abc'), REPLAY_CLEAR + 'abc', 'a snapshot without a trailing newline is not padded');
  assert.equal(replay.snapshotText('abc\r\n'), REPLAY_CLEAR + 'abc\r\n', 'an existing CRLF is preserved');
  assert.equal(replay.snapshotText('abc\n'), REPLAY_CLEAR + 'abc\n', 'an existing LF is preserved');
  assert.equal(replay.snapshotText(''), REPLAY_CLEAR, 'an empty snapshot yields only the clear sequence');
});

test('200k one-KiB frames evict in linear time and keep the newest tail', { timeout: 30_000 }, () => {
  const maxBytes = 64 * 1024;
  const frame = (index: number) => String(index).padStart(8, '0') + 'x'.repeat(1015) + '\n';
  const replay = new TerminalReplay(maxBytes);
  const started = performance.now();
  for (let index = 0; index < 200_000; index++) {
    replay.append({ data: frame(index), bytes: 1024, full: false });
  }
  const elapsed = performance.now() - started;

  assert.ok(replay.bytes <= maxBytes, `bytes ${replay.bytes} exceeded cap ${maxBytes}`);
  assert.equal(replay.bytes, maxBytes, 'the retained prefix fills the cap exactly');
  assert.equal(replay.truncated, true, 'eviction marks the replay incomplete');
  assert.equal(Buffer.byteLength(replay.text(), 'utf8'), replay.bytes, 'text and byte counts agree after 200k evictions');
  assert.ok(replay.text().startsWith(frame(200_000 - maxBytes / 1024)), 'replay starts at the first live frame');
  assert.ok(replay.text().endsWith(frame(199_999)), 'replay ends at the newest frame');
  assert.ok(elapsed < 1000, `200k appends took ${elapsed.toFixed(1)}ms`);
});
