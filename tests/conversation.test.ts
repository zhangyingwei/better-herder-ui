import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { build } from 'esbuild';
import type { Plugin } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium, webkit } from 'playwright';
import type { Page } from 'playwright';
import type { ConversationProps } from '../src/components/Conversation.js';
import type { AgentCapability, AgentPrompt, AnswerRequest, SlashCommand } from '../shared/types.js';

/** The answer route's V2 identity fields ride on `AnswerRequest` before the shared type catches up. */
type AnswerPayload = AnswerRequest & { contentKey?: string; questionIndex?: number };

const filename = fileURLToPath(new URL('../src/components/Conversation.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function props(patch: Partial<ConversationProps> = {}): ConversationProps {
  return {
    agent: { id: 'a', panelId: 'p', parentAgentId: null, kind: 'codex', name: 'Codex', status: 'idle', model: 'model-a', reasoning: 'high' },
    project: { id: 'p1', name: 'demo', path: '/tmp/demo', createdAt: '' },
    messages: [], runs: [], draft: { text: '', contexts: [] }, connected: true, keepKeyboardOpen: true,
    onDraft: () => {}, onSend: async () => {}, onUploadFile: async () => '/tmp/image.png', onStop: async () => {}, onRetry: async () => {},
    onAnswer: async () => ({ ok: true as const, outcome: 'delivered' as const, requestId: 'fixture' }),
    pending: [], onPendingSend: async () => {}, onPendingReconcile: async () => {}, onPendingDiscard: async () => {}, onPendingSubmit: async () => {}, onPendingClear: async () => {}, onPendingClearResend: async () => {}, onPendingSubmitResend: async () => {},
    onConfigure: async () => {}, onCancelConfig: async () => {}, onOpenFile: () => {}, onOpenBackgroundTask: () => {}, backgroundTasks: [], searchFiles: async () => [], listProjectFiles: async () => [],
    suggestionsDismissed: false, onDismissSuggestions: () => {}, ...patch,
  };
}

function render(patch: Partial<ConversationProps> = {}) {
  assert.equal(typeof compiled.exports.Conversation, 'function', 'Conversation must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.Conversation, props(patch)));
}

test('Markdown renders code and emphasis while blocking executable HTML and URLs', () => {
  const html = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
    { type: 'text', text: '**safe**\n\n```ts\nconst x = 1;\n```\n\n<script>alert(1)</script>\n\n[bad](javascript:alert%281%29)\n\n[good](https://example.com)' },
  ] }] });
  assert.match(html, /<strong>safe<\/strong>/);
  assert.match(html, /<pre><code class="language-ts">/);
  assert.doesNotMatch(html, /<script|href="javascript:|onclick=/i);
  assert.match(html, /rel="noopener noreferrer"/);
});

test('only the selected agent messages and runs are rendered', () => {
  const html = render({ messages: [{ id: 'other', agentId: 'b', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'OTHER_AGENT_SECRET' }] }] });
  assert.doesNotMatch(html, /OTHER_AGENT_SECRET/);
  assert.match(html, /从这里开始/);
});

test('Pi trust is one confirmation choice, never a terminal card', () => {
  const questions = [{ header: 'Pi', question: 'Pi 需要信任这个项目目录才能开始', options: [{ label: '信任此目录', description: '与 Pi 菜单中的 Trust 相同' }] }];
  const prompt: AgentPrompt = {
    id: 'pi-trust-screen', kind: 'trust', title: 'Pi 需要信任这个项目目录', questions, allowCancel: false, source: 'terminal', confidence: 'parsed',
  };
  const html = render({
    agent: {
      id: 'a', panelId: 'p', parentAgentId: null, kind: 'pi', name: 'Pi', status: 'idle', model: '', reasoning: '',
      inputReady: false, readOnlyReason: 'Pi 正在等待目录信任确认。',
      // The wire id stays for old answer routes, but the card shape comes from the prompt.
      pendingInput: { callId: 'pi-trust', kind: 'trust', questions, prompt },
    },
  });
  assert.match(html, /cv-pending-trust/, 'the card is the trust shape');
  assert.match(html, /Pi 需要信任这个项目目录/);
  assert.match(html, /信任此目录/);
  assert.doesNotMatch(html, /发送回答/, 'a trust menu never accepts free text');
  assert.doesNotMatch(html, /cv-terminal-heading/);
});

test('empty and unavailable composers cannot send, offline keeps the draft and can queue', () => {
  assert.match(render(), /aria-label="发送消息"[^>]*disabled/);
  const offline = render({ draft: { text: 'hello', contexts: [] }, connected: false });
  assert.doesNotMatch(offline, /aria-label="发送消息"[^>]*disabled/, 'offline text must be queueable');
  assert.match(offline, /连接已断开，草稿会保留。/);
  assert.match(render({ draft: { text: 'hello', contexts: [] }, capability: { kind: 'codex', name: 'Codex', available: false, reason: '未配置', models: [], reasoning: [], commands: [], supportsSubagents: false } }), /aria-label="发送消息"[^>]*disabled/);
  assert.doesNotMatch(render({ draft: { text: 'hello', contexts: [] } }), /aria-label="发送消息"[^>]*disabled/);
});

