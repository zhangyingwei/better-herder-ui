import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TIME = '2026-10-28T01:00:00.000Z';
const native = await import('./transcripts.js').catch(() => null);

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'herdr-transcripts-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const roots = { claude: join(base, 'claude-projects'), codex: join(base, 'codex-sessions'), pi: join(base, 'pi-sessions'), omp: join(base, 'omp-sessions') };
  const cwd = join(base, 'project_name.test');
  await Promise.all([...Object.values(roots), cwd].map(path => mkdir(path)));
  assert.equal(typeof native?.createTranscriptReader, 'function', 'exports injectable transcript reader');
  const read = native!.createTranscriptReader(roots);
  const input = { kind: 'claude', session: { kind: 'id' as const, value: SESSION }, cwd, agentId: 'pane-agent', panelId: 'panel' };
  const claudePath = (id = SESSION) => join(roots.claude, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  const codexPath = (id = SESSION) => join(roots.codex, '2026', '10', '28', `rollout-2026-10-28T01-00-00-${id}.jsonl`);
  const piPath = join(roots.pi, '--project--', `2026-10-28T01-00-00_${SESSION}.jsonl`);
  // OMP writes <project-key>/<timestamp>_<uuid>.jsonl and keeps its artifacts beside it.
  const ompPath = (id = SESSION) => join(roots.omp, '-Users-fixture-project', `2026-10-28T01-00-00_${id}.jsonl`);
  const ompChildDir = (id = SESSION) => join(dirname(ompPath(id)), basename(ompPath(id), '.jsonl'));
  const claude = (type: string, data: object = {}) => ({ type, sessionId: SESSION, cwd, timestamp: TIME, ...data });
  const codexHeader = { type: 'session_meta', timestamp: TIME, payload: { id: SESSION, cwd } };
  const piHeader = { type: 'session', id: SESSION, cwd, version: 3, timestamp: TIME };
  return { base, roots, cwd, read, input, claudePath, codexPath, piPath, ompPath, ompChildDir, claude, codexHeader, piHeader };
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

test('a session log that has not been created is marked missing, while a corrupt log is not', async t => {
  const f = await fixture(t);
  const result = await f.read(f.input);
  unavailable(result, f.base);
  assert.equal((result as { missing?: boolean }).missing, true);

  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'user-uuid', message: { role: 'user', content: 'hello' } })], 'not-json\n');
  const corrupt = await f.read(f.input);
  unavailable(corrupt, f.base);
  assert.notEqual((corrupt as { missing?: boolean }).missing, true);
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

test('Claude background commands stay running until their task notification lands', async t => {
  const f = await fixture(t);
  const output = '/private/tmp/claude-501/project/session/tasks/task-9.output';
  const rows = [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'bg-1', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }] } }),
    f.claude('user', { uuid: 'r1', toolUseResult: { backgroundTaskId: 'task-9' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'bg-1', is_error: false, content: `Command running in background with ID: task-9. Output is being written to: ${output}. You will be notified when it completes.` }] } }),
  ];
  await jsonl(f.claudePath(), rows);
  let result = await f.read(f.input);
  assert.deepEqual(result.messages[0].blocks, [{
    type: 'tool', id: 'bg-1', name: 'Bash', target: 'npm run dev', status: 'running',
    background: { id: 'task-9', status: 'running', output },
  }]);

  const notification = `<task-notification>\n<task-id>task-9</task-id>\n<tool-use-id>bg-1</tool-use-id>\n<output-file>${output}</output-file>\n<status>completed</status>\n<summary>Background command "dev" completed (exit code 0)</summary>\n</task-notification>`;
  await jsonl(f.claudePath(), [...rows, f.claude('queue-operation', { operation: 'enqueue', content: notification })]);
  result = await f.read(f.input);
  assert.deepEqual(result.messages[0].blocks, [{
    type: 'tool', id: 'bg-1', name: 'Bash', target: 'npm run dev', status: 'done',
    background: { id: 'task-9', status: 'done', output, summary: 'Background command "dev" completed (exit code 0)' },
  }]);
});

test('a foreground result that merely quotes a background receipt stays a finished tool', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'fg-1', name: 'Bash', input: { command: 'grep background transcript.jsonl' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fg-1', is_error: false, content: 'note: Command running in background with ID: task-9. quoted output' }] } }),
  ]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'tool', id: 'fg-1', name: 'Bash', target: 'grep background transcript.jsonl', status: 'done' }]);
});

test('a task notification never turns a foreground tool into a background task', async t => {
  const f = await fixture(t);
  const rows = [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'fg-1', name: 'Bash', input: { command: 'npm test' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fg-1', is_error: false, content: 'ok' }] } }),
  ];
  await jsonl(f.claudePath(), [...rows, f.claude('queue-operation', {
    operation: 'enqueue',
    content: '<task-notification>\n<task-id>task-1</task-id>\n<tool-use-id>fg-1</tool-use-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>',
  })]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'tool', id: 'fg-1', name: 'Bash', target: 'npm test', status: 'done' }]);
});

test('Claude task notifications stay out of the message flow', async t => {
  const f = await fixture(t);
  const notification = '<task-notification>\n<task-id>task-1</task-id>\n<tool-use-id>bg-1</tool-use-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>';
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'u1', message: { role: 'user', content: 'Hi' } }),
    f.claude('user', { uuid: 'n1', origin: { kind: 'task-notification', producer: 'session-task' }, promptSource: 'system', message: { role: 'user', content: notification } }),
  ]);
  const result = await f.read(f.input);
  assert.deepEqual(result.messages.map(message => message.id), ['u1']);
  assert.deepEqual(result.messages[0].blocks, [{ type: 'text', text: 'Hi' }]);
});

test('a pasted member brief loses its transport wrapper', async t => {
  const f = await fixture(t);
  const brief = 'weeco run r-1; member backend; role: 实现接口; turn: 1; level: mid; model: -\n\nRead your task: /tmp/task.md';
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'u1', message: { role: 'user', content: `\n\n<pasted_content id="4fac">\n${brief}\n</pasted_content id="4fac">\n` } }),
  ]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'text', text: brief }]);
});

test('Claude harness interrupt rows become system notes, never user messages', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'u1', message: { role: 'user', content: 'Do the thing' } }),
    // The CLI writes the marker as one text block on 2.1.333 and as a string on older logs.
    f.claude('user', { uuid: 'i1', rowSource: 'harness', interruptedMessageId: 'msg-1', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    f.claude('user', { uuid: 'i2', rowSource: 'harness', message: { role: 'user', content: '[Request interrupted by user for tool use]' } }),
  ]);
  const result = await f.read(f.input);
  assert.deepEqual(result.messages.map(message => [message.id, message.role]), [['u1', 'user'], ['i1', 'system'], ['i2', 'system']]);
  assert.deepEqual(result.messages.map(message => message.blocks), [
    [{ type: 'text', text: 'Do the thing' }],
    [{ type: 'text', text: '本轮已中断' }],
    [{ type: 'text', text: '本轮在工具调用时被中断' }],
  ]);
});

