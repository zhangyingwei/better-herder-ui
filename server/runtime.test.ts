import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, chmod, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildRuntimeCommand, createEventParser, discoverRuntime, startRuntime, type RuntimeEvent, type RuntimeOptions } from './runtime.js';

const options = (cwd = tmpdir(), extra: Partial<RuntimeOptions> = {}): RuntimeOptions => ({
  runId: 'test-run', agentId: 'test-agent', kind: 'codex', cwd, prompt: 'hello', model: '', reasoning: '', contexts: [], ...extra,
});

test('command builder uses stdin, explicit session IDs and kind-specific flags', () => {
  const hostile = '$(touch /tmp/SHOULD_NOT_EXIST); `id`\n"hello"';
  const fresh = buildRuntimeCommand(options(tmpdir(), { prompt: hostile }));
  assert.equal(fresh.command, 'codex');
  assert.equal(fresh.input, hostile);
  assert.ok(!fresh.args.includes(hostile));
  assert.ok(fresh.args.includes('--json'));
  assert.ok(!fresh.args.includes('--last'));
  const id = 'c3c5627c-586e-4cc4-aef4-47db6e98d265';
  const resumed = buildRuntimeCommand(options(tmpdir(), { sessionId: id }));
  assert.deepEqual(fresh.args.slice(0, 3), ['exec', '--sandbox', 'workspace-write']);
  assert.deepEqual(resumed.args.slice(0, 5), ['exec', '--sandbox', 'workspace-write', 'resume', id]);
  assert.throws(() => buildRuntimeCommand(options(tmpdir(), { sessionId: '--last' })), /session|会话/i);
  assert.throws(() => buildRuntimeCommand(options(tmpdir(), { kind: 'claude', reasoning: 'minimal' })), /reason|推理/i);
  const claude = buildRuntimeCommand(options(tmpdir(), { kind: 'claude' }));
  assert.ok(claude.args.includes('stream-json'));
  assert.ok(claude.args.includes('--forward-subagent-text'));
  const pi = buildRuntimeCommand(options(tmpdir(), { kind: 'pi' }));
  assert.ok(pi.args.includes('json'));
  assert.ok(!pi.args.includes('--no-tools'));
  for (const kind of ['claude', 'codex', 'pi'] as const) {
    assert.ok(!buildRuntimeCommand(options(tmpdir(), { kind })).args.includes('--model'));
  }
});

test('OMP prints, resumes by id and never invents a session id', () => {
  const fresh = buildRuntimeCommand(options(tmpdir(), { kind: 'omp' }));
  assert.equal(fresh.command, 'omp');
  assert.deepEqual(fresh.args, ['--mode', 'json', '--print']);
  const id = '01a1f40e-f57b-76f5-8b43-c39786e416b8';
  const resumed = buildRuntimeCommand(options(tmpdir(), { kind: 'omp', sessionId: id }));
  assert.deepEqual(resumed.args, ['--mode', 'json', '--print', '--resume', id]);
  // OMP has no `--session-id`: a fresh run leaves the id to OMP and reads it from the stream.
  assert.ok(!resumed.args.includes('--session-id') && !fresh.args.includes('--session-id'));
  assert.throws(() => buildRuntimeCommand(options(tmpdir(), { kind: 'omp', sessionId: '--last' })), /session|会话/i);
  const configured = buildRuntimeCommand(options(tmpdir(), { kind: 'omp', model: 'magpie/deepseek/deepseek-flash', reasoning: 'high' }));
  assert.deepEqual(configured.args, ['--mode', 'json', '--print', '--model', 'magpie/deepseek/deepseek-flash', '--thinking', 'high']);
  assert.ok(!configured.args.includes('--offline'), 'OMP keeps its own configuration defaults');
  assert.ok(buildRuntimeCommand(options(tmpdir(), { kind: 'omp', reasoning: 'auto' })).args.includes('auto'));
  assert.throws(() => buildRuntimeCommand(options(tmpdir(), { kind: 'omp', reasoning: 'ultra' })), /推理/i);
});