test('the config picker follows capabilities and draft contexts can be removed', () => {
  const html = render({ draft: { text: '', contexts: ['src/main.ts'] }, capability: { kind: 'codex', name: 'Codex', available: true, models: [{ id: 'model-a', name: 'Model A' }], reasoning: ['high'], commands: [], supportsSubagents: false } });
  assert.match(html, /aria-label="模型与思考强度：Model A · high"/);
  assert.match(html, /cv-config-trigger-model">Model A</);
  assert.match(html, /cv-config-trigger-reasoning">high</);
  assert.match(html, /aria-label="移除 src\/main.ts"/);
  assert.doesNotMatch(render(), /aria-label="模型与思考强度/);
});

test('synthetic Herdr runs keep the stop control without a run card', () => {
  const run = { id: 'herdr-run', panelId: 'p', agentId: 'a', status: 'running' as const, steps: [{ id: 'herdr', label: 'Herdr 正在工作', status: 'running' as const }], startedAt: '', requestId: '', prompt: '', contexts: [], userMessageId: '' };
  const html = render({ runs: [run] });
  assert.doesNotMatch(html, /Herdr 正在工作/);
  assert.doesNotMatch(html, /aria-label="运行状态"/);
  assert.match(html, /aria-label="停止生成"/);
  assert.match(html, /cv-running-dock/);
  assert.match(html, /正在进行中/);
  assert.doesNotMatch(html.slice(html.indexOf('cv-composer-area')), /aria-label="停止生成"/);
  assert.doesNotMatch(render(), /cv-running-dock/);
});

test('an active run shows the elapsed clock from its server start time', () => {
  const startedAt = new Date(Date.now() - 125_000).toISOString();
  const run = { id: 'clock-run', panelId: 'p', agentId: 'a', status: 'running' as const, steps: [], startedAt, requestId: '', prompt: '', contexts: [], userMessageId: '' };
  const html = render({ runs: [run] });
  assert.match(html, /cv-running-elapsed/);
  assert.match(html, /role="timer"/);
  assert.match(html, /2:05/, 'the clock comes from startedAt, not from mount time');
  assert.doesNotMatch(render({ runs: [{ ...run, startedAt: '' }] }), /cv-running-elapsed/);
});

test('runs show errors and retry controls, while active runs offer stop', () => {
  const run = { id: 'r', panelId: 'p', agentId: 'a', status: 'error' as const, steps: [{ id: 's', label: '读取文件', status: 'done' as const }], startedAt: '', requestId: 'request', prompt: 'hello', contexts: [], userMessageId: 'm', error: 'connection failed' };
  const html = render({ runs: [run] });
  assert.match(html, /connection failed/);
  assert.match(html, /读取文件/);
  assert.match(html, /重试/);
  assert.match(render({ runs: [{ ...run, status: 'running', error: undefined }] }), /停止/);
});

test('a prompt keeps its delivery status beside the bubble, never inside it', () => {
  const message = { id: 'pending:one', panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: 'hello' }], delivery: 'sending' as const, pendingId: 'one' };
  const sending = render({ messages: [message] });
  assert.match(sending, /cv-message cv-message-user/);
  assert.match(sending, /cv-message-has-status/);
  assert.match(sending, /class="cv-send-spinner" role="status" aria-label="发送中"/);
  assert.doesNotMatch(sending, /cv-message-delivery|发送中…/);
  const failed = render({ messages: [{ ...message, delivery: 'error' as const, deliveryError: 'fixture failure' }] });
  assert.match(failed, /cv-send-failed/);
  assert.match(failed, /aria-label="发送失败，点击重新发送"/);
  assert.match(failed, /title="fixture failure"/);
  const uncertain = render({ messages: [{ ...message, delivery: 'unconfirmed' as const, deliveryError: '送达未确认' }] });
  assert.match(uncertain, /cv-send-unconfirmed/);
  assert.match(uncertain, /aria-label="送达未确认，点击检查"/);
  assert.match(uncertain, /title="送达未确认"/);
  assert.doesNotMatch(render({ messages: [{ ...message, delivery: undefined }] }), /cv-send-status|cv-message-has-status/);
});

test('a typed prompt keeps its submit, clear and delete actions beside the bubble', () => {
  const typed = { id: 'pending:t', panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', pendingId: 't', delivery: 'typed_not_submitted' as const, deliveryDraft: 'old draft', deliveryError: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', blocks: [{ type: 'text' as const, text: 'old draft' }] };
  const pending = [{ id: 't', agentId: 'a', panelId: 'p', text: 'old draft', contexts: [], state: 'typed_not_submitted' as const, draft: 'old draft', error: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', createdAt: '' }];
  const html = render({ messages: [typed], pending });
  assert.match(html, /cv-message-has-status/);
  assert.match(html, /class="cv-send-typed"/);
  assert.doesNotMatch(html, /class="cv-send-failed"|class="cv-send-unconfirmed"/);
  assert.match(html, /aria-label="已填入输入框但未发送，点击处理"/);
  assert.match(html, /title="已填入 Herdr 输入框，但未能确认发送。请补发或清空。"/);
  assert.match(html, /TUI 输入框里有未发送的内容/);
  assert.match(html, /cv-typed-notice-draft[^>]*>old draft</);
  assert.doesNotMatch(html, /cv-queue/, 'typed text is never a queued row');
  const plain = render({ messages: [{ ...typed, delivery: undefined, deliveryDraft: undefined, deliveryError: undefined }] });
  assert.doesNotMatch(plain, /cv-send-typed|cv-typed-notice|TUI 输入框里有未发送的内容/, 'nothing appears without a typed prompt');
});

test('a busy Agent still allows sending and shows queued messages', () => {
  const agent = { ...props().agent, status: 'running' as const };
  const html = render({ agent, draft: { text: 'next', contexts: [] } });
  assert.doesNotMatch(html, /aria-label="发送消息"[^>]*disabled/);
  assert.match(html, /新消息会排队/);
  const queued = render({ agent, pending: [{ id: 'q', agentId: 'a', panelId: 'p', text: 'later please', contexts: [], state: 'queued', createdAt: '' }] });
  assert.match(queued, /later please/);
  assert.match(queued, /等待下一轮/);
  assert.match(queued, /立即发送/);
});

test('a queued message waits for a model change instead of offering a doomed send', () => {
  const agent = { ...props().agent, status: 'running' as const, pendingConfig: { model: 'sonnet', state: 'queued' as const } };
  const html = render({ agent, pending: [{ id: 'q', agentId: 'a', panelId: 'p', text: 'after switch', contexts: [], state: 'queued', createdAt: '' }] });
  assert.match(html, /等待模型设置生效/);
  assert.doesNotMatch(html, /立即发送/, 'send-now would fail while the model change owns the prompt surface');
  assert.match(html, /取消切换/, 'the user can drop the change and let the message go');
  assert.match(html, /删除排队消息/);
  const applying = render({ agent: { ...agent, pendingConfig: { model: 'sonnet', state: 'sending' as const } }, pending: [{ id: 'q', agentId: 'a', panelId: 'p', text: 'after switch', contexts: [], state: 'queued', createdAt: '' }] });
  assert.doesNotMatch(applying, /取消切换/, 'a change already being typed into the terminal cannot be recalled');
});

test('delivery outcomes stay beside the bubble, not duplicated in the queue', () => {
  const base = { agentId: 'a', panelId: 'p', text: 'kept', contexts: [], createdAt: '' };
  const html = render({ pending: [
    { ...base, id: 'u', state: 'unconfirmed', error: '送达未确认' },
    { ...base, id: 'e', state: 'error', error: '模型设置正在应用' },
  ] });
  assert.doesNotMatch(html, /等待确认送达|模型设置正在应用/, 'the queue only carries messages the Agent has not taken');
  assert.doesNotMatch(html, /排队消息/);
});

test('delivery states stay actionable on desktop and phone', { timeout: 60000 }, async () => {
  for (const [width, height] of [[1200, 800], [390, 844]] as const) {
    const pending = [
      { id: 'q', agentId: 'a', panelId: 'p', text: 'waiting for model', contexts: [], state: 'queued' as const, createdAt: '' },
      { id: 'u', agentId: 'a', panelId: 'p', text: 'uncertain', contexts: [], state: 'unconfirmed' as const, error: '送达未确认', createdAt: '' },
      { id: 'e', agentId: 'a', panelId: 'p', text: 'failed', contexts: [], state: 'error' as const, error: 'fixture failure', createdAt: '' },
    ];
    const messages = [
      { id: 'pending:u', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 'u', delivery: 'unconfirmed' as const, deliveryError: '送达未确认', blocks: [{ type: 'text' as const, text: 'uncertain' }] },
      { id: 'pending:e', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 'e', delivery: 'error' as const, deliveryError: 'fixture failure', blocks: [{ type: 'text' as const, text: 'failed' }] },
    ];
    const agent = { ...props().agent, pendingConfig: { model: 'sonnet', state: 'queued' as const } };
    const app = await openComposer(width, height, [], { agent, pending, messages });
    try {
      await app.page.locator('.cv-queue').waitFor();
      assert.match(await app.page.locator('.cv-queue').innerText(), /等待模型设置生效/);
      assert.equal(await app.page.getByRole('button', { name: '立即发送' }).count(), 0, 'send now is hidden while the model change is queued');
      // Dropping the queued change is the way out: no waiting for the running turn.
      await app.page.getByRole('button', { name: '取消切换', exact: true }).click();
      await app.page.waitForFunction(`window.qa.configCancels.length === 1`);
      // Once the model change is gone the queued row is immediately sendable again.
      await app.page.evaluate(`window.qa.update({ agent: { ...window.qa.state.agent, pendingConfig: undefined } })`);
      await app.page.getByRole('button', { name: '立即发送', exact: true }).click();
      await app.page.waitForFunction(`window.qa.retries.includes('q')`);
      await app.page.locator('.cv-send-unconfirmed').click();
      await app.page.getByRole('menuitem', { name: '检查状态' }).click();
      await app.page.waitForFunction(`window.qa.reconciles.includes('u')`);
      await app.page.locator('.cv-send-failed').click();
      await app.page.getByRole('menuitem', { name: '重新发送' }).click();
      await app.page.waitForFunction(`window.qa.retries.includes('e')`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('typed prompts resend or clear from the bubble and the composer notice on both layouts', { timeout: 90000 }, async () => {
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const pending = [{ id: 't', agentId: 'a', panelId: 'p', text: 'old draft', contexts: [], state: 'typed_not_submitted' as const, draft: 'old draft', error: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', createdAt: '' }];
    const message = { id: 'pending:t', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 't', delivery: 'typed_not_submitted' as const, deliveryDraft: 'old draft', deliveryError: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', blocks: [{ type: 'text' as const, text: 'old draft' }] };
    const app = await openComposer(width, height, [], { pending, messages: [message] });
    try {
      const notice = app.page.locator('.cv-typed-notice');
      await notice.waitFor();
      assert.match(await notice.innerText(), /TUI 输入框里有未发送的内容/);
      assert.match(await notice.innerText(), /old draft/);
      assert.equal(await app.page.locator('.cv-queue').count(), 0, 'typed text never appears as a queued row');
      const wide = await app.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(wide[0] <= wide[1], `no horizontal scrolling (${wide[0]} <= ${wide[1]})`);

      // The bubble opens three actions: resend, clear, delete.
      const openActions = async () => {
        // A successful action closes its surface after the server answers.
        if (mobile) await app.page.locator('.cv-action-sheet').waitFor({ state: 'detached' });
        else await app.page.locator('.cv-send-menu').waitFor({ state: 'detached' });
        await app.page.locator('.cv-send-typed').click();
        if (mobile) await app.page.locator('.cv-action-sheet').waitFor();
        else await app.page.locator('.cv-send-menu').waitFor();
      };
      await openActions();
      const sheetActions = mobile
        ? await app.page.locator('.cv-action-sheet .cv-action-group button').allInnerTexts()
        : await app.page.getByRole('menuitem').allInnerTexts();
      assert.deepEqual(sheetActions, ['补发', '清空', '删除']);
      if (mobile) {
        for (const name of ['补发', '清空', '删除']) {
          const box = await app.page.getByRole('menuitem', { name, exact: true }).boundingBox();
          assert.ok(box && box.height >= 40, `${name} must be at least 40px tall`);
        }
      }
      await app.page.getByRole('menuitem', { name: '补发', exact: true }).click();
      await app.page.waitForFunction(`window.qa.submits.includes('t')`);
      await openActions();
      await app.page.getByRole('menuitem', { name: '清空', exact: true }).click();
      await app.page.waitForFunction(`window.qa.clears.includes('t')`);
      await openActions();
      await app.page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await app.page.waitForFunction(`window.qa.discards.includes('t')`);

      // The composer notice carries the same two recoveries.
      if (mobile) {
        for (const name of ['补发', '清空']) {
          const box = await notice.getByRole('button', { name, exact: true }).boundingBox();
          assert.ok(box && box.height >= 40, `notice ${name} must be at least 40px tall`);
        }
      }
      await notice.getByRole('button', { name: '补发', exact: true }).click();
      await app.page.waitForFunction(`window.qa.submits.length === 2`);
      await notice.getByRole('button', { name: '清空', exact: true }).click();
      await app.page.waitForFunction(`window.qa.clears.length === 2`);
      // The server pushes the cleared state; the notice disappears with it.
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ pending: [], messages: [{ ...message, delivery: undefined, deliveryDraft: undefined, deliveryError: undefined }] })})`);
      await notice.waitFor({ state: 'detached' });
      assert.equal(await app.page.locator('.cv-send-typed').count(), 0);
      const narrow = await app.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(narrow[0] <= narrow[1], `no horizontal scrolling after the notice (${narrow[0]} <= ${narrow[1]})`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a refused typed action keeps its surface and explains why on both layouts', { timeout: 90000 }, async () => {
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const pending = [{ id: 't', agentId: 'a', panelId: 'p', text: 'old draft', contexts: [], state: 'typed_not_submitted' as const, draft: 'old draft', error: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', createdAt: '' }];
    const message = { id: 'pending:t', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 't', delivery: 'typed_not_submitted' as const, deliveryDraft: 'old draft', deliveryError: '已填入 Herdr 输入框，但未能确认发送。请补发或清空。', blocks: [{ type: 'text' as const, text: 'old draft' }] };
    const app = await openComposer(width, height, [], { pending, messages: [message] });
    try {
      // The composer notice shows the server's refusal and stays usable.
      const notice = app.page.locator('.cv-typed-notice');
      await notice.waitFor();
      await app.page.evaluate(`window.qa.clearError = '草稿包含多行或附件，请在 Herdr 中处理。'`);
      await notice.getByRole('button', { name: '清空', exact: true }).click();
      const noticeError = app.page.locator('.cv-typed-notice-error');
      await noticeError.waitFor();
      assert.match(await noticeError.innerText(), /草稿包含多行或附件，请在 Herdr 中处理。/);
      assert.equal(await notice.isVisible(), true, 'the notice survives a refused clear');
      assert.equal(await notice.getByRole('button', { name: '清空', exact: true }).isEnabled(), true, 'the notice button recovers after the refusal');
      const scroll = await app.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(scroll[0] <= scroll[1], `no horizontal scrolling after the error (${scroll[0]} <= ${scroll[1]})`);
      // A second attempt clears the previous refusal before it runs.
      await app.page.evaluate(`window.qa.clearError = ''`);
      await notice.getByRole('button', { name: '清空', exact: true }).click();
      await app.page.waitForFunction(`window.qa.clears.length === 2`);
      assert.equal(await app.page.locator('.cv-typed-notice-error').count(), 0, 'a new attempt clears the old refusal');

      // The bubble's own surface keeps the refusal in place, too.
      await app.page.locator('.cv-send-typed').click();
      if (mobile) {
        const sheet = app.page.locator('.cv-action-sheet');
        await sheet.waitFor();
        await app.page.evaluate(`window.qa.clearError = '草稿包含多行或附件，请在 Herdr 中处理。'`);
        await sheet.getByRole('menuitem', { name: '清空', exact: true }).click();
        await app.page.waitForFunction(`window.qa.clears.length === 3`);
        const sheetError = app.page.locator('.cv-action-sheet [role="alert"]');
        await sheetError.waitFor();
        assert.match(await sheetError.innerText(), /草稿包含多行或附件/);
        assert.equal(await sheet.count(), 1, 'the sheet stays open after a refused clear');
        assert.equal(await sheet.getByRole('menuitem', { name: '清空', exact: true }).isEnabled(), true, 'sheet actions recover after the refusal');
        await app.page.evaluate(`window.qa.clearError = ''`);
        await sheet.getByRole('menuitem', { name: '清空', exact: true }).click();
        await app.page.waitForFunction(`window.qa.clears.length === 4`);
        await sheet.waitFor({ state: 'detached' });
        // Delete is destructive in the TUI too; a refused delete keeps the sheet and the reason.
        await app.page.locator('.cv-send-typed').click();
        await sheet.waitFor();
        await app.page.evaluate(`window.qa.discardError = '删除失败，请在 Herdr 中处理。'`);
        await sheet.getByRole('menuitem', { name: '删除', exact: true }).click();
        await app.page.waitForFunction(`window.qa.discards.length === 1`);
        await sheet.locator('[role="alert"]').waitFor();
        assert.match(await sheet.locator('[role="alert"]').innerText(), /删除失败/);
        assert.equal(await sheet.count(), 1, 'the sheet stays open after a refused delete');
      } else {
        await app.page.locator('.cv-send-menu').waitFor();
        await app.page.evaluate(`window.qa.submitError = '输入框内容已变化'`);
        await app.page.getByRole('menuitem', { name: '补发', exact: true }).click();
        await app.page.waitForFunction(`window.qa.submits.length === 1`);
        const menuError = app.page.locator('.cv-send-menu [role="alert"]');
        await menuError.waitFor();
        assert.match(await menuError.innerText(), /输入框内容已变化/);
        assert.equal(await app.page.locator('.cv-send-menu').count(), 1, 'the menu stays open after a refused resend');
        await app.page.evaluate(`window.qa.submitError = ''`);
        await app.page.getByRole('menuitem', { name: '补发', exact: true }).click();
        await app.page.waitForFunction(`window.qa.submits.length === 2`);
        await app.page.locator('.cv-send-menu').waitFor({ state: 'detached' });
      }
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a legacy trust snapshot without a prompt still names its Agent', () => {
  const questions = [{ header: 'Pi', question: 'Pi 需要信任这个项目目录才能开始', custom: false, options: [{ label: '信任此目录' }] }];
  const html = render({
    agent: { ...props().agent, kind: 'pi', name: 'Pi', status: 'queued', inputReady: false, pendingInput: { kind: 'trust', callId: 'pi-trust', questions } },
  });
  assert.match(html, /cv-pending-trust/);
  assert.match(html, /Pi 需要确认项目目录信任/, 'the fallback heading still says who is asking');
  assert.doesNotMatch(html, /aria-label="终端当前画面"/, 'legacy trust never exposes the raw screen either');
});

test('a blocked Agent shows the terminal question and answer controls', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, readOnlyReason: 'Agent 正在等待审批或回答，请在下方直接处理。', pendingInput: { text: 'Do you want to proceed?\n  1. Yes\n  2. No' } };
  const html = render({ agent });
  assert.match(html, /正在等待你的回答/);
  assert.match(html, /Do you want to proceed\?/);
  assert.match(html, /aria-label="快捷回答"/);
  assert.match(html, /aria-label="回答内容"/);
  assert.match(html, /发送回答/);
  assert.doesNotMatch(render(), /aria-label="快捷回答"/);
});

test('a failed send with a captured terminal frame renders the shared inline card', () => {
  const pending = [{ id: 'term', agentId: 'a', panelId: 'p', text: 'hello', contexts: [], state: 'error' as const, error: '无法读取 Herdr 输入框，请稍后重试。', terminal: 'Switch model?\n❯ 1. Yes, switch', createdAt: '' }];
  const html = render({ pending });
  assert.match(html, /终端里有一个需要你处理的画面/);
  assert.match(html, /Switch model\?/);
  assert.match(html, /aria-label="终端当前画面"/);
  assert.match(html, /aria-label="快捷按键"/);
  assert.doesNotMatch(render({ pending: [{ ...pending[0]!, terminal: undefined }] }), /终端里有一个需要你处理的画面/, 'no card without a captured screen');
});

test('a pending question renders its options for direct answering', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { questions: [{ header: 'Route', question: 'Pick a path', options: [{ label: 'Fast', description: 'Shortest' }, { label: 'Safe' }] }], callId: 'ask' } };
  const html = render({ agent });
  assert.match(html, /Pick a path/);
  assert.match(html, /1\. Fast/);
  assert.match(html, /Shortest/);
  assert.match(html, /2\. Safe/);
  assert.match(html, /aria-label="回答内容"/);
  assert.doesNotMatch(html, /aria-label="快捷回答"/);
  assert.ok(html.indexOf('cv-pending') > html.indexOf('cv-scroll'), 'the question scrolls with the transcript');
  assert.ok(html.indexOf('cv-pending') < html.indexOf('cv-composer-area'), 'the composer area no longer carries the question');
});

test('a question without a custom terminal row hides the free-text answer', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { callId: 'ask', questions: [{ header: 'Layout', question: 'Pick a layout', custom: false, options: [{ label: 'Side by side' }, { label: 'Stacked' }] }] } };
  const html = render({ agent });
  assert.match(html, /Pick a layout/);
  assert.doesNotMatch(html, /aria-label="回答内容"/, 'the terminal has no row the panel could type into');
  assert.match(html, /这个问题只能从选项中选择/);
});

test('a multi-question prompt shows only the current question and offers navigation', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { callId: 'ask', questions: [
    { header: 'First', question: 'FIRST_QUESTION', options: [{ label: 'Alpha' }, { label: 'Beta' }] },
    { header: 'Second', question: 'SECOND_QUESTION', options: [{ label: 'Gamma' }, { label: 'Delta' }] },
  ] } };
  const html = render({ agent });
  // The terminal asks one question at a time; rendering the rest together made later clicks land on the wrong menu.
  assert.match(html, /FIRST_QUESTION/);
  assert.doesNotMatch(html, /SECOND_QUESTION/);
  assert.match(html, /问题 1 \/ 2/);
  assert.match(html, /上一题/);
  assert.match(html, /下一题/);
});

test('a single question has no navigation controls', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { questions: [{ question: 'Only one', options: [{ label: 'Yes' }] }], callId: 'ask' } };
  const html = render({ agent });
  assert.match(html, /Only one/);
  assert.doesNotMatch(html, /上一题/);
  assert.doesNotMatch(html, /问题 1 \/ 1/);
});

test('an approval prompt shows its reason, command and keyed options instead of the terminal screen', () => {
  const agent = {
    ...props().agent, status: 'queued' as const, inputReady: false,
    pendingInput: {
      kind: 'approval' as const, callId: 'codex-approval', promptId: 'abcdef0123456789',
      context: { reason: '运行构建需要写入 dist/ 目录。', command: 'npm run build -- --watch' },
      questions: [{ question: '允许 Codex 执行这条命令吗？', options: [
        { label: '允许一次', description: '只执行这一次', key: 'y' },
        { label: '总是允许', key: 'p' },
        { label: '拒绝并说明', key: 'esc' },
      ] }],
      text: 'Action Required\n整屏终端内容 SHOULD_NOT_RENDER',
    },
  };
  const html = render({ agent });
  assert.match(html, /Codex 正在等待审批/);
  assert.match(html, /cv-pending-approval/, 'the card exposes its approval form');
  assert.match(html, /运行构建需要写入 dist\//);
  assert.match(html, /cv-pending-command/);
  assert.match(html, /npm run build -- --watch/);
  assert.match(html, /cv-pending-key/);
  assert.match(html, />y</);
  assert.match(html, />p</);
  assert.match(html, />esc</);
  assert.match(html, /允许一次/);
  assert.match(html, /只执行这一次/);
  assert.match(html, /取消审批/);
  assert.match(html, /Esc，拒绝这次审批/);
  assert.doesNotMatch(html, /SHOULD_NOT_RENDER/, 'the whole terminal screen never becomes the body');
  assert.doesNotMatch(html, /aria-label="终端当前画面"/, 'approval does not fall back to the terminal frame');
  assert.doesNotMatch(html, /aria-label="回答内容"/, 'approval answers from its options');
});

test('a terminal-kind prompt keeps the screen and keys without inventing options', () => {
  const agent = { ...props().agent, status: 'queued' as const, inputReady: false, pendingInput: { kind: 'terminal' as const, text: 'Pick a model:\n❯ 1. Fast\n  2. Careful' } };
  const html = render({ agent });
  assert.match(html, /aria-label="终端当前画面"/);
  assert.match(html, /Pick a model:/);
  assert.match(html, /aria-label="快捷回答"/);
  assert.doesNotMatch(html, /cv-pending-options/, 'the fallback never dresses the screen up as a question');
  assert.doesNotMatch(html, /cv-pending-approval/);
});

test('card shapes come from prompt.kind, never from the Agent kind or a legacy callId', () => {
  const makePrompt = (kind: AgentPrompt['kind'], patch: Partial<AgentPrompt> = {}): AgentPrompt => ({
    id: `${kind}-prompt`, kind, title: 'prompt title', questions: [], allowCancel: true, source: 'native', confidence: 'exact', ...patch,
  });
  const agentFor = (kind: 'claude' | 'codex' | 'pi', pendingInput: ConversationProps['agent']['pendingInput']) =>
    ({ ...props().agent, kind, status: 'queued' as const, inputReady: false, pendingInput });

  // Question: the Agent is Pi and the wire callId is still `pi-trust`; only the prompt matters.
  const questionOptions = [{ header: 'Route', question: 'PROMPT_KIND_QUESTION', options: [{ label: 'Fast' }] }];
  const question = render({ agent: agentFor('pi', {
    callId: 'pi-trust', questions: questionOptions,
    prompt: makePrompt('question', { questions: questionOptions }),
  }) });
  assert.match(question, /cv-pending-question/);
  assert.match(question, /PROMPT_KIND_QUESTION/);
  assert.match(question, /aria-label="回答内容"/);
  assert.doesNotMatch(question, /Pi 需要信任这个项目目录/, 'the legacy callId no longer selects the trust card');

  // Approval: a Claude Agent still gets the approval form the prompt asks for.
  const approvalQuestion = [{ question: 'PROMPT_KIND_APPROVAL', options: [{ label: '允许一次', key: 'y' }] }];
  const approval = render({ agent: agentFor('claude', {
    context: { reason: 'PROMPT_KIND_REASON', command: 'npm run build' }, questions: approvalQuestion,
    prompt: makePrompt('approval', {
      title: 'Run command', context: { reason: 'PROMPT_KIND_REASON', command: 'npm run build' },
      questions: approvalQuestion,
    }),
  }) });
  assert.match(approval, /cv-pending-approval/);
  assert.match(approval, /PROMPT_KIND_REASON/);
  assert.match(approval, /npm run build/);
  assert.match(approval, />y</);
  assert.doesNotMatch(approval, /aria-label="回答内容"/);

  // Trust: a Codex Agent with an unrelated callId still gets the single trust choice.
  const trustQuestion = [{ header: 'Pi', question: '信任此目录？', custom: false, options: [{ label: '信任此目录' }] }];
  const trust = render({ agent: agentFor('codex', {
    callId: 'some-other-call', questions: trustQuestion,
    prompt: makePrompt('trust', { title: 'Pi 需要信任这个项目目录', questions: trustQuestion }),
  }) });
  assert.match(trust, /cv-pending-trust/);
  assert.match(trust, /Pi 需要信任这个项目目录/);
  assert.match(trust, /信任此目录/);
  assert.doesNotMatch(trust, /发送回答/);
  assert.doesNotMatch(trust, /aria-label="终端当前画面"/);

  // Terminal fallback: an unparsed prompt keeps the screen and keys, never a fake option list.
  const terminal = render({ agent: agentFor('claude', {
    text: 'PROMPT_KIND_TERMINAL\n  1. Yes',
    prompt: makePrompt('unknown', { context: { text: 'PROMPT_KIND_TERMINAL\n  1. Yes' } }),
  }) });
  assert.match(terminal, /cv-pending-terminal/);
  assert.match(terminal, /aria-label="终端当前画面"/);
  assert.match(terminal, /PROMPT_KIND_TERMINAL/);
  assert.match(terminal, /aria-label="快捷回答"/);
  assert.doesNotMatch(terminal, /cv-pending-options/);
});

test('user slash commands keep the message bubble and read as one sentence', () => {
  const html = render({ messages: [{ id: 'command', panelId: 'p', agentId: 'a', role: 'user', createdAt: '', blocks: [{ type: 'command', name: '/compact', args: 'keep tests' }] }] });
  assert.match(html, /class="cv-message cv-message-user"/, 'the command stays inside your own bubble');
  assert.match(html, /<div class="cv-command-text"><code class="cv-command-name">\/compact<\/code>keep tests<\/div>/);
  assert.doesNotMatch(html, /cv-command-chip|>命令</, 'no separate card, icon or label');
});

test('tool, thinking, and changed file blocks keep their content', () => {
  const html = render({ messages: [{ id: 'm', panelId: 'p', agentId: 'a', role: 'assistant', createdAt: '', blocks: [
    { type: 'tool', name: 'Read', target: 'src/main.ts', status: 'done' },
    { type: 'thinking', text: '先检查类型', seconds: 3 },
    { type: 'file', path: 'src/main.ts', added: 4, removed: 2, applied: true },
  ] }] });
  for (const text of ['Read', '先检查类型', 'src/main.ts', '+4', '−2', '已应用']) assert.ok(html.includes(text), text);
});

test('an image block renders a clickable card without fetching during server render', () => {
  const html = render({ messages: [{ id: 'img', panelId: 'p', agentId: 'a', role: 'assistant', createdAt: '', blocks: [{ type: 'image', path: 'shots/screen.png' }] }] });
  assert.match(html, /<button type="button" class="cv-image is-loading" aria-label="放大查看图片：shots\/screen\.png" title="shots\/screen\.png">/);
  assert.match(html, /cv-image-skeleton/, 'the placeholder holds the height until the bytes arrive');
  assert.doesNotMatch(html, /<img|asset\?path=|blob:/, 'SSR never fetches bytes and never shows a broken image');
  assert.doesNotMatch(html, /cv-activity/, 'a picture the Agent read belongs to the answer, not the folded process trace');
});

test('file mentions use the caret and do not mistake an email for a file', () => {
  assert.equal(typeof compiled.exports.getComposerToken, 'function');
  const parse = compiled.exports.getComposerToken;
  assert.deepEqual(parse('查看 @src/mai 后续', 11), { kind: 'mention', query: 'src/mai', start: 3, end: 11 });
  assert.equal(parse('hello@example.com', 17), null);
  assert.deepEqual(parse('/com', 4), { kind: 'command', query: 'com', start: 0, end: 4 });
  assert.equal(parse('说明 /com', 7), null);
});

test('the composer option list walks conversations before files', () => {
  const optionAt = compiled.exports.composerOptionAt;
  assert.equal(typeof optionAt, 'function');
  const targets = [
    { paneId: 'w:p1', panelId: 't1', title: '打包发布', kind: 'claude', status: 'idle', activeAt: '' },
    { paneId: 'w:p2', panelId: 't2', title: '前端修复', kind: 'codex', status: 'running', activeAt: '' },
  ];
  const files = [{ name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 }];
  assert.deepEqual(optionAt(0, targets, files), { kind: 'mention', target: targets[0] });
  assert.deepEqual(optionAt(1, targets, files), { kind: 'mention', target: targets[1] });
  assert.deepEqual(optionAt(2, targets, files), { kind: 'file', file: files[0] });
  assert.equal(optionAt(3, targets, files), null);
  assert.equal(optionAt(0, [], []), null);
});

test('slash suggestions contain only valid capability commands', () => {
  assert.equal(typeof compiled.exports.getCommandSuggestions, 'function');
  const commands = [{ name: '/compact', description: '压缩上下文' }, { name: 'help', description: '帮助' }, { name: 'bad command', description: '忽略' }];
  assert.deepEqual(compiled.exports.getCommandSuggestions(commands, 'co'), [{ name: '/compact', description: '压缩上下文' }]);
  assert.equal(compiled.exports.getCommandSuggestions(commands, 'unknown').length, 0);
  assert.equal(compiled.exports.getCommandSuggestions(commands, '').length, 2);
});

test('splitCommandHighlight tags only the leading slash command', () => {
  assert.equal(typeof compiled.exports.splitCommandHighlight, 'function');
  const split = compiled.exports.splitCommandHighlight;
  assert.deepEqual(split('/fix 修复这个 bug'), { command: '/fix', rest: ' 修复这个 bug' });
  assert.deepEqual(split('/fix'), { command: '/fix', rest: '' });
  assert.deepEqual(split('/fix --dry-run\n继续'), { command: '/fix', rest: ' --dry-run\n继续' });
  assert.equal(split(''), null);
  assert.equal(split('说明 /fix'), null);
  assert.equal(split('见 /etc/hosts'), null);
  assert.equal(split('  /fix'), null);
  assert.equal(split('/'), null);
  assert.deepEqual(split('/fix/foo bar'), { command: '/fix', rest: '/foo bar' });
});


test('weeco member briefs fold into a task card', () => {
  assert.equal(typeof compiled.exports.parseTaskBrief, 'function');
  const text = 'weeco run r-1; member backend; role: 实现服务端位置模型与接口; turn: 1; level: mid; model: -\nRead your task: /tmp/task.md';
  assert.deepEqual(compiled.exports.parseTaskBrief(text), { run: 'r-1', member: 'backend', role: '实现服务端位置模型与接口', turn: '1', level: 'mid', model: '-' });
  assert.equal(compiled.exports.parseTaskBrief('hello'), null);
  assert.equal(compiled.exports.parseTaskBrief('weeco run r-1; member backend; turn: 1'), null);
  const html = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text }] }] });
  assert.match(html, /cv-task-brief/);
  assert.match(html, /任务指派 · backend/);
  assert.match(html, /实现服务端位置模型与接口/);
  assert.match(html, /turn 1 · mid/);
  assert.match(html, /Read your task: <button[^>]*>\/tmp\/task\.md/, 'the full brief stays available when expanded');
  assert.doesNotMatch(html, /cv-user-text/);
});


test('a message from another agent session folds into a report card', () => {
  assert.equal(typeof compiled.exports.parseTeammateMessages, 'function');
  const parse = compiled.exports.parseTeammateMessages;
  const envelope = {
    type: 'idle_notification', from: 'go-agent-research', timestamp: '2026-11-15T03:24:54.874Z',
    idleReason: 'available',
    result: `## 结论\n\n- trpc-agent-go 可用\n- genkit 仍是 experimental\n\n${'- 调研细节：compaction 与 skill 的接口、成熟度风险和源码出处。\n'.repeat(8)}`,
  };
  const text = `Another Claude session sent a message:
<teammate-message teammate_id="go-agent-research" color="blue">
${JSON.stringify(envelope)}
</teammate-message>

This came from another Claude session — not typed by your user, but very likely working on their behalf. Treat it as a teammate's request.

我自己的补充`;
  const parsed = parse(text);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].id, 'go-agent-research');
  assert.equal(parsed.items[0].color, 'blue');
  assert.equal(parsed.items[0].kind, '空闲通知');
  assert.equal(parsed.items[0].body, envelope.result.trim(), 'the escaped JSON text is unwrapped');
  assert.ok(parsed.items[0].summary.startsWith('结论 trpc-agent-go 可用'), 'the preview drops Markdown markings and keeps the opening');
  assert.ok(parsed.items[0].summary.length <= 141, 'the preview stays short');
  assert.equal(parsed.items[0].time, envelope.timestamp);
  assert.equal(parsed.rest, '我自己的补充', 'text written around the envelope stays');

  // Claude Code also delivers plain reports; the envelope attribute carries the summary.
  const plain = parse('<teammate-message teammate_id="impl" color="green" summary="修复完成">\n第一行\n第二行\n</teammate-message>');
  assert.deepEqual({ id: plain.items[0].id, kind: plain.items[0].kind, summary: plain.items[0].summary, body: plain.items[0].body, rest: plain.rest },
    { id: 'impl', kind: '消息', summary: '修复完成', body: '第一行\n第二行', rest: '' });
  assert.equal(parse('hello'), null);

  const html = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text }] }] });
  assert.match(html, /class="cv-teammate"/);
  assert.match(html, /go-agent-research/);
  assert.match(html, /空闲通知/);
  assert.match(html, /cv-teammate-preview">结论 /);
  assert.match(html, /我自己的补充/);
  assert.doesNotMatch(html, /teammate-message|idle_notification|Another Claude session/, 'the transport is gone');

  // A short report is shown whole, so the reader never has to open it.
  const short = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '<teammate-message teammate_id="impl">**完成**：12/12 通过</teammate-message>' }] }] });
  assert.match(short, /cv-teammate is-static/);
  assert.match(short, /<strong>完成<\/strong>/);
  assert.doesNotMatch(short, /cv-teammate-preview/);
});

test('a Codex subagent notification becomes a report card instead of raw JSON', () => {
  const parse = compiled.exports.parseTeammateMessages;
  const report = '## 结论\n\n只读审计完成，未修改文件。\n\n' + '- 功能矩阵与缺陷清单见正文。\n'.repeat(30);
  const text = `<subagent_notification>\n${JSON.stringify({ agent_path: '01a1e222-c2c8-76f1-953a-934b7053a5d2', status: { completed: report } })}\n</subagent_notification>`;
  const parsed = parse(text);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].id, '子代理');
  assert.equal(parsed.items[0].kind, '已完成');
  assert.equal(parsed.items[0].body, report.trim());
  assert.ok(parsed.items[0].summary.startsWith('结论 只读审计完成'));
  assert.equal(parsed.rest, '', 'the transport envelope leaves no residue');
  assert.equal(parse('hello'), null);

  const html = render({ messages: [{ id: 'm', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text }] }] });
  assert.match(html, /class="cv-teammate"/);
  assert.match(html, /子代理/);
  assert.match(html, /已完成/);
  assert.doesNotMatch(html, /subagent_notification|agent_path/, 'the transport JSON is gone');
});


test('short conversations keep every message without virtual row wrappers', () => {
  const messages = Array.from({ length: 100 }, (_, index) => ({ id: `m-${index}`, panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: `message ${index}` }] }));
  const html = render({ messages });
  assert.equal((html.match(/class="cv-message cv-message-user"/g) ?? []).length, 100);
  assert.doesNotMatch(html, /data-virtualized="true"|class="cv-virtual-row"/);
});

test('10000 messages use a bounded virtual window and retain the newest run', () => {
  const messages = Array.from({ length: 10000 }, (_, index) => ({ id: `m-${index}`, panelId: 'p', agentId: 'a', role: 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: `message ${index}` }] }));
  const html = render({ messages, runs: [{ id: 'latest-run', panelId: 'p', agentId: 'a', status: 'running', steps: [{ id: 'step', label: '最新运行步骤', status: 'running' }], startedAt: '', requestId: 'request', prompt: '', contexts: [], userMessageId: 'm-9999' }] });
  assert.match(html, /data-virtualized="true"/);
  assert.ok((html.match(/class="cv-virtual-row"/g) ?? []).length < 40);
  assert.match(html, /data-message-id="m-9999"/);
  assert.match(html, /最新运行步骤/);
});