test('Claude edit results carry the native structured patch on the file card', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'edit-1', name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'old', new_string: 'new' } }] } }),
    f.claude('user', { uuid: 'r1', toolUseResult: {
      filePath: 'src/a.ts', oldString: 'old', newString: 'new', originalFile: 'old', replaceAll: false, userModified: false,
      structuredPatch: [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-old', '+new'] }],
    }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit-1' }] } }),
  ]);
  const card = (await f.read(f.input)).messages[0].blocks.find(block => block.type === 'file');
  assert.ok(card && card.type === 'file', 'the applied file keeps a card');
  assert.deepEqual(card.change, {
    hunks: [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-old', '+new'] }],
    added: 1, removed: 1, located: true,
  });
  assert.deepEqual([card.added, card.removed], [1, 1]);
});

test('a tool result without a native patch falls back to the edit input', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'edit-1', name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'old', new_string: 'new' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit-1' }] } }),
  ]);
  const card = (await f.read(f.input)).messages[0].blocks.find(block => block.type === 'file');
  assert.ok(card && card.type === 'file');
  assert.equal(card.change?.located, undefined, 'the excerpt has no real file positions');
  assert.deepEqual(card.change?.hunks[0].lines, ['-old', '+new']);
});

test('Claude question tool calls become interactions answered only by their tool result', async t => {  const f = await fixture(t);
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

test('Claude preview questions are marked as having no free-text answer', async t => {
  const f = await fixture(t);
  const input = { questions: [
    { header: 'Layout', question: 'Pick a layout', options: [
      { label: 'Side by side', preview: '<div>preview</div>' },
      { label: 'Stacked', description: 'Narrow screens' },
    ] },
    { header: 'Route', question: 'Pick a path', options: [{ label: 'Fast' }] },
  ] };
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'user-uuid', message: { role: 'user', content: 'Choose' } }),
    f.claude('assistant', { uuid: 'q1', message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion', input }] } }),
  ]);
  const result = await f.read(f.input);
  const block = result.messages[1].blocks[0];
  assert.ok(block && block.type === 'interaction', 'the question is an interaction');
  assert.equal(block.questions[0].custom, false, 'a preview question has no custom row in the terminal');
  assert.equal(block.questions[1].custom, undefined, 'a normal question keeps its free-text answer');
  assert.deepEqual(block.questions[0].options, [{ label: 'Side by side' }, { label: 'Stacked', description: 'Narrow screens' }], 'preview markup never reaches the panel');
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

test('Claude accepts entries written from a subdirectory of the Herdr cwd', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'sub', cwd: join(f.cwd, 'internal', 'skills'), message: { role: 'user', content: 'Inside project' } })]);
  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.equal(result.messages[0].id, 'sub');
});

function subagentDir(f: { claudePath(): string }) {
  return join(dirname(f.claudePath()), SESSION, 'subagents');
}

test('Claude subagent logs become child agents linked to their Agent tool call', async t => {
  const f = await fixture(t);
  const directory = subagentDir(f);
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'parent-user', message: { role: 'user', content: 'delegate' } }),
    f.claude('assistant', { uuid: 'parent-tool', message: { id: 'parent-message', role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'Agent', input: { description: '只读核对', subagent_type: 'general-purpose', prompt: 'delegate' } }] } }),
    f.claude('user', { uuid: 'parent-result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'SUBAGENT_UI_OK' }] } }),
  ]);
  await jsonl(join(directory, 'agent-child123.jsonl'), [
    f.claude('user', { uuid: 'child-user', agentId: 'child123', isSidechain: true, message: { role: 'user', content: 'delegate' } }),
    f.claude('assistant', { uuid: 'child-assistant', agentId: 'child123', isSidechain: true, message: { id: 'child-message', role: 'assistant', content: [{ type: 'text', text: 'SUBAGENT_UI_OK' }] } }),
  ]);
  await writeFile(join(directory, 'agent-child123.meta.json'),
    JSON.stringify({ agentType: 'general-purpose', description: '只读核对', toolUseId: 'call-1', finished: true }));

  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages.map(message => message.id), ['parent-user', 'parent-message']);
  assert.ok(!JSON.stringify(result.messages).includes('SUBAGENT_UI_OK'), 'subagent content never leaks into the parent conversation');
  assert.equal(result.children?.length, 1);
  const [child] = result.children!;
  assert.equal(child.agent.id, 'pane-agent:subagent:child123');
  assert.equal(child.agent.parentAgentId, 'pane-agent');
  assert.equal(child.agent.panelId, 'panel');
  assert.equal(child.agent.kind, 'claude');
  assert.equal(child.agent.name, '只读核对');
  assert.equal(child.agent.status, 'done');
  assert.equal(child.agent.inputReady, false);
  assert.deepEqual(child.messages.map(message => [message.id, message.agentId, message.panelId]), [
    ['child-user', child.agent.id, 'panel'], ['child-message', child.agent.id, 'panel'],
  ]);
  assert.deepEqual(child.messages.map(message => message.blocks), [
    [{ type: 'text', text: 'delegate' }], [{ type: 'text', text: 'SUBAGENT_UI_OK' }],
  ]);
  assert.deepEqual(child.runs, []);
  assert.match(child.window!.identity, /^pane-agent:subagent:child123:.+/, 'the child window identity is scoped to the child and its file stamp');
  assert.deepEqual(Object.keys(child.window!.offsets).sort(), ['child-message', 'child-user'], 'the child window covers its own messages only');
  assert.ok(child.window!.offsets['child-user'] < child.window!.offsets['child-message'], 'child offsets are absolute record positions');
});

test('Claude subagent cache refreshes when only the child log grows', async t => {
  const f = await fixture(t);
  const path = join(subagentDir(f), 'agent-child123.jsonl');
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'parent-user', message: { role: 'user', content: 'delegate' } })]);
  await jsonl(path, [
    f.claude('user', { uuid: 'child-user', agentId: 'child123', isSidechain: true, message: { role: 'user', content: 'delegate' } }),
    f.claude('assistant', { uuid: 'child-first', agentId: 'child123', isSidechain: true, message: { id: 'child-first', role: 'assistant', content: [{ type: 'text', text: 'WORKING' }] } }),
  ]);
  const first = await f.read(f.input);
  assert.equal(first.children?.[0].messages.length, 2);

  await appendFile(path, JSON.stringify(f.claude('assistant', { uuid: 'child-later', agentId: 'child123', isSidechain: true, message: { id: 'child-later', role: 'assistant', content: [{ type: 'text', text: 'STILL_WORKING' }] } })) + '\n');
  const second = await f.read(f.input);
  assert.equal(second.children?.[0].messages.length, 3, 'a child append invalidates the parent transcript cache');
  assert.match(JSON.stringify(second.children), /STILL_WORKING/);
  assert.notEqual(second.children?.[0].window?.identity, first.children?.[0].window?.identity, 'the child window identity changes with the file stamp');
  assert.deepEqual(second.messages, first.messages);
});

