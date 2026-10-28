import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TIME = '2026-10-28T01:00:00.000Z';
const native = await import('./transcripts.js').catch(() => null);

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'herdr-transcripts-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const roots = { claude: join(base, 'claude-projects'), codex: join(base, 'codex-sessions'), pi: join(base, 'pi-sessions') };
  const cwd = join(base, 'project_name.test');
  await Promise.all([...Object.values(roots), cwd].map(path => mkdir(path)));
  assert.equal(typeof native?.createTranscriptReader, 'function', 'exports injectable transcript reader');
  const read = native!.createTranscriptReader(roots);
  const input = { kind: 'claude', session: { kind: 'id' as const, value: SESSION }, cwd, agentId: 'pane-agent', panelId: 'panel' };
  const claudePath = (id = SESSION) => join(roots.claude, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  const codexPath = (id = SESSION) => join(roots.codex, '2026', '10', '28', `rollout-2026-10-28T01-00-00-${id}.jsonl`);
  const piPath = join(roots.pi, '--project--', `2026-10-28T01-00-00_${SESSION}.jsonl`);
  const claude = (type: string, data: object = {}) => ({ type, sessionId: SESSION, cwd, timestamp: TIME, ...data });
  const codexHeader = { type: 'session_meta', timestamp: TIME, payload: { id: SESSION, cwd } };
  const piHeader = { type: 'session', id: SESSION, cwd, version: 3, timestamp: TIME };
  return { base, roots, cwd, read, input, claudePath, codexPath, piPath, claude, codexHeader, piHeader };
}

async function jsonl(path: string, rows: object[], tail = '') {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n' + tail);
}

function unavailable(result: { source: string; messages: unknown[]; reason?: string; children?: unknown[] }, ...privatePaths: string[]) {
  assert.equal(result.source, 'unavailable');
  assert.deepEqual(result.messages, []);
  assert.equal(result.children?.length ?? 0, 0);
  assert.ok(result.reason);
  for (const path of privatePaths) assert.ok(!result.reason.includes(path), result.reason);
}

test('exports a default reader and injectable roots without creating directories', async t => {
  const f = await fixture(t);
  assert.equal(typeof native?.readAgentTranscript, 'function');
  const missing = join(f.base, 'not-created');
  const result = await native!.createTranscriptReader({ claude: missing })(f.input);
  unavailable(result, missing);
  assert.ok(!(await readdir(f.base)).includes('not-created'));
});

test('Claude merges native assistant IDs, text, thinking, completed tools and applied files', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('mode', { mode: 'normal' }),
    f.claude('user', { uuid: 'user-uuid', message: { role: 'user', content: 'Inspect this file' } }),
    f.claude('assistant', { uuid: 'part-1', message: { id: 'native-assistant', role: 'assistant', content: [{ type: 'thinking', thinking: 'Read first', signature: 'OPAQUE' }] } }),
    f.claude('assistant', { uuid: 'part-2', message: { id: 'native-assistant', role: 'assistant', content: [{ type: 'text', text: 'Updated' }, { type: 'tool_use', id: 'edit-1', name: 'Edit', input: { file_path: 'src/a.ts' } }] } }),
    f.claude('assistant', { uuid: 'part-2-again', message: { id: 'native-assistant', role: 'assistant', content: [{ type: 'text', text: 'Updated' }] } }),
    f.claude('user', { uuid: 'tool-result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit-1', content: 'TOOL_OUTPUT_NOT_USER', is_error: false }] } }),
    f.claude('system', { content: 'SYSTEM_NOT_A_MESSAGE' }),
  ]);
  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages.map(m => [m.id, m.role]), [['user-uuid', 'user'], ['native-assistant', 'assistant']]);
  assert.deepEqual(result.messages[1].blocks, [
    { type: 'thinking', text: 'Read first' }, { type: 'text', text: 'Updated' },
    { type: 'tool', id: 'edit-1', name: 'Edit', target: 'src/a.ts', status: 'done' },
    { type: 'file', path: 'src/a.ts', applied: true },
  ]);
  for (const message of result.messages) {
    assert.equal(message.agentId, 'pane-agent'); assert.equal(message.panelId, 'panel'); assert.equal(message.createdAt, TIME);
  }
  assert.ok(!JSON.stringify(result).includes('OPAQUE'));
  assert.deepEqual(await f.read(f.input), result);
});

