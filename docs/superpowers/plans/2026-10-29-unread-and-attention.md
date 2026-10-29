# 完成未读与等待介入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 记录 Agent 的完成/等待事件，在侧栏、Agent 标签和手机切换器显示未读，并在全局常驻横幅提醒等待用户介入的 Agent。

**Architecture:** 服务端在每次 Herdr 快照读取时为状态转换分配单调序号（`completedSeq` / `attentionSeq`），前端把“已看水位”存进现有 `UiState`，随 `ui-preferences.json` 持久化。前端纯函数负责判定和计数，App 负责已读写入与跳转，新组件负责全局等待横幅。

**Tech Stack:** TypeScript、React 19、Fastify、Node test runner、Motion。

**前置：** 设计文档 `docs/superpowers/specs/2026-10-29-unread-and-attention-design.md`。

---

## 文件边界（并行任务不得越界）

| 任务 | 允许修改/新增的文件 |
| --- | --- |
| T1 类型与纯函数 | `shared/types.ts`、`src/unread.ts`（新增）、`tests/unread.test.ts`（新增） |
| T2 服务端偏好 | `server/preferences.ts`、`server/preferences.test.ts`（新增） |
| T3 服务端事件 | `server/herdr-service.ts`、`server/herdr-service.test.ts` |
| T4 UI 接口校验 | `server/app.ts`、`server/app.test.ts` |
| T5 前端界面 | `src/App.tsx`、`src/components/AttentionBanner.tsx`（新增）、`src/components/PanelSwitcher.tsx`、`src/styles.css` |

T2 与 T3 建议由同一个执行者完成，因为 T3 依赖 T2 的深合并；T3 与 T5 不共享文件。

---

## Task 1: 共享类型与未读纯函数

**Files:**
- Modify: `shared/types.ts`
- Create: `src/unread.ts`
- Test: `tests/unread.test.ts`

- [ ] **Step 1: 修改共享类型**

在 `Agent` 接口末尾加两个可选字段，在 `UiState` 末尾加两个必填映射：

```ts
export interface Agent { id: string; panelId: string; parentAgentId: string | null; kind: AgentKind; name: string; status: Status; model: string; reasoning: string; sessionId?: string; registration?: 'selected'; source?: 'herdr'; historySource?: 'native' | 'terminal'; history?: { cursor: number; hasMore: boolean }; inputReady?: boolean; readOnlyReason?: string; pendingInput?: { text?: string; questions?: InteractionQuestion[]; callId?: string }; pendingConfig?: PendingAgentConfig; completedSeq?: number; attentionSeq?: number }
export interface UiState { activePanelId?: string; collapsed: string[]; lastPanels: Record<string, string>; panels: Record<string, PanelUi>; drafts: Record<string, { text: string; contexts: string[] }>; suggestionsDismissed: string[]; completionSeen: Record<string, number>; attentionSeen: Record<string, number> }
```

- [ ] **Step 2: 写失败测试**

创建 `tests/unread.test.ts`：