test('Codex normalizes actual JSONL message, tool, reasoning and file shapes', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('codex', e => events.push(e));
  parser.push({ type: 'thread.started', thread_id: 'owned-session' });
  parser.push({ type: 'item.started', item: { id: 'cmd', type: 'command_execution', command: 'pwd', status: 'in_progress' } });
  parser.push({ type: 'item.completed', item: { id: 'cmd', type: 'command_execution', command: 'pwd', status: 'completed', exit_code: 0 } });
  parser.push({ type: 'item.completed', item: { id: 'thought', type: 'reasoning', text: 'Reported summary' } });
  parser.push({ type: 'item.completed', item: { id: 'files', type: 'file_change', status: 'completed', changes: [{ path: 'a.ts', kind: 'update', diff: '@@\n-old\n+new\n+another' }] } });
  parser.push({ type: 'item.completed', item: { id: 'msg', type: 'agent_message', text: '真实文本' } });
  parser.push({ type: 'turn.completed', usage: {} });
  assert.deepEqual(events.filter(e => e.type === 'tool').map(e => e.id), ['cmd', 'cmd']);
  assert.ok(events.some(e => e.type === 'text' && e.text === '真实文本'));
  assert.ok(events.some(e => e.type === 'thinking' && e.text === 'Reported summary'));
  assert.ok(events.some(e => e.type === 'file' && e.path === 'a.ts' && e.added === 2 && e.removed === 1 && e.applied));
  assert.equal(parser.completed, true);
  assert.ok(!events.some(e => e.type === 'done'));
});

test('Claude deduplicates streaming snapshots and routes child text to its own blocks', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('claude', e => events.push(e));
  const wire = (event: object, parent_tool_use_id: string | null = null) => parser.push({ type: 'stream_event', event, parent_tool_use_id });
  wire({ type: 'message_start', message: { id: 'main' } });
  wire({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello\u2028世界' } });
  parser.push({ type: 'assistant', message: { id: 'main', content: [{ type: 'text', text: 'hello\u2028世界' }] }, parent_tool_use_id: null });
  wire({ type: 'message_start', message: { id: 'child' } }, 'tool-child');
  wire({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'private child output' } }, 'tool-child');
  parser.push({ type: 'assistant', parent_tool_use_id: 'tool-child', message: { id: 'child', content: [{ type: 'text', text: 'private child output' }] } });
  parser.push({ type: 'result', subtype: 'success', is_error: false, result: 'hello\u2028世界' });
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'hello\u2028世界');
  const children = events.filter(e => e.type === 'subagent');
  assert.ok(children.some(e => e.id === 'tool-child' && JSON.stringify(e.blocks).includes('private child output')));
  assert.equal(parser.completed, true);
});

test('Claude async task and SendMessage aliases retain the original Agent tool identity', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('claude', e => events.push(e));
  parser.push({ type: 'assistant', message: { id: 'launch', content: [{ type: 'tool_use', id: 'original-agent-call', name: 'Agent', input: { description: 'Read-only check' } }] } });
  parser.push({ type: 'system', subtype: 'task_started', task_id: 'native-agent', tool_use_id: 'original-agent-call', description: 'Read-only check' });
  parser.push({ type: 'user', tool_use_result: { isAsync: true, status: 'async_launched', agentId: 'native-agent' }, message: { content: [{ type: 'tool_result', tool_use_id: 'original-agent-call' }] } });
  assert.ok(events.some(e => e.type === 'subagent' && e.id === 'original-agent-call' && e.status === 'running'));
  parser.push({ type: 'assistant', parent_tool_use_id: 'original-agent-call', agent_id: 'native-agent', message: { id: 'child-one', content: [{ type: 'text', text: 'first result' }] } });
  assert.ok(!events.some(e => e.type === 'subagent' && e.status === 'done'));
  parser.push({ type: 'system', subtype: 'task_progress', task_id: 'native-agent', tool_use_id: 'progress-read-call', description: 'Reading a file' });
  parser.push({ type: 'assistant', message: { id: 'send', content: [{ type: 'tool_use', id: 'send-call', name: 'SendMessage', input: {} }] } });
  parser.push({ type: 'system', subtype: 'task_started', task_id: 'native-agent', tool_use_id: 'send-call', description: 'Different task description' });
  parser.push({ type: 'user', tool_use_result: { success: true, resumedAgentId: 'native-agent' }, message: { content: [{ type: 'tool_result', tool_use_id: 'send-call' }] } });
  parser.push({ type: 'assistant', parent_tool_use_id: 'send-call', agent_id: 'native-agent', message: { id: 'child-two', content: [{ type: 'text', text: 'second result' }] } });
  parser.push({ type: 'system', subtype: 'task_notification', task_id: 'native-agent', tool_use_id: 'send-call', status: 'completed' });
  const children = events.filter(e => e.type === 'subagent');
  assert.deepEqual([...new Set(children.map(e => e.id))], ['original-agent-call']);
  assert.equal(children.at(-1)?.status, 'done');
  assert.ok(JSON.stringify(children.at(-1)?.blocks).includes('second result'));
});