test('Claude question tool calls become interactions answered only by their tool result', async t => {
  const f = await fixture(t);
  const input = { questions: [{ header: 'Route', question: 'Pick a path', multiSelect: false, options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }] }] };
  const expected = [{ header: 'Route', question: 'Pick a path', options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }] }];
  const rows = [
    f.claude('user', { uuid: 'user-uuid', message: { role: 'user', content: 'Choose' } }),
    f.claude('assistant', { uuid: 'q1', message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion', input }] } }),
  ];
  await jsonl(f.claudePath(), rows);
  let result = await f.read(f.input);
  assert.deepEqual(result.messages[1].blocks, [{ type: 'interaction', id: 'ask-1', questions: expected, answered: false }]);

  await jsonl(f.claudePath(), [...rows, f.claude('user', { uuid: 'answer', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ask-1', content: 'Fast' }] } })]);
  result = await f.read(f.input);
  assert.deepEqual(result.messages[1].blocks, [{ type: 'interaction', id: 'ask-1', questions: expected, answered: true }]);
});

test('Claude assistant snapshots extend blocks without duplicating partial content', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), ['Hello', 'Hello world', 'Hello world'].map((text, i) => f.claude('assistant', {
    uuid: `part-${i}`, message: { id: 'shared-id', role: 'assistant', content: [{ type: 'text', text }] },
  })));
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'text', text: 'Hello world' }]);
});

test('Claude filters tool-only user records and never marks failed edits as applied', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'edit', name: 'Write', input: { file_path: 'a.ts' } }] } }),
    f.claude('user', { uuid: 'result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit', is_error: true, content: 'Failed' }] } }),
  ]);
  const result = await f.read(f.input);
  assert.equal(result.messages.length, 1);
  assert.deepEqual(result.messages[0].blocks, [{ type: 'tool', id: 'edit', name: 'Write', target: 'a.ts', status: 'error' }]);
});

test('Claude never substitutes another or newer session', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(OTHER), [f.claude('user', { sessionId: OTHER, uuid: 'other-user', message: { role: 'user', content: 'OTHER_SESSION' } })]);
  unavailable(await f.read(f.input), f.base);
});

test('Claude rejects mismatched session or cwd metadata', async t => {
  const f = await fixture(t);
  for (const changes of [{ sessionId: OTHER }, { cwd: join(f.base, 'other') }]) {
    await jsonl(f.claudePath(), [f.claude('user', { ...changes, uuid: 'user', message: { role: 'user', content: 'PRIVATE' } })]);
    unavailable(await f.read(f.input), f.base);
  }
});

test('Codex locates only a filename UUID, validates session_meta and reads native response items', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(OTHER), [{ type: 'private-unrelated-session' }]);
  await jsonl(f.codexPath(), [
    f.codexHeader,
    { type: 'event_msg', timestamp: TIME, payload: { type: 'user_message', message: 'Inspect' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'codex-user', role: 'user', content: [{ type: 'input_text', text: 'Inspect' }] } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'DEVELOPER_NOT_USER' }] } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'reasoning', id: 'reasoning-1', summary: [{ type: 'summary_text', text: 'Checking' }], encrypted_content: 'OPAQUE' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'function_call', id: 'function-1', call_id: 'call-1', name: 'exec_command', arguments: '{"cmd":"pwd"}' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'function_call_output', call_id: 'call-1', output: 'RESULT_NOT_USER', exit_code: 0 } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'answer-1', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages.map(m => [m.id, m.role]), [['codex-user', 'user'], ['reasoning-1', 'assistant'], ['function-1', 'assistant'], ['answer-1', 'assistant']]);
  assert.deepEqual(result.messages[1].blocks, [{ type: 'thinking', text: 'Checking' }]);
  assert.deepEqual(result.messages[2].blocks, [{ type: 'tool', id: 'call-1', name: 'exec_command', target: 'pwd', status: 'done' }]);
  assert.ok(!JSON.stringify(result).includes('OPAQUE'));
  assert.ok(!JSON.stringify(result).includes('RESULT_NOT_USER'));
});

