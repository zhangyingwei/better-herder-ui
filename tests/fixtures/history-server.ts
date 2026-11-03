// Isolated UI performance fixture. The provider emulates Herdr; no workbench message database is used.
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/app.js';
import type { Message } from '../../shared/types.js';
const root = await mkdtemp(join(tmpdir(), 'better-herdr-history-'));
await mkdir(join(root, 'project')); await writeFile(join(root, 'project', 'README.md'), '# 隔离性能验收项目\n');
const createdAt = new Date().toISOString();
const messages: Message[] = Array.from({ length: 10000 }, (_, n) => ({
  id: `history-${n}`, panelId: 'history-tab', agentId: 'history-pane', role: n % 2 ? 'assistant' : 'user', createdAt,
  blocks: [{ type: 'text', text: `历史消息 ${n + 1} / 10000\n\n${n === 9999 ? 'HISTORY_LAST_MARKER · 已到最新消息。' : '这是隔离测试数据，用于检查长会话阅读、滚动、返回最新和输入框可用性。'}${n % 7 === 0 ? '\n\n```ts\nconst historyIndex = ' + n + ';\n```' : ''}` }],
}));
const pane = { pane_id: 'history-pane', workspace_id: 'history-workspace', tab_id: 'history-tab', cwd: join(root, 'project'), agent: 'claude', agent_status: 'idle', interactive_ready: true, revision: 1, agent_session: { agent: 'claude', kind: 'id', source: 'fixture', value: 'history' } };
class FixtureHerdr extends EventEmitter {
  connected = true;
  async call<T>(method: string): Promise<T> {
    if (method !== 'session.snapshot') throw new Error('This isolated fixture is read-only');
    return { snapshot: { version: 'fixture', protocol: 22, workspaces: [{ workspace_id: 'history-workspace', label: '历史性能验收' }], tabs: [{ tab_id: 'history-tab', workspace_id: 'history-workspace', label: '一万条历史消息', number: 1 }], panes: [pane], agents: [pane] } } as T;
  }
  close() { this.connected = false; }
}
const { app } = await createApp({ dataDir: join(root, 'preferences'), trustedRoots: [root], previewRoots: [root], token: 'history-fixture-only', staticDir: resolve('dist'), herdr: new FixtureHerdr(), capabilities: [{ kind: 'claude', name: 'Claude Code', available: true, models: [], reasoning: [], commands: [], supportsSubagents: false }], readTranscript: async () => ({ source: 'native', messages }) });
await app.listen({ port: 4311, host: '127.0.0.1' });
console.log('History fixture: http://127.0.0.1:4311/#token=history-fixture-only');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void app.close().then(() => rm(root, { recursive: true, force: true })).then(() => process.exit(0)); });
