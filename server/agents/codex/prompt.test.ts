import assert from 'node:assert/strict';
import test from 'node:test';
import {
  codexIsNoise,
  codexNativePromptStates,
  codexNativePrompts,
  codexPendingNativePrompts,
  codexPromptCallIds,
  codexQueueFooter,
  codexScreenShowsPrompt,
  codexTerminalPrompt,
  codexWorkingLine,
  isCodexPromptCall,
} from './prompt.js';

// The two questions below are the payload of rollout
// 2026-11-16T10-35-38-01a1e235-c920-7240-9781-e78039d42362.jsonl, call
// call_a193d832b383419f9f0b9b3dd037a4af (function_call + item_completed).
const realQuestions = {
  questions: [
    { title: '你最明显感到的卡顿是哪一种？我会继续检查共用链路，这个信息能帮助确定优化优先级。', options: ['打字后文字出现慢', '连续输出或滚动不流畅', '切换进终端时加载慢', '以上几种都明显'] },
    { title: '卡顿主要发生在哪种访问方式？', options: ['电脑本机浏览器', '手机通过局域网访问', '电脑和手机都卡', '远程网络访问'] },
  ],
};
const realCallId = 'call_a193d832b383419f9f0b9b3dd037a4af';
const functionCall = {
  timestamp: '2026-11-16T02:54:00.546Z',
  type: 'response_item',
  payload: {
    type: 'function_call',
    status: 'completed',
    id: 'fc_0ea7d4921bfc54a5016afa7045755087d08a7bc8d509cd0929',
    name: 'request_user_input_async',
    arguments: JSON.stringify(realQuestions),
    call_id: realCallId,
  },
};
const itemCompleted = {
  timestamp: '2026-11-16T02:54:00.548Z',
  type: 'event_msg',
  payload: {
    type: 'item_completed',
    item: { type: 'AgentMessage', id: realCallId, content: [{ type: 'Text', text: 'question text' }], questions: realQuestions.questions },
  },
};
const acceptedOutput = {
  timestamp: '2026-11-16T02:54:00.618Z',
  type: 'response_item',
  payload: { type: 'function_call_output', call_id: realCallId, output: '{"accepted":true}' },
};

const approvalScreen = [
  '  [ ! ] Action Required',
  '',
  '  Reason: Run the test suite to verify the adapter.',
  '',
  '  Command: npm test',
  '',
  '  › 1. Yes, proceed (y)',
  "    2. Yes, and don't ask again for this command (p)",
  '    3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel',
].join('\n');

const queueFooterScreen = [
  '• Working (20m 30s • esc to interrupt)',
  '',
  '• Queued follow-up inputs',
  '  ? 1 question',
  '    ⇧← to answer',
  '',
  '» Ask Codex to do anything',
].join('\n');

test('native question call becomes one exact question prompt, deduped with its AgentMessage row', () => {
  const prompts = codexNativePrompts([functionCall, itemCompleted, acceptedOutput]);
  assert.equal(prompts.length, 1, 'the function call and item_completed are one prompt');
  const [prompt] = prompts;
  assert.equal(prompt.id, realCallId, 'identity is the call id');
  assert.equal(prompt.kind, 'question');
  assert.equal(prompt.source, 'native');
  assert.equal(prompt.confidence, 'exact');
  assert.equal(prompt.allowCancel, true);
  assert.equal(prompt.title, 'Codex 提问', 'multiple questions get the shared title');
  assert.equal(prompt.questions.length, 2);
  assert.equal(prompt.questions[0].question, realQuestions.questions[0].title);
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), realQuestions.questions[0].options);
  assert.equal(prompt.questions[0].custom, true, 'the tool schema always allows free text');
  assert.equal(isCodexPromptCall('request_user_input_async'), true);
  assert.equal(isCodexPromptCall('exec'), false, 'exec stays a tool row');
  assert.deepEqual([...codexPromptCallIds([functionCall, itemCompleted, acceptedOutput])], [realCallId]);
});

test('event row first and function call second still yield one prompt', () => {
  const prompts = codexNativePrompts([itemCompleted, functionCall]);
  assert.equal(prompts.length, 1, 'order of the two native traces must not duplicate the card');
  assert.equal(prompts[0].id, realCallId);
});

test('custom_tool_call input and free-text-only questions are parsed', () => {
  const prompts = codexNativePrompts([
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'request_user_input_async', call_id: 'call_custom', input: JSON.stringify({ questions: [{ title: '自由回答', options: ['第一个答案'] }, { title: '没有选项的问题' }] }) } },
  ]);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].id, 'call_custom');
  assert.equal(prompts[0].questions.length, 2);
  assert.deepEqual(prompts[0].questions[1].options, [], 'free-text-only question has no options');
  assert.equal(prompts[0].questions[1].custom, true);
});