test('Codex tool call results produce applied file blocks only from explicit successful patches', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [f.codexHeader,
    { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'patch-1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch' } },
    { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'patch-1', output: 'Success. Updated the following files:\nM src/a.ts' } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.ok(result.messages[0].blocks.some(b => b.type === 'file' && b.path === 'src/a.ts' && b.applied));
});

test('Codex rejects cwd/session mismatch and ambiguous filenames instead of selecting latest', async t => {
  const f = await fixture(t);
  for (const payload of [{ id: OTHER, cwd: f.cwd }, { id: SESSION, cwd: join(f.base, 'other') }]) {
    await jsonl(f.codexPath(), [{ ...f.codexHeader, payload }]);
    unavailable(await f.read({ ...f.input, kind: 'codex' }), f.base);
  }
  await jsonl(f.codexPath(), [f.codexHeader]);
  await jsonl(join(f.roots.codex, `rollout-duplicate-${SESSION}.jsonl`), [f.codexHeader]);
  unavailable(await f.read({ ...f.input, kind: 'codex' }), f.base);
});

test('Codex validates header first and never treats arbitrary JSONL or exec events as a session', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [{ type: 'thread.started', thread_id: SESSION }, { type: 'item.completed', item: { type: 'agent_message', text: 'not a native session header' } }]);
  unavailable(await f.read({ ...f.input, kind: 'codex' }), f.base);
});

test('Codex event-only native messages have stable session-based IDs across reads and appends', async t => {
  const f = await fixture(t);
  const rows = [f.codexHeader, { type: 'event_msg', timestamp: TIME, payload: { type: 'user_message', message: 'Hello' } }];
  await jsonl(f.codexPath(), rows);
  const first = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(first.source, 'native');
  assert.equal(first.messages[0].role, 'user');
  assert.ok(first.messages[0].id.includes(SESSION));
  await jsonl(f.codexPath(), [...rows, { type: 'event_msg', timestamp: TIME, payload: { type: 'agent_message', message: 'Hi' } }]);
  assert.deepEqual((await f.read({ ...f.input, kind: 'codex' })).messages[0], first.messages[0]);
});

test('Pi exact path validates the header and projects only the active parentId branch', async t => {
  const f = await fixture(t);
  const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: TIME, message });
  await jsonl(f.piPath, [f.piHeader,
    entry('system', null, { role: 'system', content: 'INTERNAL_SYSTEM' }),
    entry('user', 'system', { role: 'user', content: 'Hello', timestamp: Date.parse(TIME) }),
    entry('abandoned', 'user', { role: 'assistant', content: [{ type: 'text', text: 'ABANDONED_BRANCH' }] }),
    entry('assistant', 'user', { role: 'assistant', content: [{ type: 'thinking', thinking: 'Check' }, { type: 'text', text: 'Active branch' }, { type: 'toolCall', id: 'write-1', name: 'write', arguments: { path: 'a.ts' } }] }),
    entry('tool', 'assistant', { role: 'toolResult', toolCallId: 'write-1', toolName: 'write', content: [{ type: 'text', text: 'RESULT_NOT_USER' }], isError: false }),
  ]);
  const result = await f.read({ ...f.input, kind: 'pi', session: { kind: 'path', value: f.piPath } });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages.map(m => [m.id, m.role]), [['user', 'user'], ['assistant', 'assistant']]);
  assert.deepEqual(result.messages[1].blocks, [
    { type: 'thinking', text: 'Check' }, { type: 'text', text: 'Active branch' },
    { type: 'tool', id: 'write-1', name: 'write', target: 'a.ts', status: 'done' }, { type: 'file', path: 'a.ts', applied: true },
  ]);
  assert.ok(!JSON.stringify(result).includes('ABANDONED_BRANCH'));
});