test('default reasoning shows a placeholder and no agent switch autofocus is introduced', () => {
  const html = render({ agent: { ...props().agent, model: '', reasoning: '' }, capability: { kind: 'codex', name: 'Codex', available: true, models: [], reasoning: ['', 'high'], commands: [], supportsSubagents: false } });
  assert.match(html, /cv-config-trigger-model">默认模型</);
  assert.doesNotMatch(html, /cv-config-trigger-reasoning/);
  assert.doesNotMatch(html, /autofocus/i);
});

test('Markdown local links become preview buttons while web and mail links remain external', () => {
  const html = render({ messages: [{ id: 'links', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
    { type: 'text', text: '[absolute](/Users/me/project/file.ts:12) [relative](src/main.ts#L12) [readme](./README.md) [bare](README.md:12) [web](https://example.com/src/main.ts) [mail](mailto:hello@example.com)' },
  ] }] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /href="(?:\/Users|src\/|\.\/README|README)/);
  assert.match(html, /href="https:\/\/example.com\/src\/main.ts"/);
  assert.match(html, /href="mailto:hello@example.com"/);
});

test('local file URLs link in Markdown, prose, inline code and user text without native file navigation', () => {
  const html = render({ messages: [
    { id: 'file-url', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: '[file](file:///Users/me/project/file.ts:12) file:///Users/me/project/file.ts `file:///Users/me/project/file.ts#L12` [remote](file://remote-host/etc/file.ts)' }] },
    { id: 'user-url', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'file://localhost/Users/me/project/file.ts' }] },
  ] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.doesNotMatch(html, /href="file:/);
});

test('root files and explicit unknown or extensionless Markdown links open previews', () => {
  const html = render({ messages: [{ id: 'root-files', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{
    type: 'text', text: 'foo.png `sample.ts` [image](image.png) [unknown](unknown.bin) [docker](Dockerfile) [extensionless](BUILD) unknown.bin [web](https://domain.com) [mail](mailto:a@example.com)',
  }] }] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 6);
  assert.doesNotMatch(html, /href="(?:image\.png|unknown\.bin|Dockerfile|BUILD)"/);
  assert.match(html, /href="https:\/\/domain.com"/);
  assert.match(html, /href="mailto:a@example.com"/);
});

test('plain messages and inline code link files without changing fenced code or shell tool commands', () => {
  const html = render({ messages: [
    { id: 'user-path', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '查看 src/main.ts 和 https://example.com/src/main.ts' }] },
    { id: 'assistant-path', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [
      { type: 'text', text: '查看 src/main.ts 和 `./README.md`\n\n```\ncat src/main.ts\n```\n\n[code label `src/main.ts`](https://example.com)' },
      { type: 'tool', name: 'Read', target: 'src/main.ts', status: 'done' },
      { type: 'tool', name: 'Shell', target: 'cat src/main.ts', status: 'done' },
      { type: 'tool', name: 'exec_command', target: '/usr/bin/cat src/main.ts', status: 'done' },
    ] },
  ] });
  assert.equal((html.match(/class="cv-file-link"/g) ?? []).length, 4);
  assert.match(html, /<pre><code>cat src\/main.ts\n<\/code><\/pre>/);
  assert.match(html, /<code title="cat src\/main.ts">cat src\/main.ts<\/code>/);
  assert.doesNotMatch(html, /<a[^>]*>[^<]*<button/);
});

test('only the current assistant response has a streaming cursor and initial history has no entrance', () => {
  const messages = ['old', 'new'].map(id => ({ id, runId: id, agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text: id }] }));
  const run = { id: 'new', panelId: 'p', agentId: 'a', status: 'running' as const, steps: [], startedAt: '', requestId: 'request', prompt: '', contexts: [], userMessageId: 'user' };
  const html = render({ messages, runs: [run] });
  assert.equal((html.match(/cv-message-streaming/g) ?? []).length, 1);
  assert.match(html, /cv-run-pulse/);
  assert.doesNotMatch(html, /cv-message-enter/);
  assert.doesNotMatch(render({ messages }), /cv-message-streaming/);
});

test('the composer offers project files and image or file uploads', () => {
  const html = render();
  assert.match(html, /aria-label="添加附件"/);
  assert.match(html, /<input type="file" accept="image\/\*" multiple/);
  assert.equal((html.match(/type="file"/g) ?? []).length, 2, 'one picker for images and one for any file');
});

test('phones insert a newline on Enter while desktop still sends with it', { timeout: 60000 }, async () => {
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const textarea = app.page.locator('textarea');
      await textarea.fill('hello');
      await textarea.press('Enter');
      if (mobile) {
        assert.equal(await app.page.evaluate('window.qa.sends.length'), 0, `${width}px: the phone keyboard never sends`);
        assert.equal(await textarea.inputValue(), 'hello\n', `${width}px: Enter is a newline on a phone`);
        assert.match(await app.page.locator('.cv-composer-hint').innerText(), /回车换行/, 'the phone hint names the send button instead of Enter');
        await app.page.getByRole('button', { name: '发送消息' }).click();
        await app.page.waitForFunction('window.qa.sends.length === 1');
        assert.equal((await app.page.evaluate('window.qa.sends[0]') as { text: string }).text, 'hello\n', 'the button sends the multiline draft');
      } else {
        await app.page.waitForFunction('window.qa.sends.length === 1');
        assert.equal((await app.page.evaluate('window.qa.sends[0]') as { text: string }).text, 'hello', `${width}px: desktop Enter still sends`);
        assert.match(await app.page.locator('.cv-composer-hint').innerText(), /Enter 发送/, 'the desktop hint keeps Enter');
      }
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a pending question lives in the transcript and a pill returns to it', { timeout: 30000 }, async () => {
  const app = await openComposer(390, 844);
  try {
    const messages = Array.from({ length: 8 }, (_, index) => ({
      id: `m${index}`, panelId: 'p', agentId: 'a', createdAt: '',
      role: index % 2 ? 'assistant' : 'user',
      blocks: [{ type: 'text', text: `第 ${index} 条消息 ${'用于撑高对话区。'.repeat(18)}` }],
    }));
    const agent = {
      ...props().agent, status: 'queued' as const, inputReady: false,
      pendingInput: { callId: 'ask', questions: [{ header: 'Layout', question: 'LAYOUT_QUESTION', options: [{ label: 'Side by side' }, { label: 'Stacked' }] }] },
    };
    await app.page.evaluate(`window.qa.update(${JSON.stringify({ messages, agent })})`);
    const card = app.page.locator('.cv-pending-inline');
    await card.waitFor();
    assert.ok(await card.evaluate(node => !!node.closest('.cv-scroll')), 'the question scrolls with the reply');
    assert.equal(await app.page.locator('.cv-composer-area .cv-pending').count(), 0, 'the composer area stays free');
    assert.match(await card.innerText(), /LAYOUT_QUESTION/);

    // Reading history: the card leaves the screen, and a named pill takes its place in the dock.
    await app.page.locator('.cv-scroll').evaluate(node => { node.scrollTop = 0; });
    const pill = app.page.locator('.cv-pending-jump');
    await pill.waitFor({ state: 'visible' });
    assert.equal(await pill.locator('svg path').getAttribute('d'), 'M12 4v16m-6-6 6 6 6-6', 'the pill points down at the question at the end of the stream');
    await pill.click();
    await app.page.waitForFunction(`(() => {
      const scroller = document.querySelector('.cv-scroll'), card = document.querySelector('.cv-pending-inline');
      if (!scroller || !card) return false;
      const view = scroller.getBoundingClientRect(), box = card.getBoundingClientRect();
      return box.top >= view.top - 1 && box.top < view.bottom;
    })()`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('question answers distinguish submitting, delivered, unknown, stale and handled states', { timeout: 60000 }, async () => {
  for (const [width, height] of [[1200, 800], [390, 844]] as const) {
    const app = await openComposer(width, height);
    try {
      const pending = (promptId: string, contentKey?: string) => ({
        ...props().agent, status: 'queued' as const, inputReady: false,
        pendingInput: { callId: 'ask', promptId, ...(contentKey ? { contentKey } : {}), questionIndex: 0, verified: true, questions: [{ header: 'Route', question: 'PICK_PATH', options: [{ label: 'Fast' }, { label: 'Safe' }] }] },
      });
      const show = (promptId: string, contentKey?: string) => app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: pending(promptId, contentKey) })})`);
      const queue = (value: unknown) => app.page.evaluate(`window.qa.answerQueue.push(${JSON.stringify(value)})`);
      const answers = () => app.page.evaluate('window.qa.answers') as Promise<AnswerPayload[]>;
      const card = app.page.locator('.cv-pending-inline');

      // Submitting: the card stays, the clicked option spins, and the payload carries the identity.
      await show('abcdef0123456789', '1111111111111111');
      await card.waitFor();
      await captureCard(card, width === 390 ? 'question-mobile.png' : 'question-desktop.png');
      await queue({ outcome: 'delivered', delay: 250 });
      await card.locator('.cv-pending-options button').first().click();
      await card.locator('.cv-spinner').first().waitFor({ timeout: 2000 });
      assert.equal(await card.count(), 1, `${width}px: the card must not unmount while submitting`);
      await card.getByText('已回答，等待 Agent 继续…').waitFor();
      const first = (await answers())[0];
      assert.equal(first.promptId, 'abcdef0123456789');
      assert.equal(first.contentKey, '1111111111111111', `${width}px: the payload echoes the asking it rendered`);
      assert.equal(first.questionIndex, 0, `${width}px: the payload names the question it answers`);
      assert.equal(first.option, 0);
      assert.ok(first.requestId, 'every attempt carries its own request id');
      assert.match(first.requestId, /^[0-9a-f][0-9a-f-]{35}$/);

      // Unknown: the card and options stay, and retry sends the current prompt with a new id.
      await show('fedcba9876543210', '2222222222222222');
      await card.locator('.cv-pending-options button').nth(1).waitFor();
      await queue({ error: { message: '无法确认回答是否生效。', status: 502, code: 'answer_unknown' } });
      await card.locator('.cv-pending-options button').nth(1).click();
      await card.getByText('无法确认回答是否生效。请检查对话内容后重试。').waitFor();
      assert.equal(await card.locator('.cv-pending-retry').count(), 1, `${width}px: unknown must offer a retry`);
      assert.equal(await card.locator('.cv-pending-options button').count(), 2, 'options remain after an unknown outcome');
      const beforeRetry = (await answers()).length;
      await show('0123456789abcdef', '2222222222222222');
      await queue({ outcome: 'delivered' });
      await card.locator('.cv-pending-retry').click();
      await card.getByText('已回答，等待 Agent 继续…').waitFor();
      const retried = (await answers())[beforeRetry];
      assert.equal(retried.promptId, '0123456789abcdef', 'a retry reads the current prompt');
      assert.equal(retried.contentKey, '2222222222222222', `${width}px: a retry carries the current asking`);
      assert.equal(retried.questionIndex, 0, `${width}px: a retry keeps the question index`);
      assert.notEqual(retried.requestId, first.requestId, 'a retry is a new attempt');

      // Stale: explain the refresh without claiming the question was answered.
      await show('1111111111111111');
      await card.locator('.cv-pending-options button').first().waitFor();
      await queue({ error: { message: '问题已经更新，请按最新选项回答。', status: 409, code: 'prompt_changed' } });
      await card.locator('.cv-pending-options button').first().click();
      await card.getByText('问题已经更新，请按最新选项回答。').waitFor();
      assert.equal(await card.locator('.cv-pending-options button').count(), 2, 'stale keeps the refreshed options');
      assert.equal(await card.getByText('已回答，等待 Agent 继续…').count(), 0);

      // Handled elsewhere: the card says so instead of pretending this panel answered.
      await show('2222222222222222');
      await card.locator('.cv-pending-options button').first().waitFor();
      await queue({ error: { message: '这个问题已经由终端处理。', status: 409, code: 'not_waiting' } });
      await card.locator('.cv-pending-options button').first().click();
      await card.getByText('这个问题已经由终端处理。').waitFor();
      // A retry belongs to the prompt it failed on; once the question content changes it must not resend.
      await show('3333333333333333', 'aaaaaaaaaaaaaaaa');
      await card.locator('.cv-pending-options button').first().waitFor();
      await queue({ error: { message: '无法确认回答是否生效。', status: 502, code: 'answer_unknown' } });
      await card.locator('.cv-pending-options button').first().click();
      await card.locator('.cv-pending-retry').waitFor();
      const beforeStaleRetry = (await answers()).length;
      await show('4444444444444444', 'bbbbbbbbbbbbbbbb');
      await card.locator('.cv-pending-retry').click();
      await card.getByText('问题已经更新，请按最新选项回答。').waitFor();
      assert.equal((await answers()).length, beforeStaleRetry, `${width}px: a retry from an older prompt must not send`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('an approval card answers by option on desktop and phone', { timeout: 90000 }, async () => {
  const command = `npm run build -- --watch --filter ${'packages/feature-'.repeat(8)}ui`;
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const approval = (promptId: string) => ({
        ...props().agent, status: 'queued' as const, inputReady: false,
        pendingInput: {
          kind: 'approval' as const, callId: 'codex-approval', promptId, contentKey: 'aaaaaaaaaaaaaaaa', questionIndex: 0, verified: true,
          context: { reason: 'APPROVAL_REASON 需要写入构建产物。', command },
          questions: [{ question: 'APPROVAL_QUESTION 允许执行吗？', options: [
            { label: '允许一次', key: 'y' },
            { label: '拒绝并说明', key: 'esc' },
          ] }],
          text: 'Action Required\nRAW_TERMINAL_SCREEN_SHOULD_NOT_RENDER',
        },
      });
      const show = (promptId: string) => app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: approval(promptId) })})`);
      const queue = (value: unknown) => app.page.evaluate(`window.qa.answerQueue.push(${JSON.stringify(value)})`);
      const answers = () => app.page.evaluate('window.qa.answers') as Promise<AnswerPayload[]>;
      const card = app.page.locator('.cv-pending-inline');

      await show('abcdef0123456789');
      await card.waitFor();
      await captureCard(card, mobile ? 'approval-mobile.png' : 'approval-desktop.png');
      assert.match(await card.innerText(), /APPROVAL_REASON/);
      assert.match(await card.innerText(), /APPROVAL_QUESTION/);
      assert.equal(await card.locator('.cv-pending-key').count(), 2, `${width}px: every option shows its direct key`);
      assert.deepEqual(await card.locator('.cv-pending-key').allInnerTexts(), ['y', 'esc']);
      assert.equal(await card.getByText('RAW_TERMINAL_SCREEN_SHOULD_NOT_RENDER').count(), 0, `${width}px: the raw screen stays out of the card`);
      assert.equal(await app.page.evaluate('document.querySelectorAll("button button").length'), 0, `${width}px: no nested buttons`);
      assert.equal(await app.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, `${width}px: the long command stays inside its own scroller`);
      assert.equal(await app.page.evaluate(`getComputedStyle(document.querySelector('.cv-pending-approval-options')).flexDirection`), mobile ? 'column' : 'row', `${width}px: options follow the layout`);
      if (!mobile) assert.equal(await app.page.evaluate(`getComputedStyle(document.querySelector('.cv-pending-approval-options')).justifyContent`), 'flex-end', 'desktop buttons align right');
      if (mobile) assert.ok((await card.locator('.cv-pending-approval-option').first().boundingBox())!.height >= 44, 'phone options are thumb sized');

      // The cancel entry and the options are reachable in order from the keyboard.
      // A scrollable command block also takes focus in Chromium, so walk forward
      // instead of assuming the option is exactly one Tab away.
      const tabUntil = async (className: string) => {
        for (let step = 0; step < 6; step++) {
          await app.page.keyboard.press('Tab');
          if (String(await app.page.evaluate('document.activeElement?.className')).includes(className)) return true;
        }
        return false;
      };
      await card.locator('.cv-pending-cancel').focus();
      assert.ok(await tabUntil('cv-pending-approval-option'), `${width}px: Tab reaches the first option`);

      await card.locator('.cv-pending-approval-option').first().click();
      await app.page.waitForFunction('window.qa.answers.length === 1');
      const first = (await answers())[0];
      assert.equal(first.option, 0, `${width}px: an approval sends the chosen option`);
      assert.equal(first.promptId, 'abcdef0123456789');
      assert.equal(first.contentKey, 'aaaaaaaaaaaaaaaa', `${width}px: an approval echoes its asking`);
      assert.equal(first.questionIndex, 0, `${width}px: an approval names its question index`);
      assert.equal(first.answered, 0);
      assert.match(first.requestId ?? '', /^[0-9a-f][0-9a-f-]{35}$/);
      await card.getByText('已回答，等待 Agent 继续…').waitFor();

      // An unknown outcome keeps the card and offers a retry the keyboard can reach.
      await show('fedcba9876543210');
      await card.locator('.cv-pending-approval-option').nth(1).waitFor();
      await queue({ error: { message: '无法确认回答是否生效。', status: 502, code: 'answer_unknown' } });
      await card.locator('.cv-pending-approval-option').nth(1).click();
      await card.locator('.cv-pending-retry').waitFor();
      await card.locator('.cv-pending-approval-option').nth(1).focus();
      assert.ok(await tabUntil('cv-pending-retry'), `${width}px: Tab reaches the retry`);
      await queue({ outcome: 'delivered' });
      await app.page.keyboard.press('Enter');
      await app.page.waitForFunction('window.qa.answers.length === 3');
      assert.equal((await answers())[2].promptId, 'fedcba9876543210', `${width}px: the retry reads the current approval`);
      assert.equal((await answers())[2].contentKey, 'aaaaaaaaaaaaaaaa', `${width}px: the retry keeps the asking identity`);
      assert.equal((await answers())[2].questionIndex, 0, `${width}px: the retry keeps the question index`);
      assert.notEqual((await answers())[2].requestId, first.requestId, 'the retry is a new attempt');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a trust prompt is one readable choice on desktop and phone', { timeout: 90000 }, async () => {
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const questions = [{ header: 'Pi', question: 'Pi 需要信任这个项目目录才能开始', custom: false, options: [{ label: '信任此目录', description: '与 Pi 菜单中的 Trust 相同' }] }];
      const prompt: AgentPrompt = {
        id: 'trust-screen', kind: 'trust', title: 'Pi 需要信任这个项目目录', questions, allowCancel: false, source: 'terminal', confidence: 'parsed',
      };
      const agent = {
        ...props().agent, kind: 'pi' as const, name: 'Pi', status: 'queued' as const, inputReady: false,
        pendingInput: { kind: 'trust' as const, callId: 'pi-trust', promptId: 'trust-screen', contentKey: 'cccccccccccccccc', questions, prompt },
      };
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent })})`);
      const card = app.page.locator('.cv-pending-inline');
      await card.waitFor();
      assert.match(await card.innerText(), /Pi 需要信任这个项目目录/, `${width}px: the trust heading is readable`);
      assert.match(await card.innerText(), /信任此目录/, `${width}px: the single trust option is readable`);
      assert.match(await card.innerText(), /与 Pi 菜单中的 Trust 相同/, `${width}px: the option keeps its explanation`);
      assert.equal(await card.locator('.cv-pending-answer').count(), 0, `${width}px: trust never accepts free text`);
      assert.equal(await card.locator('[aria-label="终端当前画面"]').count(), 0, `${width}px: trust never falls back to the raw screen`);
      assert.equal(await card.locator('.cv-pending-key').count(), 0, `${width}px: trust has no approval shortcut badges`);
      assert.equal(await app.page.evaluate('document.querySelectorAll("button button").length'), 0, `${width}px: no nested buttons`);
      assert.equal(await app.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, `${width}px: the card stays inside the viewport`);
      const option = card.locator('.cv-pending-options button').first();
      const box = (await option.boundingBox())!;
      assert.ok(box.width > 0 && box.height >= (mobile ? 44 : 34), `${width}px: the option keeps a readable touch/click target (${box.height}px)`);
      assert.ok(await option.evaluate(node => node.scrollWidth <= node.clientWidth), `${width}px: the trust label is not clipped`);

      await option.click();
      await app.page.waitForFunction('window.qa.answers.length === 1');
      const answer = ((await app.page.evaluate('window.qa.answers')) as AnswerPayload[])[0]!;
      assert.equal(answer.option, 0, `${width}px: trust sends its only option`);
      assert.equal(answer.answered, 0);
      assert.equal(answer.promptId, 'trust-screen', `${width}px: the card echoes the verified prompt identity`);
      assert.equal(answer.contentKey, 'cccccccccccccccc', `${width}px: the card echoes the asking it rendered`);
      assert.equal(answer.questionIndex, undefined, `${width}px: no question index is invented when the server sent none`);
      await card.getByText('已回答，等待 Agent 继续…').waitFor();
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('phones submit a free-text answer only from its button', { timeout: 60000 }, async () => {
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const agent = {
        ...props().agent, status: 'queued' as const, inputReady: false,
        pendingInput: { callId: 'ask', questions: [{ header: 'Route', question: 'PICK_PATH', options: [{ label: 'Fast' }] }] },
      };
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent })})`);
      const form = app.page.locator('.cv-pending-answer');
      await form.waitFor();
      const input = form.locator('input');
      const answers = () => app.page.evaluate('window.qa.answers') as Promise<AnswerPayload[]>;
      await input.fill('自由回答');
      await input.press('Enter');
      if (mobile) {
        assert.equal((await answers()).length, 0, `${width}px: the phone keyboard never submits an answer`);
        assert.match(await input.getAttribute('placeholder') ?? '', /点发送回答按钮/, 'the phone placeholder names the button');
        await form.getByRole('button', { name: '发送回答' }).click();
        await app.page.waitForFunction('window.qa.answers.length === 1');
        assert.equal((await answers())[0].text, '自由回答');
      } else {
        await app.page.waitForFunction('window.qa.answers.length === 1');
        assert.equal((await answers())[0].text, '自由回答', `${width}px: desktop Enter still submits the answer`);
      }
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a live process group says 处理中 with the sheen, then reports its duration', { timeout: 30000 }, async () => {
  const app = await openComposer(400, 800);
  try {
    const messages = [
      { id: 'p1', runId: 'r', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'thinking', text: '想一下' }, { type: 'tool', name: 'Bash', target: 'npm test', status: 'done' }] },
      { id: 'p2', runId: 'r', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'tool', name: 'Read', target: 'src/main.ts', status: 'running' }] },
    ];
    const run = { id: 'r', panelId: 'p', agentId: 'a', status: 'running', steps: [{ id: 'herdr', label: 'Herdr 正在工作', status: 'running' }], startedAt: '2026-01-01T00:00:00Z', requestId: '', prompt: '', contexts: [], userMessageId: '' };
    await app.page.evaluate(`window.qa.update(${JSON.stringify({ messages, runs: [run] })})`);
    const lead = app.page.locator('.cv-activity-lead');
    await lead.waitFor();
    assert.equal(await lead.innerText(), '处理中', 'a running group names its state');
    assert.ok(await lead.evaluate(node => node.classList.contains('is-live')), 'the live group is marked for the sheen');
    assert.equal(await lead.evaluate(node => getComputedStyle(node).animationName), 'cv-activity-sheen', 'the light band sweeps the word');
    const before = await lead.evaluate(node => getComputedStyle(node).backgroundPosition);
    await app.page.waitForTimeout(250);
    assert.notEqual(await lead.evaluate(node => getComputedStyle(node).backgroundPosition), before, 'the sweep is actually moving');

    const done = { ...run, status: 'done', endedAt: '2026-01-01T00:02:55Z' };
    await app.page.evaluate(`window.qa.update(${JSON.stringify({ messages, runs: [done] })})`);
    await app.page.waitForFunction(`document.querySelector('.cv-activity-lead')?.textContent === '处理 2 分 55 秒'`);
    assert.equal(await app.page.locator('.cv-activity-lead.is-live').count(), 0, 'a finished group stops sweeping');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the composer @ list groups conversations above files and inserts a pane reference', { timeout: 60000 }, async () => {
  const mentionTargets = [
    { paneId: 'wY:p8H', panelId: 'tab-b', title: '打包发布', kind: 'claude' as const, status: 'running' as const, activeAt: '2026-11-13T00:00:00.000Z' },
    { paneId: 'wY:p9A', panelId: 'tab-c', title: '前端修复', kind: 'codex' as const, status: 'idle' as const, activeAt: '2026-11-12T00:00:00.000Z' },
  ];
  for (const [width, height, label] of [[1200, 800, 'desktop'], [390, 844, 'mobile']] as const) {
    const app = await openComposer(width, height, [], { mentionTargets });
    try {
      const box = app.page.locator('textarea');
      await box.click();
      await box.pressSequentially('@');
      const conversations = app.page.locator('.cv-popup-option.is-conversation');
      await conversations.first().waitFor();
      const file = app.page.locator('.cv-popup-option:not(.is-conversation)').first();
      await file.waitFor();
      assert.deepEqual(await app.page.locator('.cv-popup-group').allInnerTexts(), ['对话', '文件'], `${label}: conversations come first`);
      assert.equal(await conversations.count(), 2, `${label}: every mentionable conversation is listed`);
      assert.match(await conversations.first().innerText(), /打包发布/);
      assert.match(await conversations.first().innerText(), /Claude Code/);

      await conversations.first().click();
      assert.equal(await box.inputValue(), '@打包发布（wY:p8H）', `${label}: the pane id travels in the message`);
      assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), [], `${label}: a conversation is not a file context`);

      // A file still lands in contexts and never in the text.
      await box.fill('');
      await box.pressSequentially('@mai');
      const matchingFile = app.page.locator('.cv-popup-option:not(.is-conversation)').first();
      await matchingFile.waitFor();
      await matchingFile.click();
      assert.equal(await box.inputValue(), '', `${label}: a file mention stays out of the text`);
      assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['src/main.ts']);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