test('Claude hides unresolved empty task placeholders without merging by name', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('claude', e => events.push(e));
  parser.push({ type: 'system', subtype: 'task_started', task_id: 'unrelated-task', tool_use_id: 'placeholder-call', description: 'Same name' });
  parser.push({ type: 'system', subtype: 'task_notification', task_id: 'unrelated-task', status: 'completed' });
  for (const id of ['real-one', 'real-two']) parser.push({ type: 'assistant', parent_tool_use_id: id, message: { id, content: [{ type: 'text', text: 'Same name' }] } });
  assert.deepEqual([...new Set(events.filter(e => e.type === 'subagent').map(e => e.id))], ['real-one', 'real-two']);
});

test('OMP reuses the Pi event stream and completes on its terminal agent_end', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('omp', e => events.push(e));
  parser.push({ type: 'session', version: 3, id: '01a1f40e-f57b-76f5-8b43-c39786e416b8' });
  parser.push({ type: 'agent_start' });
  parser.push({ type: 'turn_start' });
  parser.push({ type: 'message_start', message: { role: 'assistant', content: [] } });
  parser.push({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'OMP_' } });
  parser.push({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'OK' } });
  parser.push({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'OMP_OK' }], stopReason: 'stop' } });
  parser.push({ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'bash', args: { command: 'echo hi' } });
  parser.push({ type: 'tool_execution_end', toolCallId: 'call-1', toolName: 'bash', args: { command: 'echo hi' }, isError: false });
  // An intermediate agent_end must not complete the run: OMP may still continue the turn.
  parser.push({ type: 'agent_end', isTerminal: false });
  assert.equal(parser.completed, false);
  parser.push({ type: 'agent_end', isTerminal: true });
  assert.equal(parser.completed, true);
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'OMP_OK');
  assert.deepEqual(events.find(e => e.type === 'session'), { type: 'session', sessionId: '01a1f40e-f57b-76f5-8b43-c39786e416b8' });
  assert.deepEqual(events.filter(e => e.type === 'tool').map(e => [e.id, e.name, e.status]), [['call-1', 'bash', 'running'], ['call-1', 'bash', 'done']]);
  const aborted = createEventParser('omp', () => {});
  aborted.push({ type: 'agent_end', isTerminal: true, aborted: true });
  assert.equal(aborted.failed, true);
  const failed = createEventParser('omp', e => events.push(e));
  failed.push({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'provider authentication failed' } });
  assert.ok(events.some(e => e.type === 'error' && /authentication/.test(e.error)));
  assert.ok(!events.some(e => e.type === 'error' && e.error.startsWith('OMP')), 'the native error message is kept verbatim');
});

test('Pi delta and authoritative message are emitted once; error stop reason overrides exit zero', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('pi', e => events.push(e));
  parser.push({ type: 'session', id: 'own-pi' });
  parser.push({ type: 'message_start', message: { role: 'assistant', content: [] } });
  parser.push({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'pi text' } });
  parser.push({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'pi text' }], stopReason: 'stop' } });
  parser.push({ type: 'agent_settled', aborted: false });
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'pi text');
  assert.equal(parser.completed, true);
  const failed = createEventParser('pi', e => events.push(e));
  failed.push({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'provider authentication failed' } });
  failed.push({ type: 'agent_settled', aborted: false });
  assert.equal(failed.failed, true);
  assert.ok(events.some(e => e.type === 'error' && /authentication/.test(e.error)));
});

test('Claude streamed tool arguments correlate with results and expose actual file application', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('claude', e => events.push(e));
  const wire = (event: object) => parser.push({ type: 'stream_event', event });
  wire({ type: 'message_start', message: { id: 'edit-message' } });
  wire({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'edit-id', name: 'Edit', input: {} } });
  wire({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"src/' } });
  wire({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'index.ts"}' } });
  wire({ type: 'content_block_stop', index: 1 });
  parser.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit-id', content: 'Done' }] } });
  assert.deepEqual(events.filter(e => e.type === 'tool'), [
    { type: 'tool', id: 'edit-id', name: 'Edit', target: '', status: 'running' },
    { type: 'tool', id: 'edit-id', name: 'Edit', target: 'src/index.ts', status: 'running' },
    { type: 'tool', id: 'edit-id', name: 'Edit', target: 'src/index.ts', status: 'done' },
  ]);
  assert.ok(events.some(e => e.type === 'file' && e.path === 'src/index.ts' && e.applied));
  assert.ok(!events.some(e => e.type === 'file' && e.added !== undefined));
});

