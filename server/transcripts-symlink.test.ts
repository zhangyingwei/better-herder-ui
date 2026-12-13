/**
 * End-to-end regression for the OMP transcript reader: the session header's cwd may be
 * spelled through a symlink (`/tmp/...`) while Herdr holds the resolved spelling
 * (`/private/tmp/...`), and vice versa. The reader must still associate the log as native,
 * while a genuinely different directory must stay rejected.
 *
 * These cases go through `createTranscriptReader` on purpose: the parsing-level comparison
 * alone would not prove that discovery, path inspection and caching keep the log readable.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTranscriptReader, type AgentTranscript } from './transcripts.js';

const SESSION = '55555555-5555-4555-8555-555555555555';
const TIME = '2026-12-13T02:46:25.947Z';

async function fixture(t: TestContext) {
  // Resolve the temp root itself: on macOS `tmpdir()` is under `/var`, and the reader compares
  // the session path against `realpath(root)`, so mixing spellings here would test the root
  // instead of the cwd association.
  const base = await realpath(await mkdtemp(join(tmpdir(), 'herdr-omp-symlink-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const real = join(base, 'real');
  const other = join(base, 'other');
  const link = join(base, 'link');
  const otherLink = join(base, 'other-link');
  await Promise.all([mkdir(real), mkdir(other)]);
  try {
    await symlink(real, link, 'dir');
    await symlink(other, otherLink, 'dir');
  } catch {
    t.skip('symlinks are not available');
    return undefined;
  }

  assert.notEqual(link, real, 'the symlink spelling must differ from the real path');
  assert.equal(await realpath(link), real, 'the link resolves to the real session root');
  assert.equal(await realpath(otherLink), other, 'the second link resolves to another directory');

  const sessionPath = join(real, `2026-12-13T02-46-25-947Z_${SESSION}.jsonl`);
  const input = (cwd: string) => ({
    kind: 'omp',
    session: { kind: 'path' as const, value: sessionPath },
    cwd,
    agentId: 'pane-agent',
    panelId: 'panel',
  });

  // A minimal real session: fixed title row, session header, one model row and one closed turn.
  async function writeSession(headerCwd: string) {
    const rows = [
      { type: 'title', v: 1, title: 'symlink cwd', pad: '   ' },
      { type: 'session', version: 3, id: SESSION, timestamp: TIME, cwd: headerCwd },
      { type: 'model_change', id: 'm0', parentId: null, timestamp: TIME, model: 'magpie/deepseek/deepseek-flash' },
      { type: 'message', id: 'u1', parentId: 'm0', timestamp: TIME, message: { role: 'user', content: [{ type: 'text', text: 'symlink cwd probe' }] } },
      { type: 'message', id: 'a1', parentId: 'u1', timestamp: TIME, message: { role: 'assistant', content: [{ type: 'text', text: 'ack' }] } },
    ];
    await mkdir(real, { recursive: true });
    await writeFile(sessionPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }

  return { base, real, other, link, otherLink, sessionPath, read: createTranscriptReader({ omp: base }), input, writeSession };
}

function assertNative(result: AgentTranscript, label: string) {
  assert.equal(result.source, 'native', `${label}: the reader keeps the session native`);
  const user = result.messages.filter(message => message.role === 'user');
  assert.ok(user.length >= 1, `${label}: the native transcript keeps at least one user message`);
  assert.ok(
    user.some(message => message.blocks.some(block => block.type === 'text' && block.text.includes('symlink cwd probe'))),
    `${label}: the user message content survives the read`,
  );
}

function assertUnavailable(result: AgentTranscript, label: string) {
  assert.equal(result.source, 'unavailable', `${label}: a different directory must not be associated`);
  assert.deepEqual(result.messages, [], `${label}: no messages may leak from a rejected association`);
  assert.ok(result.reason, `${label}: the rejection carries a reason`);
}

test('OMP reader accepts a header cwd written through a symlink of the Herdr cwd', async t => {
  const f = await fixture(t);
  if (!f) return;
  await f.writeSession(f.link);
  assertNative(await f.read(f.input(f.real)), 'header=link, Herdr=real');
});

test('OMP reader accepts the reverse spelling: header real path, Herdr symlink path', async t => {
  const f = await fixture(t);
  if (!f) return;
  await f.writeSession(f.real);
  assertNative(await f.read(f.input(f.link)), 'header=real, Herdr=link');
});

test('OMP reader still rejects a different directory even when both spellings are symlinks', async t => {
  const f = await fixture(t);
  if (!f) return;
  await f.writeSession(f.link);
  assertUnavailable(await f.read(f.input(f.other)), 'header=link, Herdr=other real dir');
  assertUnavailable(await f.read(f.input(f.otherLink)), 'header=link, Herdr=symlink to other dir');
});