/** Serve the real composer so the add menu, picker and uploads run in a browser. */
/** `CAPTURE_PROMPT_EVIDENCE=1` regenerates the documented card screenshots. */
const evidenceDir = process.env.CAPTURE_PROMPT_EVIDENCE
  ? fileURLToPath(new URL('../docs/evidence/phase2-prompt-kinds/', import.meta.url))
  : null;
async function captureCard(card: import('playwright').Locator, name: string) {
  if (!evidenceDir) return;
  mkdirSync(evidenceDir, { recursive: true });
  await card.screenshot({ path: join(evidenceDir, name) });
}

test("Claude's safety check keeps both explicit choices on desktop and phone", { timeout: 90000 }, async () => {
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const questions = [{ header: 'Claude Code', question: 'Quick safety check: Is this a project you created or one you trust?', custom: false, options: [
        { label: 'No, exit', description: '退出这次启动' },
        { label: 'Yes, I trust this folder', description: '信任这个项目目录' },
      ] }];
      const prompt: AgentPrompt = {
        id: 'claude-safety', kind: 'trust', title: 'Claude Code 安全确认', questions, allowCancel: false, source: 'terminal', confidence: 'parsed',
      };
      const agent = {
        ...props().agent, kind: 'claude' as const, name: 'Claude Code', status: 'queued' as const, inputReady: false,
        pendingInput: { kind: 'trust' as const, callId: 'claude-safety', promptId: 'claude-safety', contentKey: 'dddddddddddddddd', questions, prompt, text: 'Do you trust the files in this folder?\nRAW_SAFETY_SCREEN_SHOULD_NOT_RENDER' },
      };
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent })})`);
      const card = app.page.locator('.cv-pending-inline');
      await card.waitFor();
      assert.match(await card.innerText(), /Claude Code 安全确认/, `${width}px: the safety heading is readable`);
      assert.match(await card.innerText(), /No, exit/, `${width}px: the safe exit stays visible`);
      assert.match(await card.innerText(), /Yes, I trust this folder/, `${width}px: the trust choice keeps the CLI wording`);
      assert.equal(await card.getByText('RAW_SAFETY_SCREEN_SHOULD_NOT_RENDER').count(), 0, `${width}px: the raw safety screen stays out of the card`);
      assert.equal(await card.locator('.cv-pending-answer').count(), 0, `${width}px: trust never accepts free text`);
      assert.equal(await card.locator('.cv-pending-key').count(), 0, `${width}px: trust has no approval shortcut badges`);
      assert.equal(await app.page.evaluate('document.querySelectorAll("button button").length'), 0, `${width}px: no nested buttons`);
      assert.equal(await app.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, `${width}px: the card stays inside the viewport`);
      assert.equal(await card.locator('.cv-pending-options button').count(), 2, `${width}px: both CLI choices render`);
      for (const option of await card.locator('.cv-pending-options button').all()) {
        const box = (await option.boundingBox())!;
        assert.ok(box.width > 0 && box.height >= (mobile ? 44 : 34), `${width}px: each choice keeps a readable target (${box.height}px)`);
        assert.ok(await option.evaluate(node => node.scrollWidth <= node.clientWidth), `${width}px: the choice label is not clipped`);
      }
      await captureCard(card, mobile ? 'trust-mobile.png' : 'trust-desktop.png');

      await card.locator('.cv-pending-options button').nth(1).click();
      await app.page.waitForFunction('window.qa.answers.length === 1');
      const answer = ((await app.page.evaluate('window.qa.answers')) as AnswerPayload[])[0]!;
      assert.equal(answer.option, 1, `${width}px: the second choice is the trust option`);
      assert.equal(answer.promptId, 'claude-safety', `${width}px: the card echoes the verified prompt identity`);
      assert.equal(answer.contentKey, 'dddddddddddddddd', `${width}px: the card echoes the asking it rendered`);
      await card.getByText('已回答，等待 Agent 继续…').waitFor();
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a terminal-kind prompt keeps its screen and keys usable on desktop and phone', { timeout: 90000 }, async () => {
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const agent = {
        ...props().agent, kind: 'claude' as const, name: 'Claude Code', status: 'queued' as const, inputReady: false,
        pendingInput: { kind: 'terminal' as const, text: 'Pick a model:\n❯ 1. Fast\n  2. Careful\nTERMINAL_ONLY_SCREEN' },
      };
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent })})`);
      const card = app.page.locator('.cv-pending-inline');
      await card.waitFor();
      assert.match(await card.innerText(), /TERMINAL_ONLY_SCREEN/, `${width}px: the unparsed screen stays readable`);
      assert.equal(await card.locator('.cv-pending-approval').count(), 0, `${width}px: a terminal card is never dressed up as approval`);
      assert.equal(await card.locator('.cv-pending-options').count(), 0, `${width}px: no options are invented`);
      assert.equal(await app.page.evaluate('document.querySelectorAll("button button").length'), 0, `${width}px: no nested buttons`);
      assert.equal(await app.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, `${width}px: the screen stays inside the viewport`);
      const keys = card.locator('[aria-label="快捷回答"] button');
      assert.equal(await keys.count(), 6, `${width}px: every quick key is available`);
      if (mobile) {
        const box = (await keys.first().boundingBox())!;
        assert.ok(box.height >= 40, `phone keys stay thumb sized (${box.height}px)`);
      }
      await captureCard(card, mobile ? 'terminal-mobile.png' : 'terminal-desktop.png');

      await keys.filter({ hasText: '↓' }).click();
      await app.page.waitForFunction('window.qa.answers.length === 1');
      const answer = ((await app.page.evaluate('window.qa.answers')) as AnswerPayload[])[0]!;
      assert.deepEqual(answer.keys, ['down'], `${width}px: the quick key sends the CLI key, not text`);
      assert.equal(answer.promptId, undefined, `${width}px: an unparsed screen has no prompt identity to echo`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

async function openComposer(width = 1200, height = 800, commandFixtures: SlashCommand[] = [], patch: Partial<ConversationProps> = {}, touch = false, engine: 'chromium' | 'webkit' = 'chromium') {
  const bundle = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Conversation } from './src/components/Conversation';
      import { ApiError } from './src/api';
      const root = createRoot(document.getElementById('root'));
      const state = ${JSON.stringify({ ...props(), ...patch })};
      const commands = ${JSON.stringify(commandFixtures)};
      const qa = window.qa = { state, draft: state.draft, calls: [], uploaded: '', opened: [], sends: [], retries: [], reconciles: [], discards: [], submits: [], clears: [], configs: [], configCancels: [], submitError: '', clearError: '', discardError: '', answers: [], answerQueue: [], update(patch) { Object.assign(state, patch); render(); } };
      Object.assign(state, {
        onOpenFile: path => { qa.opened.push(path); },
        onDraft: draft => { qa.draft = draft; state.draft = draft; render(); },
        onConfigure: async patch => { qa.configs.push(patch); },
        onCancelConfig: async () => { qa.configCancels.push(true); },
        onSend: async confirm => { qa.sends.push({ confirm: !!confirm, text: state.draft.text }); },
        onPendingSend: async id => { qa.retries.push(id); },
        onPendingReconcile: async id => { qa.reconciles.push(id); },
        onPendingDiscard: async id => { qa.discards.push(id); if (qa.discardError) throw new Error(qa.discardError); },
        onPendingSubmit: async id => { qa.submits.push(id); if (qa.submitError) throw new Error(qa.submitError); },
        onPendingClear: async id => { qa.clears.push(id); if (qa.clearError) throw new Error(qa.clearError); },
        onAnswer: async input => {
          qa.answers.push(input);
          const next = qa.answerQueue.shift() ?? { outcome: 'delivered' };
          if (next.delay) await new Promise(resolve => setTimeout(resolve, next.delay));
          if (next.error) throw new ApiError(next.error.message, next.error.status, next.error.code);
          return { ok: true, requestId: input.requestId, ...next };
        },
        onUploadFile: async file => { qa.uploaded = file.name; return '.herdr-attachments/' + file.name; },
        listCommands: async () => commands,
        listProjectFiles: async path => { qa.calls.push(path); return path === ''
          ? [{ name: 'src', path: 'src', type: 'directory', size: 0 }, { name: 'README.md', path: 'README.md', type: 'file', size: 12 }]
          : [{ name: 'main.ts', path: 'src/main.ts', type: 'file', size: 2048 }]; },
        searchFiles: async () => [{ name: 'main.ts', path: 'src/main.ts', type: 'file', size: 2048 }],
      });
      function render() { root.render(<Conversation {...state} />); }
      render();
    `, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const tokens = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/conversation.css', import.meta.url), 'utf8');
  const imageCss = readFileSync(new URL('../src/components/inline-image.css', import.meta.url), 'utf8');
  return serveBundle(bundle.outputFiles[0].text, width, height, tokens + css + imageCss, touch, engine);
}

/** One served probe page and its teardown. */
interface BrowserApp { page: Page; errors: string[]; close: () => Promise<void> }

/** Serves one compiled bundle with the real tokens and conversation styles. */
async function serveBundle(script: string, width: number, height: number, css: string, touch = false, engine: 'chromium' | 'webkit' = 'chromium'): Promise<BrowserApp> {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    const viewport = touch ? '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">' : '';
    response.end(`${viewport}<style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}${css}</style><div id="root"></div><script>${script.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browserType = engine === 'webkit' ? webkit : chromium;
  let browser;
  try {
    browser = await browserType.launch({ headless: true });
  } catch (error) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    throw error;
  }
  const page = touch
    ? await (await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })).newPage()
    : await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator('textarea').waitFor();
  return { page, errors, close: async () => { await browser.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}

/** Counts real Markdown renders without touching production code. */
const markdownCounter: Plugin = {
  name: 'count-markdown-renders',
  setup(api) {
    api.onResolve({ filter: /^react-markdown$/ }, () => ({ path: 'markdown-counter', namespace: 'counter' }));
    api.onLoad({ filter: /.*/, namespace: 'counter' }, () => ({
      contents: `import React from 'react';
        import Markdown from ${JSON.stringify(fileURLToPath(new URL('../node_modules/react-markdown/index.js', import.meta.url)))};
        export default function CountedMarkdown(props) {
          window.__markdownRenders = (window.__markdownRenders || 0) + 1;
          return React.createElement(Markdown, props);
        }`,
      loader: 'js',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    }));
  },
};

/**
 * A host that rebuilds its function props on every render, the way App does.
 * Typing or any workbench state change re-renders it with fresh callback identities.
 */
async function openMemoProbe(width: number, messages: unknown[]): Promise<BrowserApp> {
  const bundle = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Conversation } from './src/components/Conversation';
        const state = ${JSON.stringify({ ...props(), messages })};
        const root = createRoot(document.getElementById('root'));
        window.qa = {};
        Object.assign(state, {
          onDraft: () => {},
          onSend: async () => {}, onUploadFile: async () => '', onStop: async () => {}, onRetry: async () => {},
          onAnswer: async () => ({ ok: true, outcome: 'delivered', requestId: 'r' }),
          onConfigure: async () => {}, onCancelConfig: async () => {},
          searchFiles: async () => [], listProjectFiles: async () => [], listCommands: async () => [],
          onDismissSuggestions: () => {},
        });
        const stableOpenFile = state.onOpenFile;
        function Host() {
          const [, force] = React.useState(0);
          React.useEffect(() => { window.qa.bump = () => force(n => n + 1); }, []);
          return <Conversation {...state} onOpenFile={stableOpenFile} onOpenBackgroundTask={() => {}} onLoadEarlier={async () => {}} />;
        }
        root.render(<Host />);
      `,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
    plugins: [markdownCounter],
  });
  const tokens = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/conversation.css', import.meta.url), 'utf8');
  const imageCss = readFileSync(new URL('../src/components/inline-image.css', import.meta.url), 'utf8');
  return serveBundle(bundle.outputFiles[0].text, width, 800, tokens + css + imageCss);
}

/** A real PNG the browser can decode, so tests can assert the rendered size. */
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(buffer: Buffer): number {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function pngBytes(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; // 8-bit truecolour
  // Every row starts with filter type 0; the pixels themselves stay black.
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(height * (1 + width * 3)))), chunk('IEND', Buffer.alloc(0))]);
}

const imageBlock = (id: string, path: string) => ({ id, agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'image', path }] });
// React commits the replacement asynchronously, so wait on the new message, never on any <img>.
const imageLoaded = (id: string) => `(() => { const image = document.querySelector('article[data-message-id="${id}"] .cv-image img'); return !!image && image.complete && image.naturalWidth > 0; })()`;

test('inline images load near the viewport, size per layout and open the file viewer', { timeout: 90000 }, async () => {
  const wide = pngBytes(700, 100);
  const tall = pngBytes(100, 1000);
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height);
    try {
      const served: string[] = [];
      let body = wide;
      let status = 200;
      await app.page.route('**/asset?**', async route => {
        served.push(new URL(route.request().url()).searchParams.get('path') ?? '');
        await route.fulfill({ status, contentType: status === 200 ? 'image/png' : 'application/json', body: status === 200 ? body : Buffer.from('{"error":"无法预览图片"}') });
      });
      const card = app.page.locator('.cv-image');
      // A project-internal absolute path is sent project-relative; the viewer still gets the original.
      await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify([imageBlock('img-wide', '/tmp/demo/shots/wide.png')])} })`);
      await card.waitFor();
      // The card is a real button with the file's name, and the bytes come through the asset route.
      assert.equal(await card.getAttribute('aria-label'), '放大查看图片：/tmp/demo/shots/wide.png');
      await app.page.waitForFunction(imageLoaded('img-wide'));
      assert.deepEqual(served, ['shots/wide.png'], 'the project-internal path reaches the asset route relative');
      const cardBox = await card.boundingBox();
      const messageBox = await app.page.locator('article[data-message-id="img-wide"]').boundingBox();
      assert.ok(cardBox && messageBox);
      if (mobile) assert.ok(Math.abs(cardBox.width - messageBox.width) <= 1, `the phone card fills the message width (${cardBox.width} vs ${messageBox.width})`);
      else assert.ok(Math.abs(cardBox.width - 520) <= 1, `the desktop card stops at 520px (${cardBox.width})`);
      const sideways = await app.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sideways[0] <= sideways[1], `the picture never scrolls the page sideways (${sideways[0]} <= ${sideways[1]})`);
      await card.click();
      assert.deepEqual(await app.page.evaluate('window.qa.opened'), ['/tmp/demo/shots/wide.png']);

      // A tall picture is capped by height, never stretched into a broken aspect ratio.
      body = tall;
      await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify([imageBlock('img-tall', 'shots/tall.png')])} })`);
      await app.page.waitForFunction(imageLoaded('img-tall'));
      const tallBox = await app.page.locator('.cv-image img').boundingBox();
      assert.ok(tallBox);
      assert.ok(Math.abs(tallBox.height - (mobile ? 260 : 360)) <= 1, `the ${mobile ? 'phone' : 'desktop'} picture keeps its ${mobile ? 260 : 360}px ceiling (${tallBox.height})`);

      // A refused file is a compact placeholder that still opens the viewer. An absolute
      // path outside the project is passed through unchanged, as the preview scope expects.
      status = 404;
      await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify([imageBlock('img-missing', '/private/tmp/outside.png')])} })`);
      const missing = app.page.locator('.cv-image.is-error');
      await missing.waitFor();
      assert.equal(served.at(-1), '/private/tmp/outside.png', 'an outside file keeps its absolute path');
      assert.match(await missing.innerText(), /无法预览图片 · 点击打开/);
      assert.equal(await missing.locator('img').count(), 0, 'a refused file never reaches an <img>');
      assert.equal(await missing.evaluate(node => getComputedStyle(node).height === '180px'), false, 'the error placeholder is compact, not the loading skeleton');
      await missing.focus();
      await missing.press('Enter');
      assert.deepEqual(await app.page.evaluate('window.qa.opened'), ['/tmp/demo/shots/wide.png', '/private/tmp/outside.png'], 'Enter opens the focused card');

      if (mobile) {
        // A picture is part of the answer, so the folded process rows never hide it.
        status = 200; body = wide;
        await app.page.evaluate(`window.qa.update({ messages: [{ id: 'img-mixed', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'thinking', text: '想一下' }, { type: 'tool', name: 'Read', target: 'shots/mixed.png', status: 'done' }, { type: 'image', path: 'shots/mixed.png' }] }] })`);
        await app.page.locator('.cv-activity').waitFor();
        await app.page.locator('article[data-message-id="img-mixed"] > .cv-image').waitFor();
        assert.equal(await app.page.locator('.cv-activity .cv-image').count(), 0, 'the picture stays outside the folded process trace');
      }
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a long transcript only requests pictures that come near the viewport', { timeout: 60000 }, async () => {
  const app = await openComposer(1200, 800);
  try {
    const requested: string[] = [];
    await app.page.route('**/asset?**', async route => {
      requested.push(new URL(route.request().url()).searchParams.get('path') ?? '');
      await route.fulfill({ status: 200, contentType: 'image/png', body: pngBytes(40, 40) });
    });
    const messages = [
      imageBlock('img-far', 'shots/far.png'),
      ...Array.from({ length: 130 }, (_, index) => ({ id: `filler-${index}`, agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: `第 ${index} 段说明。${'用来撑高对话的长文字。'.repeat(14)}` }] })),
    ];
    await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify(messages)} })`);
    // Past 100 messages the transcript is virtualized, so the far picture is not even mounted.
    await app.page.locator('.cv-scroll[data-virtualized=true]').waitFor();
    await app.page.getByText('第 129 段说明', { exact: false }).waitFor();
    assert.equal(await app.page.locator('.cv-image.is-loading').count(), 0, 'the virtual window never mounts a picture far above');
    assert.deepEqual(requested, [], 'nothing is fetched while the picture stays far above the viewport');
    await app.page.locator('.cv-scroll').evaluate(node => { node.scrollTop = 0; });
    await app.page.waitForFunction(imageLoaded('img-far'));
    assert.deepEqual(requested, ['shots/far.png'], 'scrolling the picture into range fetches it once');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the add menu browses project directories and picked files become context', { timeout: 30000 }, async () => {
  const app = await openComposer();
  try {
    await app.page.getByRole('button', { name: '添加附件' }).click();
    await app.page.getByRole('menuitem', { name: /项目文件/ }).click();
    await app.page.locator('.cv-picker-list').getByRole('button', { name: /src/ }).click();
    await app.page.locator('.cv-picker-list').getByRole('button', { name: /main\.ts/ }).click();
    await app.page.getByRole('button', { name: '添加', exact: true }).click();
    assert.deepEqual(await app.page.evaluate('window.qa.calls'), ['', 'src']);
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['src/main.ts']);
    assert.match(await app.page.locator('.cv-context-chip').innerText(), /src\/main\.ts/);
    assert.equal(await app.page.locator('.cv-project-picker').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the add menu uploads any file without putting its path into the message', { timeout: 30000 }, async () => {
  const app = await openComposer();
  try {
    await app.page.getByRole('button', { name: '添加附件' }).click();
    await app.page.getByRole('menuitem', { name: /上传文件/ }).click();
    await app.page.locator('input[type=file]:not([accept])').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# notes') });
    await app.page.waitForFunction(`window.qa.uploaded === 'notes.md'`);
    await app.page.locator('.cv-attachment.is-file').waitFor();
    assert.match(await app.page.locator('.cv-attachment.is-file').innerText(), /notes\.md/);
    // The path reaches the Agent as a context file; the composer only shows the chip.
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['.herdr-attachments/notes.md']);
    assert.equal(await app.page.locator('textarea').inputValue(), '');
    assert.equal(await app.page.locator('.cv-context-chip').count(), 0, 'the chip already stands for the path');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('dropping a file on the transcript turns it into an attachment', { timeout: 30000 }, async () => {
  const app = await openComposer();
  try {
    await app.page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# notes'], 'dropped.md', { type: 'text/markdown' }));
      const pane = document.querySelector('.conversation')!;
      for (const type of ['dragenter', 'dragover']) pane.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await app.page.locator('.cv-drop-overlay').waitFor();
    assert.match(await app.page.locator('.cv-drop-overlay').innerText(), /松开以添加附件/);

    await app.page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# notes'], 'dropped.md', { type: 'text/markdown' }));
      document.querySelector('.conversation')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await app.page.waitForFunction(`window.qa.uploaded === 'dropped.md'`);
    await app.page.locator('.cv-attachment.is-file').waitFor();
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['.herdr-attachments/dropped.md']);
    assert.equal(await app.page.locator('.cv-drop-overlay').count(), 0, 'the overlay leaves once the drop lands');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('dragging text never arms the attachment overlay', { timeout: 30000 }, async () => {
  const app = await openComposer();
  try {
    await app.page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'just text');
      document.querySelector('.conversation')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: data }));
      document.querySelector('.conversation')!.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    assert.equal(await app.page.locator('.cv-drop-overlay').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('removing an attachment drops its context and never edits the typed text', { timeout: 30000 }, async () => {
  const app = await openComposer();
  try {
    await app.page.locator('textarea').fill('看一下这张图');
    await app.page.getByRole('button', { name: '添加附件' }).click();
    await app.page.getByRole('menuitem', { name: /上传图片/ }).click();
    await app.page.locator('input[type=file][accept="image/*"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') });
    await app.page.waitForFunction(`window.qa.draft.contexts.length === 1`);
    assert.equal(await app.page.locator('textarea').inputValue(), '看一下这张图');
    await app.page.getByRole('button', { name: '移除 shot.png' }).click();
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), []);
    assert.equal(await app.page.locator('textarea').inputValue(), '看一下这张图');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('phones use an iOS action sheet and a full page picker instead of popovers', { timeout: 30000 }, async () => {
  const app = await openComposer(390, 844);
  try {
    await app.page.getByRole('button', { name: '添加附件' }).click();
    const sheet = app.page.locator('.cv-action-sheet');
    await sheet.waitFor();
    assert.equal(await app.page.locator('.cv-add-menu').count(), 0, 'the desktop popover stays off phones');
    assert.deepEqual(await sheet.getByRole('menuitem').allInnerTexts(), ['项目文件', '拍照', '上传图片', '上传文件']);
    assert.match(await sheet.locator('.ui-overlay-title').innerText(), /添加附件/);
    assert.ok(await sheet.getByRole('button', { name: '取消' }).isVisible());

    await sheet.getByRole('menuitem', { name: '项目文件' }).click();
    const picker = app.page.locator('.cv-picker-sheet');
    await picker.waitFor();
    assert.equal(await app.page.locator('.cv-project-picker').count(), 0);
    assert.match(await picker.locator('.ui-overlay-title').innerText(), /项目文件/);
    await picker.locator('.cv-picker-list').getByRole('button', { name: /src/ }).click();
    await picker.locator('.cv-picker-list').getByRole('button', { name: /main\.ts/ }).click();
    assert.equal(await picker.locator('.cv-popup-option[aria-pressed="true"]').count(), 1, 'a phone row shows a round selection mark');
    await picker.getByRole('button', { name: '添加 (1)', exact: true }).click();
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['src/main.ts']);
    assert.equal(await app.page.locator('.cv-sheet-layer').count(), 0);

    // A phone upload follows the same contract: the thumbnail stands in, the text stays untouched.
    await app.page.getByRole('button', { name: '添加附件' }).click();
    await sheet.getByRole('menuitem', { name: '上传图片' }).click();
    await app.page.locator('input[type=file][accept="image/*"]:not([capture])').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') });
    await app.page.locator('.cv-attachment').waitFor();
    assert.deepEqual(await app.page.evaluate('window.qa.draft.contexts'), ['src/main.ts', '.herdr-attachments/shot.png']);
    assert.equal(await app.page.locator('textarea').inputValue(), '');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a phone shows the sent bubble at once and retries from an action sheet', { timeout: 30000 }, async () => {
  const app = await openComposer(390, 844);
  try {
    const message = { id: 'pending:phone', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', pendingId: 'phone', delivery: 'sending', blocks: [{ type: 'text', text: '马上就到' }] };
    await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify([message])} })`);
    const bubble = app.page.locator('article[data-message-id="pending:phone"]');
    await bubble.waitFor();
    assert.equal(await bubble.evaluate(element => element.classList.contains('cv-message-sent')), true, 'the bubble springs up from the composer on a phone');
    assert.equal(await bubble.locator('.cv-send-spinner').count(), 1);
    assert.doesNotMatch(await bubble.innerText(), /发送中/, 'the status never enters the bubble text');
    await bubble.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    const sendingBox = await bubble.boundingBox();
    await bubble.evaluate(element => { element.dataset.qaKeep = '1'; });
    await app.page.evaluate(`window.qa.update({ messages: ${JSON.stringify([{ ...message, delivery: 'error', deliveryError: '网络中断' }])} })`);
    await bubble.locator('.cv-send-failed').waitFor();
    assert.equal(await bubble.evaluate(element => element.dataset.qaKeep), '1', 'the failed state lands on the same bubble');
    assert.deepEqual(await bubble.boundingBox(), sendingBox, 'the bubble keeps its geometry while the status changes');

    await bubble.locator('.cv-send-failed').click();
    const sheet = app.page.locator('.cv-action-sheet');
    await sheet.waitFor();
    assert.deepEqual(await sheet.locator('.cv-action-group button').allInnerTexts(), ['重新发送', '删除']);
    await sheet.getByRole('menuitem', { name: '重新发送' }).click();
    await app.page.waitForFunction('window.qa.retries.length === 1');
    assert.deepEqual(await app.page.evaluate('window.qa.retries'), ['phone']);
    assert.equal(await app.page.locator('.cv-sheet-layer').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a failed send shows its terminal frame inline and forwards keys on both layouts', { timeout: 90000 }, async () => {
  for (const [width, height] of [[1200, 800], [390, 844]] as const) {
    const pending = [{ id: 'term', agentId: 'a', panelId: 'p', text: 'hello', contexts: [], state: 'error' as const, error: '无法读取 Herdr 输入框，请稍后重试。', terminal: 'Switch model?\n❯ 1. Yes, switch', createdAt: '' }];
    const message = { id: 'pending:term', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 'term', delivery: 'error' as const, deliveryError: '无法读取 Herdr 输入框，请稍后重试。', blocks: [{ type: 'text' as const, text: 'hello' }] };
    const app = await openComposer(width, height, [], { messages: [message], pending });
    try {
      // The same inline card the question path uses, not a modal.
      const card = app.page.getByRole('region', { name: '终端需要处理' });
      await card.waitFor();
      assert.match(await card.getByLabel('终端当前画面').innerText(), /Switch model\?/);
      assert.equal(await app.page.getByRole('dialog').count(), 0, `${labelOf(width)}: the screen stays inline`);
      await card.getByRole('button', { name: 'Enter', exact: true }).click();
      await app.page.waitForFunction('window.qa.answers.length === 1');
      assert.deepEqual(await app.page.evaluate('window.qa.answers'), [{ keys: ['enter'], pendingId: 'term' }]);
      // The server clears the frame once the box is readable again; the card goes with it.
      await app.page.evaluate(`window.qa.update({ pending: window.qa.state.pending.map(item => ({ ...item, terminal: undefined })) })`);
      await card.waitFor({ state: 'detached' });
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

function labelOf(width: number) { return width < 959 ? 'mobile' : 'desktop'; }

test('slash commands load into the composer and destructive ones ask first', { timeout: 30000 }, async () => {
  const commands: SlashCommand[] = [
    { name: 'compact', description: '压缩上下文', source: 'builtin', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'offered' },
    { name: 'clear', description: '清空上下文', source: 'builtin', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'offered', danger: true },
    { name: 'config', description: '配置', source: 'builtin', forms: [{ match: 'bare', interaction: 'terminal' }], visibility: 'terminal' },
    { name: 'commit', description: '提交改动', source: 'command', origin: 'project', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'offered' },
  ];
  const app = await openComposer(1200, 800, commands);
  try {
    const textarea = app.page.locator('textarea');
    await textarea.fill('/');
    await app.page.locator('.cv-popup-option').first().waitFor();
    const labels = await app.page.locator('.cv-popup-option strong').allInnerTexts();
    assert.deepEqual(labels.sort(), ['/clear', '/commit', '/compact']);
    assert.ok(!labels.includes('/config'), 'terminal commands stay out of the menu');
    await textarea.fill('/comm');
    await app.page.locator('.cv-popup-option').filter({ hasText: '/commit' }).click();
    await app.page.locator('.cv-composer-popup').waitFor({ state: 'detached' });
    assert.equal(await textarea.inputValue(), '/commit ');
    await textarea.press('Enter');
    await app.page.waitForFunction('window.qa.sends.length === 1');
    assert.deepEqual(await app.page.evaluate('window.qa.sends'), [{ confirm: false, text: '/commit ' }]);
    await textarea.fill('/clear');
    await textarea.press('Escape');
    await app.page.locator('.cv-composer-popup').waitFor({ state: 'detached' });
    await textarea.press('Enter');
    await app.page.locator('.cv-command-confirm').waitFor();
    assert.match(await app.page.locator('.cv-command-confirm').innerText(), /清空当前对话上下文/);
    assert.equal(await app.page.evaluate('window.qa.sends.length'), 1);
    await app.page.getByRole('button', { name: '运行', exact: true }).click();
    await app.page.waitForFunction('window.qa.sends.length === 2');
    assert.deepEqual(await app.page.evaluate('window.qa.sends[1]'), { confirm: true, text: '/clear' });
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a short phone viewport keeps the command menu above the composer', { timeout: 30000 }, async () => {
  const commands: SlashCommand[] = Array.from({ length: 20 }, (_, index) => ({
    name: `cmd${index}`, description: `命令 ${index}`, source: 'builtin' as const,
    forms: [{ match: 'bare' as const, interaction: 'none' as const }], visibility: 'offered' as const,
  }));
  const app = await openComposer(390, 380, commands);
  try {
    const textarea = app.page.locator('textarea');
    await textarea.fill('/');
    await app.page.locator('.cv-popup-option').first().waitFor();
    await app.page.waitForTimeout(600);
    assert.equal(await app.page.locator('.cv-composer-popup.is-compact').count(), 1, 'a cramped menu hides secondary descriptions');
    const popup = await app.page.locator('.cv-composer-popup').boundingBox();
    const form = await app.page.locator('.cv-composer').boundingBox();
    assert.ok(popup && form);
    assert.ok(popup.y >= 0, `popup top ${popup.y} stays visible`);
    assert.ok(popup.y + popup.height <= form.y + 1, 'popup ends above the composer');
    assert.ok(popup.height <= 340, 'the room cap never grows past the desktop maximum');
    const last = app.page.locator('.cv-popup-option').last();
    await last.scrollIntoViewIfNeeded();
    assert.ok(await last.isVisible(), 'every row stays reachable by scrolling the menu');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('native file callbacks, one-time entrance, scroll intent, IME and reduced motion stay intact', { timeout: 30000 }, async () => {
  const bundle = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Conversation } from './src/components/Conversation';
      const root = createRoot(document.getElementById('root'));
      const state = ${JSON.stringify(props())};
      const qa = window.qa = { opened: [], sent: 0, entrances: {}, measurements: {}, retries: [], discards: [], update(patch) { Object.assign(state, patch); render(); }, append(message) { qa.update({ messages: [...state.messages, message] }); }, replace(id, patch) { qa.update({ messages: state.messages.map(message => message.id === id ? { ...message, ...patch } : message) }); } };
      Object.assign(state, {
        onDraft: draft => qa.update({ draft }), onSend: async () => { qa.sent++; qa.update({ draft: { text: '', contexts: [] } }); },
        onPendingSend: async id => { qa.retries.push(id); }, onPendingDiscard: async id => { qa.discards.push(id); },
        onStop: async () => {}, onRetry: async () => {}, onConfigure: async () => {}, onOpenFile: path => qa.opened.push(path),
        searchFiles: async () => [], onDismissSuggestions: () => {},
      });
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'conversation-enter') {
          const id = event.target.dataset.messageId;
          qa.entrances[id] = (qa.entrances[id] || 0) + 1;
          const row = event.target.closest('.cv-virtual-row');
          const scroller = document.querySelector('.cv-scroll');
          if (row) qa.measurements[id] = { transform: row.style.transform, height: row.offsetHeight, scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop };
        }
      });
      function render() { root.render(<Conversation {...state} />); }
      render();
    `, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const tokens = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/conversation.css', import.meta.url), 'utf8');
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}${tokens}${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('textarea').waitFor();
    await page.evaluate(`window.qa.update({ messages: [{ id: 'new', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: '[absolute](/Users/me/project/file.ts:12) [line](src/main.ts#L12) [readme](./README.md) [image](image.png) [unknown](unknown.bin) [docker](Dockerfile) [extensionless](BUILD) foo.png 查看 src/main.ts [web](https://example.com/src/main.ts) [mail](mailto:a@example.com)' }] }] })`);
    await page.waitForFunction(`window.qa.entrances.new === 1`);
    for (const label of ['absolute', 'line', 'readme', 'image', 'unknown', 'docker', 'extensionless', 'foo.png']) await page.getByRole('button', { name: label, exact: true }).click();
    assert.deepEqual(await page.evaluate('window.qa.opened'), ['/Users/me/project/file.ts:12', 'src/main.ts#L12', './README.md', 'image.png', 'unknown.bin', 'Dockerfile', 'BUILD', 'foo.png']);
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(await page.getByRole('link', { name: 'web', exact: true }).getAttribute('href'), 'https://example.com/src/main.ts');
    assert.equal(await page.getByRole('link', { name: 'mail', exact: true }).getAttribute('href'), 'mailto:a@example.com');
    await page.evaluate(`for (let index = 0; index < 8; index++) window.qa.update({ messages: [{ id: 'new', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'stream token ' + index }] }] })`);
    await page.getByText('stream token 7').waitFor();
    assert.equal(await page.evaluate('window.qa.entrances.new'), 1);
    await page.locator('textarea').fill('hello');
    await page.locator('textarea').dispatchEvent('compositionstart');
    await page.locator('textarea').press('Enter');
    assert.equal(await page.evaluate('window.qa.sent'), 0);
    await page.locator('textarea').dispatchEvent('compositionend');
    await page.locator('textarea').press('Enter');
    await page.waitForFunction('window.qa.sent === 1');
    assert.equal(await page.locator('textarea').inputValue(), '', 'the draft leaves the composer the moment you send it');
    assert.equal(await page.locator('.cv-flight').count(), 0, 'nothing travels across the screen');
    await page.evaluate(`window.qa.append({ id: 'relay', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'hello' }] })`);
    const relay = page.locator('article[data-message-id="relay"]');
    await relay.waitFor();
    assert.equal(await relay.evaluate(element => getComputedStyle(element).opacity), '1', 'your message is visible the instant it exists');
    assert.equal(await relay.evaluate(element => element.classList.contains('cv-message-enter')), false, 'a desktop appends your message without an entrance animation');
    assert.equal(await relay.evaluate(element => element.classList.contains('cv-message-sent')), false, 'the phone spring stays off the desktop');
    assert.equal(await page.locator('.cv-queue').count(), 0, 'a send that goes straight through never flashes a queue card');
    await page.evaluate(`window.qa.append({ id: 'pending-echo', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', pendingId: 'echo', delivery: 'sending', blocks: [{ type: 'text', text: 'hello' }] })`);
    const pendingEcho = page.locator('article[data-message-id="pending-echo"]');
    await pendingEcho.waitFor();
    assert.equal(await pendingEcho.locator('.cv-send-spinner').count(), 1);
    assert.doesNotMatch(await pendingEcho.innerText(), /发送中/, 'the status sits outside the bubble text');
    const sentBox = await pendingEcho.boundingBox();
    await pendingEcho.evaluate(element => { element.dataset.qaKeep = '1'; });
    await page.evaluate(`window.qa.replace('pending-echo', { delivery: undefined })`);
    await pendingEcho.locator('.cv-send-status').waitFor({ state: 'detached' });
    assert.equal(await pendingEcho.evaluate(element => element.dataset.qaKeep), '1', 'the transcript upgrade happens in place, without a remount');
    assert.deepEqual(await pendingEcho.boundingBox(), sentBox, 'clearing the status leaves the bubble geometry untouched');

    await page.evaluate(`window.qa.replace('pending-echo', { delivery: 'error', deliveryError: '网络中断' })`);
    const failed = pendingEcho.locator('.cv-send-failed');
    await failed.waitFor();
    await failed.click();
    const sendMenu = page.locator('.cv-send-menu');
    await sendMenu.waitFor();
    assert.deepEqual(await sendMenu.getByRole('menuitem').allInnerTexts(), ['重新发送', '删除']);
    await sendMenu.getByRole('menuitem', { name: '重新发送' }).click();
    await page.waitForFunction('window.qa.retries.length === 1');
    assert.deepEqual(await page.evaluate('window.qa.retries'), ['echo']);
    await failed.click();
    await sendMenu.getByRole('menuitem', { name: '删除' }).click();
    await page.waitForFunction('window.qa.discards.length === 1');
    assert.deepEqual(await page.evaluate('window.qa.discards'), ['echo']);
    await page.evaluate(`window.qa.update({ pending: [{ id: 'pending-hello', agentId: 'a', panelId: 'p', text: 'hello', contexts: [], state: 'queued', createdAt: '' }] })`);
    await page.waitForFunction(`document.querySelectorAll('.cv-queue-item').length === 1`);
    assert.equal(await page.locator('.cv-queue').evaluate(element => getComputedStyle(element).animationName), 'cv-queue-in', 'a message the Agent has not taken yet is the only thing the queue shows');
    await page.evaluate(`window.qa.update({ pending: [{ id: 'pending-hello', agentId: 'a', panelId: 'p', text: 'hello', contexts: [], state: 'sent', createdAt: '' }] })`);
    await page.waitForFunction(`!document.querySelector('.cv-queue')`, undefined, { timeout: 2000 });
    assert.equal(await page.locator('.cv-queue').count(), 0, 'a delivered message does not linger in the queue');
    await page.evaluate(`window.qa.update({ messages: Array.from({ length: 10000 }, (_, i) => ({ id: 'history-' + i, agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'history ' + i }] })) })`);
    await page.locator('.cv-scroll[data-virtualized=true]').waitFor();
    assert.ok(await page.locator('.cv-virtual-row').count() < 40);
    await page.evaluate(`document.querySelector('.cv-scroll').scrollTop = 0`);
    await page.locator('.cv-latest').waitFor();
    await page.evaluate(`window.qa.update({ messages: [...Array.from({ length: 10000 }, (_, i) => ({ id: 'history-' + i, agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: 'history ' + i }] })), { id: 'offscreen', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', runId: 'r', blocks: [{ type: 'text', text: 'last token' }] }], runs: [{ id: 'r', panelId: 'p', agentId: 'a', status: 'running', steps: [], startedAt: '', requestId: 'req', prompt: '', contexts: [], userMessageId: 'history-9999' }] })`);
    await page.waitForFunction(`document.querySelector('.cv-scroll').scrollTop < 100`);
    await page.getByRole('button', { name: '回到最新' }).click();
    await page.getByText('last token', { exact: true }).waitFor();
    assert.equal(await page.evaluate('window.qa.entrances.offscreen || 0'), 0);
    // The running dock grows into the viewport; let it settle so it is not measured as part of the entrance.
    await page.locator('.cv-running-dock').evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await page.evaluate(`window.qa.append({ id: 'virtual-arrival', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'virtual arrival' }] })`);
    await page.waitForFunction(`window.qa.measurements['virtual-arrival']`);
    await page.waitForFunction(`!document.querySelector('article[data-message-id="virtual-arrival"]').classList.contains('cv-message-enter')`);
    assert.deepEqual(await page.evaluate(`(() => {
      const row = document.querySelector('article[data-message-id="virtual-arrival"]').closest('.cv-virtual-row');
      const scroller = document.querySelector('.cv-scroll');
      return { transform: row.style.transform, height: row.offsetHeight, scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop };
    })()`), await page.evaluate(`window.qa.measurements['virtual-arrival']`), 'the entrance must not change virtual positioning or scroll geometry');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.cv-run-pulse').evaluate(element => getComputedStyle(element).animationName), 'none');
    assert.equal(await page.locator('.cv-message-streaming .cv-markdown p').evaluate(element => getComputedStyle(element, '::after').animationName), 'none');
    await page.evaluate(`window.qa.update({ messages: [{ id: 'reduced-arrival', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'reduced arrival' }] }], runs: [] })`);
    await page.getByText('reduced arrival', { exact: true }).waitFor();
    assert.equal(await page.locator('article[data-message-id="reduced-arrival"]').evaluate(element => element.classList.contains('cv-message-enter')), false);
    await page.locator('textarea').fill('reduced send');
    await page.locator('textarea').press('Enter');
    await page.waitForFunction('window.qa.sent === 2');
    assert.equal(await page.locator('textarea').inputValue(), '', 'reduced motion still clears the draft at once');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test('the capsule brings you back to the message you sent before the reply', { timeout: 30000 }, async () => {
  const app = await openComposer(760, 500);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第一件事' }] },
      { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('很长的回复 '.repeat(120))} }] },
      { id: 'u2', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第二件事：检查发送动画' }] },
      { id: 'a2', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('最后一段很长的回复 '.repeat(120))} }] },
    ] })`);
    const capsule = app.page.locator('.cv-capsule');
    await capsule.waitFor();
    assert.equal(await capsule.innerText(), '第二件事：检查发送动画', 'the capsule shows the message text on one line');
    assert.deepEqual(await capsule.locator('.cv-capsule-text').evaluate(element => ({
      whiteSpace: getComputedStyle(element).whiteSpace, overflow: getComputedStyle(element).overflowX, textOverflow: getComputedStyle(element).textOverflow,
    })), { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, 'a long draft is clipped to one line');
    // The capsule is frosted, so compare the warm grey itself rather than its alpha.
    const tones = await app.page.evaluate(() => {
      const pill = document.querySelector('.cv-capsule');
      const bubble = document.querySelector('article[data-message-id="u2"]');
      if (!pill || !bubble) return null;
      return [getComputedStyle(pill).backgroundColor, getComputedStyle(bubble).backgroundColor];
    });
    const tone = (color: string) => (color.match(/rgba?\(([^)]+)\)/)?.[1] ?? color).split(',').slice(0, 3).map(Number).join(',');
    assert.deepEqual(tones && { capsule: tone(tones[0]), bubble: tone(tones[1]) }, { capsule: '243,243,240', bubble: '243,243,240' }, 'the capsule shares the tone of your own message');
    // Older history loads automatically; no manual pill should occupy the top edge.
    await app.page.evaluate(`window.qa.update({ agent: { id: 'a', panelId: 'p', parentAgentId: null, kind: 'codex', name: 'Codex', status: 'idle', model: '', reasoning: '', history: { cursor: 0, hasMore: true } } })`);
    await app.page.waitForTimeout(200);
    assert.equal(await app.page.locator('.cv-earlier').count(), 0, 'automatic loading does not show a manual earlier-messages button');
    await capsule.click();
    await app.page.waitForFunction(`(() => {
      const scroller = document.querySelector('.cv-scroll');
      const message = document.querySelector('article[data-message-id="u2"]');
      if (!scroller || !message) return false;
      const box = scroller.getBoundingClientRect();
      const rect = message.getBoundingClientRect();
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
    })()`);
    await app.page.waitForFunction(`!document.querySelector('.cv-capsule')`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the capsule rides the scroll and dissolves before your message comes into view', { timeout: 30000 }, async () => {
  const app = await openComposer(760, 500);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第一件事' }] },
      { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('很长的回复 '.repeat(120))} }] },
      { id: 'u2', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第二件事：检查发送动画' }] },
      { id: 'a2', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('最后一段很长的回复 '.repeat(120))} }] },
    ] })`);
    await app.page.locator('.cv-capsule').waitFor();
    // Let the capsule finish fading in before scrubbing the hand-off, or a mid-fade opacity could
    // be mistaken for the dissolve.
    await app.page.waitForFunction(`(() => {
      const pill = document.querySelector('.cv-capsule');
      return !!pill && getComputedStyle(pill).opacity === '1';
    })()`);
    // Park the last line of u2 just above the top edge: this is mid hand-off, not yet visible.
    const place = (gap: number) => app.page.evaluate(gap => {
      const scroller = document.querySelector('.cv-scroll')!;
      const message = document.querySelector('article[data-message-id="u2"]')!;
      scroller.scrollTop += message.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - gap;
    }, gap);
    const read = () => app.page.evaluate(() => {
      const scroller = document.querySelector('.cv-scroll');
      const message = document.querySelector('article[data-message-id="u2"]');
      const pill = document.querySelector<HTMLElement>('.cv-capsule');
      if (!scroller || !message) return null;
      return {
        gap: message.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top,
        opacity: pill ? Number(getComputedStyle(pill).opacity) : null,
        lifted: pill ? getComputedStyle(pill).transform !== 'none' : null,
      };
    });
    await place(-12);
    await app.page.waitForFunction(`(() => {
      const pill = document.querySelector('.cv-capsule');
      return !!pill && getComputedStyle(pill).transform !== 'none' && Number(getComputedStyle(pill).opacity) < .9;
    })()`);
    const halfway = await read();
    assert.ok(halfway, 'the conversation is on screen');
    assert.ok(halfway.gap < 0, 'the message is still above the viewport while the capsule fades');
    assert.ok(halfway.opacity !== null && halfway.opacity > .1 && halfway.opacity < .9, `the capsule is half dissolved, got ${halfway.opacity}`);
    assert.equal(halfway.lifted, true, 'the capsule lifts as it dissolves');
    // Scrolling back down before the message shows restores it: the fade is the scroll, not a timer.
    await place(-80);
    await app.page.waitForFunction(`(() => {
      const pill = document.querySelector('.cv-capsule');
      return !!pill && getComputedStyle(pill).opacity === '1';
    })()`);
    // Any part of your message on screen means the capsule has done its job and gets out of the way.
    await place(24);
    await app.page.waitForFunction(`!document.querySelector('.cv-capsule')`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('jumping between messages glides instead of teleporting', { timeout: 30000 }, async () => {
  const app = await openComposer(760, 500);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第一件事' }] },
      { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('很长的回复 '.repeat(200))} }] },
      { id: 'u2', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第二件事：检查发送动画' }] },
      { id: 'a2', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('最后一段很长的回复 '.repeat(200))} }] },
    ] })`);
    await app.page.locator('.cv-capsule').waitFor();
    // The list settles its first scroll in a couple of steps; click once the chip is live.
    await app.page.waitForFunction(`(() => {
      const pill = document.querySelector('.cv-capsule');
      return !!pill && !pill.disabled && getComputedStyle(pill).opacity === '1';
    })()`);
    // Sample the scroll offset every frame while the jump is in flight.
    const trail = (selector: string) => app.page.evaluate<number[]>(`(async () => {
      const scroller = document.querySelector('.cv-scroll');
      const target = document.querySelector(${JSON.stringify(selector)});
      const seen = new Set();
      const start = performance.now();
      target.click();
      await new Promise(resolve => {
        const tick = () => {
          seen.add(Math.round(scroller.scrollTop));
          if (performance.now() - start > 800) resolve(); else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return [...seen];
    })()`);
    const back = await trail('.cv-capsule');
    assert.ok(back.length > 4, `the capsule jump passes through intermediate positions, got ${back.length}`);
    assert.ok(Math.abs(back[back.length - 1] - back[0]) > 40, 'the capsule jump actually moves');
    await app.page.waitForFunction(`!document.querySelector('.cv-capsule')`);
    // The same glide drives "back to latest".
    await app.page.evaluate(`document.querySelector('.cv-scroll').scrollTop = 0`);
    await app.page.locator('.cv-latest').waitFor();
    const latest = await trail('.cv-latest');
    assert.ok(latest.length > 4, `the back-to-latest jump passes through intermediate positions, got ${latest.length}`);
    await app.page.waitForFunction(`(() => {
      const scroller = document.querySelector('.cv-scroll');
      return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
    })()`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the capsule hugs the reading column on wide desktops instead of the window edge', { timeout: 30000 }, async () => {
  const app = await openComposer(1200, 800);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第一条' }] },
      { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('很长的回复 '.repeat(600))} }] },
    ] })`);
    await app.page.locator('.cv-capsule').waitFor();
    const overhang = await app.page.evaluate(`(() => {
      const capsule = document.querySelector('.cv-capsule').getBoundingClientRect();
      const column = document.querySelector('.cv-content').getBoundingClientRect();
      return capsule.right - column.right;
    })()`) as number;
    assert.ok(overhang <= 1, `the capsule stays inside the reading column, overhang ${overhang}px`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('wide screens trade the capsule for a rail of ticks back to your messages', { timeout: 30000 }, async () => {
  const app = await openComposer(1600, 900);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'u1', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第一条消息' }] },
      { id: 'a1', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('很长的回复 '.repeat(160))} }] },
      { id: 'u2', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第二条消息' }] },
      { id: 'a2', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: ${JSON.stringify('最后一段很长的回复 '.repeat(300))} }] },
    ] })`);
    const rail = app.page.locator('.cv-rail');
    await rail.waitFor();
    assert.equal(await rail.locator('.cv-rail-tick').count(), 2, 'one tick per message of mine');
    assert.ok(await app.page.locator('.cv-capsule').isHidden(), 'the capsule steps aside for the rail');
    const current = await rail.locator('.cv-rail-tick').evaluateAll(elements => elements.map(element => element.classList.contains('is-current')));
    assert.deepEqual(current, [false, true], 'the newest tick above the reading midline is the current one');
    await rail.locator('.cv-rail-tick').first().hover();
    await app.page.waitForFunction(`getComputedStyle(document.querySelector('.cv-rail-tick .cv-rail-peek')).visibility === 'visible'`);
    assert.match(await rail.locator('.cv-rail-peek').first().innerText(), /第一条消息/, 'hovering a tick floats the message back in');
    await rail.locator('.cv-rail-tick').first().click();
    await app.page.waitForFunction(`(() => {
      const scroller = document.querySelector('.cv-scroll');
      const message = document.querySelector('article[data-message-id="u1"]');
      if (!scroller || !message) return false;
      const box = scroller.getBoundingClientRect();
      const rect = message.getBoundingClientRect();
      return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
    })()`);
    // Crowded transcripts fall back to even spacing instead of overlapping ticks.
    await app.page.evaluate(`window.qa.update({ messages: Array.from({ length: 26 }, (_, i) => ({ id: 'm' + i, agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '第' + i + '条' }] })) })`);
    await app.page.waitForFunction(`document.querySelectorAll('.cv-rail-tick').length === 26`);
    const tops = await rail.locator('.cv-rail-tick').evaluateAll(elements => elements.map(element => Number((element as HTMLElement).style.top)));
    assert.ok(tops.every((top, at) => at === 0 || top > tops[at - 1]), `even spacing keeps ticks apart and ordered, got ${tops.join(',')}`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a phone springs your sent message into place', { timeout: 30000 }, async () => {
  const app = await openComposer(390, 844);
  try {
    await app.page.evaluate(`window.qa.update({ messages: [
      { id: 'old', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: 'old reply' }] },
      { id: 'sent', agentId: 'a', panelId: 'p', role: 'user', createdAt: '', blocks: [{ type: 'text', text: '下午三点见' }] },
    ] })`);
    const bubble = app.page.locator('article[data-message-id="sent"]');
    await bubble.waitFor();
    assert.equal(await bubble.evaluate(element => element.classList.contains('cv-message-sent')), true, 'a phone lets your message spring into place');
    assert.equal(await bubble.evaluate(element => getComputedStyle(element).animationName), 'cv-bubble-send');
    assert.equal(await app.page.locator('.cv-flight').count(), 0, 'nothing flies across the phone screen');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the config picker is hidden when only the synthetic CLI default exists', () => {
  const html = render({ capability: { kind: 'codex', name: 'Codex', available: true, models: [{ id: '', name: 'CLI 默认' }], reasoning: [''], commands: [], supportsSubagents: false } });
  assert.doesNotMatch(html, /aria-label="模型与思考强度/);
});

test('a busy Agent still offers model switching and shows the queued choice', () => {
  const capability: AgentCapability = { kind: 'codex', name: 'Codex', available: true, models: [{ id: 'model-a', name: 'A' }, { id: 'model-b', name: 'B' }], reasoning: ['', 'high', 'low'], commands: [], supportsSubagents: false };
  const agent = { ...props().agent, status: 'running' as const, model: 'model-a', reasoning: 'high', pendingConfig: { model: 'model-b', reasoning: 'low', state: 'queued' as const } };
  const html = render({ agent, capability, draft: { text: 'next', contexts: [] } });
  assert.match(html, /模型设置将在当前轮次结束后生效/);
  const trigger = html.match(/<button[^>]*aria-label="模型与思考强度[^"]*"[^>]*>/)?.[0] ?? '';
  assert.ok(trigger); assert.doesNotMatch(trigger, /disabled/);
  assert.match(html, /cv-config-trigger-model">B</);
  assert.match(html, /cv-config-trigger-reasoning">low</);
});

test('a failed model switch shows the error and leaves the picker usable', () => {
  const capability: AgentCapability = { kind: 'codex', name: 'Codex', available: true, models: [{ id: 'model-a', name: 'A' }, { id: 'model-b', name: 'B' }], reasoning: ['', 'high'], commands: [], supportsSubagents: false };
  const agent = { ...props().agent, pendingConfig: { model: 'model-b', state: 'error' as const, error: '这个模型不在本机 CLI 的模型列表中。' } };
  const html = render({ agent, capability });
  assert.match(html, /这个模型不在本机 CLI 的模型列表中/);
  const trigger = html.match(/<button[^>]*aria-label="模型与思考强度[^"]*"[^>]*>/)?.[0] ?? '';
  assert.ok(trigger); assert.doesNotMatch(trigger, /disabled/);
});

test('a running background task shows an inline capsule tag in place', () => {
  const html = render({ messages: [{
    id: 'm', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '',
    blocks: [{ type: 'tool', id: 'bg', name: 'Bash', target: 'npm run dev', status: 'running', background: { id: 'task-1', status: 'running' } }],
  }] });
  assert.match(html, /class="cv-bg-anchor is-running"/);
  assert.match(html, /class="cv-bg-anchor-label">后台</);
  assert.match(html, /class="cv-bg-anchor-dot"/);
  assert.match(html, /后台运行中/, 'the state stays available to the tooltip and screen readers');
  assert.match(html, /npm run dev/);
  assert.match(html, /<svg/, 'the shell icon is part of the tag');
  assert.doesNotMatch(html, /cv-background-pill/, 'no floating popover control sits beside the composer');
});

test('a finished background task keeps its capsule tag instead of disappearing', () => {
  const html = render({ messages: [{
    id: 'm', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '',
    blocks: [{ type: 'tool', id: 'bg', name: 'Bash', target: 'npm run dev', status: 'done', background: { id: 'task-1', status: 'done', summary: 'Background command "dev" completed (exit code 0)' } }],
  }] });
  assert.match(html, /class="cv-bg-anchor is-done"/);
  assert.match(html, /后台完成/);
  assert.match(html, /npm run dev/);
});

test('the session ledger wins over a stale block status in an old page', () => {
  const html = render({
    messages: [{
      id: 'm', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '',
      blocks: [{ type: 'tool', id: 'bg', name: 'Bash', target: 'npm run dev', status: 'running', background: { id: 'task-1', status: 'running' } }],
    }],
    backgroundTasks: [{ id: 'task-1', agentId: 'a', panelId: 'p', name: 'Bash', target: 'npm run dev', status: 'done', summary: 'finished' }],
  });
  assert.match(html, /class="cv-bg-anchor is-done"/);
  assert.match(html, /后台完成/);
});

test('the config picker keeps its effort footer inset from the content edges', { timeout: 30000 }, async () => {
  const capability: AgentCapability = {
    kind: 'codex', name: 'Codex', available: true,
    models: [{ id: '', name: 'CLI 默认' }, { id: 'model-a', name: 'Model A' }],
    reasoning: ['', 'low', 'high', 'xhigh', 'max'], commands: [], supportsSubagents: false,
  };
  const overlayCss = readFileSync(new URL('../src/ui/primitives/overlay.css', import.meta.url), 'utf8');
  const segmentedCss = readFileSync(new URL('../src/ui/primitives/segmented-control.css', import.meta.url), 'utf8');

  const desktop = await openComposer(1200, 800, [], { capability });
  try {
    await desktop.page.addStyleTag({ content: overlayCss + segmentedCss });
    await desktop.page.locator('.cv-config-trigger').click();
    await desktop.page.locator('.cv-config-pop').waitFor();
    const data = await desktop.page.evaluate(() => {
      const body = document.querySelector('.cv-config-pop .cv-config-body') as HTMLElement;
      const effort = document.querySelector('.cv-config-pop .cv-config-effort') as HTMLElement;
      const seg = document.querySelector('.cv-config-pop .ui-segmented') as HTMLElement;
      const bodyBox = body.getBoundingClientRect(), segBox = seg.getBoundingClientRect();
      return {
        bodyLeft: bodyBox.left, bodyRight: bodyBox.right, segLeft: segBox.left, segRight: segBox.right,
        bodyPad: parseFloat(getComputedStyle(body).paddingLeft),
        effortPad: parseFloat(getComputedStyle(effort).paddingLeft),
        effortBorder: getComputedStyle(effort).borderTopWidth,
      };
    });
    assert.equal(data.bodyPad, 10, 'the popover body keeps its 10px inset');
    assert.equal(data.effortPad, 10, 'the pinned effort footer gets the same inset');
    assert.equal(data.effortBorder, '1px', 'the footer is separated from the scrolling list');
    assert.ok(Math.abs(data.segLeft - (data.bodyLeft + data.bodyPad)) < 1, 'the segmented control starts at the content edge');
    assert.ok(Math.abs(data.segRight - (data.bodyRight - data.bodyPad)) < 1, 'the segmented control stops at the content edge');
    assert.deepEqual(desktop.errors, []);
  } finally { await desktop.close(); }

  const phone = await openComposer(390, 844, [], { capability });
  try {
    await phone.page.addStyleTag({ content: overlayCss + segmentedCss });
    await phone.page.locator('.cv-config-trigger').click();
    await phone.page.locator('.cv-config-sheet').waitFor();
    const data = await phone.page.evaluate(() => {
      const sheet = document.querySelector('.cv-config-sheet') as HTMLElement;
      const body = sheet.querySelector('.cv-config-body') as HTMLElement;
      const effort = sheet.querySelector('.cv-config-effort') as HTMLElement;
      const seg = sheet.querySelector('.ui-segmented') as HTMLElement;
      return {
        bodyLeft: body.getBoundingClientRect().left, segLeft: seg.getBoundingClientRect().left,
        bodyPad: parseFloat(getComputedStyle(body).paddingLeft),
        effortPad: parseFloat(getComputedStyle(effort).paddingLeft),
      };
    });
    assert.equal(data.bodyPad, 16, 'the phone body keeps its 16px inset');
    assert.equal(data.effortPad, 16, 'the phone footer gets the same inset');
    assert.ok(Math.abs(data.segLeft - (data.bodyLeft + data.bodyPad)) < 1, 'the phone segmented control aligns with the content');
    assert.deepEqual(phone.errors, []);
  } finally { await phone.close(); }
});

test('the composer grows with its content and stops at the 170px ceiling', { timeout: 30000 }, async () => {
  for (const [width, height] of [[1200, 800], [390, 844]] as const) {
    const app = await openComposer(width, height);
    try {
      const textarea = app.page.locator('textarea');
      const heightOf = () => textarea.evaluate(node => node.getBoundingClientRect().height);
      assert.equal(await app.page.evaluate(() => CSS.supports('field-sizing', 'content')), true, 'the test browser must exercise the field-sizing path');
      const emptyHeight = await heightOf();
      assert.ok(Math.abs(emptyHeight - 46) < 1, `${width}px: an empty composer keeps the two-row height (got ${emptyHeight})`);
      await textarea.fill('one\ntwo\nthree\nfour');
      await app.page.waitForFunction(() => document.querySelector('textarea')!.getBoundingClientRect().height > 50);
      const grown = await heightOf();
      assert.ok(grown > 50 && grown <= 170, `${width}px: the composer grows with its lines (${grown})`);
      const layers = await app.page.evaluate(() => {
        const field = document.querySelector('.cv-textarea') as HTMLElement;
        const highlight = document.querySelector('.cv-textarea-highlight') as HTMLElement;
        return { field: field.getBoundingClientRect().height, highlight: highlight.getBoundingClientRect().height };
      });
      assert.ok(Math.abs(layers.field - layers.highlight) < 1, `${width}px: the highlight layer tracks the grown field`);
      await textarea.fill(Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n'));
      await app.page.waitForFunction(() => Math.abs(document.querySelector('textarea')!.getBoundingClientRect().height - 170) < 1);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('an IME-confirming Enter never picks a model from the composer search', { timeout: 30000 }, async () => {
  const capability: AgentCapability = { kind: 'codex', name: 'Codex', available: true, models: [{ id: 'model-a', name: 'A' }, { id: 'model-b', name: 'B' }], reasoning: [''], commands: [], supportsSubagents: false };
  const app = await openComposer(1200, 800, [], { capability, agent: { ...props().agent, model: 'model-a' } });
  try {
    const overlayCss = readFileSync(new URL('../src/ui/primitives/overlay.css', import.meta.url), 'utf8');
    await app.page.addStyleTag({ content: overlayCss });
    await app.page.locator('.cv-config-trigger').click();
    const search = app.page.locator('.cv-config-search input');
    await search.waitFor();
    await search.fill('B');
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    assert.equal(await app.page.locator('.cv-config-trigger').getAttribute('aria-expanded'), 'true', 'IME confirmation leaves the picker open');
    assert.deepEqual(await app.page.evaluate('window.qa.configs'), [], 'IME confirmation does not apply a model');
    await search.press('Enter');
    await app.page.locator('.cv-config-pop').waitFor({ state: 'hidden' });
    assert.deepEqual(await app.page.evaluate('window.qa.configs'), [{ model: 'model-b' }], 'a plain Enter still picks the first match');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('arrow keys edit recalled history instead of overwriting it', { timeout: 60000 }, async () => {
  const app = await openComposer(1200, 800);
  try {
    await app.page.evaluate(`localStorage.setItem('better-herdr-prompt-history:a', JSON.stringify(['newest entry', 'older entry']))`);
    await app.page.reload();
    const textarea = app.page.locator('textarea');
    await textarea.waitFor();
    await textarea.click();
    await textarea.press('ArrowUp');
    assert.equal(await textarea.inputValue(), 'newest entry', 'ArrowUp recalls the newest prompt');
    await textarea.fill('edited draft');
    await textarea.press('ArrowDown');
    assert.equal(await textarea.inputValue(), 'edited draft', 'editing resets history browsing, so ArrowDown keeps the draft');

    // A multi-line entry only answers the arrow on its first/last line.
    await app.page.evaluate(`localStorage.setItem('better-herdr-prompt-history:a', JSON.stringify(['newest entry', 'middle\\nentry', 'oldest\\nentry']))`);
    await app.page.reload();
    await textarea.waitFor();
    await textarea.click();
    await textarea.press('ArrowUp');
    assert.equal(await textarea.inputValue(), 'newest entry');
    await textarea.press('ArrowUp');
    assert.equal(await textarea.inputValue(), 'middle\nentry', 'a single-line prompt still walks back once');
    await textarea.press('ArrowUp');
    assert.equal(await textarea.inputValue(), 'middle\nentry', 'the caret is on the last line, so ArrowUp moves the caret instead of replacing the draft');
    await textarea.evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(0, 0));
    await textarea.press('ArrowUp');
    assert.equal(await textarea.inputValue(), 'oldest\nentry', 'from the first line ArrowUp walks further back');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('an empty suggestion list keeps focus in the composer on Tab', { timeout: 30000 }, async () => {
  const app = await openComposer(1200, 800);
  try {
    const textarea = app.page.locator('textarea');
    await textarea.click();
    await textarea.type('/');
    await app.page.locator('.cv-composer-popup').waitFor();
    assert.equal(await app.page.locator('.cv-popup-option').count(), 0, 'the fixture has no matching command');
    assert.match(await app.page.locator('.cv-popup-state').innerText(), /没有匹配的可用命令/);
    await textarea.press('Tab');
    await app.page.waitForTimeout(40);
    assert.equal(await app.page.locator('.cv-composer-popup').count(), 1, 'an empty list does not close on Tab');
    assert.equal(await app.page.evaluate(`document.activeElement === document.querySelector('textarea')`), true, 'focus stays in the field');
    await textarea.press('Shift+Tab');
    await app.page.waitForTimeout(40);
    assert.equal(await app.page.locator('.cv-composer-popup').count(), 1, 'backward Tab stays in the field too');
    await textarea.press('Escape');
    await app.page.locator('.cv-composer-popup').waitFor({ state: 'detached' });
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the run dock is silent and one live region announces each state change', { timeout: 60000 }, async () => {
  const baseAgent = props().agent;
  const run = { id: 'r1', panelId: 'p', agentId: 'a', status: 'running', steps: [], startedAt: new Date().toISOString(), requestId: 'req', prompt: '', contexts: [], userMessageId: 'u' };
  const app = await openComposer(1200, 800);
  try {
    const live = app.page.locator('.cv-live-status');
    const dock = app.page.locator('.cv-running-dock');
    await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: { ...baseAgent, status: 'running' }, runs: [run] })})`);
    await dock.waitFor();
    assert.equal(await dock.getAttribute('aria-live'), null, 'the running dock is not a live region');
    assert.equal(await dock.getAttribute('role'), null, 'a timer container is not a status');
    await app.page.waitForFunction(`document.querySelector('.cv-live-status').textContent === '开始运行'`);
    await app.page.waitForTimeout(1200);
    assert.equal(await live.innerText(), '开始运行', 'the elapsed clock never re-announces');
    assert.equal(await app.page.locator('.cv-running-elapsed').getAttribute('role'), 'timer', 'the clock keeps its non-live timer role');

    await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: { ...baseAgent, status: 'queued', inputReady: false, pendingInput: { callId: 'ask', questions: [{ header: 'H', question: '需要回答的问题', options: [{ label: 'A' }] }] } } })})`);
    await app.page.waitForFunction(`document.querySelector('.cv-live-status').textContent === 'Agent 正在等待你的回答'`);

    await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: { ...baseAgent, status: 'running' }, runs: [run] })})`);
    await app.page.waitForFunction(`document.querySelector('.cv-live-status').textContent === '开始运行'`);

    await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: { ...baseAgent, status: 'idle' }, runs: [{ ...run, status: 'done' }] })})`);
    await app.page.waitForFunction(`document.querySelector('.cv-live-status').textContent === '运行完成'`);

    await app.page.evaluate(`window.qa.update(${JSON.stringify({ runs: [{ ...run, status: 'error' }] })})`);
    await app.page.waitForFunction(`document.querySelector('.cv-live-status').textContent === '运行失败'`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('fenced code blocks carry their language and copy in place', { timeout: 60000 }, async () => {
  const text = ['```ts', 'const x = 1;', '```', '', '```', 'plain text', '```'].join('\n');
  const message = { id: 'code', agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text }] };
  const html = render({ messages: [message] });
  assert.match(html, /class="cv-code-block"/);
  assert.match(html, /class="cv-code-lang">ts</);
  assert.equal((html.match(/class="cv-code-copy is-idle" aria-live="polite"/g) ?? []).length, 2, 'every fence gets a local copy control');

  const app = await openComposer(1200, 800, [], { messages: [message] });
  try {
    const blocks = app.page.locator('.cv-code-block');
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 2);
    assert.equal(await blocks.nth(0).locator('.cv-code-lang').innerText(), 'ts');
    assert.equal(await blocks.nth(1).locator('.cv-code-lang').count(), 0, 'a fence without a language shows no label');
    assert.equal(await app.page.evaluate('document.querySelectorAll("button button").length'), 0);

    await app.page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.qa.copiedCode = value; } } })`);
    await blocks.nth(0).locator('.cv-code-copy').click();
    await app.page.waitForFunction(`document.querySelectorAll('.cv-code-block')[0].querySelector('.cv-code-copy').textContent.includes('已复制')`);
    assert.equal(await app.page.evaluate('window.qa.copiedCode'), 'const x = 1;', 'the copied text is the fenced source without the trailing newline');
    assert.equal(await blocks.nth(0).locator('.cv-code-copy').evaluate(element => element.classList.contains('is-copied')), true);

    await app.page.evaluate(`navigator.clipboard.writeText = async () => { throw new Error('denied'); }`);
    await blocks.nth(1).locator('.cv-code-copy').click();
    await app.page.waitForFunction(`document.querySelectorAll('.cv-code-block')[1].querySelector('.cv-code-copy').textContent.includes('复制失败')`);
    assert.equal(await blocks.nth(1).locator('.cv-code-copy').evaluate(element => element.classList.contains('is-failed')), true);
    assert.equal(await app.page.evaluate('window.qa.sends.length'), 0, 'copying never sends the prompt');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the code copy control keeps its compact desktop size and reaches 44px on phones', { timeout: 60000 }, async () => {
  const message = { id: 'code', agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text: '```ts\nconst x = 1;\n```' }] };
  const measure = async (width: number) => {
    const app = await openComposer(width, 800, [], { messages: [message] });
    try {
      await app.page.locator('.cv-code-copy').waitFor();
      return await app.page.evaluate(`(() => {
        const button = document.querySelector('.cv-code-copy');
        const bar = document.querySelector('.cv-code-bar').getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          width: rect.width, height: rect.height, barHeight: bar.height,
          gap: document.querySelector('.cv-code-block pre').getBoundingClientRect().top - bar.bottom,
          hit: hit === button || !!(hit instanceof Element && hit.closest('.cv-code-copy')),
        };
      })()`) as { width: number; height: number; barHeight: number; gap: number; hit: boolean };
    } finally { await app.close(); }
  };
  const desktop = await measure(1200);
  assert.ok(desktop.height < 44, `desktop keeps the compact copy height (${desktop.height}px)`);
  assert.ok(desktop.barHeight < 44, `desktop keeps the compact bar (${desktop.barHeight}px)`);
  const phone = await measure(390);
  assert.ok(phone.width >= 44 && phone.height >= 44, `phone copy control is at least 44x44 (${phone.width}x${phone.height})`);
  assert.ok(phone.barHeight >= 44, `the bar grows to hold the control (${phone.barHeight}px)`);
  assert.ok(phone.gap >= 0, `the bar never covers the code (${phone.gap}px gap)`);
  assert.equal(phone.hit, true, 'the centre of the control is hit-testable');
});