test('context files must exist inside the project and directories are rejected', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-context-'));
  try {
    await writeFile(join(cwd, 'readme.md'), 'context');
    const result = buildRuntimeCommand(options(cwd, { contexts: ['readme.md'] }));
    assert.match(result.input, /readme\.md/);
    assert.throws(() => buildRuntimeCommand(options(cwd, { contexts: ['../outside.md'] })), /ENOENT|项目内/);
    assert.throws(() => buildRuntimeCommand(options(cwd, { contexts: ['.'] })), /项目内/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

// These processes are protocol fixtures, never production replies. Live tests below use installed CLIs.
async function fixture(body: string, fn: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-runtime-test-'));
  const binary = join(cwd, 'codex');
  await writeFile(binary, `#!${process.execPath}\n${body}\n`);
  await chmod(binary, 0o700);
  const oldPath = process.env.PATH;
  process.env.PATH = `${cwd}:${oldPath ?? ''}`;
  try { await fn(cwd); } finally { process.env.PATH = oldPath; await rm(cwd, { recursive: true, force: true }); }
}

test('process framing preserves split UTF-8/Unicode separators and rejects malformed protocol', async () => {
  await fixture(`process.stdin.resume(); process.stdin.on('end', () => { const b = Buffer.from(JSON.stringify({type:'item.completed',item:{id:'x',type:'agent_message',text:'中\\u2028文'}})+'\\n'+JSON.stringify({type:'turn.completed'})+'\\n'); process.stdout.write(b.subarray(0,45)); setTimeout(() => process.stdout.end(b.subarray(45)), 20); });`, async cwd => {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(cwd), e => events.push(e)).done;
    assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), '中\u2028文');
    assert.equal(events.at(-1)?.type, 'done');
  });
  await fixture(`console.log('not JSON');`, async cwd => {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(cwd), e => events.push(e)).done;
    assert.ok(events.some(e => e.type === 'error' && /JSON|协议/i.test(e.error)));
    assert.ok(!events.some(e => e.type === 'done'));
  });
});

test('concurrent runs have separate stdin, parsers and output; no shell expansion', async () => {
  await fixture(`let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>setTimeout(()=>{console.log(JSON.stringify({type:'item.completed',item:{id:'x',type:'agent_message',text:s}}));console.log(JSON.stringify({type:'turn.completed'}));}, s.includes('first')?40:10));`, async cwd => {
    const a: RuntimeEvent[] = [], b: RuntimeEvent[] = [];
    const literal = `first $(touch ${join(cwd, 'INJECTED')}); \`id\``;
    await Promise.all([
      startRuntime(options(cwd, { runId: 'a', prompt: literal }), e => a.push(e)).done,
      startRuntime(options(cwd, { runId: 'b', prompt: 'second' }), e => b.push(e)).done,
    ]);
    assert.equal(a.filter(e => e.type === 'text').map(e => e.text).join(''), literal);
    assert.equal(b.filter(e => e.type === 'text').map(e => e.text).join(''), 'second');
    await assert.rejects(readFile(join(cwd, 'INJECTED')), /ENOENT/);
  });
});

test('stop terminates the owned process group including a SIGTERM-resistant child', { skip: process.platform === 'win32' }, async () => {
  await fixture(`import {spawn} from 'node:child_process'; import {writeFileSync} from 'node:fs'; const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'});writeFileSync('pids',JSON.stringify([process.pid,child.pid])); process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`, async cwd => {
    const events: RuntimeEvent[] = [];
    const handle = startRuntime(options(cwd), e => events.push(e));
    let pids: number[] = [];
    for (let i = 0; i < 100; i++) {
      try { pids = JSON.parse(await readFile(join(cwd, 'pids'), 'utf8')); break; } catch { await delay(20); }
    }
    assert.equal(pids.length, 2);
    await delay(100);
    handle.stop(); handle.stop();
    await Promise.race([handle.done, delay(5000).then(() => { throw new Error('stop did not terminate process'); })]);
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert.ok(!events.some(e => e.type === 'done' || e.type === 'text'));
  });
});