test('Pi ID lookup is exact and supports current documented session headers', async t => {
  const f = await fixture(t);
  await jsonl(f.piPath, [f.piHeader, { type: 'message', id: 'u1', parentId: null, timestamp: TIME, message: { role: 'user', content: 'Hi' } }]);
  assert.equal((await f.read({ ...f.input, kind: 'pi' })).messages[0].id, 'u1');
  unavailable(await f.read({ ...f.input, kind: 'pi', session: { kind: 'id', value: OTHER } }));
});

test('Pi rejects outside paths, sibling-prefix paths, mismatched cwd and unknown versions', async t => {
  const f = await fixture(t);
  const input = { ...f.input, kind: 'pi', session: { kind: 'path' as const, value: f.piPath } };
  const outside = join(f.base, 'pi-sessions-other', 'private.jsonl');
  await jsonl(outside, [f.piHeader]);
  unavailable(await f.read({ ...input, session: { kind: 'path', value: outside } }), f.base);
  for (const header of [{ ...f.piHeader, cwd: join(f.base, 'other') }, { ...f.piHeader, version: 99 }]) {
    await jsonl(f.piPath, [header]);
    unavailable(await f.read(input), f.base);
  }
});

test('Pi refuses broken or cyclic ancestry rather than combining branches', async t => {
  const f = await fixture(t);
  for (const parentId of ['missing', 'same']) {
    await jsonl(f.piPath, [f.piHeader, { type: 'message', id: 'same', parentId, timestamp: TIME, message: { role: 'user', content: 'Hi' } }]);
    unavailable(await f.read({ ...f.input, kind: 'pi', session: { kind: 'path', value: f.piPath } }), f.base);
  }
});

test('ignores incomplete trailing JSON but rejects malformed complete records', async t => {
  const f = await fixture(t);
  const user = f.claude('user', { uuid: 'user', message: { role: 'user', content: 'Hello' } });
  await jsonl(f.claudePath(), [user], '{"type":"assistant","message":');
  assert.equal((await f.read(f.input)).messages[0].id, 'user');
  await writeFile(f.claudePath(), JSON.stringify(user));
  assert.equal((await f.read(f.input)).messages.length, 1);
  await writeFile(f.claudePath(), JSON.stringify(user) + '\nnot-json\n' + JSON.stringify(user) + '\n');
  unavailable(await f.read(f.input), f.base);
});

test('unknown schemas return unavailable instead of displaying serialized objects', async t => {
  const f = await fixture(t);
  for (const [kind, path, rows] of [
    ['claude', f.claudePath(), [f.claude('future-message', { payload: 'PRIVATE' })]],
    ['codex', f.codexPath(), [f.codexHeader, { type: 'future-message', payload: 'PRIVATE' }]],
    ['pi', f.piPath, [f.piHeader, { type: 'future-message', id: 'x', parentId: null, payload: 'PRIVATE' }]],
  ] as const) {
    await jsonl(path, [...rows]);
    unavailable(await f.read({ ...f.input, kind }), f.base);
  }
});

