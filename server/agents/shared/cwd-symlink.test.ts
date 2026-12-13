/**
 * Independent cross-adapter check for the symlinked-cwd fix.
 *
 * A session header may record the logical spelling the CLI was started with (`/tmp/x`)
 * while Herdr reports the physical one (`/private/tmp/x`). Every adapter used to reject
 * that log and fall back to terminal output. These tests pin both directions, the
 * rejection of genuinely different directories, and the safety of the canonicalizer.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPathSync, samePath, sameRealPath } from '../../native-path.js';
import { createOmpSessionIndex } from '../../omp-sessions.js';
import type { TranscriptInput } from '../../transcripts.js';
import { parseCodexTranscript } from '../codex/parse.js';
import { parseOmpTranscript } from '../omp/parse.js';
import { parsePiTranscript } from '../pi/parse.js';
import { sameCwd, sameCwdOrInside, TranscriptError, type RecordLine } from './transcript.js';

const OMP_ID = '01a26d4b-5f9b-7636-adfc-4e0bedd85939';
const PI_ID = '01a26d4b-5f9b-7636-0000-000000000002';
const CODEX_ID = '01a26d4b-5f9b-7636-0000-000000000003';
const STAMP = '2026-12-13T02:46:25.947Z';

interface Fixture {
  /** Physical directory of the temporary root; `/var` itself is a symlink on macOS. */
  base: string;
  /** The project's canonical directory, as Herdr reports it. */
  project: string;
  /** The project's symlinked spelling, as the CLI may record it. */
  link: string;
  /** A different real directory. */
  other: string;
}

/** Build isolated real/link spellings; skip only when the host forbids symlinks. */
function fixture(t: TestContext): Fixture | undefined {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-cwd-symlink-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const link = join(base, 'linked-project');
  const other = join(base, 'other-project');
  mkdirSync(join(project, 'nested'), { recursive: true });
  mkdirSync(other, { recursive: true });
  try {
    symlinkSync(project, link, 'dir');
  } catch {
    t.skip('symlinks are not available');
    return undefined;
  }
  return { base, project, link, other };
}

function inputOf(kind: string, session: string, cwd: string): TranscriptInput {
  return { kind, session: { kind: 'id', value: session }, cwd, agentId: 'agent-1', panelId: 'panel-1' };
}

function rows(data: Record<string, unknown>[]): RecordLine[] {
  return data.map((row, index) => ({ data: row, line: index + 1, offset: index * 100 }));
}

/** OMP: a fixed title record, then the `session` header, then one user row. */
function ompRows(cwd: string, id = OMP_ID): RecordLine[] {
  return rows([
    { type: 'title', v: 1, title: '符号链接', source: 'auto', pad: ' '.repeat(32) },
    { type: 'session', version: 3, id, timestamp: STAMP, cwd },
    { type: 'message', id: 'u1', parentId: null, timestamp: STAMP, message: { role: 'user', content: [{ type: 'text', text: '你好' }] } },
  ]);
}

/** Pi: a `session` header plus one user row on the branch. */
function piRows(cwd: string, id = PI_ID): RecordLine[] {
  return rows([
    { type: 'session', version: 3, id, timestamp: STAMP, cwd },
    { type: 'message', id: 'u1', parentId: null, timestamp: STAMP, message: { role: 'user', content: [{ type: 'text', text: '你好' }] } },
  ]);
}

/** Codex: `session_meta` header plus one `response_item` message. */
function codexRows(cwd: string, id = CODEX_ID): RecordLine[] {
  return rows([
    { type: 'session_meta', timestamp: STAMP, payload: { id, cwd } },
    { type: 'response_item', timestamp: STAMP, payload: { type: 'message', role: 'user', id: 'm1', content: [{ type: 'input_text', text: '你好' }] } },
  ]);
}

/** Every adapter rejects a mismatched cwd by throwing TranscriptError, never by hanging. */
function rejectedMap(parse: () => unknown, what: string): string {
  try {
    parse();
  } catch (error) {
    assert.ok(error instanceof TranscriptError, `${what}: a mismatched cwd must throw TranscriptError, not ${String(error)}`);
    return (error as Error).message;
  }
  assert.fail(`${what}: a session from a different directory was accepted`);
}

function rolesOf(parsed: { messages: { role: string }[] }): string[] {
  return parsed.messages.map(message => message.role);
}