test('Claude subagent status follows meta and the parent tool result without inventing content', async t => {
  const f = await fixture(t);
  const directory = subagentDir(f);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'parent-tools', message: { id: 'parent-tools', role: 'assistant', content: [
      { type: 'tool_use', id: 'call-ok', name: 'Agent', input: { description: '完成' } },
      { type: 'tool_use', id: 'call-bg', name: 'Agent', input: { description: '后台' } },
      { type: 'tool_use', id: 'call-bad', name: 'Agent', input: { description: '失败' } },
    ] } }),
    f.claude('user', { uuid: 'parent-results', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call-ok', content: 'ok' },
      { type: 'tool_result', tool_use_id: 'call-bad', is_error: true, content: 'boom' },
    ] } }),
  ]);
  const write = async (id: string, text: string, meta?: object) => {
    await jsonl(join(directory, `agent-${id}.jsonl`), [
      f.claude('user', { uuid: `${id}-user`, agentId: id, isSidechain: true, message: { role: 'user', content: 'go' } }),
      f.claude('assistant', { uuid: `${id}-assistant`, agentId: id, isSidechain: true, message: { id: `${id}-message`, role: 'assistant', content: [{ type: 'text', text }] } }),
    ]);
    if (meta) await writeFile(join(directory, `agent-${id}.meta.json`), JSON.stringify(meta));
  };
  await write('done', 'FINISHED', { description: '完成', toolUseId: 'call-ok' });
  await write('bg', 'WAITING', { description: '后台', toolUseId: 'call-bg', finished: false });
  await write('bad', 'FAILED', { description: '失败', toolUseId: 'call-bad' });
  await writeFile(join(directory, 'agent-empty.jsonl'), '');

  const result = await f.read(f.input);
  assert.deepEqual(Object.fromEntries(result.children!.map(child => [child.agent.id.split(':').at(-1), child.agent.status])),
    { bad: 'error', bg: 'running', done: 'done' });
  assert.deepEqual(result.children!.map(child => child.agent.name).sort(), ['后台', '失败', '完成']);
});

test('Claude subagents without completion metadata finish on their own final end_turn', async t => {
  const f = await fixture(t);
  const directory = subagentDir(f);
  await jsonl(f.claudePath(), [f.claude('user', { message: { role: 'user', content: 'latest parent page without the original Agent call' } })]);
  for (const id of ['teammate', 'no-meta']) {
    await jsonl(join(directory, `agent-${id}.jsonl`), [
      f.claude('user', { uuid: `${id}-user`, isSidechain: true, message: { role: 'user', content: 'research' } }),
      f.claude('assistant', { uuid: `${id}-final`, isSidechain: true, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Research delivered' }] } }),
      f.claude('progress', { data: { type: 'hook_progress' } }),
      f.claude('user', { isMeta: true, message: { role: 'user', content: 'system reminder' } }),
    ]);
  }
  await writeFile(join(directory, 'agent-teammate.meta.json'), JSON.stringify({
    agentType: 'research-core', description: '研究', taskKind: 'in_process_teammate', requestShape: 'background',
  }));
  const result = await f.read(f.input);
  assert.equal(result.children?.length, 2);
  assert.deepEqual(result.children?.map(child => child.agent.status), ['done', 'done']);
});

test('Claude subagent completion resets when its own transcript resumes while the parent stays unchanged', async t => {
  const f = await fixture(t);
  const path = join(subagentDir(f), 'agent-resumed.jsonl');
  await jsonl(f.claudePath(), [f.claude('user', { message: { role: 'user', content: 'research' } })]);
  await jsonl(path, [f.claude('assistant', { uuid: 'first-final', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'First result' }] } })]);
  assert.equal((await f.read(f.input)).children?.[0].agent.status, 'done');

  await appendFile(path, JSON.stringify(f.claude('user', { uuid: 'follow-up', message: { role: 'user', content: 'Please check one more source' } })) + '\n');
  assert.equal((await f.read(f.input)).children?.[0].agent.status, 'running', 'new work invalidates the earlier end_turn');
  await appendFile(path, JSON.stringify(f.claude('assistant', { uuid: 'next-tool', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'read-source', name: 'Read', input: { file_path: 'source.md' } }] } })) + '\n');
  assert.equal((await f.read(f.input)).children?.[0].agent.status, 'running');
  await appendFile(path, JSON.stringify(f.claude('assistant', { uuid: 'next-final', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Follow-up delivered' }] } })) + '\n');
  assert.equal((await f.read(f.input)).children?.[0].agent.status, 'done');
});

test('Claude subagent fallback requires a final text end_turn and preserves explicit running metadata', async t => {
  const f = await fixture(t);
  const directory = subagentDir(f);
  await jsonl(f.claudePath(), [f.claude('user', { message: { role: 'user', content: 'research' } })]);
  const cases = [
    { id: 'partial', stop: null, content: [{ type: 'text', text: 'Working' }] },
    { id: 'limit', stop: 'max_tokens', content: [{ type: 'text', text: 'Cut off' }] },
    { id: 'thinking', stop: 'end_turn', content: [{ type: 'thinking', thinking: 'Still preparing the answer' }] },
    { id: 'tool', stop: 'tool_use', content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'source.md' } }] },
    { id: 'background', stop: 'end_turn', content: [{ type: 'text', text: 'Waiting for background children' }] },
  ];
  for (const { id, stop, content } of cases) {
    await jsonl(join(directory, `agent-${id}.jsonl`), [f.claude('assistant', {
      uuid: id, message: { role: 'assistant', stop_reason: stop, content },
    })]);
  }
  await writeFile(join(directory, 'agent-background.meta.json'), JSON.stringify({ finished: false }));
  const result = await f.read(f.input);
  assert.equal(result.children?.length, cases.length);
  assert.deepEqual(result.children?.map(child => child.agent.status), cases.map(() => 'running'));
});

test('Claude ignores subagent logs that escape the session directory', { timeout: 2000 }, async t => {
  if (process.platform === 'win32') return t.skip('POSIX fixture');
  const f = await fixture(t);
  const directory = subagentDir(f);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'parent', message: { role: 'user', content: 'parent' } })]);
  await mkdir(directory, { recursive: true });
  const outside = join(f.base, 'outside-agent.jsonl');
  await jsonl(outside, [f.claude('user', { uuid: 'outside-user', agentId: 'evil', isSidechain: true, message: { role: 'user', content: 'PRIVATE_SUBAGENT' } })]);
  await symlink(outside, join(directory, 'agent-evil.jsonl'));

  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.children, []);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_SUBAGENT'));
});

test('Claude never reads subagents through a directory symlink into another session', { timeout: 2000 }, async t => {
  if (process.platform === 'win32') return t.skip('POSIX fixture');
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'parent', message: { role: 'user', content: 'parent' } })]);
  const otherSession = join(dirname(f.claudePath()), OTHER, 'subagents');
  await jsonl(join(otherSession, 'agent-other.jsonl'), [
    f.claude('user', { uuid: 'other-user', sessionId: OTHER, agentId: 'other', isSidechain: true, message: { role: 'user', content: 'OTHER_SESSION_PRIVATE' } }),
  ]);
  const session = join(dirname(f.claudePath()), SESSION);
  await mkdir(session, { recursive: true });
  await symlink(otherSession, join(session, 'subagents'));

  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.children, []);
  assert.ok(!JSON.stringify(result).includes('OTHER_SESSION_PRIVATE'));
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