test('phone hot areas reach 44px while the chat glyphs keep their size', { timeout: 90000 }, async () => {
  const pending = [{ id: 'q', agentId: 'a', panelId: 'p', text: '排队消息', contexts: [], state: 'queued' as const, createdAt: '' }];
  const failed = { id: 'pending:f', agentId: 'a', panelId: 'p', role: 'user' as const, createdAt: '', pendingId: 'f', delivery: 'error' as const, deliveryError: '发送失败', blocks: [{ type: 'text' as const, text: 'hello' }] };
  for (const [width, expanded] of [[390, true], [1200, false]] as const) {
    const app = await openComposer(width, 800, [], { agent: { ...props().agent, status: 'running' }, pending, messages: [failed] });
    try {
      await app.page.locator('.cv-queue-discard').waitFor();
      const sizes = await app.page.evaluate(`(() => {
        const probe = selector => {
          const element = document.querySelector(selector);
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top - 8);
          return { width: rect.width, height: rect.height, hit: hit === element || !!(hit instanceof Element && hit.closest(selector)) };
        };
        return { failed: probe('.cv-send-failed'), discard: probe('.cv-queue-discard'), action: probe('.cv-queue-action') };
      })()`) as Record<'failed' | 'discard' | 'action', { width: number; height: number; hit: boolean }>;
      assert.equal(sizes.failed.width, 18, `${width}px: the failed mark keeps its 18px art`);
      assert.equal(sizes.failed.height, 18);
      assert.equal(sizes.discard.width, 24, `${width}px: the discard glyph keeps its 24px art`);
      assert.equal(sizes.discard.height, 24);
      assert.equal(sizes.action.height, 26, `${width}px: the queue action keeps its 26px height`);
      assert.equal(sizes.failed.hit, expanded, `${width}px: failed-send hit area`);
      assert.equal(sizes.discard.hit, expanded, `${width}px: discard hit area`);
      assert.equal(sizes.action.hit, expanded, `${width}px: queue-action hit area`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('tablet widths use the phone layout instead of mixing scales', { timeout: 90000 }, async () => {
  const message = { id: 'm', agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text: 'hello' }] };
  const read = async (width: number) => {
    const app = await openComposer(width, 800, [], { messages: [message] });
    try {
      return await app.page.evaluate(`(() => {
        const style = selector => {
          const element = document.querySelector(selector);
          return element ? getComputedStyle(element) : null;
        };
        return { composer: style('.cv-composer-area')?.paddingLeft, scroll: style('.cv-scroll')?.paddingLeft };
      })()`) as { composer?: string; scroll?: string };
    } finally { await app.close(); }
  };
  for (const width of [700, 390]) {
    const styles = await read(width);
    assert.equal(styles.composer, '10px', `${width}px: composer inset is phone-sized`);
    assert.equal(styles.scroll, '16px', `${width}px: transcript inset is phone-sized`);
  }
  const desktop = await read(1200);
  assert.equal(desktop.composer, '24px', 'desktop keeps its composer inset');
  assert.equal(desktop.scroll, '28px', 'desktop keeps its transcript inset');

  const empty = await openComposer(700, 800);
  try {
    const layout = await empty.page.evaluate(`(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      return { empty: style('.cv-empty').minHeight, columns: style('.cv-suggestions').gridTemplateColumns.split(' ').length };
    })()`) as { empty: string; columns: number };
    assert.equal(layout.empty, '310px', 'the 300px empty-state tweak stays below 640px');
    assert.equal(layout.columns, 1, 'tablets get the single-column suggestions');
    assert.deepEqual(empty.errors, []);
  } finally { await empty.close(); }
  const narrow = await openComposer(390, 800);
  try {
    assert.equal(await narrow.page.evaluate(`getComputedStyle(document.querySelector('.cv-empty')).minHeight`), '300px', 'the narrow tweak still applies at 390px');
    assert.deepEqual(narrow.errors, []);
  } finally { await narrow.close(); }
});

test('Markdown tables, quotes and inline code wear the warm reading surface', { timeout: 90000 }, async () => {
  const markdown = ['| A | B |', '| --- | --- |', '| 1 | 2 |', '| 3 | 4 |', '', '> 引用文字', '', '正文里的 `code`'].join('\n');
  for (const width of [1200, 390]) {
    const app = await openComposer(width, 800);
    try {
      await app.page.evaluate(`window.qa.update(${JSON.stringify({ messages: [{ id: 'md', agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: markdown }] }] })})`);
      await app.page.locator('.cv-markdown table').waitFor();
      const styles = await app.page.evaluate(`(() => {
        const style = selector => getComputedStyle(document.querySelector(selector));
        return {
          tableBorder: style('.cv-markdown table').borderTopWidth,
          tableRadius: style('.cv-markdown table').borderTopLeftRadius,
          head: style('.cv-markdown th').backgroundColor,
          cellLeft: style('.cv-markdown tbody tr:first-child td').borderLeftWidth,
          cellBottom: style('.cv-markdown tbody tr:first-child td').borderBottomWidth,
          quote: style('.cv-markdown blockquote').backgroundColor,
          quoteBorder: style('.cv-markdown blockquote').borderLeftWidth,
          codeFont: style('.cv-markdown p code').fontFamily,
          codeBorder: style('.cv-markdown p code').borderTopWidth,
        };
      })()`) as Record<'tableBorder' | 'tableRadius' | 'head' | 'cellLeft' | 'cellBottom' | 'quote' | 'quoteBorder' | 'codeFont' | 'codeBorder', string>;
      assert.equal(styles.tableBorder, '1px', `${width}px: the table keeps one outer frame`);
      assert.equal(styles.tableRadius, '10px', `${width}px: the frame is rounded`);
      assert.notEqual(styles.head, 'rgba(0, 0, 0, 0)', `${width}px: the header has a warm fill`);
      assert.equal(styles.cellLeft, '0px', `${width}px: no vertical cell rules`);
      assert.equal(styles.cellBottom, '1px', `${width}px: horizontal rules remain`);
      assert.notEqual(styles.quote, 'rgba(0, 0, 0, 0)', `${width}px: quotes sit on a warm wash`);
      assert.equal(styles.quoteBorder, '3px', `${width}px: the left accent remains`);
      assert.match(styles.codeFont, /mono/i, `${width}px: inline code uses the mono token`);
      assert.equal(styles.codeBorder, '1px', `${width}px: inline code has a hairline border`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a parent render with fresh callbacks never re-parses message Markdown', { timeout: 60000 }, async () => {
  const countRenders = async (app: BrowserApp, bumps: number) => {
    await app.page.evaluate('window.__markdownRenders = 0');
    for (let index = 0; index < bumps; index++) await app.page.evaluate('window.qa.bump()');
    await app.page.waitForTimeout(60);
    return app.page.evaluate('window.__markdownRenders') as Promise<number>;
  };
  const textMessages = ['a1', 'a2'].map(id => ({ id, agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'text', text: `**${id}** answer` }] }));
  const wide = await openMemoProbe(1200, textMessages);
  try {
    await wide.page.locator('article[data-message-id="a1"]').waitFor();
    assert.equal(await countRenders(wide, 1), 0, 'one parent render with a fresh callback re-parses nothing');
    assert.equal(await countRenders(wide, 4), 0, 'repeated parent renders stay parse-free');
    assert.deepEqual(wide.errors, []);
  } finally { await wide.close(); }

  const processMessages = ['t1', 't2'].map(id => ({ id, agentId: 'a', panelId: 'p', role: 'assistant', createdAt: '', blocks: [{ type: 'thinking', text: `想一下 ${id}` }] }));
  const phone = await openMemoProbe(390, processMessages);
  try {
    await phone.page.locator('.cv-activity').waitFor();
    assert.equal(await countRenders(phone, 1), 0, 'a folded ProcessGroup also keeps its Markdown memoized');
    assert.deepEqual(phone.errors, []);
  } finally { await phone.close(); }
});

const MERMAID_SOURCE = ['flowchart TD', '  A[开始] --> B{完成?}', '  B -->|是| C[结束]', '  B -->|否| A'].join('\n');

function mermaidMessage(id: string, text: string) {
  return { id, agentId: 'a', panelId: 'p', role: 'assistant' as const, createdAt: '', blocks: [{ type: 'text' as const, text }] };
}

test('mermaid fences render diagrams on desktop and phone with a source toggle and safe fallback', { timeout: 150000 }, async () => {
  const badSource = 'flowchart TD\n  A -->';
  const text = ['前言', '', '```mermaid', MERMAID_SOURCE, '```', '', '```mermaid', badSource, '```', '', '```ts', 'const x = 1;', '```'].join('\n');
  const message = mermaidMessage('mmd', text);
  const html = render({ messages: [message] });
  assert.match(html, /class="cv-code-block cv-mermaid"/, 'the mermaid fence keeps a code block frame');
  assert.match(html, /class="cv-code-lang">mermaid</, 'the language chip names mermaid');
  assert.equal((html.match(/class="cv-code-copy is-idle" aria-live="polite"/g) ?? []).length, 3, 'every fence still has its copy control');
  assert.match(html, /class="language-ts"/, 'other fences stay plain code blocks');

  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height, [], { messages: [message] });
    try {
      const blocks = app.page.locator('.cv-mermaid');
      await blocks.first().locator('svg').waitFor({ timeout: 45000 });
      assert.equal(await blocks.count(), 2, 'both mermaid fences use the diagram block');
      const svg = blocks.nth(0).locator('.cv-mermaid-body svg');
      assert.equal(await svg.count(), 1, 'the first fence renders one SVG diagram');
      assert.match(await svg.textContent() ?? '', /开始/, 'the diagram contains its node labels');
      const box = await svg.boundingBox();
      assert.ok(box && box.width > 100 && box.height > 50, `${width}px: the diagram has real size (${box?.width}x${box?.height})`);
      const css = await app.page.evaluate(`(() => {
        const block = document.querySelector('.cv-mermaid');
        const svg = block.querySelector('svg');
        return { background: getComputedStyle(block).backgroundColor, svgDisplay: getComputedStyle(svg).display };
      })()`) as { background: string; svgDisplay: string };
      assert.equal(css.background, 'rgb(247, 245, 239)', `${width}px: the block keeps the warm paper background`);
      assert.equal(css.svgDisplay, 'block', `${width}px: the diagram is a block element`);

      // Source toggle swaps the SVG and the fenced source without losing the block frame.
      const toggle = blocks.nth(0).locator('.cv-code-toggle');
      await toggle.waitFor();
      assert.equal(await toggle.innerText(), '源码', 'the toggle starts on the diagram view');
      if (mobile) {
        const toggleBox = await toggle.boundingBox();
        assert.ok(toggleBox && toggleBox.width >= 44 && toggleBox.height >= 44, `phone toggle reaches 44x44 (${toggleBox?.width}x${toggleBox?.height})`);
      }
      await toggle.click();
      await blocks.nth(0).locator('pre code').waitFor();
      assert.equal(await blocks.nth(0).locator('svg').count(), 0, 'the source view replaces the diagram');
      assert.equal(await blocks.nth(0).locator('pre code').innerText(), MERMAID_SOURCE, 'the source view shows the original mermaid text');
      assert.equal(await toggle.innerText(), '图表', 'the toggle offers the diagram again');
      await toggle.click();
      await blocks.nth(0).locator('.cv-mermaid-body svg').waitFor();

      // Copy still copies the mermaid source, not the SVG.
      await app.page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.qa.copiedCode = value; } } })`);
      await blocks.nth(0).locator('.cv-code-copy').click();
      await app.page.waitForFunction(`document.querySelectorAll('.cv-mermaid')[0].querySelector('.cv-code-copy').textContent.includes('已复制')`);
      assert.equal(await app.page.evaluate('window.qa.copiedCode'), MERMAID_SOURCE, 'copy hands back the mermaid source');

      // An invalid diagram falls back to its source with a concise error and no toggle.
      const failed = blocks.nth(1);
      await failed.locator('.cv-mermaid-error').waitFor({ timeout: 45000 });
      assert.match(await failed.locator('.cv-mermaid-error').innerText(), /无法渲染图表/, 'the fallback explains the failure');
      assert.equal(await failed.locator('pre code').innerText(), badSource, 'the invalid source stays visible');
      assert.equal(await failed.locator('svg').count(), 0, 'a broken diagram never injects an error SVG');
      assert.equal(await failed.locator('.cv-code-toggle').count(), 0, 'a failed diagram offers no toggle');
      assert.equal(await app.page.evaluate('document.querySelectorAll("[id^=dbh-mermaid]").length'), 0, 'mermaid leaves no temporary wrapper in the document');

      const sideways = await app.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sideways[0] <= sideways[1], `${width}px: the diagram never scrolls the page sideways (${sideways[0]} <= ${sideways[1]})`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a streaming answer keeps its mermaid fence as source until the run finishes', { timeout: 120000 }, async () => {
  const source = 'flowchart LR\n  A --> B';
  const message = mermaidMessage('mmd-stream', ['```mermaid', source, '```'].join('\n'));
  const agent = { ...props().agent, status: 'running' as const };
  const app = await openComposer(1200, 800, [], { agent, messages: [message] });
  try {
    const block = app.page.locator('.cv-mermaid');
    await block.waitFor();
    assert.equal(await block.locator('svg').count(), 0, 'incomplete streaming source is never parsed');
    assert.equal(await block.locator('pre code').innerText(), source, 'streaming shows the source while the answer arrives');

    await app.page.evaluate(`window.qa.update(${JSON.stringify({ agent: { ...agent, status: 'idle' } })})`);
    await block.locator('.cv-mermaid-body svg').waitFor({ timeout: 45000 });
    assert.equal(await block.locator('pre').count(), 0, 'the finished answer replaces the source with the diagram');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('identical mermaid diagrams get distinct SVG ids and sanitize hostile labels', { timeout: 150000 }, async () => {
  const hostile = ['flowchart LR', '  A["<img src=x onerror=window.__mermaidXss=1>"] --> B[完成]'].join('\n');
  const message = mermaidMessage('mmd-ids', ['```mermaid', MERMAID_SOURCE, '```', '', '```mermaid', MERMAID_SOURCE, '```', '', '```mermaid', hostile, '```'].join('\n'));
  const app = await openComposer(1200, 800, [], { messages: [message] });
  try {
    const blocks = app.page.locator('.cv-mermaid');
    await blocks.nth(0).locator('svg').waitFor({ timeout: 45000 });
    await blocks.nth(1).locator('svg').waitFor({ timeout: 45000 });
    await blocks.nth(2).locator('svg').waitFor({ timeout: 45000 });
    const ids = await app.page.evaluate(`[...document.querySelectorAll('.cv-mermaid svg')].map(svg => svg.id)`) as string[];
    assert.equal(ids.length, 3, 'all three diagrams render');
    assert.equal(new Set(ids).size, 3, 'identical diagrams do not reuse SVG ids');
    const hostileSvg = await blocks.nth(2).locator('svg').innerHTML();
    assert.doesNotMatch(hostileSvg, /onerror\s*=/i, 'mermaid sanitizes hostile HTML in labels');
    assert.equal(await app.page.evaluate('window.__mermaidXss'), undefined, 'no injected handler runs');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a virtualized transcript measures a rendered mermaid diagram without clipping', { timeout: 150000 }, async () => {
  const filler = Array.from({ length: 101 }, (_, index) => ({
    id: `filler-${index}`, agentId: 'a', panelId: 'p', role: index % 2 ? 'assistant' as const : 'user' as const, createdAt: '', blocks: [{ type: 'text' as const, text: `消息 ${index}` }],
  }));
  const last = mermaidMessage('mmd-virtual', ['```mermaid', MERMAID_SOURCE, '```'].join('\n'));
  const app = await openComposer(1200, 800, [], { messages: [...filler, last] });
  try {
    assert.equal(await app.page.locator('.cv-scroll').getAttribute('data-virtualized'), 'true', 'a long transcript virtualizes rows');
    const diagram = app.page.locator('article[data-message-id="mmd-virtual"] .cv-mermaid-body svg');
    await diagram.waitFor({ timeout: 45000 });
    await app.page.waitForFunction("(() => { const scroller = document.querySelector('.cv-scroll'); return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 72; })()", undefined, { timeout: 5000 });
    const metrics = await app.page.evaluate(`(() => {
      const article = document.querySelector('article[data-message-id="mmd-virtual"]');
      const row = article.closest('.cv-virtual-row').getBoundingClientRect();
      const svg = article.querySelector('.cv-mermaid-body svg').getBoundingClientRect();
      const scroller = document.querySelector('.cv-scroll');
      return { rowHeight: row.height, svgHeight: svg.height, rowBottom: row.bottom, svgBottom: svg.bottom, following: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight };
    })()`) as { rowHeight: number; svgHeight: number; rowBottom: number; svgBottom: number; following: number };
    assert.ok(metrics.rowHeight > metrics.svgHeight, `the virtual row grows to contain the diagram (${metrics.rowHeight} > ${metrics.svgHeight})`);
    assert.ok(metrics.svgBottom <= metrics.rowBottom + 1, 'the diagram stays inside its virtual row');
    assert.ok(metrics.following <= 72, `the view keeps following after the async layout (${metrics.following})`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a wide mermaid diagram fits its block on desktop and phone without sideways overflow', { timeout: 150000 }, async () => {
  const wideSource = ['flowchart LR', '  A[收到消息] --> B[解析问题] --> C[检索上下文] --> D[生成方案] --> E[执行修改] --> F[运行测试]'].join('\n');
  const message = mermaidMessage('mmd-wide', ['```mermaid', wideSource, '```'].join('\n'));
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height, [], { messages: [message] });
    try {
      await app.page.locator('.cv-mermaid-body svg').waitFor({ timeout: 45000 });
      const probe = await app.page.evaluate(`(() => {
        const body = document.querySelector('.cv-mermaid-body');
        const svg = body.querySelector('svg');
        const box = svg.getBoundingClientRect();
        const viewBox = svg.viewBox?.baseVal;
        return {
          bodyWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
          box: { width: box.width, height: box.height },
          ratio: viewBox && viewBox.height ? viewBox.width / viewBox.height : null,
          boxRatio: box.height ? box.width / box.height : null,
          page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
        };
      })()`) as { bodyWidth: number; bodyScrollWidth: number; box: { width: number; height: number }; ratio: number | null; boxRatio: number | null; page: [number, number] };
      assert.ok(probe.box.width > 100 && probe.box.height > 10, `${width}px: the scaled diagram keeps a real size (${probe.box.width}x${probe.box.height})`);
      assert.ok(probe.box.width >= probe.bodyWidth - 40, `${width}px: the diagram uses the available width instead of leaving it blank (${probe.box.width} vs ${probe.bodyWidth})`);
      assert.ok(probe.box.width <= probe.bodyWidth + 0.5, `${width}px: the diagram stays inside its block (${probe.box.width} <= ${probe.bodyWidth})`);
      assert.ok(probe.bodyScrollWidth <= probe.bodyWidth + 1, `${width}px: the block never scrolls sideways (${probe.bodyScrollWidth} <= ${probe.bodyWidth})`);
      assert.ok(probe.page[0] <= probe.page[1], `${width}px: the page never scrolls sideways (${probe.page[0]} <= ${probe.page[1]})`);
      if (probe.ratio && probe.boxRatio) assert.ok(Math.abs(probe.ratio - probe.boxRatio) < 0.05, `${width}px: scaling preserves the diagram aspect ratio (${probe.ratio} vs ${probe.boxRatio})`);
      if (mobile) assert.ok(probe.box.width <= 390, `phone keeps the diagram within the viewport (${probe.box.width})`);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('a mermaid diagram opens a zoomable preview on desktop and phone', { timeout: 180000 }, async () => {
  const wideSource = ['flowchart LR', '  A[收到消息] --> B[解析问题] --> C[检索上下文] --> D[生成方案] --> E[执行修改] --> F[运行测试]'].join('\n');
  const message = mermaidMessage('mmd-preview', ['```mermaid', wideSource, '```'].join('\n'));
  for (const [width, height, mobile] of [[1200, 800, false], [390, 844, true]] as const) {
    const app = await openComposer(width, height, [], { messages: [message] }, mobile);
    try {
      const uiCss = ['overlay.css', 'button.css', 'icon-button.css'].map(file => readFileSync(new URL(`../src/ui/primitives/${file}`, import.meta.url), 'utf8')).join('\n');
      await app.page.addStyleTag({ content: uiCss });
      // Mirror the App's global page-pinch lock so the preview is tested with it present.
      await app.page.evaluate(`(() => {
        const block = event => event.preventDefault();
        const blockPinch = event => { if (event.touches.length > 1) event.preventDefault(); };
        document.addEventListener('gesturestart', block, { passive: false });
        document.addEventListener('gesturechange', block, { passive: false });
        document.addEventListener('touchmove', blockPinch, { passive: false });
      })()`);
      const openButton = app.page.locator('.cv-mermaid-open');
      await openButton.waitFor({ timeout: 45000 });
      assert.match(await openButton.getAttribute('aria-label') ?? '', /放大预览/, `${width}px: the diagram names its preview action`);
      assert.equal(await app.page.locator('.cv-mermaid-open-hint').innerText(), '点击放大', 'the bar points to the preview');
      await openButton.click();
      const overlay = app.page.locator('.cv-mermaid-preview-page');
      await overlay.waitFor();
      await app.page.locator('.cv-mermaid-preview-canvas svg').waitFor({ timeout: 10000 });
      // Let the full-screen page push animation settle so viewport rectangles are in their final place.
      await app.page.waitForTimeout(600);
      assert.equal(await overlay.locator('.ui-overlay-title').innerText(), '图表预览', 'the preview names itself');
      if (mobile) assert.equal(await overlay.getByRole('button', { name: '完成', exact: true }).count(), 1, 'the phone preview closes with Done');
      else assert.equal(await overlay.getByRole('button', { name: '关闭对话框', exact: true }).count(), 1, 'the desktop preview closes with X');
      const geometry = async () => {
        const measured = await app.page.evaluate(`(() => {
          const stage = document.querySelector('.cv-mermaid-preview-stage');
          const canvas = document.querySelector('.cv-mermaid-preview-canvas');
          const svg = canvas.querySelector('svg');
          const sr = stage.getBoundingClientRect();
          const r = canvas.getBoundingClientRect();
          const g = svg.getBoundingClientRect();
          return {
            w: r.width, h: r.height, left: r.left, top: r.top,
            centerX: r.left + r.width / 2, centerY: r.top + r.height / 2,
            svgW: g.width, svgH: g.height, svgLeft: g.left, svgTop: g.top,
            stageLeft: sr.left, stageTop: sr.top, stageW: sr.width, stageH: sr.height,
            label: document.querySelector('.cv-mermaid-zoom-pill > span').textContent,
            previewId: svg.id,
            messageId: document.querySelector('.cv-mermaid-open svg').id,
          };
        })()`);
        return measured as {
          w: number; h: number; left: number; top: number; centerX: number; centerY: number;
          svgW: number; svgH: number; svgLeft: number; svgTop: number;
          stageLeft: number; stageTop: number; stageW: number; stageH: number;
          label: string | null; previewId: string; messageId: string;
        };
      };
      const assertCentered = (view: { centerX: number; centerY: number }, reference: { centerX: number; centerY: number }, what: string) => {
        assert.ok(Math.abs(view.centerX - reference.centerX) <= 1 && Math.abs(view.centerY - reference.centerY) <= 1, `${width}px: ${what} keeps the diagram centred (${view.centerX},${view.centerY} vs ${reference.centerX},${reference.centerY})`);
      };
      const assertSvgFillsCanvas = (view: { w: number; h: number; svgW: number; svgH: number; left: number; top: number; svgLeft: number; svgTop: number }, what: string) => {
        assert.ok(Math.abs(view.svgW - view.w) <= 1 && Math.abs(view.svgH - view.h) <= 1, `${width}px: ${what} scales the actual SVG (${view.svgW}x${view.svgH} vs ${view.w}x${view.h})`);
        assert.ok(Math.abs(view.svgLeft - view.left) <= 1 && Math.abs(view.svgTop - view.top) <= 1, `${width}px: ${what} keeps the SVG aligned with its canvas`);
      };

      const fit = await geometry();
      assert.equal(fit.label, '适应', `${width}px: the preview opens in fit mode`);
      assert.ok(fit.w <= fit.stageW && fit.h <= fit.stageH, `${width}px: the fitted diagram fits the stage (${fit.w}x${fit.h} in ${fit.stageW}x${fit.stageH})`);
      assert.ok(fit.left >= fit.stageLeft - 1 && fit.top >= fit.stageTop - 1 && fit.left + fit.w <= fit.stageLeft + fit.stageW + 1 && fit.top + fit.h <= fit.stageTop + fit.stageH + 1, `${width}px: the fitted diagram stays inside the stage`);
      assertSvgFillsCanvas(fit, 'fit');
      assert.notEqual(fit.previewId, fit.messageId, 'the preview copy uses a fresh SVG id');

      // The + control must enlarge the image in place, never merely shift it.
      const fitAspect = fit.w / fit.h;
      await overlay.getByRole('button', { name: '放大图表', exact: true }).click();
      await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent !== '适应'`);
      const zoomed = await geometry();
      assert.ok(zoomed.w > fit.w + 1 && zoomed.svgW > fit.svgW + 1, `${width}px: zoom in enlarges the diagram (${fit.w} -> ${zoomed.w})`);
      assert.ok(Math.abs(zoomed.w / zoomed.h - fitAspect) < 0.05, `${width}px: zoom keeps the diagram aspect ratio (${zoomed.w / zoomed.h} vs ${fitAspect})`);
      assertCentered(zoomed, fit, 'zoom in');
      assertSvgFillsCanvas(zoomed, 'zoom in');
      assert.match(zoomed.label ?? '', /^\d+%$/, 'zoom shows a percentage');

      await overlay.getByRole('button', { name: '放大图表', exact: true }).click();
      await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent !== '${zoomed.label}'`);
      const zoomedMore = await geometry();
      assert.ok(zoomedMore.w > zoomed.w + 1, `${width}px: repeated zoom keeps enlarging (${zoomed.w} -> ${zoomedMore.w})`);
      assertCentered(zoomedMore, fit, 'repeated zoom');

      await overlay.getByRole('button', { name: '适应窗口', exact: true }).click();
      await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent === '适应'`);
      const refit = await geometry();
      assert.ok(Math.abs(refit.w - fit.w) <= 1 && Math.abs(refit.h - fit.h) <= 1, `${width}px: fit returns to the fitted size (${refit.w}x${refit.h} vs ${fit.w}x${fit.h})`);
      assertCentered(refit, fit, 'fit reset');

      const stageBox = await app.page.locator('.cv-mermaid-preview-stage').boundingBox();
      assert.ok(stageBox, 'the preview stage has a box');
      const cx = stageBox.x + stageBox.width / 2;
      const cy = stageBox.y + stageBox.height / 2;

      if (!mobile) {
        const nx = (cx - refit.left) / refit.w;
        const ny = (cy - refit.top) / refit.h;
        await app.page.mouse.move(cx, cy);
        await app.page.mouse.wheel(0, -120);
        await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent !== '适应'`);
        const wheeled = await geometry();
        assert.ok(wheeled.w > refit.w + 1, `wheel zoom enlarges the canvas (${refit.w} -> ${wheeled.w})`);
        const anchorX = wheeled.left + nx * wheeled.w;
        const anchorY = wheeled.top + ny * wheeled.h;
        assert.ok(Math.abs(anchorX - cx) <= 2 && Math.abs(anchorY - cy) <= 2, `wheel zoom keeps the pointer anchor fixed (${anchorX},${anchorY} vs ${cx},${cy})`);

        await app.page.mouse.down();
        await app.page.mouse.move(cx - 80, cy, { steps: 5 });
        await app.page.mouse.up();
        const dragged = await geometry();
        assert.ok(dragged.left < wheeled.left - 30, `mouse drag pans the zoomed diagram (${wheeled.left} -> ${dragged.left})`);
        assert.ok(Math.abs((wheeled.left - dragged.left) - 80) <= 3, `mouse drag follows the pointer (${wheeled.left - dragged.left})`);
        await overlay.getByRole('button', { name: '适应窗口', exact: true }).click();
        await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent === '适应'`);
      } else {
        assert.equal(await app.page.locator('.cv-mermaid-preview-stage').evaluate(element => getComputedStyle(element).touchAction), 'none', 'the stage opts out of browser scroll and pinch gestures');
        const cdp = await app.page.context().newCDPSession(app.page);
        const refitNow = await geometry();
        const nx = (cx - refitNow.left) / refitNow.w;
        const ny = (cy - refitNow.top) / refitNow.h;
        // Real two-finger spread through the browser input pipeline (not a synthetic event).
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 25, y: cy, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 25, y: cy, id: 1 }, { x: cx + 25, y: cy, id: 2 }] });
        for (let step = 1; step <= 8; step++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 25 - step * 12, y: cy, id: 1 }, { x: cx + 25 + step * 12, y: cy, id: 2 }] });
          await app.page.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent !== '适应'`);
        const pinched = await geometry();
        assert.ok(pinched.w >= refitNow.w * 1.5 && pinched.svgW >= refitNow.svgW * 1.5, `two-finger pinch enlarges the actual diagram (${refitNow.svgW} -> ${pinched.svgW})`);
        const anchorX = pinched.left + nx * pinched.w;
        const anchorY = pinched.top + ny * pinched.h;
        assert.ok(Math.abs(anchorX - cx) <= 3 && Math.abs(anchorY - cy) <= 3, `two-finger pinch keeps the midpoint anchored (${anchorX},${anchorY} vs ${cx},${cy})`);
        assertSvgFillsCanvas(pinched, 'pinch');

        // One finger drags the zoomed diagram.
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx + 60, y: cy, id: 3 }] });
        for (let step = 1; step <= 5; step++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + 60 - step * 18, y: cy, id: 3 }] });
          await app.page.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const panned = await geometry();
        assert.ok(panned.left < pinched.left - 30, `a single finger pans the zoomed diagram (${pinched.left} -> ${panned.left})`);
        assert.ok(Math.abs((pinched.left - panned.left) - 90) <= 3, `the single-finger pan follows the finger (${pinched.left - panned.left})`);
        await cdp.detach();
        await overlay.getByRole('button', { name: '适应窗口', exact: true }).click();
        await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent === '适应'`);
        const reset = await geometry();
        assert.ok(Math.abs(reset.w - fit.w) <= 1, 'fit reset returns to the fitted size after gestures');
        assertCentered(reset, fit, 'gesture fit reset');
      }

      if (mobile) await overlay.getByRole('button', { name: '完成', exact: true }).click();
      else await app.page.keyboard.press('Escape');
      await app.page.locator('.cv-mermaid-preview-page').waitFor({ state: 'detached' });
      assert.equal(await app.page.locator('.cv-mermaid-body svg').count(), 1, 'closing returns to the transcript diagram');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  }
});