test('path identity follows symlinks while the literal comparison stays literal', t => {
  const f = fixture(t);
  if (!f) return;
  // The pre-fix comparison was literal; these spellings are exactly what it rejected.
  assert.equal(samePath(f.link, f.project, false), false, 'the pre-fix literal comparison must reject the two spellings');
  assert.equal(sameRealPath(f.link, f.project, false), true, 'the symlink and its target are one path');
  assert.equal(sameRealPath(join(f.link, 'nested'), join(f.project, 'nested'), false), true, 'a child of the symlink resolves too');
  assert.equal(sameRealPath(f.link, f.other, false), false, 'different directories stay different');
  assert.equal(sameRealPath(join(f.link, 'nested'), f.link, false), false, 'a parent is not its own child');
  assert.equal(sameCwd(f.link, f.project), true, 'sameCwd accepts either spelling');
  assert.equal(sameCwd(f.project, f.link), true, 'sameCwd is symmetric');
  assert.equal(sameCwd(f.other, f.project), false, 'sameCwd rejects a different directory');
});

test('OMP session headers accept both symlink spellings and reject another directory', t => {
  const f = fixture(t);
  if (!f) return;
  for (const [recorded, fromHerdr] of [[f.link, f.project], [f.project, f.link]] as const) {
    const parsed = parseOmpTranscript(ompRows(recorded), inputOf('omp', OMP_ID, fromHerdr));
    assert.deepEqual(rolesOf(parsed), ['user'], `OMP must read the log recorded as ${recorded} for a pane at ${fromHerdr}`);
  }
  const message = rejectedMap(
    () => parseOmpTranscript(ompRows(f.other), inputOf('omp', OMP_ID, f.project)),
    'OMP with another cwd',
  );
  assert.match(message, /OMP 原生会话头/, 'OMP reports its own header mismatch message');
});

test('Pi session headers accept both symlink spellings and reject another directory', t => {
  const f = fixture(t);
  if (!f) return;
  for (const [recorded, fromHerdr] of [[f.link, f.project], [f.project, f.link]] as const) {
    const parsed = parsePiTranscript(piRows(recorded), inputOf('pi', PI_ID, fromHerdr));
    assert.deepEqual(rolesOf(parsed), ['user'], `Pi must read the log recorded as ${recorded} for a pane at ${fromHerdr}`);
  }
  const message = rejectedMap(
    () => parsePiTranscript(piRows(f.other), inputOf('pi', PI_ID, f.project)),
    'Pi with another cwd',
  );
  assert.match(message, /Pi 原生会话头/, 'Pi reports its own header mismatch message');
});

test('Codex session_meta accepts both symlink spellings and rejects another directory', t => {
  const f = fixture(t);
  if (!f) return;
  for (const [recorded, fromHerdr] of [[f.link, f.project], [f.project, f.link]] as const) {
    const parsed = parseCodexTranscript(codexRows(recorded), inputOf('codex', CODEX_ID, fromHerdr));
    assert.deepEqual(rolesOf(parsed), ['user'], `Codex must read the rollout recorded as ${recorded} for a pane at ${fromHerdr}`);
  }
  const message = rejectedMap(
    () => parseCodexTranscript(codexRows(f.other), inputOf('codex', CODEX_ID, f.project)),
    'Codex with another cwd',
  );
  assert.match(message, /Codex session_meta/, 'Codex reports its own header mismatch message');
});

test('Claude cwd-inside check accepts symlinked project paths in both directions', t => {
  const f = fixture(t);
  if (!f) return;
  assert.equal(sameCwdOrInside(join(f.link, 'nested'), f.project), true, 'a logical path inside the canonical project is inside');
  assert.equal(sameCwdOrInside(join(f.project, 'nested'), f.link), true, 'a canonical path inside the logical project is inside');
  assert.equal(sameCwdOrInside(f.link, f.project), true, 'the project root in the other spelling is inside');
  assert.equal(sameCwdOrInside(join(f.link, 'nested', '..', 'nested'), f.project), true, 'a redundant segment still resolves inside');
});

test('Claude cwd-inside check rejects outside paths and same-prefix siblings', t => {
  const f = fixture(t);
  if (!f) return;
  const sibling = join(f.base, 'project-other');
  mkdirSync(sibling, { recursive: true });
  const outsideLink = join(f.base, 'outside-link');
  try { symlinkSync(f.other, outsideLink, 'dir'); } catch { t.skip('symlinks are not available'); return; }
  assert.equal(sameCwdOrInside(f.other, f.project), false, 'a different real directory is outside');
  assert.equal(sameCwdOrInside(sibling, f.project), false, 'a shared name prefix is not a child directory');
  assert.equal(sameCwdOrInside(join(f.other, 'nested'), f.project), false, 'a child of another real directory is outside');
  assert.equal(sameCwdOrInside(outsideLink, f.project), false, 'a symlink outside the project does not resolve inside');
  assert.equal(sameCwdOrInside(f.base, f.project), false, 'the parent of the project is outside');
});