test('an accepted-only tool result is not proof that the question was answered', () => {
  const states = codexNativePromptStates([functionCall, acceptedOutput]);
  assert.equal(states.length, 1);
  assert.equal(states[0].status, 'expired', 'without live evidence the printed question stays history');
  assert.equal(states[0].evidence.nativeResultSeen, false);
  assert.equal(codexPendingNativePrompts([functionCall, acceptedOutput]).length, 0);
});

test('a blocked agent or a matching fixed screen keeps the latest question pending', () => {
  const blocked = codexNativePromptStates([functionCall, acceptedOutput], { agentStatus: 'queued' });
  assert.equal(blocked[0].status, 'pending');
  assert.equal(blocked[0].evidence.agentWaiting, true);

  const screen = [
    '• Working (1m 02s • esc to interrupt)',
    'Question 1/2',
    '你最明显感到的卡顿是哪一种？我会继续检查共用链路，这个信息能帮助确定优化优先级。',
    '› 1. 打字后文字出现慢',
    '  2. 连续输出或滚动不流畅',
  ].join('\n');
  const shown = codexNativePromptStates([functionCall, acceptedOutput], { agentStatus: 'running', screen });
  assert.equal(shown[0].status, 'pending', 'the screen still shows the question');
  assert.equal(shown[0].evidence.screenSeen, true);
  assert.equal(codexScreenShowsPrompt(screen, shown[0].prompt), true);
  assert.equal(codexScreenShowsPrompt('• Working (1s • esc to interrupt)', shown[0].prompt), false);
});

test('a visible terminal approval supersedes an older native question', () => {
  const states = codexNativePromptStates([functionCall, acceptedOutput], { agentStatus: 'queued', screen: approvalScreen });
  assert.equal(states[0].status, 'expired', 'the approval on screen is the interaction being waited on');
});

test('a later native question supersedes an older one', () => {
  const later = {
    type: 'response_item',
    payload: { type: 'function_call', name: 'request_user_input_async', call_id: 'call_later', arguments: JSON.stringify({ questions: [{ title: '第二个问题', options: ['A'] }] }) },
  };
  const states = codexNativePromptStates([functionCall, later], { agentStatus: 'queued' });
  assert.equal(states[0].status, 'expired', 'the superseded question must not resurface');
  assert.equal(states[1].status, 'pending');
});

test('an explicit answer payload marks the question answered', () => {
  const answered = {
    type: 'response_item',
    payload: { type: 'function_call_output', call_id: realCallId, output: JSON.stringify({ answers: [['打字后文字出现慢'], ['电脑本机浏览器']] }) },
  };
  const states = codexNativePromptStates([functionCall, answered], { agentStatus: 'queued' });
  assert.equal(states[0].status, 'answered');
  assert.equal(states[0].evidence.nativeResultSeen, true);
});

test('Action Required approval screen is parsed into reason, command, options and keys', () => {
  const prompt = codexTerminalPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'the golden approval screen must parse');
  assert.equal(prompt.kind, 'approval');
  assert.equal(prompt.source, 'terminal');
  assert.equal(prompt.confidence, 'parsed');
  assert.equal(prompt.title, 'Codex 请求执行命令');
  assert.match(prompt.context.reason ?? '', /Run the test suite/);
  assert.equal(prompt.context.command, 'npm test');
  assert.equal(prompt.questions.length, 1);
  assert.equal(prompt.questions[0].options.length, 3);
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), [
    'Yes, proceed (y)',
    "Yes, and don't ask again for this command (p)",
    'No, and tell Codex what to do differently (esc)',
  ]);
  assert.deepEqual(prompt.questions[0].options.map(option => option.key), ['y', 'p', 'esc']);
  assert.equal(prompt.allowCancel, true);
  assert.match(prompt.questions[0].question, /Run the test suite/);
});

test('approval ids are stable for the same screen and change with the command', () => {
  const first = codexTerminalPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
  const second = codexTerminalPrompt(approvalScreen, { agentStatus: 'queued', inputReady: false });
  assert.equal(first?.id, second?.id, 're-reading the same screen keeps one identity');
  const changed = codexTerminalPrompt(approvalScreen.replace('npm test', 'npm run build'), { agentStatus: 'queued', inputReady: false });
  assert.notEqual(first?.id, changed?.id, 'a different command is a different approval');
});