```ts
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent, Panel } from '../shared/types';
import { attentionAgents, attentionSummary, countProjectUnread, countUnread, isUnread, needsAttention } from '../src/unread';

function agent(overrides: Partial<Agent> = {}): Agent {
  return { id: 'a1', panelId: 'p1', parentAgentId: null, kind: 'claude', name: 'Claude', status: 'done', model: '', reasoning: '', ...overrides };
}
function panel(id: string, projectId = 'proj1'): Panel {
  return { id, projectId, title: id, branch: '', createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z' };
}

test('isUnread compares the seen watermark with the completion sequence', () => {
  assert.equal(isUnread(agent({ completedSeq: 5 }), {}), true);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 4 }), true);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 5 }), false);
  assert.equal(isUnread(agent({ completedSeq: 5 }), { a1: 6 }), false);
  assert.equal(isUnread(agent(), { a1: 0 }), false);
});

test('needsAttention compares the seen watermark with the attention sequence', () => {
  assert.equal(needsAttention(agent({ status: 'queued', attentionSeq: 9 }), {}), true);
  assert.equal(needsAttention(agent({ status: 'queued', attentionSeq: 9 }), { a1: 9 }), false);
  assert.equal(needsAttention(agent({ status: 'done', completedSeq: 3 }), {}), false);
});

test('countUnread ignores child agents and other panels', () => {
  const agents = [
    agent({ id: 'a1', completedSeq: 2 }),
    agent({ id: 'a2', completedSeq: 2 }),
    agent({ id: 'a3', panelId: 'p2', completedSeq: 2 }),
    agent({ id: 'child', parentAgentId: 'a1', completedSeq: 2 }),
  ];
  assert.equal(countUnread(agents, 'p1', {}), 2);
  assert.equal(countUnread(agents, 'p1', { a1: 2 }), 1);
  assert.equal(countUnread(agents, 'p2', {}), 1);
});

test('countProjectUnread counts agents in every panel of the project', () => {
  const agents = [agent({ id: 'a1', panelId: 'p1', completedSeq: 2 }), agent({ id: 'a2', panelId: 'p2', completedSeq: 2 }), agent({ id: 'a3', panelId: 'p3', completedSeq: 2 })];
  const panels = [panel('p1', 'proj1'), panel('p2', 'proj1'), panel('p3', 'proj2')];
  assert.equal(countProjectUnread(agents, panels, 'proj1', {}), 2);
  assert.equal(countProjectUnread(agents, panels, 'proj2', {}), 1);
});

test('attentionAgents returns top-level waiting agents, oldest wait first', () => {
  const agents = [
    agent({ id: 'late', status: 'queued', attentionSeq: 20 }),
    agent({ id: 'early', status: 'queued', attentionSeq: 10 }),
    agent({ id: 'seen', status: 'queued', attentionSeq: 5 }),
    agent({ id: 'child', parentAgentId: 'early', status: 'queued', attentionSeq: 1 }),
  ];
  assert.deepEqual(attentionAgents(agents, { seen: 5 }).map(a => a.id), ['early', 'late']);
});

test('attentionSummary prefers the question, then the first text line, and truncates', () => {
  assert.equal(attentionSummary(agent({ pendingInput: { questions: [{ question: '允许运行 rm -rf build？', options: [] }] } })), '允许运行 rm -rf build？');
  assert.equal(attentionSummary(agent({ pendingInput: { text: '\n  Approve this command?  \nmore' } })), 'Approve this command?');
  assert.equal(attentionSummary(agent()), '等待你的确认');
  assert.equal(attentionSummary(agent({ pendingInput: { text: 'x'.repeat(80) } })).length, 60);
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node --import tsx --test tests/unread.test.ts`
Expected: FAIL，提示找不到 `../src/unread`。

- [ ] **Step 4: 实现纯函数**

创建 `src/unread.ts`：

```ts
import type { Agent, Panel } from '../shared/types';

export function isUnread(agent: Agent, seen: Record<string, number>): boolean {
  return agent.completedSeq !== undefined && (seen[agent.id] ?? -1) < agent.completedSeq;
}

export function needsAttention(agent: Agent, seen: Record<string, number>): boolean {
  return agent.attentionSeq !== undefined && (seen[agent.id] ?? -1) < agent.attentionSeq;
}

export function countUnread(agents: Agent[], panelId: string, seen: Record<string, number>): number {
  return agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId && isUnread(agent, seen)).length;
}

export function countProjectUnread(agents: Agent[], panels: Panel[], projectId: string, seen: Record<string, number>): number {
  const ids = new Set(panels.filter(panel => panel.projectId === projectId).map(panel => panel.id));
  return agents.filter(agent => !agent.parentAgentId && ids.has(agent.panelId) && isUnread(agent, seen)).length;
}

export function attentionAgents(agents: Agent[], seen: Record<string, number>): Agent[] {
  return agents
    .filter(agent => !agent.parentAgentId && needsAttention(agent, seen))
    .sort((a, b) => (a.attentionSeq ?? 0) - (b.attentionSeq ?? 0));
}

export function attentionSummary(agent: Agent): string {
  const question = agent.pendingInput?.questions?.[0]?.question;
  const line = agent.pendingInput?.text?.split('\n').find(value => value.trim());
  const value = (question || line || '等待你的确认').replace(/\s+/g, ' ').trim();
  return value.length > 60 ? `${value.slice(0, 59)}…` : value;
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --import tsx --test tests/unread.test.ts`
Expected: PASS（6 tests）。