test('Codex reads a rollout by path when a shared-daemon pane has no session id', async t => {
  const f = await fixture(t);
  const path = f.codexPath();
  await jsonl(path, [
    f.codexHeader,
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'user-1', role: 'user', content: [{ type: 'input_text', text: '问我一个问题' }] } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'answer-1', role: 'assistant', content: [{ type: 'output_text', text: '一件小事' }] } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex', session: { kind: 'path', value: path } });
  assert.equal(result.source, 'native', (result as { reason?: string }).reason);
  assert.deepEqual(result.messages.map(message => [message.role, message.blocks]), [
    ['user', [{ type: 'text', text: '问我一个问题' }]],
    ['assistant', [{ type: 'text', text: '一件小事' }]],
  ]);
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
  const card = result.messages[0].blocks.find(b => b.type === 'file');
  assert.ok(card && card.type === 'file');
  assert.deepEqual(card.change?.hunks[0].lines, ['-old', '+new']);
  assert.deepEqual([card.added, card.removed], [1, 1]);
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

test('Codex subagent rollouts become child agents with their own status and messages', async t => {
  const f = await fixture(t);
  const doneId = '33333333-3333-4333-8333-333333333333';
  const liveId = '44444444-4444-4444-8444-444444444444';
  const childPath = (started: string, id: string) => join(f.roots.codex, '2026', '10', '28', `rollout-2026-10-28T${started}-${id}.jsonl`);
  await jsonl(f.codexPath(), [f.codexHeader]);
  await jsonl(childPath('01-00-01', doneId), [
    { type: 'session_meta', timestamp: TIME, payload: { id: doneId, cwd: f.cwd, thread_source: 'subagent', parent_thread_id: SESSION, agent_nickname: 'Cicero' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'child-user', role: 'user', content: [{ type: 'input_text', text: '只读审计' }] } },
    { type: 'event_msg', timestamp: TIME, payload: { type: 'task_started' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'child-answer', role: 'assistant', content: [{ type: 'output_text', text: '审计完成' }] } },
    { type: 'event_msg', timestamp: TIME, payload: { type: 'task_complete' } },
  ]);
  await jsonl(childPath('01-00-02', liveId), [
    { type: 'session_meta', timestamp: TIME, payload: { id: liveId, cwd: f.cwd, thread_source: 'subagent', parent_thread_id: SESSION, agent_nickname: 'Parfit' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'child-live', role: 'user', content: [{ type: 'input_text', text: '继续检查' }] } },
    { type: 'event_msg', timestamp: TIME, payload: { type: 'task_started' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'reasoning', id: 'child-thinking', summary: [{ type: 'summary_text', text: '还在工作' }] } },
  ]);
  // A child of another parent is never folded into this Agent.
  await jsonl(childPath('01-00-03', OTHER), [
    { type: 'session_meta', timestamp: TIME, payload: { id: OTHER, cwd: f.cwd, thread_source: 'subagent', parent_thread_id: '99999999-9999-4999-8999-999999999999', agent_nickname: '别家' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'other-child', role: 'assistant', content: [{ type: 'output_text', text: 'PRIVATE' }] } },
  ]);

  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages, [], 'a subagent never leaks into the parent conversation');
  assert.deepEqual(result.children?.map(child => [child.agent.id, child.agent.name, child.agent.kind, child.agent.status]), [
    [`pane-agent:subagent:${doneId}`, 'Cicero', 'codex', 'done'],
    [`pane-agent:subagent:${liveId}`, 'Parfit', 'codex', 'running'],
  ]);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  const [done, live] = result.children!;
  assert.equal(done.agent.parentAgentId, 'pane-agent');
  assert.equal(done.agent.panelId, 'panel');
  assert.equal(done.agent.inputReady, false);
  assert.match(done.agent.readOnlyReason ?? '', /子代理/);
  assert.deepEqual(done.messages.map(message => [message.id, message.agentId, message.role]), [
    ['child-user', done.agent.id, 'user'], ['child-answer', done.agent.id, 'assistant'],
  ]);
  assert.deepEqual(done.messages.map(message => message.blocks), [
    [{ type: 'text', text: '只读审计' }], [{ type: 'text', text: '审计完成' }],
  ]);
  assert.deepEqual(live.messages.map(message => message.blocks), [
    [{ type: 'text', text: '继续检查' }], [{ type: 'thinking', text: '还在工作' }],
  ]);
  assert.deepEqual(Object.keys(done.window?.offsets ?? {}).sort(), ['child-answer', 'child-user']);
  assert.match(done.window!.identity, /^pane-agent:subagent:[^:]+:/);
});

test('Codex child growth refreshes the parent cache while the parent log is unchanged', async t => {
  const f = await fixture(t);
  const childId = '33333333-3333-4333-8333-333333333333';
  const child = join(f.roots.codex, '2026', '10', '28', `rollout-2026-10-28T01-00-01-${childId}.jsonl`);
  await jsonl(f.codexPath(), [f.codexHeader]);
  const rows = [
    { type: 'session_meta', timestamp: TIME, payload: { id: childId, cwd: f.cwd, thread_source: 'subagent', parent_thread_id: SESSION, agent_nickname: 'Cicero' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'child-first', role: 'assistant', content: [{ type: 'output_text', text: '第一段' }] } },
    { type: 'event_msg', timestamp: TIME, payload: { type: 'task_started' } },
  ];
  await jsonl(child, rows);
  const first = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(first.children?.[0].agent.status, 'running');
  assert.equal(first.children?.[0].messages.length, 1);

  await appendFile(child, [
    JSON.stringify({ type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'child-later', role: 'assistant', content: [{ type: 'output_text', text: '第二段' }] } }),
    JSON.stringify({ type: 'event_msg', timestamp: TIME, payload: { type: 'task_complete' } }),
  ].join('\n') + '\n');
  const second = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(second.children?.[0].agent.status, 'done', 'the completion event lands without waiting for the parent log');
  assert.deepEqual(second.children?.[0].messages.map(message => message.id), ['child-first', 'child-later']);
  assert.notEqual(second.children?.[0].window?.identity, first.children?.[0].window?.identity, 'the child window identity follows its file stamp');
  assert.deepEqual(second.messages, first.messages);
});

