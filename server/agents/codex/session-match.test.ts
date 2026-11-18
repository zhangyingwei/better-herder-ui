import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '../../../shared/types.js';
import { codexScreenCandidate, displayedFirstExchange, displayedPrompts, matchCodexScreen, normalizeDisplay } from './session-match.js';

const message = (id: string, role: 'user' | 'assistant', text: string): Message => ({
  id, agentId: 'w3K:p5', panelId: 'w3K:t5', role, createdAt: '',
  blocks: [{ type: 'text', text }],
});

const screen = (answer: string) => [
  '  >_ OpenAI Codex (v0.169.0)',
  '     ~/Developer/better-herder-ui',
  '',
  '› 问我一个问题',
  '',
  `• ${answer}`,
  '',
  '  Worked for 7s • 22:27',
  '',
].join('\n');

test('a hard-wrapped short answer matches its rollout by first exchange', () => {
  const answer = '你现在最想解决、却一直没抽出时间处理的一件事是什\n  么？';
  const candidate = codexScreenCandidate('/tmp/new.jsonl', [
    message('u1', 'user', '问我一个问题'),
    message('a1', 'assistant', '你现在最想解决、却一直没抽出时间处理的一件事是什么？'),
  ]);
  assert.ok(candidate);
  assert.equal(matchCodexScreen(screen(answer), [candidate]), '/tmp/new.jsonl');
  assert.deepEqual(displayedFirstExchange(screen(answer)), {
    user: ' 问我一个问题\n',
    assistant: ` ${answer}\n`,
  });
});

test('a long answer still matches when the TUI wraps it differently', () => {
  const answer = '这个问题需要先把工作台里的会话身份和 Codex 自己的线程身份分开处理，然后用屏幕上真正显示的回答做唯一匹配，避免同目录多个线程互相串线。'.repeat(2);
  const candidate = codexScreenCandidate('/tmp/long.jsonl', [
    message('u1', 'user', '分析一下'),
    message('a1', 'assistant', answer),
  ]);
  assert.ok(candidate);
  assert.equal(matchCodexScreen(screen(answer.replace(/.{20}/g, '$&\n  ')), [candidate]), '/tmp/long.jsonl');
});

test('two candidates that could explain the screen stay ambiguous', () => {
  const messages = [message('u1', 'user', '问我一个问题'), message('a1', 'assistant', '你现在最想解决、却一直没抽出时间处理的一件事是什么？')];
  const first = codexScreenCandidate('/tmp/a.jsonl', messages);
  const second = codexScreenCandidate('/tmp/b.jsonl', messages);
  assert.ok(first && second);
  assert.equal(matchCodexScreen(screen('你现在最想解决、却一直没抽出时间处理的一件事是什么？'), [first, second]), null);
});

test('a candidate shown by another same-cwd pane is not claimed twice', () => {
  const candidate = codexScreenCandidate('/tmp/a.jsonl', [
    message('u1', 'user', '问我一个问题'),
    message('a1', 'assistant', '你现在最想解决、却一直没抽出时间处理的一件事是什么？'),
  ]);
  assert.ok(candidate);
  const own = screen('你现在最想解决、却一直没抽出时间处理的一件事是什么？');
  assert.equal(matchCodexScreen(own, [candidate], [own]), null);
  assert.equal(matchCodexScreen(own, [candidate], [screen('另一个回答')]), '/tmp/a.jsonl');
});


test('a scrolled conversation matches a unique long prompt without the header', () => {
  const prompt = '帮我对整个系统和文档，做一下完整的审计，重点看功能完整性和设计缺陷';
  const first = codexScreenCandidate('/tmp/a.jsonl', [
    message('u1', 'user', prompt),
    message('a1', 'assistant', '第一段回答'),
    message('u2', 'user', '继续'),
  ]);
  const second = codexScreenCandidate('/tmp/b.jsonl', [
    message('u1', 'user', '另一个完全不同的问题'),
    message('a1', 'assistant', '另一种回答'),
  ]);
  assert.ok(first && second);
  const scrolled = ['older output', '', `› ${prompt}`, '', '• 正在检查', ''].join('\n');
  assert.deepEqual(displayedPrompts(scrolled), [prompt]);
  assert.equal(matchCodexScreen(scrolled, [first, second]), '/tmp/a.jsonl');
});


test('a Codex-collapsed long prompt still matches by its unique prefix', () => {
  const prompt = '帮我对整个系统和文档，做一下完整的审计，审计需要关注： 1. 功能的完整性 2. 是否有过渡设计 3. 是否有缺陷';
  const first = codexScreenCandidate('/tmp/a.jsonl', [
    message('u1', 'user', prompt),
    message('a1', 'assistant', '第一段回答'),
  ]);
  const second = codexScreenCandidate('/tmp/b.jsonl', [
    message('u1', 'user', '另一个完全不同的问题'),
    message('a1', 'assistant', '另一种回答'),
  ]);
  assert.ok(first && second);
  const collapsed = `› ${prompt.slice(0, 30)}…\n\n• 正在处理\n`;
  assert.equal(matchCodexScreen(collapsed, [first, second]), '/tmp/a.jsonl');

  // A prefix shared by two rollouts is not enough to choose either.
  const clone = codexScreenCandidate('/tmp/c.jsonl', [
    message('u1', 'user', `${prompt}（副本）`),
    message('a1', 'assistant', '第三段回答'),
  ]);
  assert.ok(clone);
  assert.equal(matchCodexScreen(collapsed, [first, clone]), null);
});

test('a prompt shared by two candidates stays ambiguous, and a short prompt is ignored', () => {
  const prompt = '帮我对整个系统和文档，做一下完整的审计';
  const a = codexScreenCandidate('/tmp/a.jsonl', [message('u1', 'user', prompt), message('a1', 'assistant', '回答')]);
  const b = codexScreenCandidate('/tmp/b.jsonl', [message('u1', 'user', prompt), message('a1', 'assistant', '回答')]);
  assert.ok(a && b);
  assert.equal(matchCodexScreen(`› ${prompt}\n\n• 正在处理\n`, [a, b]), null);
  const short = codexScreenCandidate('/tmp/short.jsonl', [message('u1', 'user', '继续'), message('a1', 'assistant', '好')]);
  assert.ok(short);
  assert.equal(matchCodexScreen(short ? '› 继续\n\n• 处理中\n' : '', [short]), null);
});

test('synthetic context is ignored when building the first exchange', () => {
  const candidate = codexScreenCandidate('/tmp/real.jsonl', [
    message('u1', 'user', '问我一个问题'),
    message('a1', 'assistant', '你现在最想解决、却一直没抽出时间处理的一件事是什么？'),
  ]);
  assert.ok(candidate);
  assert.equal(candidate.firstUser, '问我一个问题');
  assert.equal(normalizeDisplay(candidate.firstAssistant), normalizeDisplay('你现在最想解决、却一直没抽出时间处理的一件事是什么？'));
});