test('a boxed approval with a $ command line still yields a non-empty command', () => {
  const screen = [
    '│ [ ! ] Action Required            │',
    '│ Reason: Inspect the diff         │',
    '│ $ git diff HEAD                  │',
    '│ › 1. Yes, proceed (y)            │',
    '│   2. No (esc)                    │',
    '│ Press enter to confirm           │',
  ].join('\n');
  const prompt = codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'boxed approval screens are the real TUI frame');
  assert.equal(prompt.context.reason, 'Inspect the diff');
  assert.equal(prompt.context.command, 'git diff HEAD');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), ['Yes, proceed (y)', 'No (esc)']);
  assert.deepEqual(prompt.questions[0].options.map(option => option.key), ['y', 'esc']);
  assert.equal(prompt.allowCancel, true);
});

// Real screen captured from Codex 0.165.0 (pane w3S:p1, agent_status blocked),
// `.weeco/materials/codex-approval-screen.txt`. "Action Required" is only in the
// Herdr terminal title; the body starts with the command question.
const realApprovalScreen = [
  '  └ alt-svc: h3=":443"; ma=86400',
  '',
  '         0 --:--:--  0:00:15 --:--:--     0',
  '    + 14 lines (⌃t to expand)',
  '',
  '• 已运行 curl -I https://example.com，返回 HTTP/2 200，退出码 0。',
  '',
  '  首次沙箱执行失败后发起了审批；收到批准后完成执行，我没有自行批准。',
  '',
  '  Worked for 4m 36s • 18:37',
  '',
  '',
  '› 请再运行 curl -I https://example.org ，如果需要审批就停在审批界面。',
  '',
  '',
  '• 我会运行命令；如需审批，就停在审批界面。',
  '',
  '• Exited (status 7) curl -I https://example.org',
  '  └                                  Dload  Upload   Total   Spent    Left  Speed',
  '',
  '    curl: (7) Failed to connect to 127.0.0.1 port 6152 after 0 ms: Couldn\'t connect to server',
  '    + 1 line (⌃t to expand)',
  '',
  '• Running curl -I https://example.org',
  '',
  '',
  '  Would you like to run the following command?',
  '',
  '  Environment: local',
  '',
  '  Reason: 沙箱内无法连接代理 127.0.0.1:6152，是否允许在沙箱外运行 curl -I https://example.org？',
  '',
  '  $ curl -I https://example.org',
  '',
  '',
  '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for commands that start with `curl -I https://example.org` (p)",
  '  3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel',
].join('\n');

test('the real Codex 0.165 approval screen parses reason, command and shortcut labels', () => {
  const prompt = codexTerminalPrompt(realApprovalScreen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'the captured approval screen must parse');
  assert.equal(prompt.kind, 'approval');
  assert.equal(prompt.source, 'terminal');
  assert.equal(prompt.confidence, 'parsed');
  assert.equal(prompt.title, 'Codex 请求执行命令');
  assert.equal(prompt.context.reason, '沙箱内无法连接代理 127.0.0.1:6152，是否允许在沙箱外运行 curl -I https://example.org？');
  assert.equal(prompt.context.command, 'curl -I https://example.org', 'the $ prompt marker is not part of the command');
  assert.equal(prompt.questions.length, 1);
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), [
    'Yes, proceed (y)',
    "Yes, and don't ask again for commands that start with `curl -I https://example.org` (p)",
    'No, and tell Codex what to do differently (esc)',
  ]);
  assert.deepEqual(prompt.questions[0].options.map(option => option.key), ['y', 'p', 'esc']);
  assert.equal(prompt.allowCancel, true);
  assert.equal(codexIsNoise(realApprovalScreen), false, 'the approval must never be treated as status noise');
});

test('a narrow pane wraps the approval body and options without truncating them', () => {
  // Captured from the live fixture pane at its narrower width: the header sits 16 lines
  // above the bottom and every option label wraps mid-word.
  const screen = [
    '  Would you like to run the following command?',
    '',
    '  Environment: local',
    '',
    '  Reason: 沙箱内无法连接代理 127.0.0.1:6152，是否',
    '允许在沙箱外运行 curl -I https://example.net？',
    '',
    '  $ curl -I https://example.net',
    '',
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that st",
    'art with `curl -I https://example.net` (p)',
    '  3. No, and tell Codex what to do differently (es',
    'c)',
    '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');
  const prompt = codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'wrapped rows still describe the live approval');
  assert.equal(prompt.context.reason, '沙箱内无法连接代理 127.0.0.1:6152，是否允许在沙箱外运行 curl -I https://example.net？',
    'a hard-wrapped reason is rejoined without an inserted space');
  assert.equal(prompt.context.command, 'curl -I https://example.net');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), [
    'Yes, proceed (y)',
    "Yes, and don't ask again for commands that start with `curl -I https://example.net` (p)",
    'No, and tell Codex what to do differently (esc)',
  ]);
  assert.deepEqual(prompt.questions[0].options.map(option => option.key), ['y', 'p', 'esc']);
});