test('Claude cwd-inside check keeps literal semantics for missing paths and never throws', t => {
  const f = fixture(t);
  if (!f) return;
  assert.doesNotThrow(() => sameCwdOrInside(join(f.link, 'removed', 'child'), f.link), 'a missing path below the same spelling is still compared literally');
  assert.equal(sameCwdOrInside(join(f.link, 'removed', 'child'), f.link), true, 'a missing path spelled below the cwd is literally inside');
  assert.equal(sameCwdOrInside(join(f.project, 'removed'), f.project), true, 'the same holds for the canonical spelling');
  assert.equal(sameCwdOrInside(join(f.other, 'removed'), f.project), false, 'a missing path spelled outside is still outside');
  assert.equal(sameCwdOrInside('/herdr-cwd-symlink-removed', f.project), false, 'a missing absolute path outside the project stays outside');
  assert.equal(sameCwdOrInside('relative/nested', f.project), false, 'a relative recording is never accepted');
  assert.equal(sameCwdOrInside(`${f.project}\0nested`, f.project), false, 'a NUL byte is never accepted');
});

test('canonicalPathSync falls back to the reported spelling for broken links and loops', t => {
  const f = fixture(t);
  if (!f) return;
  const broken = join(f.base, 'broken-link');
  const missing = join(f.base, 'missing-target');
  const loopA = join(f.base, 'loop-a');
  const loopB = join(f.base, 'loop-b');
  try {
    symlinkSync(missing, broken, 'dir');
    symlinkSync(loopB, loopA, 'dir');
    symlinkSync(loopA, loopB, 'dir');
  } catch {
    t.skip('symlinks are not available');
    return;
  }
  assert.doesNotThrow(() => canonicalPathSync(broken), 'a broken link must not throw');
  assert.equal(canonicalPathSync(broken), broken, 'a broken link keeps its reported spelling');
  assert.doesNotThrow(() => canonicalPathSync(loopA), 'a symlink loop must not throw');
  assert.equal(canonicalPathSync(loopA), loopA, 'a symlink loop keeps its reported spelling');
  assert.equal(sameRealPath(broken, broken, false), true, 'a broken link still compares equal to itself');
  assert.equal(sameRealPath(broken, missing, false), false, 'a broken link does not equal its missing target');
  assert.equal(sameRealPath(loopA, loopB, false), false, 'two vertices of a loop are not silently merged');
});

test('OMP session discovery accepts both symlink spellings and rejects another directory', async t => {
  const f = fixture(t);
  if (!f) return;
  const root = join(f.base, 'sessions');
  const projectKey = join(root, '-Users-me-project');
  mkdirSync(projectKey, { recursive: true });
  const start = '2026-12-13T02-46-25-947Z';
  const session = (id: string, title: string, cwd: string) => {
    const path = join(projectKey, `${start}_${id}.jsonl`);
    writeFileSync(path, [
      { type: 'title', v: 1, title, source: 'auto', pad: ' '.repeat(32) },
      { type: 'session', version: 3, id, timestamp: STAMP, cwd },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    return path;
  };
  // The CLI records the logical spelling; the pane reports the physical one, and vice versa.
  const logical = session(OMP_ID, '逻辑拼写', f.link);
  const physical = session(PI_ID, '物理拼写', f.project);
  const elsewhere = session(CODEX_ID, '别处会话', f.other);
  const index = createOmpSessionIndex(root, { scanTtlMs: 0 });

  assert.equal((await index.findForPane({ cwd: f.project, title: '逻辑拼写' }))?.path, logical, 'a logical recording is found from the physical pane cwd');
  assert.equal((await index.findForPane({ cwd: f.link, title: '物理拼写' }))?.path, physical, 'a physical recording is found from the logical pane cwd');
  assert.equal(await index.findForPane({ cwd: f.project, title: '别处会话' }), undefined, 'a session from another directory is not handed to the pane');
  assert.ok(!(await index.list()).some(hit => hit.path === elsewhere && hit.cwd === f.project), 'the outside session keeps its own cwd');
});