test('64 MiB and 10,000 record limits fail explicitly without returning partial history', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'u', message: { role: 'user', content: 'Hello' } })]);
  await truncate(f.claudePath(), 64 * 1024 * 1024 + 1);
  const sizeResult = await f.read(f.input);
  unavailable(sizeResult, f.base);
  assert.match(sizeResult.reason!, /64|大小|上限/);
  await jsonl(f.claudePath(), Array.from({ length: 10001 }, (_, i) => f.claude('user', { uuid: `u-${i}`, message: { role: 'user', content: 'Hi' } })));
  const countResult = await f.read(f.input);
  unavailable(countResult, f.base);
  assert.match(countResult.reason!, /10,?000|条|上限/);
});

test('transcript paths reject symlinks, devices and FIFOs without blocking', { timeout: 2000 }, async t => {
  if (process.platform === 'win32') return t.skip('POSIX fixture');
  const f = await fixture(t);
  await mkdir(dirname(f.claudePath()), { recursive: true });
  const outside = join(f.base, 'other.jsonl');
  await jsonl(outside, [f.claude('user', { uuid: 'u', message: { role: 'user', content: 'PRIVATE' } })]);
  for (const target of [outside, '/dev/zero']) {
    await symlink(target, f.claudePath());
    unavailable(await f.read(f.input), outside, f.base, '/dev/zero');
    await rm(f.claudePath());
  }
  execFileSync('mkfifo', [f.claudePath()]);
  unavailable(await f.read(f.input), f.base);
});

test('valid reads never mutate native logs or write cache/message files', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'u', message: { role: 'user', content: 'Hi' } })]);
  const bytes = await readFile(f.claudePath()), before = await stat(f.claudePath());
  assert.equal((await f.read(f.input)).source, 'native');
  const after = await stat(f.claudePath());
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.size, before.size);
  assert.deepEqual(await readFile(f.claudePath()), bytes);
  assert.deepEqual(await readdir(dirname(f.claudePath())), [`${SESSION}.jsonl`]);
  assert.deepEqual(await readdir(f.roots.codex), []);
  assert.deepEqual(await readdir(f.roots.pi), []);
});

test('unknown agent kinds and malformed associations fail closed with safe reasons', async t => {
  const f = await fixture(t);
  for (const changes of [
    { kind: 'other' }, { cwd: 'relative/path' }, { session: { kind: 'id', value: '../escape' } },
    { session: { kind: 'id', value: '' } }, { session: { kind: 'path', value: f.claudePath() } },
    { session: { kind: 'other', value: SESSION } }, { session: null },
  ]) {
    unavailable(await f.read({ ...f.input, ...changes } as typeof f.input), f.base);
  }
});

test('memory cache reuses unchanged logs, invalidates mtime/size, and protects cached messages', async t => {
  const f = await fixture(t);
  const user = (content: string) => f.claude('user', { uuid: 'u', message: { role: 'user', content } });
  await jsonl(f.claudePath(), [user('Hi')]);
  const actualOpen = fs.open.bind(fs);
  let opens = 0;
  t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) => { opens++; return actualOpen(...args); });
  const first = await f.read(f.input);
  assert.equal(first.source, 'native');
  first.messages[0].blocks.length = 0;
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'text', text: 'Hi' }]);
  assert.equal(opens, 1, 'unchanged native JSONL is not reopened');
  await jsonl(f.claudePath(), [user('Updated')]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'text', text: 'Updated' }]);
  assert.equal(opens, 2);
  await rm(f.claudePath());
  unavailable(await f.read(f.input), f.base);
});

test('concurrent polls share one read, while agent/panel association remains exact', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'u', message: { role: 'user', content: 'Hi' } })]);
  const actualOpen = fs.open.bind(fs);
  let opens = 0;
  t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) => { opens++; return actualOpen(...args); });
  const [first, second] = await Promise.all([f.read(f.input), f.read(f.input)]);
  assert.equal(opens, 1);
  assert.deepEqual(first, second);
  const other = await f.read({ ...f.input, agentId: 'other-pane', panelId: 'other-panel' });
  assert.equal(other.messages[0].agentId, 'other-pane');
  assert.equal(other.messages[0].panelId, 'other-panel');
});