test('word-wrapped option labels keep the space the terminal dropped', () => {
  const screen = [
    'Would you like to run the following command?',
    'Environment: local',
    'Reason: 只读确认一次性诊断进程已退出。',
    '$ herdr pane process-info w3N:p4',
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that",
    '     start with `herdr pane process-info w3N:p4`',
    '     (p)',
    '  3. No, and tell Codex what to do differently',
    '     (esc)',
    '',
    'Press enter to confirm or esc to cancel',
  ].join('\n');
  const prompt = codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'word-wrapped rows parse');
  assert.deepEqual(prompt.questions[0].options.map(option => option.label), [
    'Yes, proceed (y)',
    "Yes, and don't ask again for commands that start with `herdr pane process-info w3N:p4` (p)",
    'No, and tell Codex what to do differently (esc)',
  ]);
  assert.deepEqual(prompt.questions[0].options.map(option => option.key), ['y', 'p', 'esc']);
});

test('a wrapped multi-line reason is joined and environment lines stay out of the command', () => {
  const screen = [
    'Would you like to run the following command?',
    'Environment: local',
    'Reason: 第一次尝试无法连接代理，',
    '  因此需要在沙箱外执行该命令。',
    '$ curl -I https://example.org',
    '› 1. Yes, proceed (y)',
    '  2. No, and tell Codex what to do differently (esc)',
    'Press enter to confirm or esc to cancel',
  ].join('\n');
  const prompt = codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false });
  assert.ok(prompt, 'the wrapped-reason screen must parse');
  assert.equal(prompt.context.reason, '第一次尝试无法连接代理，因此需要在沙箱外执行该命令。', 'the wrapped Chinese reason is rejoined without a space');
  assert.equal(prompt.context.command, 'curl -I https://example.org');
});

test('a stale approval header does not absorb a later numbered list', () => {
  const staleHeader = [
    'Would you like to run the following command?',
    'Reason: old approval',
    '$ curl -I https://example.org',
    '› 1. Yes, proceed (y)',
    '  2. No, and tell Codex what to do differently (esc)',
    'Press enter to confirm or esc to cancel',
  ];
  const laterMenu = [
    'Pick a model',
    '› 1. GPT-6',
    '  2. Claude',
    '  3. Something else',
  ];
  const screen = [...staleHeader, '', ...Array.from({ length: 12 }, (_, index) => `old output ${index}`), '', ...laterMenu].join('\n');
  assert.equal(codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false }), null,
    'a header far above the live menu is stale');
});

test('a markdown numbered list without a selected row is not an approval', () => {
  const screen = [
    'Would you like to run the following command?',
    'Reason: old approval',
    '1. 先读取日志',
    '2. 再修复解析',
  ].join('\n');
  assert.equal(codexTerminalPrompt(screen, { agentStatus: 'queued', inputReady: false }), null);
});

test('queue footer and working line are noise, never a prompt', () => {
  assert.equal(codexQueueFooter(queueFooterScreen), true);
  assert.equal(codexIsNoise(queueFooterScreen), true);
  assert.equal(codexTerminalPrompt(queueFooterScreen, { agentStatus: 'queued', inputReady: true }), null);
  assert.equal(codexWorkingLine('• Working (20m 30s • esc to interrupt)'), true);
  assert.equal(codexIsNoise('• Working (20m 30s • esc to interrupt)'), true);
  assert.equal(codexIsNoise(approvalScreen), false, 'a real approval screen is not noise');
});

test('unknown, empty and malformed input returns null or an empty list without throwing', () => {
  assert.equal(codexTerminalPrompt('', { agentStatus: 'queued', inputReady: false }), null);
  assert.equal(codexTerminalPrompt('› 1. Yes\n2. No', { agentStatus: 'queued', inputReady: false }), null, 'options without Action Required are not an approval');
  assert.equal(codexTerminalPrompt('Action Required\n\nnothing else', { agentStatus: 'queued', inputReady: false }), null);
  assert.deepEqual(codexNativePrompts([null, 1, 'x', {}, { type: 'response_item', payload: null }]), []);
  assert.deepEqual(codexNativePrompts([]), []);
  assert.equal(codexIsNoise(''), false);
});