test('WebKit: the mermaid preview fits and zooms with touch on a phone viewport', { timeout: 120000 }, async (t) => {
  try {
    const probe = await webkit.launch({ headless: true });
    await probe.close();
  } catch (error) {
    t.skip(`WebKit is not installed for this Playwright build: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const wideSource = ['flowchart LR', '  A[收到消息] --> B[解析问题] --> C[检索上下文] --> D[生成方案] --> E[执行修改] --> F[运行测试]'].join('\n');
  const message = mermaidMessage('mmd-webkit', ['```mermaid', wideSource, '```'].join('\n'));
  const app = await openComposer(390, 844, [], { messages: [message] }, true, 'webkit');
  try {
    const uiCss = ['overlay.css', 'button.css', 'icon-button.css'].map(file => readFileSync(new URL(`../src/ui/primitives/${file}`, import.meta.url), 'utf8')).join('\n');
    await app.page.addStyleTag({ content: uiCss });
    await app.page.evaluate(`(() => {
      const block = event => event.preventDefault();
      const blockPinch = event => { if (event.touches.length > 1) event.preventDefault(); };
      document.addEventListener('gesturestart', block, { passive: false });
      document.addEventListener('gesturechange', block, { passive: false });
      document.addEventListener('touchmove', blockPinch, { passive: false });
    })()`);
    await app.page.locator('.cv-mermaid-open').waitFor({ timeout: 45000 });
    await app.page.locator('.cv-mermaid-open').tap();
    await app.page.locator('.cv-mermaid-preview-canvas svg').waitFor({ timeout: 10000 });
    await app.page.waitForTimeout(600);
    const measure = async () => {
      const measured = await app.page.evaluate(`(() => {
        const stage = document.querySelector('.cv-mermaid-preview-stage');
        const canvas = document.querySelector('.cv-mermaid-preview-canvas');
        const svg = canvas.querySelector('svg');
        const sr = stage.getBoundingClientRect();
        const r = canvas.getBoundingClientRect();
        const g = svg.getBoundingClientRect();
        return {
          w: r.width, h: r.height, left: r.left, top: r.top,
          centerX: r.left + r.width / 2, centerY: r.top + r.height / 2,
          svgW: g.width, svgH: g.height,
          stageW: sr.width, stageH: sr.height,
          label: document.querySelector('.cv-mermaid-zoom-pill > span').textContent,
          touchAction: getComputedStyle(stage).touchAction,
        };
      })()`);
      return measured as { w: number; h: number; left: number; top: number; centerX: number; centerY: number; svgW: number; svgH: number; stageW: number; stageH: number; label: string | null; touchAction: string };
    };
    const fit = await measure();
    assert.equal(fit.label, '适应', 'WebKit: the preview opens fitted');
    assert.equal(fit.touchAction, 'none', 'WebKit: the stage opts out of browser gestures');
    assert.ok(fit.w <= fit.stageW && fit.h <= fit.stageH, 'WebKit: the fitted diagram stays inside the stage');
    assert.ok(Math.abs(fit.svgW - fit.w) <= 1 && Math.abs(fit.svgH - fit.h) <= 1, 'WebKit: the SVG fills its canvas when fitted');

    const box = await app.page.locator('.cv-mermaid-preview-stage').boundingBox();
    assert.ok(box, 'WebKit: the preview stage has a box');
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const nx = (cx - fit.left) / fit.w;
    const ny = (cy - fit.top) / fit.h;
    // Playwright WebKit has no CDP touch channel and cannot construct Touch, so
    // the phone gestures are shaped Events (Chromium covers the real input path).
    await app.page.evaluate(`(() => {
      const stage = document.querySelector('.cv-mermaid-preview-stage');
      const fire = (type, points) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })) });
        stage.dispatchEvent(event);
      };
      const cx = ${cx}, cy = ${cy};
      fire('touchstart', [[cx - 25, cy], [cx + 25, cy]]);
      for (let step = 1; step <= 8; step++) fire('touchmove', [[cx - 25 - step * 12, cy], [cx + 25 + step * 12, cy]]);
      fire('touchend', []);
    })()`);
    await app.page.waitForFunction(`document.querySelector('.cv-mermaid-zoom-pill > span').textContent !== '适应'`);
    const pinched = await measure();
    assert.ok(pinched.w >= fit.w * 1.5 && pinched.svgW >= fit.svgW * 1.5, `WebKit: pinch zoom enlarges the actual diagram (${fit.svgW} -> ${pinched.svgW})`);
    const anchorX = pinched.left + nx * pinched.w;
    const anchorY = pinched.top + ny * pinched.h;
    assert.ok(Math.abs(anchorX - cx) <= 3 && Math.abs(anchorY - cy) <= 3, `WebKit: pinch keeps the midpoint anchored (${anchorX},${anchorY} vs ${cx},${cy})`);

    await app.page.evaluate(`(() => {
      const stage = document.querySelector('.cv-mermaid-preview-stage');
      const fire = (type, points) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })) });
        stage.dispatchEvent(event);
      };
      const cx = ${cx}, cy = ${cy};
      fire('touchstart', [[cx + 60, cy]]);
      for (let step = 1; step <= 5; step++) fire('touchmove', [[cx + 60 - step * 18, cy]]);
      fire('touchend', []);
    })()`);
    const panned = await measure();
    assert.ok(panned.left < pinched.left - 30, `WebKit: a single finger pans the zoomed diagram (${pinched.left} -> ${panned.left})`);

    await app.page.locator('.cv-mermaid-preview-page').getByRole('button', { name: '完成', exact: true }).click();
    await app.page.locator('.cv-mermaid-preview-page').waitFor({ state: 'detached' });
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