test('nonzero exits and missing executable produce useful error events', async () => {
  await fixture(`process.stderr.write('Provider login required');process.exit(7);`, async cwd => {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(cwd), e => events.push(e)).done;
    assert.ok(events.some(e => e.type === 'error' && /login required/.test(e.error) && /7/.test(e.error)));
  });
  const oldPath = process.env.PATH;
  process.env.PATH = '/nonexistent-better-herdr-test';
  try {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(), e => events.push(e)).done;
    assert.ok(events.some(e => e.type === 'error' && /codex/.test(e.error)));
  } finally { process.env.PATH = oldPath; }
});

test('wire failure terminates the owned process rather than abandoning a running CLI', async () => {
  await fixture(`console.log(JSON.stringify({type:'turn.failed',error:{message:'Quota exceeded'}}));setInterval(()=>{},1000);`, async cwd => {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(cwd), e => events.push(e)).done;
    assert.deepEqual(events, [{ type: 'error', error: 'Quota exceeded' }]);
  });
  await fixture(`console.log(JSON.stringify({type:'thread.started',thread_id:'fresh'}));`, async cwd => {
    const events: RuntimeEvent[] = [];
    await startRuntime(options(cwd), e => events.push(e)).done;
    assert.ok(events.some(e => e.type === 'error' && /完成事件/.test(e.error)));
  });
});

test('discovery keeps CLI default first and never controls Herdr sessions', async () => {
  const info = await discoverRuntime();
  assert.deepEqual(info.capabilities.map(c => c.kind).sort(), ['claude', 'codex', 'omp', 'pi']);
  for (const cap of info.capabilities) {
    assert.deepEqual(cap.models[0], { id: '', name: 'CLI 默认' });
    assert.equal(new Set(cap.models.map(m => m.id)).size, cap.models.length);
    assert.ok(cap.models.length <= 500);
    assert.equal(cap.reasoning[0], '');
  }
  assert.match(info.runtime.detail, /Herdr|herdr/);
});