---

## Task 2: 偏好深合并与持久化

**Files:**
- Modify: `server/preferences.ts`
- Test: `server/preferences.test.ts`（新增）

- [ ] **Step 1: 写失败测试**

创建 `server/preferences.test.ts`：

```ts
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Preferences } from './preferences.js';

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'better-herdr-preferences-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { path: join(dir, 'ui-preferences.json'), preferences: new Preferences(join(dir, 'ui-preferences.json')) };
}

test('completionSeen and attentionSeen merge instead of replacing', async t => {
  const { preferences } = await setup(t);
  await preferences.load();
  await preferences.update({ completionSeen: { a1: 3 } });
  await preferences.update({ completionSeen: { a2: 7 }, attentionSeen: { a3: 4 } });
  assert.deepEqual(preferences.ui.completionSeen, { a1: 3, a2: 7 });
  assert.deepEqual(preferences.ui.attentionSeen, { a3: 4 });
});

test('both maps persist while drafts do not', async t => {
  const { path, preferences } = await setup(t);
  await preferences.load();
  await preferences.update({ completionSeen: { a1: 3 }, attentionSeen: { a2: 4 }, drafts: { a1: { text: 'secret', contexts: [] } } });
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.completionSeen, { a1: 3 });
  assert.deepEqual(saved.attentionSeen, { a2: 4 });
  assert.equal(saved.drafts, undefined);
});

test('a preferences file from the previous version loads with empty maps', async t => {
  const { path, preferences } = await setup(t);
  await writeFile(path, JSON.stringify({ collapsed: ['p1'], panels: {} }));
  await preferences.load();
  assert.deepEqual(preferences.ui.completionSeen, {});
  assert.deepEqual(preferences.ui.attentionSeen, {});
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/preferences.test.ts`
Expected: FAIL，`completionSeen` 为 undefined。

- [ ] **Step 3: 实现**

修改 `server/preferences.ts` 顶部默认值：

```ts
const initial = (): UiState => ({ collapsed: [], lastPanels: {}, panels: {}, drafts: {}, suggestionsDismissed: [], completionSeen: {}, attentionSeen: {} });
```

修改 `load()`，规范化旧文件：

```ts
async load() {
  try {
    const saved = JSON.parse(await readFile(this.path, 'utf8'));
    this.value = {
      ...initial(),
      ...saved,
      drafts: {},
      completionSeen: { ...(saved.completionSeen ?? {}) },
      attentionSeen: { ...(saved.attentionSeen ?? {}) },
    };
  } catch { /* First run or recoverable preference corruption. */ }
}
```

修改 `update()` 的合并对象：

```ts
this.value = {
  ...old,
  ...patch,
  panels: { ...old.panels },
  drafts: { ...old.drafts, ...patch.drafts },
  lastPanels: { ...old.lastPanels, ...patch.lastPanels },
  completionSeen: { ...old.completionSeen, ...patch.completionSeen },
  attentionSeen: { ...old.attentionSeen, ...patch.attentionSeen },
};
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/preferences.test.ts`
Expected: PASS（3 tests）。

---

## Task 3: 服务端完成/等待事件序号与首轮基线

**Files:**
- Modify: `server/herdr-service.ts`
- Test: `server/herdr-service.test.ts`

- [ ] **Step 1: 写失败测试**

在 `server/herdr-service.test.ts` 末尾追加。使用现有 `fixture`、`pane`、`nativeSnapshot` 辅助函数：