test('Codex exec, wait and collaboration calls expose a readable target', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [f.codexHeader,
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-1', call_id: 'call-1', name: 'exec', status: 'completed', input: `const results = await Promise.allSettled([
  tools.exec_command({cmd:"rg --files",max_output_tokens:100}),
  tools.exec_command({cmd:"git status --short"})
]);` } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-2', call_id: 'call-2', name: 'exec', status: 'completed', input: `tools.exec_command({cmd:"rg -n \\"a11y\\" ."})` } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-3', call_id: 'call-3', name: 'exec', status: 'completed', input: `tools.apply_patch("*** Begin Patch\\n*** Update File: src/a.ts\\n@@\\n-old\\n+new\\n*** End Patch")` } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-4', call_id: 'call-4', name: 'wait', status: 'completed', input: '{"cell_id":"39","yield_time_ms":1000}' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-5', call_id: 'call-5', name: 'wait_agent', status: 'completed', input: '{"timeout_ms":1280}' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'custom_tool_call', id: 'ctc-6', call_id: 'call-6', name: 'send_message', status: 'completed', input: '{"target":"/root/identifiers","message":"go"}' } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  const tools = result.messages.flatMap(message => message.blocks).filter(block => block.type === 'tool');
  assert.deepEqual(tools.map(block => [block.name, block.target]), [
    ['exec', 'rg --files +1'],
    ['exec', 'rg -n "a11y" .'],
    ['exec', 'src/a.ts'],
    ['wait', 'cell 39'],
    ['wait_agent', '等待 1280ms'],
    ['send_message', '/root/identifiers'],
  ], 'a Codex tool row never degrades to a bare name');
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

test('Pi edit results use the patch in their details when present', async t => {
  const f = await fixture(t);
  const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: TIME, message });
  await jsonl(f.piPath, [f.piHeader,
    entry('assistant', null, { role: 'assistant', content: [{ type: 'toolCall', id: 'edit-1', name: 'edit', arguments: { path: 'a.ts', edits: [{ oldText: 'x', newText: 'y' }] } }] }),
    entry('tool', 'assistant', { role: 'toolResult', toolCallId: 'edit-1', toolName: 'edit', content: [{ type: 'text', text: 'ok' }], details: { patch: '@@ -2,1 +2,1 @@\n-x\n+y\n' }, isError: false }),
  ]);
  const card = (await f.read({ ...f.input, kind: 'pi', session: { kind: 'path', value: f.piPath } })).messages[0].blocks.find(block => block.type === 'file');
  assert.ok(card && card.type === 'file');
  assert.equal(card.change?.located, true);
  assert.deepEqual(card.change?.hunks[0], { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ['-x', '+y'] });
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

test('OMP session root follows the CLI resolution order', () => {
  assert.equal(native!.ompTranscriptRoot({ OMP_SESSIONS_DIR: '/tmp/omp-explicit', PI_CODING_AGENT_DIR: '/tmp/agent' }), '/tmp/omp-explicit');
  assert.equal(native!.ompTranscriptRoot({ PI_CODING_AGENT_DIR: '/tmp/agent' }), join('/tmp/agent', 'sessions'));
  assert.equal(native!.ompTranscriptRoot({}), join(homedir(), '.omp', 'agent', 'sessions'));
});

test('OMP native logs project the active branch and keep the open-turn flag', async t => {
  const f = await fixture(t);
  const entry = (type: string, id: string, parentId: string | null, data: object = {}) => ({ type, id, parentId, timestamp: TIME, ...data });
  await jsonl(f.ompPath(), [
    // A fixed-size title record is written before the session header.
    { type: 'title', v: 1, title: 'fixture', pad: '   ' },
    { type: 'session', version: 3, id: SESSION, timestamp: TIME, cwd: f.cwd },
    entry('model_change', 'm0', null, { model: 'magpie/deepseek/deepseek-flash' }),
    entry('thinking_level_change', 'm1', 'm0', { thinkingLevel: 'high' }),
    entry('message', 'u1', 'm1', { message: { role: 'user', content: [{ type: 'text', text: '看一下' }] } }),
    entry('abandoned', 'x1', 'u1', { message: { role: 'assistant', content: [{ type: 'text', text: 'ABANDONED_BRANCH' }] } }),
    entry('message', 'a1', 'u1', { message: { role: 'assistant', provider: 'magpie', model: 'deepseek/deepseek-flash', content: [{ type: 'text', text: '好的' }, { type: 'toolCall', id: 'call-1', name: 'bash', arguments: { command: 'ls' } }] } }),
  ]);
  const input = { ...f.input, kind: 'omp', session: { kind: 'path' as const, value: f.ompPath() } };
  const result = await f.read(input);
  assert.equal(result.source, 'native');
  assert.equal(result.active, true, 'an unanswered tool call is still an open turn');
  assert.equal(result.model, 'magpie/deepseek/deepseek-flash');
  assert.equal(result.reasoning, 'high');
  assert.deepEqual(result.messages.map(message => [message.id, message.role]), [['u1', 'user'], ['a1', 'assistant']]);
  assert.deepEqual(result.messages[1].blocks, [
    { type: 'text', text: '好的' },
    { type: 'tool', id: 'call-1', name: 'bash', target: 'ls', status: 'running' },
  ]);
  assert.ok(!JSON.stringify(result).includes('ABANDONED_BRANCH'), 'the other branch never leaks in');
  // The same file is addressable by its documented session id.
  assert.deepEqual(await f.read({ ...f.input, kind: 'omp', session: { kind: 'id', value: SESSION } }), result);
});

test('OMP rejects an outside path, a foreign cwd and a foreign session id', async t => {
  const f = await fixture(t);
  const header = { type: 'session', version: 3, id: SESSION, timestamp: TIME, cwd: f.cwd };
  await jsonl(f.ompPath(), [header]);
  const input = { ...f.input, kind: 'omp', session: { kind: 'path' as const, value: f.ompPath() } };
  assert.equal((await f.read(input)).source, 'native');
  const outside = join(f.base, 'omp-sessions-other', 'private.jsonl');
  await jsonl(outside, [{ ...header, cwd: f.cwd }]);
  unavailable(await f.read({ ...input, session: { kind: 'path', value: outside } }), f.base);
  unavailable(await f.read({ ...input, cwd: join(f.base, 'other') }), f.base);
  unavailable(await f.read({ ...f.input, kind: 'omp', session: { kind: 'id', value: OTHER } }), f.base);
});

test('OMP subagent files become read-only children while a foreign parentSession is ignored', async t => {
  const f = await fixture(t);
  const doneId = '33333333-3333-4333-8333-333333333333';
  const liveId = '44444444-4444-4444-8444-444444444444';
  const child = (id: string, parentSession: string, inner: object[]) => [
    { type: 'title', v: 1, title: '', pad: '   ' },
    { type: 'session', version: 3, id, timestamp: TIME, cwd: f.cwd, parentSession },
    { type: 'model_change', id: 'm0', parentId: null, timestamp: TIME, model: 'magpie/deepseek/deepseek-flash' },
    ...inner,
  ];
  const message = (id: string, parentId: string | null, role: string, blocks: object[]) => ({ type: 'message', id, parentId, timestamp: TIME, message: { role, content: blocks } });
  await jsonl(f.ompPath(), [{ type: 'title', v: 1, title: 'parent', pad: '' }, { type: 'session', version: 3, id: SESSION, timestamp: TIME, cwd: f.cwd }]);
  const dir = f.ompChildDir();
  await jsonl(join(dir, 'Alpha.jsonl'), child(doneId, f.ompPath(), [
    message('c1', 'm0', 'user', [{ type: 'text', text: '只读审计' }]),
    message('c2', 'c1', 'assistant', [{ type: 'text', text: '审计完成' }]),
  ]));
  await jsonl(join(dir, 'Beta.jsonl'), child(liveId, f.ompPath(), [message('c3', 'm0', 'user', [{ type: 'text', text: '继续检查' }])]));
  // A child that names another session file is never folded into this Agent.
  await jsonl(join(dir, 'Foreign.jsonl'), child(OTHER, join(f.roots.omp, '-other', `2026-10-28T01-00-00_${OTHER}.jsonl`), [
    message('f1', 'm0', 'assistant', [{ type: 'text', text: 'PRIVATE_CHILD' }]),
  ]));
  // The file journal and an unreadable session file are not subagents either.
  await jsonl(join(dir, 'changes.jsonl'), [{ type: 'call', agent: 'Main', tool: 'bash', label: 'ls' }]);
  await writeFile(join(dir, 'Broken.jsonl'), '{"type":"session","id":"x"}\nnot-json\n');

  const result = await f.read({ ...f.input, kind: 'omp', session: { kind: 'path', value: f.ompPath() } });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages, [], 'a subagent never leaks into the parent conversation');
  assert.deepEqual(result.children?.map(child => [child.agent.id, child.agent.name, child.agent.kind, child.agent.status]), [
    [`pane-agent:subagent:${doneId}`, 'Alpha', 'omp', 'done'],
    [`pane-agent:subagent:${liveId}`, 'Beta', 'omp', 'running'],
  ]);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_CHILD'));
  const [done, live] = result.children!;
  assert.equal(done.agent.parentAgentId, 'pane-agent');
  assert.equal(done.agent.panelId, 'panel');
  assert.equal(done.agent.inputReady, false);
  assert.match(done.agent.readOnlyReason ?? '', /子代理/);
  assert.equal(done.agent.model, 'magpie/deepseek/deepseek-flash');
  assert.equal(live.agent.status, 'running', 'a child whose last entry is a user turn is still running');
  assert.deepEqual(done.messages.map(message => [message.id, message.agentId, message.role]), [
    ['c1', done.agent.id, 'user'], ['c2', done.agent.id, 'assistant'],
  ]);
  assert.deepEqual(done.messages.map(message => message.blocks), [
    [{ type: 'text', text: '只读审计' }], [{ type: 'text', text: '审计完成' }],
  ]);

  // A growing child refreshes the parent view even while the parent log is unchanged.
  await appendFile(join(dir, 'Beta.jsonl'), JSON.stringify(message('c4', 'c3', 'assistant', [{ type: 'text', text: '检查完毕' }])) + '\n');
  const grown = await f.read({ ...f.input, kind: 'omp', session: { kind: 'path', value: f.ompPath() } });
  assert.equal(grown.children?.[1].agent.status, 'done');
  assert.deepEqual(grown.children?.[1].messages.map(message => message.id), ['c3', 'c4']);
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

test('Claude tail windows page through long logs while Codex keeps explicit limits', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), Array.from({ length: 10001 }, (_, i) => f.claude('user', { uuid: `u-${i}`, message: { role: 'user', content: `Hi ${i}` } })));
  const first = await f.read(f.input);
  assert.equal(first.source, 'native');
  assert.equal(first.hasMore, true);
  assert.ok((first.cursor ?? 0) > 0);
  assert.equal(first.messages.at(-1)!.id, 'u-10000');

  const ids = new Set(first.messages.map(message => message.id));
  let cursor = first.cursor!, hasMore: boolean = Boolean(first.hasMore), pages = 1;
  while (hasMore && pages < 20) {
    const page = await f.read(f.input, { before: cursor });
    assert.equal(page.source, 'native');
    for (const message of page.messages) { assert.ok(!ids.has(message.id), `duplicate ${message.id}`); ids.add(message.id); }
    cursor = page.cursor!; hasMore = page.hasMore!; pages++;
  }
  assert.equal(hasMore, false);
  assert.equal(ids.size, 10001);
  assert.ok(ids.has('u-0'));

  // Codex still depends on its file header and keeps the explicit size limit instead of paging.
  await jsonl(f.codexPath(), [f.codexHeader, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] } }]);
  await truncate(f.codexPath(), 64 * 1024 * 1024 + 1);
  const codexResult = await f.read({ ...f.input, kind: 'codex' });
  unavailable(codexResult, f.base);
  assert.match(codexResult.reason!, /64|大小|上限/);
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

test('the memory cache holds one entry per Agent instead of thrashing past eight', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [f.claude('user', { uuid: 'u', message: { role: 'user', content: 'Hi' } })]);
  const actualOpen = fs.open.bind(fs);
  let opens = 0;
  t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) => { opens++; return actualOpen(...args); });
  // Cache keys are per Agent; a refresh runs one read per Agent. Twelve Agents must all stay
  // cached, or the next poll reopens the four that a smaller LRU evicted.
  const agents = Array.from({ length: 12 }, (_, index) => ({ ...f.input, agentId: `agent-${index}`, panelId: `panel-${index}` }));
  for (const input of agents) await f.read(input);
  const cold = opens;
  assert.equal(cold, agents.length, 'each Agent is read once on the cold poll');
  for (const input of agents) await f.read(input);
  assert.equal(opens, cold, 'a second poll over twelve Agents reopens nothing');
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

test('native logs expose the latest model and effort, while user-facing commands become chips', async t => {
  const f = await fixture(t);
  // Current Claude logs lead with <command-message>; older ones lead with <command-name>.
  const command = (name: string, args: string, legacy = false) => f.claude('user', { uuid: `${name}-${args}${legacy ? 'legacy' : ''}`, message: { role: 'user', content: legacy
    ? `<command-name>/${name}</command-name>             <command-message>${name}</command-message>             <command-args>${args}</command-args>`
    : `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>` } });
  const stdout = (text: string) => f.claude('user', { uuid: `stdout-${text}`, message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } });
  await jsonl(f.claudePath(), [
    f.claude('user', { uuid: 'u1', message: { role: 'user', content: 'Hi' } }),
    f.claude('assistant', { uuid: 'a1', effort: 'high', message: { id: 'a1', role: 'assistant', model: 'deepseek-flash', content: [{ type: 'text', text: 'Done' }] } }),
    command('compact', ''),
    command('model', 'sonnet'), stdout('Set model to `GPT-5.6-Sol · Codex` and saved as your default for new sessions'),
    command('effort', 'low'), stdout('Set effort level to low (saved as your default for new sessions): Quick'),
    command('clear', '', true),
  ]);
  const claude = await f.read(f.input);
  assert.equal(claude.source, 'native');
  assert.deepEqual(claude.messages.map(message => message.id), ['u1', 'a1', 'compact-', 'clear-legacy']);
  assert.deepEqual(claude.messages[2]?.blocks, [{ type: 'command', name: '/compact' }]);
  assert.deepEqual(claude.messages[3]?.blocks, [{ type: 'command', name: '/clear' }]);
  assert.equal(claude.model, 'sonnet');
  assert.equal(claude.reasoning, 'low');

  await jsonl(f.codexPath(), [
    f.codexHeader,
    { type: 'turn_context', timestamp: TIME, payload: { model: 'gpt-6-sol', effort: 'high' } },
    { type: 'event_msg', timestamp: TIME, payload: { type: 'agent_message', message: 'ok' } },
  ]);
  const codex = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(codex.source, 'native');
  assert.equal(codex.model, 'gpt-6-sol');
  assert.equal(codex.reasoning, 'high');

  await jsonl(f.piPath, [
    f.piHeader,
    { type: 'message', id: 'user', parentId: null, timestamp: TIME, message: { role: 'user', content: 'Hi' } },
    { type: 'model_change', id: 'old', parentId: 'user', timestamp: TIME, provider: 'old', modelId: 'abandoned' },
    { type: 'model_change', id: 'model', parentId: 'user', timestamp: TIME, provider: 'magpie', modelId: 'codex/gpt-6.1-sol' },
    { type: 'thinking_level_change', id: 'thinking', parentId: 'model', timestamp: TIME, thinkingLevel: 'medium' },
  ]);
  const pi = await f.read({ ...f.input, kind: 'pi', session: { kind: 'path', value: f.piPath } });
  assert.equal(pi.source, 'native');
  assert.equal(pi.model, 'magpie/codex/gpt-6.1-sol');
  assert.equal(pi.reasoning, 'medium');
});

/** Byte offset of every row as written by `jsonl`: JSON + a newline each. */
function lineOffsets(rows: object[]): number[] {
  let offset = 0;
  return rows.map(row => { const at = offset; offset += Buffer.byteLength(`${JSON.stringify(row)}\n`, 'utf8'); return at; });
}

test('a migrated Claude fixture keeps the exact AgentTranscript shape', async t => {
  const f = await fixture(t);
  const rows = [
    f.claude('user', { uuid: 'user-fixed', message: { role: 'user', content: 'hello' } }),
    f.claude('assistant', { uuid: 'assistant-part', message: { id: 'assistant-fixed', role: 'assistant', model: 'claude-fixed', content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'hi' }] } }),
  ];
  await jsonl(f.claudePath(), rows);
  const offsets = lineOffsets(rows);
  // Fixed expectation: the row parsers moved into server/agents/*/parse.ts, but the
  // published transcript must stay byte-for-byte identical to the pre-migration output.
  assert.deepEqual(await f.read(f.input), {
    messages: [
      { id: 'user-fixed', panelId: 'panel', agentId: 'pane-agent', role: 'user', blocks: [{ type: 'text', text: 'hello' }], createdAt: TIME },
      { id: 'assistant-fixed', panelId: 'panel', agentId: 'pane-agent', role: 'assistant', blocks: [{ type: 'thinking', text: 'plan' }, { type: 'text', text: 'hi' }], createdAt: TIME },
    ],
    model: 'claude-fixed',
    reasoning: '',
    background: [],
    children: [],
    source: 'native',
    cursor: 0,
    hasMore: false,
    messageOffsets: { 'user-fixed': offsets[0], 'assistant-fixed': offsets[1] },
  });
});

test('the reader keeps native adapter prompts alongside the message stream', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [f.codexHeader, {
    type: 'response_item', timestamp: TIME, payload: {
      type: 'custom_tool_call', call_id: 'call-ask', name: 'request_user_input_async',
      // Real rollouts write plain-string options.
      input: JSON.stringify({ questions: [{ title: 'Pick one', options: ['A', 'B'] }] }),
    },
  }]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  const prompt = result.prompts?.find(item => item.id === 'call-ask');
  assert.ok(prompt, 'the adapter prompt survives the transcript reader');
  assert.equal(prompt.kind, 'question');
  assert.deepEqual(prompt.questions[0]?.options.map(option => option.label), ['A', 'B']);
});

test('an answered Codex async prompt becomes a read-only interaction in the message stream', async t => {
  const f = await fixture(t);
  // The question row is the real rollout shape (string options); the answer row is constructed
  // from Codex's async output contract because no captured rollout on this machine has one yet.
  await jsonl(f.codexPath(), [
    f.codexHeader,
    { type: 'response_item', timestamp: TIME, payload: {
      type: 'function_call', status: 'completed', name: 'request_user_input_async', call_id: 'call-ask',
      arguments: JSON.stringify({ questions: [{ title: 'Pick a path', options: ['Fast', 'Safe'] }] }),
    } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'function_call_output', call_id: 'call-ask', output: '{"accepted":true}' } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'function_call_output', call_id: 'call-ask', output: JSON.stringify({ answers: { 'Pick a path': ['Fast'] } }) } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'message', id: 'msg-after', role: 'assistant', content: [{ type: 'output_text', text: '继续' }] } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages.map(message => message.id), ['call-ask', 'msg-after'], 'the history block keeps its place before the next answer');
  const block = result.messages[0].blocks[0];
  assert.ok(block && block.type === 'interaction', 'the answered prompt is an interaction block');
  assert.equal(block.answered, true, 'the block is history, not a pending card');
  assert.deepEqual(block.questions.map(question => question.question), ['Pick a path']);
  assert.deepEqual(block.questions[0].options.map(option => option.label), ['Fast', 'Safe']);
  assert.deepEqual(result.messages.flatMap(message => message.blocks).filter(item => item.type === 'tool'), [],
    'the question call never doubles as a tool row');
  assert.deepEqual(result.prompts?.map(item => item.id), ['call-ask'], 'the prompt is exposed once');
});

test('an accepted-only Codex async output leaves the prompt pending and adds no history', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [
    f.codexHeader,
    { type: 'response_item', timestamp: TIME, payload: {
      type: 'function_call', status: 'completed', name: 'request_user_input_async', call_id: 'call-ask',
      arguments: JSON.stringify({ questions: [{ title: 'Pick a path', options: ['Fast', 'Safe'] }] }),
    } },
    { type: 'response_item', timestamp: TIME, payload: { type: 'function_call_output', call_id: 'call-ask', output: '{"accepted":true}' } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages, [], 'delivery alone is not a conversation turn');
  assert.deepEqual(result.prompts?.map(item => item.id), ['call-ask'], 'the prompt stays a pending candidate');
});

test('Claude messages carry the byte offset of their earliest record', async t => {
  const f = await fixture(t);
  const rows = [
    f.claude('mode', { mode: 'normal' }),
    f.claude('user', { uuid: 'user-1', message: { role: 'user', content: 'first question' } }),
    f.claude('assistant', { uuid: 'part-1', message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: 'first answer' }] } }),
    f.claude('assistant', { uuid: 'part-2', message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: ' same message continues' }] } }),
    f.claude('user', { uuid: 'user-2', message: { role: 'user', content: 'second question' } }),
  ];
  await jsonl(f.claudePath(), rows);
  const offsets = lineOffsets(rows);
  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messageOffsets, {
    'user-1': offsets[1],
    'assistant-1': offsets[2],
    'user-2': offsets[4],
  }, 'each message points at its earliest record, even when it spans several rows');
  assert.equal('offset' in result.messages[0], false, 'record offsets never leak into public messages');
});

test('paged Claude reads keep absolute offsets instead of page-relative ones', async t => {
  const f = await fixture(t);
  const rows = [
    f.claude('mode', { mode: 'normal' }),
    f.claude('user', { uuid: 'user-1', message: { role: 'user', content: 'older question' } }),
    f.claude('assistant', { uuid: 'a1', message: { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: 'older answer' }] } }),
    f.claude('user', { uuid: 'user-2', message: { role: 'user', content: 'newer question' } }),
    f.claude('assistant', { uuid: 'a2', message: { id: 'assistant-2', role: 'assistant', content: [{ type: 'text', text: 'newer answer' }] } }),
  ];
  await jsonl(f.claudePath(), rows);
  const offsets = lineOffsets(rows);
  const page = await f.read(f.input, { before: offsets[3] });
  assert.equal(page.source, 'native');
  assert.deepEqual(page.messages.map(message => message.id), ['user-1', 'assistant-1'], 'the page ends before the requested cursor');
  assert.deepEqual(page.messageOffsets, { 'user-1': offsets[1], 'assistant-1': offsets[2] }, 'paged offsets stay absolute file positions');
  assert.equal(page.cursor, offsets[0], 'the page cursor is the oldest record in the page');
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

/**
 * One Codex exec call plus its receipt in the shape the real CLI writes: the call carries
 * `status`, and the output is a JSON array object rather than a "Success." string.
 */
async function codexExec(f: Fixture, input: string, status = 'completed') {
  await jsonl(f.codexPath(), [f.codexHeader,
    { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'exec-1', name: 'exec', input, status } },
    { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'exec-1', output: [{ type: 'input_text', text: 'ok' }] } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  return result.messages[0].blocks;
}

test('Claude Read of a picture adds one image block once the tool succeeds', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/tmp/shot.png' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'BASE64_IMAGE_BYTES' }] } }),
  ]);
  const result = await f.read(f.input);
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages[0].blocks, [
    { type: 'tool', id: 'read-1', name: 'Read', target: '/tmp/shot.png', status: 'done' },
    { type: 'image', path: '/tmp/shot.png', toolId: 'read-1' },
  ]);
  assert.ok(!JSON.stringify(result).includes('BASE64_IMAGE_BYTES'), 'the CLI base64 payload never reaches the client');
});

test('Claude Read of a text file never becomes an image block', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'src/a.ts' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'export const a = 1' }] } }),
  ]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'tool', id: 'read-1', name: 'Read', target: 'src/a.ts', status: 'done' }]);
});

test('a failed Claude Read of a picture adds no image block', async t => {
  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/tmp/shot.png' } }] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', is_error: true, content: 'No such file' }] } }),
  ]);
  assert.deepEqual((await f.read(f.input)).messages[0].blocks, [{ type: 'tool', id: 'read-1', name: 'Read', target: '/tmp/shot.png', status: 'error' }]);
});

test('Pi read of a picture adds an image block through its tool result', async t => {
  const f = await fixture(t);
  const entry = (id: string, parentId: string | null, message: object) => ({ type: 'message', id, parentId, timestamp: TIME, message });
  await jsonl(f.piPath, [f.piHeader,
    entry('assistant', null, { role: 'assistant', content: [{ type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: '/tmp/a.png' } }] }),
    entry('tool', 'assistant', { role: 'toolResult', toolCallId: 'read-1', toolName: 'read', content: [{ type: 'text', text: 'ok' }], isError: false }),
  ]);
  const result = await f.read({ ...f.input, kind: 'pi', session: { kind: 'path', value: f.piPath } });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages[0].blocks, [
    { type: 'tool', id: 'read-1', name: 'read', target: '/tmp/a.png', status: 'done' },
    { type: 'image', path: '/tmp/a.png', toolId: 'read-1' },
  ]);
});

test('Codex exec turns a static view_image literal into an image block', async t => {
  const f = await fixture(t);
  const blocks = await codexExec(f, 'const r=await tools.view_image({path:"/tmp/a.png"}); text(tools.output(r));');
  assert.deepEqual(blocks, [
    { type: 'tool', id: 'exec-1', name: 'exec', target: '/tmp/a.png', status: 'done' },
    { type: 'image', path: '/tmp/a.png', toolId: 'exec-1' },
  ]);
});

test('Codex exec with only a concatenated view_image path stays without an image block', async t => {
  const f = await fixture(t);
  const blocks = await codexExec(f, 'for (const path of paths) { await tools.view_image({ path }); }\nawait tools.view_image({ path: "/tmp/" + name });');
  assert.deepEqual(blocks, [{ type: 'tool', id: 'exec-1', name: 'exec', target: '', status: 'done' }]);
});

test('Codex exec never presents a template-string interpolated path as a picture', async t => {
  const f = await fixture(t);
  const blocks = await codexExec(f, 'for (let i = 0; i < 3; i++) { await tools.view_image({path: `/tmp/review-${i}.png`}); }');
  assert.deepEqual(blocks, [{ type: 'tool', id: 'exec-1', name: 'exec', target: '', status: 'done' }]);
});

test('a Codex exec that reports a failed status keeps no image block', async t => {
  const f = await fixture(t);
  const blocks = await codexExec(f, 'await tools.view_image({path:"/tmp/a.png"});', 'failed');
  assert.deepEqual(blocks, [{ type: 'tool', id: 'exec-1', name: 'exec', target: '/tmp/a.png', status: 'error' }]);
});

test('one Codex exec shows at most eight pictures', async t => {
  const f = await fixture(t);
  const input = Array.from({ length: 9 }, (_, i) => `await tools.view_image({path:"/tmp/${i}.png"});`).join('\n');
  const images = (await codexExec(f, input)).filter(block => block.type === 'image');
  assert.deepEqual(images.map(image => image.path), Array.from({ length: 8 }, (_, i) => `/tmp/${i}.png`));
});

test('a Codex view_image function call becomes an image block', async t => {
  const f = await fixture(t);
  await jsonl(f.codexPath(), [f.codexHeader,
    { type: 'response_item', payload: { type: 'function_call', call_id: 'view-1', name: 'view_image', arguments: '{"path":"/tmp/b.PNG"}' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'view-1', output: 'attached' } },
  ]);
  const result = await f.read({ ...f.input, kind: 'codex' });
  assert.equal(result.source, 'native');
  assert.deepEqual(result.messages[0].blocks, [
    { type: 'tool', id: 'view-1', name: 'view_image', target: '/tmp/b.PNG', status: 'done' },
    { type: 'image', path: '/tmp/b.PNG', toolId: 'view-1' },
  ]);
});

test('one message reading the same picture twice keeps a single image block', async t => {  const f = await fixture(t);
  await jsonl(f.claudePath(), [
    f.claude('assistant', { uuid: 'a1', message: { id: 'a1', role: 'assistant', content: [
      { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/tmp/a.png' } },
      { type: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: '/tmp/a.png' } },
    ] } }),
    f.claude('user', { uuid: 'r1', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'read-1', content: 'ok' },
      { type: 'tool_result', tool_use_id: 'read-2', content: 'ok' },
    ] } }),
  ]);
  const result = await f.read(f.input);
  const images = result.messages[0].blocks.filter(block => block.type === 'image');
  assert.deepEqual(images, [{ type: 'image', path: '/tmp/a.png', toolId: 'read-1' }]);
});