test('local model discovery stays within each CLI, preserves configured models and excludes secrets', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-models-'));
  const keys = ['PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'ANTHROPIC_MODEL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const dirs = { codex: join(cwd, 'codex-home'), claude: join(cwd, 'claude-home'), pi: join(cwd, 'pi-home') };
  try {
    for (const dir of Object.values(dirs)) await mkdir(dir);
    await writeFile(join(dirs.codex, 'config.toml'), 'model = "codex-current"\n[provider]\nmodel = "not-top-level"\napi_key = "SECRET_SENTINEL"');
    await writeFile(join(dirs.codex, 'models_cache.json'), JSON.stringify({ identity: 'SECRET_SENTINEL', models: [
      { slug: 'codex-listed', display_name: 'Codex Listed', visibility: 'list', priority: 2 },
      { slug: 'codex-hidden', visibility: 'hide', priority: 1 },
      { slug: 'codex-current', visibility: 'list', priority: 3 },
      { slug: 'missing-visibility' },
    ] }));
    await writeFile(join(dirs.claude, 'settings.json'), JSON.stringify({ model: 'claude-current', env: { ANTHROPIC_AUTH_TOKEN: 'SECRET_SENTINEL' } }));
    await writeFile(join(dirs.pi, 'settings.json'), JSON.stringify({ defaultProvider: 'private', defaultModel: 'pi-current', apiKey: 'SECRET_SENTINEL' }));
    const help: Record<string, string> = {
      codex: '--json --skip-git-repo-check',
      claude: "stream-json --include-partial-messages --forward-subagent-text\n  --model <model>  Model alias (e.g. 'opus' or 'sonnet')\n  -n, --name Name",
      pi: '--mode --session-id --list-models',
    };
    const catalog = { models: [
      { slug: 'codex-catalog-hidden', visibility: 'hide', priority: 1 },
      { slug: 'codex-catalog', display_name: 'Codex Catalog', description: 'Latest workhorse', visibility: 'list', priority: 1 },
      { slug: 'codex-listed', display_name: 'From catalog', visibility: 'list', priority: 2 },
    ] };
    for (const kind of ['codex', 'claude', 'pi']) {
      const path = join(cwd, kind);
      const body = `if(process.argv.includes('--version')) console.log('fixture 1'); else if(process.argv.includes('debug') && process.argv.includes('models')) console.log(${JSON.stringify(JSON.stringify(catalog))}); else if(process.argv.includes('--list-models')) console.log('provider  model  context  max-out  thinking  images\\nprivate  pi-listed  100K  10K  yes  no\\nprivate  pi-current  100K  10K  yes  no'); else console.log(${JSON.stringify(help[kind])});`;
      await writeFile(path, `#!${process.execPath}\n${body}\n`); await chmod(path, 0o700);
    }
    // `omp models` is OMP's own catalog; `kind` filters non-chat rows and config.yml orders the default first.
    const ompCatalog = { models: [
      { provider: 'magpie', kind: 'chat', id: 'zcode/GLM-5.3', selector: 'magpie/zcode/GLM-5.3', name: 'GLM-5.3 · ZCode' },
      { provider: 'magpie', kind: 'embed', id: 'deepseek/embed', selector: 'magpie/deepseek/embed' },
      { provider: 'openai', kind: 'chat', id: 'gpt-6-sol', name: 'GPT-6-Sol' },
    ] };
    await writeFile(join(dirs.pi, 'config.yml'), 'modelRoles:\n  default: magpie/zcode/GLM-5.3\ncomposer:\n  shape: claude\n');
    await writeFile(join(cwd, 'omp'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('omp/18.22.0'); else if(process.argv.includes('models')) console.log(${JSON.stringify(JSON.stringify(ompCatalog))}); else console.log('--mode --model --thinking');\n`);
    await chmod(join(cwd, 'omp'), 0o700);
    process.env.PATH = `${cwd}:${previous.PATH ?? ''}`;
    process.env.CODEX_HOME = dirs.codex; process.env.CLAUDE_CONFIG_DIR = dirs.claude; process.env.PI_CODING_AGENT_DIR = dirs.pi;
    delete process.env.ANTHROPIC_MODEL;
    const info = await discoverRuntime();
    const ids = (kind: string) => info.capabilities.find(c => c.kind === kind)!.models.map(m => m.id);
    assert.deepEqual(ids('codex'), ['', 'codex-current', 'codex-catalog', 'codex-listed']);
    assert.equal(info.capabilities.find(c => c.kind === 'codex')!.models[2].description, 'Latest workhorse');
    assert.deepEqual(ids('claude'), ['', 'claude-current', 'opus', 'sonnet']);
    assert.deepEqual(ids('pi'), ['', 'private/pi-current', 'private/pi-listed']);
    assert.deepEqual(ids('omp'), ['', 'magpie/zcode/GLM-5.3', 'openai/gpt-6-sol']);
    assert.equal(info.capabilities.find(c => c.kind === 'omp')!.models[1].name, 'GLM-5.3 · ZCode');
    assert.ok(!JSON.stringify(info).includes('SECRET_SENTINEL'));
    // Broken optional model sources must not make an installed CLI unavailable.
    await writeFile(join(dirs.codex, 'config.toml'), '[provider]\nmodel="nested-only"');
    await writeFile(join(dirs.codex, 'models_cache.json'), '{broken JSON');
    await writeFile(join(dirs.claude, 'settings.json'), '{broken JSON');
    await writeFile(join(cwd, 'codex'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('fixture 1'); else if(process.argv.includes('debug')) process.exit(1); else console.log('--json --skip-git-repo-check');\n`);
    await writeFile(join(cwd, 'pi'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('fixture 1'); else if(process.argv.includes('--list-models')) process.exit(1); else console.log('--mode --session-id --list-models');\n`);
    const fallback = await discoverRuntime();
    assert.deepEqual(fallback.capabilities.find(c => c.kind === 'codex')!.models, [{ id: '', name: 'CLI 默认' }]);
    assert.deepEqual(fallback.capabilities.find(c => c.kind === 'claude')!.models.map(m => m.id), ['', 'opus', 'sonnet']);
    assert.deepEqual(fallback.capabilities.find(c => c.kind === 'pi')!.models, [{ id: '', name: 'CLI 默认' }]);
    assert.deepEqual(fallback.capabilities.find(c => c.kind === 'omp')!.models.map(m => m.id), ['', 'magpie/zcode/GLM-5.3', 'openai/gpt-6-sol']);
    assert.ok(fallback.capabilities.every(c => c.available));
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(cwd, { recursive: true, force: true });
  }
});

test('OMP retries a failed model catalog instead of pinning the CLI default', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-omp-retry-'));
  const keys = ['PATH', 'PI_CODING_AGENT_DIR'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const marker = join(cwd, 'attempts');
  try {
    await mkdir(join(cwd, 'pi-home'));
    // The first catalog read fails the way a startup-contention failure does; the second works.
    await writeFile(join(cwd, 'omp'), `#!${process.execPath}
const fs = require('node:fs');
const marker = ${JSON.stringify(marker)};
if (process.argv.includes('--version')) console.log('omp/18.22.0');
else if (process.argv.includes('models')) {
  const count = fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0;
  fs.writeFileSync(marker, String(count + 1));
  if (count === 0) { console.error('transient catalog failure'); process.exit(1); }
  console.log(${JSON.stringify(JSON.stringify({ models: [{ provider: 'magpie', kind: 'chat', id: 'deepseek/flash', selector: 'magpie/deepseek/flash', name: 'DeepSeek Flash' }] }))});
} else console.log('--mode --model --thinking');
`);
    await chmod(join(cwd, 'omp'), 0o700);
    process.env.PATH = `${cwd}:${previous.PATH ?? ''}`;
    process.env.PI_CODING_AGENT_DIR = join(cwd, 'pi-home');
    const info = await discoverRuntime();
    const omp = info.capabilities.find(c => c.kind === 'omp')!;
    assert.deepEqual(omp.models.map(model => model.id), ['', 'magpie/deepseek/flash'], 'the retry fills the picker');
    assert.equal(Number(await readFile(marker, 'utf8')), 2, 'the catalog is read exactly once more');
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(cwd, { recursive: true, force: true });
  }
});

test('Pi model discovery never offers providers that only this server process can see', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-pi-env-'));
  const keys = ['PATH', 'PI_CODING_AGENT_DIR', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    await writeFile(join(cwd, 'claude'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('fixture 1'); else console.log('stream-json --include-partial-messages --forward-subagent-text');\n`);
    await writeFile(join(cwd, 'codex'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('fixture 1'); else console.log('--json --skip-git-repo-check');\n`);
    // Mimics `pi --list-models`: credentials from the inherited environment add a provider
    // that a Pi TUI started by the Herdr daemon (which lacks them) can never select.
    const pi = `#!${process.execPath}
if (process.argv.includes('--version')) console.log('fixture 1');
else if (process.argv.includes('--list-models')) {
  console.log('provider  model  context  max-out  thinking  images');
  console.log('persistent  pi-model  100K  10K  yes  no');
  if (process.env.ANTHROPIC_AUTH_TOKEN) console.log('anthropic  claude-env-only  1M  128K  yes  yes');
} else console.log('--mode --session-id --list-models');
`;
    await writeFile(join(cwd, 'pi'), pi); await chmod(join(cwd, 'pi'), 0o700);
    process.env.PATH = `${cwd}:${previous.PATH ?? ''}`;
    process.env.ANTHROPIC_AUTH_TOKEN = 'inherited-by-the-server';
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';
    delete process.env.PI_CODING_AGENT_DIR;
    const info = await discoverRuntime();
    assert.deepEqual(info.capabilities.find(c => c.kind === 'pi')!.models.map(m => m.id), ['', 'persistent/pi-model']);
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(cwd, { recursive: true, force: true });
  }
});

test('Claude lists exactly the models its own /model picker offers', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-claude-picker-'));
  const dir = join(cwd, 'claude-home');
  const keys = ['PATH', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_MODEL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    await mkdir(dir);
    await writeFile(join(dir, 'settings.json'), JSON.stringify({
      model: 'group/smart-split[1m]',
      modelPicker: { options: [
        { model: 'group/smart-split[1m]', label: '难题给强模型，简单的给便宜模型 · routing group', description: 'via magpie' },
        { model: 'codex/gpt-6.1-sol', label: 'GPT-6.1-Sol · Codex', description: 'joinwenb@gmail.com · via magpie' },
        { model: 'not a model', label: 'invalid' },
        { label: 'missing model' },
      ] },
    }));
    // The picker wins over help-derived aliases; the CLI itself is otherwise unchanged.
    await writeFile(join(cwd, 'claude'), `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('fixture 1'); else console.log("stream-json --include-partial-messages --forward-subagent-text\\n  --model <model>  Model alias (e.g. 'opus' or 'sonnet')");\n`);
    await chmod(join(cwd, 'claude'), 0o700);
    process.env.PATH = `${cwd}:${previous.PATH ?? ''}`;
    process.env.CLAUDE_CONFIG_DIR = dir;
    delete process.env.ANTHROPIC_MODEL;
    const info = await discoverRuntime();
    const claude = info.capabilities.find(c => c.kind === 'claude')!;
    assert.deepEqual(claude.models, [
      { id: '', name: 'CLI 默认' },
      { id: 'group/smart-split[1m]', name: '难题给强模型，简单的给便宜模型 · routing group', description: 'via magpie' },
      { id: 'codex/gpt-6.1-sol', name: 'GPT-6.1-Sol · Codex', description: 'joinwenb@gmail.com · via magpie' },
    ]);
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(cwd, { recursive: true, force: true });
  }
});

test('real installed CLIs produce structured text in isolated temporary directories', { skip: process.env.BETTER_HERDR_LIVE !== '1', timeout: 180000 }, async t => {
  const { capabilities } = await discoverRuntime();
  for (const cap of capabilities.filter(c => c.available)) {
    await t.test(cap.kind, { timeout: 55000 }, async () => {
      const cwd = await mkdtemp(join(tmpdir(), `better-herdr-live-${cap.kind}-`));
      const events: RuntimeEvent[] = [];
      const handle = startRuntime(options(cwd, { kind: cap.kind, prompt: 'Reply with exactly BETTER_HERDR_LIVE_OK. Do not use any tools or access any files.' }), e => events.push(e));
      const timeout = setTimeout(() => handle.stop(), 45000);
      try {
        await handle.done;
        assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join('').trim(), 'BETTER_HERDR_LIVE_OK', JSON.stringify(events));
        assert.equal(events.at(-1)?.type, 'done', JSON.stringify(events));
      } finally { clearTimeout(timeout); handle.stop(); await rm(cwd, { recursive: true, force: true }); }
    });
  }
});

test('real Codex resume retains workspace-write for apply_patch in its isolated temporary directory', {
  skip: process.env.BETTER_HERDR_LIVE_CODEX_RESUME !== '1', timeout: 120000,
}, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'better-herdr-codex-resume-'));
  const marker = `BETTER_HERDR_RESUME_${crypto.randomUUID()}`;
  await writeFile(join(cwd, 'marker.txt'), `${marker}\n`);
  async function run(prompt: string, sessionId?: string) {
    const events: RuntimeEvent[] = [];
    const handle = startRuntime(options(cwd, { prompt, sessionId }), e => events.push(e));
    const timer = setTimeout(() => handle.stop(), 50000);
    try {
      await handle.done;
      assert.equal(events.at(-1)?.type, 'done', JSON.stringify(events));
      return events;
    } finally { clearTimeout(timer); handle.stop(); }
  }
  try {
    const first = await run('Read marker.txt with a read-only tool. Reply with only its exact contents. Do not modify or create any files.');
    assert.ok(first.some(e => e.type === 'text' && e.text.includes(marker)));
    const session = first.find(e => e.type === 'session');
    assert.ok(session?.type === 'session');
    const second = await run('Use the apply_patch tool to create resumed-write.txt in this temporary working directory. Its only content must be the exact marker read in the preceding turn followed by a newline. Only modify this temporary directory. Do not use shell redirection or another writing tool. After apply_patch succeeds reply with RESUME_WRITE_OK.', session.sessionId);
    assert.equal(await readFile(join(cwd, 'resumed-write.txt'), 'utf8'), `${marker}\n`);
    assert.ok(second.some(e => e.type === 'file' && e.path.endsWith('resumed-write.txt') && e.applied), JSON.stringify(second));
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('Claude shows a confirmed asynchronous child before its first content arrives', () => {
  const events: RuntimeEvent[] = [];
  const parser = createEventParser('claude', e => events.push(e));
  parser.push({ type: 'assistant', message: { id: 'parent-message', content: [{ type: 'tool_use', id: 'agent-call', name: 'Agent', input: { description: 'Confirmed child' } }] } });
  parser.push({ type: 'user', tool_use_result: { agentId: 'native-child', isAsync: true, status: 'async_launched' }, message: { content: [{ type: 'tool_result', tool_use_id: 'agent-call', content: 'Launched' }] } });
  const child = events.find(e => e.type === 'subagent');
  assert.ok(child && child.type === 'subagent');
  assert.equal(child.id, 'agent-call'); assert.equal(child.status, 'running'); assert.deepEqual(child.blocks, []);
});