```ts
test('a completed Agent keeps one completion sequence across polls', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working' }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 2 }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].completedSeq;
  assert.equal(typeof first, 'number');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].completedSeq, first);
});

test('a second turn gets a newer completion sequence', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working' }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 2 }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].completedSeq!;
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working', revision: 3 }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 4 }]);
  await f.service.refresh();
  assert.ok(f.service.snapshot().agents[0].completedSeq! > first);
});

test('a blocked Agent gets an attention sequence that changes after a new wait', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'blocked', interactive_ready: false }]);
  await f.service.refresh();
  const first = f.service.snapshot().agents[0].attentionSeq;
  assert.equal(typeof first, 'number');
  await f.service.refresh();
  assert.equal(f.service.snapshot().agents[0].attentionSeq, first);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'working', revision: 2 }]);
  await f.service.refresh();
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'blocked', interactive_ready: false, revision: 3 }]);
  await f.service.refresh();
  assert.ok(f.service.snapshot().agents[0].attentionSeq! > first);
});

test('the first successful read baselines completed Agents but not waiting ones', async t => {
  const f = await fixture(t);
  const initial = pane(f.cwd);
  f.api.native = nativeSnapshot([{ ...initial, agent_status: 'done', revision: 1 }]);
  await f.service.refresh();
  const agent = f.service.snapshot().agents[0];
  assert.equal(f.preferences.ui.completionSeen[agent.id], agent.completedSeq);
  assert.deepEqual(f.preferences.ui.attentionSeen, {});
});
```

注意：测试里的 `f.preferences` 若 fixture 没有暴露，需要用现有 fixture 的返回字段；如果只有 `f.service`，改为通过服务端偏好读取。执行者应先读 `fixture()` 定义，按实际结构调整。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test --test-name-pattern="completion sequence|attention sequence|baselines" server/herdr-service.test.ts`
Expected: FAIL，`completedSeq` 为 undefined。

- [ ] **Step 3: 实现**

在 `HerdrService` 字段区新增：

```ts
/** Last status and allocated events per pane, so polls do not mint duplicate sequences. */
private transitions = new Map<string, { status: Agent['status']; completedSeq?: number; attentionSeq?: number }>();
/** The first successful read treats already-finished Agents as seen. */
private completionBaseline = false;
```

在 `read()` 中，`agents` 数组构建完成、`const ids = new Set(panels.map(p => p.id));` 之前插入。由于 `actualPanes` 在作用域内可见：

```ts
const activeIds = new Set(actualPanes.map(pane => pane.pane_id));
const changeSeqs = new Map(actualPanes.map(pane => [pane.pane_id, pane.state_change_seq]));
for (const agent of agents) {
  if (agent.parentAgentId) continue;
  const previous = this.transitions.get(agent.id);
  const marker = changeSeqs.get(agent.id);
  const completed = agent.status === 'done' || agent.status === 'error';
  const waiting = agent.status === 'queued';
  agent.completedSeq = completed
    ? (previous?.status === agent.status && previous.completedSeq !== undefined ? previous.completedSeq : marker ?? ++this.seq)
    : undefined;
  agent.attentionSeq = waiting
    ? (previous?.status === agent.status && previous.attentionSeq !== undefined ? previous.attentionSeq : marker ?? ++this.seq)
    : undefined;
  this.transitions.set(agent.id, { status: agent.status, completedSeq: agent.completedSeq, attentionSeq: agent.attentionSeq });
}
for (const id of this.transitions.keys()) if (!activeIds.has(id)) this.transitions.delete(id);
if (!this.completionBaseline) {
  this.completionBaseline = true;
  const completionSeen = { ...this.preferences.ui.completionSeen };
  for (const agent of agents) if (agent.completedSeq !== undefined) completionSeen[agent.id] = agent.completedSeq;
  await this.preferences.update({ completionSeen });
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test --test-name-pattern="completion sequence|attention sequence|baselines" server/herdr-service.test.ts`
Expected: PASS（4 tests）。

- [ ] **Step 5: 跑完整服务端测试**

Run: `npm test`
Expected: 全部 PASS。若旧测试因首轮基线写入偏好而变化，按错误提示调整断言，不改变行为。

---

## Task 4: `PATCH /api/ui` 校验与截断

**Files:**
- Modify: `server/app.ts`
- Test: `server/app.test.ts`

- [ ] **Step 1: 写失败测试**

在 `server/app.test.ts` 中，参照现有 `/api/ui` 测试的 fixture 写法追加：

```ts
test('ui patch accepts seen watermarks only up to the current sequence', async t => {
  const f = await setup(t);
  f.herdr.native.panes[0].agent_status = 'done';
  f.herdr.native.panes[0].revision = 1;
  await f.server.source.refresh();
  const agent = (await f.call('GET', '/api/state')).json().agents.find((item: { id: string }) => item.id === A1);
  assert.equal(typeof agent.completedSeq, 'number');

  const response = await f.call('PATCH', '/api/ui', { completionSeen: { [A1]: 999, missing: 4 }, attentionSeen: { [A1]: 1 } });
  assert.equal(response.statusCode, 200);
  const ui = (await f.call('GET', '/api/state')).json().ui;
  assert.equal(ui.completionSeen[A1], agent.completedSeq);
  assert.equal(ui.completionSeen.missing, undefined);
  assert.equal(ui.attentionSeen[A1], 1);
});
```

`setup()` 返回 `call()`、`server`、`herdr`；通过 `GET /api/state` 的 `ui` 字段断言，不直接访问偏好对象。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test --test-name-pattern="seen watermarks" server/app.test.ts`
Expected: FAIL，`completionSeen` 未写入。

- [ ] **Step 3: 实现**

在 `app.patch('/api/ui', ...)` 中，`suggestionsDismissed` 处理之后、`return source.updateUi(patch)` 之前插入：

```ts
if (input.completionSeen) {
  patch.completionSeen = {};
  for (const [id, raw] of Object.entries(object(input.completionSeen))) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
    const target = snapshot().agents.find(agent => agent.id === id);
    if (target?.completedSeq === undefined) continue;
    patch.completionSeen[id] = Math.min(Math.floor(raw), target.completedSeq);
  }
}
if (input.attentionSeen) {
  patch.attentionSeen = {};
  for (const [id, raw] of Object.entries(object(input.attentionSeen))) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
    const target = snapshot().agents.find(agent => agent.id === id);
    if (target?.attentionSeq === undefined) continue;
    patch.attentionSeen[id] = Math.min(Math.floor(raw), target.attentionSeq);
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test --test-name-pattern="seen watermarks" server/app.test.ts`
Expected: PASS。

---

## Task 5: 前端未读展示、已读写入与等待横幅

**Files:**
- Modify: `src/App.tsx`
- Create: `src/components/AttentionBanner.tsx`
- Modify: `src/components/PanelSwitcher.tsx`
- Modify: `src/styles.css`

- [ ] **Step 1: 新建横幅组件**

创建 `src/components/AttentionBanner.tsx`：

```tsx
import { useState } from 'react';
import type { Agent, Panel, Project } from '../../shared/types';
import { attentionSummary } from '../unread';

export function AttentionBanner({ agents, projects, panels, onJump }: {
  agents: Agent[];
  projects: Project[];
  panels: Panel[];
  onJump: (agent: Agent) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!agents.length) return null;
  const visible = expanded ? agents : agents.slice(0, 1);
  return <section className="attention-banner" role="region" aria-label="需要你处理的 Agent">
    <div className="attention-banner-head">
      <i className="attention-dot" aria-hidden="true" />
      <strong role="status">{agents.length} 个 Agent 在等你</strong>
      {agents.length > 1 && <button type="button" className="attention-banner-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : '展开'}</button>}
    </div>
    <div className="attention-list">
      {visible.map(agent => {
        const panel = panels.find(item => item.id === agent.panelId);
        const project = projects.find(item => item.id === panel?.projectId);
        const meta = [project?.name, panel?.title, agent.name].filter(Boolean).join(' · ');
        return <button type="button" className="attention-item" key={agent.id} aria-label={`${meta}：${attentionSummary(agent)}`} onClick={() => onJump(agent)}>
          <span className="attention-item-meta">{meta}</span>
          <span className="attention-item-summary">{attentionSummary(agent)}</span>
          <span aria-hidden="true">→</span>
        </button>;
      })}
    </div>
  </section>;
}
```

- [ ] **Step 2: 在 App 中接入判定、已读 effect 与跳转**

在 `src/App.tsx` 顶部导入：

```ts
import { attentionAgents, countProjectUnread, countUnread, isUnread, needsAttention } from './unread';
import { AttentionBanner } from './components/AttentionBanner';
```

在组件内 `const panel = ...` 附近计算：

```ts
const completionSeen = state?.ui.completionSeen ?? {};
const attentionSeen = state?.ui.attentionSeen ?? {};
const waiting = attentionAgents(state?.agents ?? [], attentionSeen);
const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
useEffect(() => {
  const update = () => setPageVisible(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', update);
  return () => document.removeEventListener('visibilitychange', update);
}, []);
```

扩展 `updateUi` 的乐观合并：

```ts
setState(s => s ? { ...s, ui: { ...s.ui, ...patch, panels: { ...s.ui.panels, ...patch.panels }, drafts: { ...s.ui.drafts, ...patch.drafts }, lastPanels: { ...s.ui.lastPanels, ...patch.lastPanels }, completionSeen: { ...s.ui.completionSeen, ...patch.completionSeen }, attentionSeen: { ...s.ui.attentionSeen, ...patch.attentionSeen } } } : s);
```

在 `agent` 计算之后加入已读 effect：

```ts
useEffect(() => {
  if (!agent || !pageVisible) return;
  const current = stateRef.current;
  if (!current) return;
  const patch: Partial<UiState> = {};
  if (agent.completedSeq !== undefined && (current.ui.completionSeen[agent.id] ?? -1) < agent.completedSeq) patch.completionSeen = { [agent.id]: agent.completedSeq };
  if (agent.attentionSeq !== undefined && (current.ui.attentionSeen[agent.id] ?? -1) < agent.attentionSeq) patch.attentionSeen = { [agent.id]: agent.attentionSeq };
  if (patch.completionSeen || patch.attentionSeen) void updateUi(patch);
}, [agent?.id, agent?.completedSeq, agent?.attentionSeq, pageVisible]);
```

加入跳转函数（放在 `selectPanel` 附近）：

```ts
function jumpToAgent(target: Agent) {
  const targetPanel = state?.panels.find(item => item.id === target.panelId);
  if (!targetPanel || !state) return;
  setSidebarOpen(false); setSwipedPanel('');
  void updateUi({
    activePanelId: targetPanel.id,
    lastPanels: { [targetPanel.projectId]: targetPanel.id },
    panels: { [targetPanel.id]: { ...DEFAULT_PANEL_UI, ...state.ui.panels[targetPanel.id], activeAgentId: target.id } },
    ...(target.attentionSeq !== undefined ? { attentionSeen: { [target.id]: target.attentionSeq } } : {}),
  });
}
```

在 `<main className="main-workspace">` 内、`<header className="topbar">` 之后渲染：

```tsx
<AttentionBanner agents={waiting} projects={state?.projects ?? []} panels={state?.panels ?? []} onJump={jumpToAgent} />
```

- [ ] **Step 3: 侧栏标记**

在项目循环中计算：

```ts
const projectUnread = countProjectUnread(state?.agents ?? [], state?.panels ?? [], p.id, completionSeen);
```

在 `project-name` 后插入：

```tsx
{projectUnread > 0 && <i className="unread-dot" role="img" aria-label={`${projectUnread} 个已完成未读`} />}
```

在 `SessionRow` 调用处传入：

```tsx
unread={countUnread(state?.agents ?? [], pnl.id, completionSeen)}
attention={(state?.agents ?? []).some(item => item.panelId === pnl.id && !item.parentAgentId && needsAttention(item, attentionSeen))}
```

扩展 `SessionRow` 参数与渲染：

```tsx
function SessionRow({ panel, selected, running, unread, attention, canClose, mobile, open, onOpenChange, onSelect, onClose }: {
  panel: Panel; selected: boolean; running: boolean; unread: number; attention: boolean; canClose: boolean; mobile: boolean; open: boolean;
  onOpenChange: (open: boolean) => void; onSelect: () => void; onClose: () => void;
}) {
```

在 `panel-name` 后：

```tsx
{attention && <i className="attention-dot" aria-hidden="true" />}
{unread === 1 && <i className="unread-dot" role="img" aria-label="有已完成未读" />}
{unread > 1 && <span className="unread-count" role="img" aria-label={`${unread} 个已完成未读`}>{unread}</span>}
```

- [ ] **Step 4: Agent 标签标记**

在 `peers.map` 内先计算：

```tsx
const unread = isUnread(a, completionSeen);
const attention = needsAttention(a, attentionSeen);
const label = [STATUS_TEXT[a.status], unread ? '未读' : '', attention ? '等待你的回答' : ''].filter(Boolean).join('，');
```

把 `aria-label` 与 `title` 改为使用 `label`，并在 `agent-tab-name` 后插入：

```tsx
{attention && <i className="attention-dot" aria-hidden="true" />}
{unread && <i className="unread-dot" aria-hidden="true" />}
```

- [ ] **Step 5: 手机切换器标记**

修改 `src/components/PanelSwitcher.tsx` 的 props，接收 `completionSeen`、`attentionSeen`，并导入：

```ts
import { isUnread, needsAttention } from '../unread';
```

在 `ordered.map` 内计算：

```ts
const unread = agents.filter(agent => agent.panelId === item.id && !agent.parentAgentId && isUnread(agent, completionSeen)).length;
const attention = agents.some(agent => agent.panelId === item.id && !agent.parentAgentId && needsAttention(agent, attentionSeen));
```

在 `panel-sheet-name` 后插入与侧栏相同的标记（`attention-dot`、`unread-dot` / `unread-count`）。

在 `App.tsx` 的 `<PanelSwitcher ... />` 传入：

```tsx
completionSeen={completionSeen} attentionSeen={attentionSeen}
```

- [ ] **Step 6: 样式**

在 `src/styles.css` 末尾追加：

```css
.attention-banner{display:flex;flex-direction:column;flex:none;border-bottom:1px solid #ecd9b8;background:#fbf1e2;color:#8a6420;font-size:12px}
.attention-banner-head{display:flex;align-items:center;gap:8px;min-height:38px;padding:0 23px}
.attention-banner-head strong{font-weight:600}
.attention-banner-toggle{margin-left:auto;height:28px;padding:0 4px;color:#8a6420;font-size:11px;text-decoration:underline}
.attention-list{display:flex;flex-direction:column;gap:2px;padding:0 16px 8px 23px;max-height:168px;overflow-y:auto}
.attention-item{display:flex;align-items:center;gap:8px;min-height:34px;padding:4px 8px;border-radius:6px;text-align:left;color:#6d5220}
.attention-item:hover{background:#f6e7cc}
.attention-item-meta{max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;color:#9b8455}
.attention-item-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.attention-dot{width:6px;height:6px;flex:none;border-radius:50%;background:#c08a2f;animation:pulse 2s ease-in-out infinite}
.unread-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--accent)}
.unread-count{min-width:14px;height:14px;padding:0 4px;flex:none;border-radius:7px;background:var(--accent);color:#fff;font-size:9px;line-height:14px;text-align:center}
@media(max-width:959px){.attention-banner-head{min-height:44px;padding:0 14px}.attention-list{padding:0 10px 8px 14px}.attention-item{min-height:44px}.attention-item-meta{max-width:100%;white-space:normal}.attention-item-summary{display:-webkit-box;overflow:hidden;white-space:normal;-webkit-box-orient:vertical;-webkit-line-clamp:2}}
```

- [ ] **Step 7: 类型检查**

Run: `npm run check`
Expected: PASS。

---

## Task 6: 集成验收

- [ ] **Step 1: 跑自动测试**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 2: 构建**

Run: `npm run build`
Expected: 成功生成 `dist/`。

- [ ] **Step 3: 手动验收**

按设计文档“验证 → 手动验收”执行。重点确认：

- 当前查看的 Agent 完成时立即已读，不出现未读点；
- 切到别的会话后完成，侧栏会话行、项目头、Agent 标签出现未读；
- 等待介入的 Agent 出现全局横幅，点击后跳到正确项目、会话、Agent，横幅条目消失；
- 横幅在桌面和 959px 以下都不挡输入框，手机点按区不小于 44pt。

- [ ] **Step 4: 汇总变更并交给用户确认提交**

列出修改文件、测试结果和手动验收结论；不要自动提交，等用户确认。
