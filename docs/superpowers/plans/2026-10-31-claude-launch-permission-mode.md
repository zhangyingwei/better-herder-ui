# Claude Code 启动权限模式 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新建 Claude Code Agent 时可选择权限模式，并通过 `agent.start` 的 `--permission-mode` 参数生效。

**Architecture:** 共享模块定义模式白名单与参数构造；服务端在启动路由校验并拼接参数；客户端启动面板用 portalled 菜单选择，选择随启动请求发送。不做运行中切换。

**Tech Stack:** TypeScript、React 19、Fastify、Herdr socket API、node:test。

---

### Task 1: 共享权限模式模块

**Files:**
- Create: `shared/permission-modes.ts`
- Test: `tests/permission-modes.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE_PERMISSION_MODES, isClaudePermissionMode, permissionModeArgs } from '../shared/permission-modes.js';

test('Claude permission modes are the CLI choices', () => {
  assert.deepEqual(CLAUDE_PERMISSION_MODES.map(mode => mode.id), ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
  assert.equal(isClaudePermissionMode('plan'), true);
  assert.equal(isClaudePermissionMode('default'), true);
  assert.equal(isClaudePermissionMode('yolo'), false);
  assert.equal(isClaudePermissionMode(undefined), false);
  assert.equal(isClaudePermissionMode(3), false);
});

test('permission mode arguments only apply to Claude and skip the default', () => {
  assert.deepEqual(permissionModeArgs('claude', 'plan'), ['--permission-mode', 'plan']);
  assert.deepEqual(permissionModeArgs('claude', 'default'), []);
  assert.deepEqual(permissionModeArgs('claude', undefined), []);
  assert.deepEqual(permissionModeArgs('codex', 'plan'), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/permission-modes.test.ts`
Expected: FAIL — cannot find module `shared/permission-modes.js`.

- [ ] **Step 3: Write minimal implementation**

```ts
export type ClaudePermissionMode = 'default' | 'manual' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';

export interface ClaudePermissionModeOption {
  id: ClaudePermissionMode;
  label: string;
  description: string;
  danger?: boolean;
}

/** Claude Code 2.1.312 `--permission-mode` choices; `default` leaves the flag out. */
export const CLAUDE_PERMISSION_MODES: readonly ClaudePermissionModeOption[] = [
  { id: 'default', label: '跟随 CLI 设置', description: '不添加参数，由 Claude Code 自身配置决定' },
  { id: 'manual', label: '手动确认', description: '大多数修改文件、执行命令或访问网络前询问' },
  { id: 'acceptEdits', label: '接受编辑', description: '自动接受文件编辑，命令仍按规则询问' },
  { id: 'plan', label: '计划模式', description: '只研究并提出计划，不修改源代码' },
  { id: 'auto', label: '自动', description: '由分类器审查命令，减少询问；不可用时 CLI 会降级' },
  { id: 'dontAsk', label: '不询问', description: '不弹出权限询问，仍受规则限制' },
  { id: 'bypassPermissions', label: '绕过权限', description: '跳过所有权限检查，仅用于可信任务', danger: true },
];

export function isClaudePermissionMode(value: unknown): value is ClaudePermissionMode {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODES.some(mode => mode.id === value);
}

/** The launch arguments for a chosen mode; `default`, no mode, and other agent kinds add nothing. */
export function permissionModeArgs(kind: string, mode: ClaudePermissionMode | undefined): string[] {
  return kind === 'claude' && mode !== undefined && mode !== 'default' ? ['--permission-mode', mode] : [];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/permission-modes.test.ts`
Expected: PASS.

### Task 2: 启动路由校验与参数

**Files:**
- Modify: `server/app.ts:682-733`
- Test: `server/app.test.ts:1520-1527`（在该用例后追加）

- [ ] **Step 1: Add the failing server tests**

```ts
test('new Claude Agents start with the chosen permission mode before model and effort', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const response = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', permissionMode: 'plan', model: 'sonnet', reasoning: 'high' });
  assert.equal(response.statusCode, 200, response.body);
  const started = f.herdr.callsFor('agent.start').at(-1)!;
  assert.deepEqual(started.params.args, ['--permission-mode', 'plan', '--model', 'sonnet', '--effort', 'high']);
});

test('a permission mode is refused for another agent kind and for an unknown mode', async t => {
  const f = await setup(t);
  await f.call('GET', '/api/state');
  const codex = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'codex', permissionMode: 'plan' });
  assert.equal(codex.statusCode, 400, codex.body);
  assert.match(JSON.parse(codex.body).error, /Claude Code/);
  const bad = await f.call('POST', `/api/panels/${T1}/agents`, { kind: 'claude', permissionMode: 'yolo' });
  assert.equal(bad.statusCode, 400, bad.body);
  assert.match(JSON.parse(bad.body).error, /权限模式/);
  assert.equal(f.herdr.callsFor('agent.start').length, 0);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import tsx --test server/app.test.ts --test-name-pattern "permission mode"`
Expected: FAIL — the first test's args lack `--permission-mode`; the second gets 200 instead of 400.

- [ ] **Step 3: Implement in `server/app.ts`**

Add the import near the other shared imports:

```ts
import { isClaudePermissionMode, permissionModeArgs, type ClaudePermissionMode } from '../shared/permission-modes.js';
```

In the `/api/panels/:id/agents` handler, after `kind` is read and before the model checks:

```ts
const rawPermissionMode = body.permissionMode === undefined || body.permissionMode === '' ? undefined : text(body.permissionMode, 40);
if (rawPermissionMode !== undefined) {
  if (kind !== 'claude') fail('只有 Claude Code 支持权限模式');
  if (!isClaudePermissionMode(rawPermissionMode)) fail('无效的权限模式');
}
const permissionMode = rawPermissionMode as ClaudePermissionMode | undefined;
```

Replace the args construction with:

```ts
const args: string[] = permissionModeArgs(kind, permissionMode);
if (model) args.push('--model', model);
```

(The existing reasoning block stays unchanged.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import tsx --test server/app.test.ts --test-name-pattern "permission mode"`
Expected: PASS.

- [ ] **Step 5: Run the full server suite**

Run: `npm test`
Expected: PASS.

### Task 3: 启动面板选择器

**Files:**
- Create: `src/components/PermissionPicker.tsx`
- Modify: `src/App.tsx:679-693`（addAgent）、`src/App.tsx:1124-1130`（AgentChoices）、`src/App.tsx:1071` 与 `1079`（两处调用）
- Modify: `src/styles.css`（末尾追加样式）

- [ ] **Step 1: Create `PermissionPicker.tsx`**

完整内容见实施提交；要点：

```tsx
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CLAUDE_PERMISSION_MODES, type ClaudePermissionMode } from '../../shared/permission-modes';
import { useIsMobile } from '../modal';
import { useHistoryDismiss } from '../use-history-dismiss';

export function PermissionPicker({ value, onChange }: { value: ClaudePermissionMode; onChange: (mode: ClaudePermissionMode) => void }) {
  const [open, setOpen] = useState(false);
  const [confirmDanger, setConfirmDanger] = useState(false);
  const [anchor, setAnchor] = useState<{ top?: number; bottom?: number; left?: number; width?: number }>();
  const mobile = useIsMobile();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = CLAUDE_PERMISSION_MODES.find(mode => mode.id === value) ?? CLAUDE_PERMISSION_MODES[0];
  useHistoryDismiss(open, close);

  function show() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(340, window.innerWidth - 32);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const below = window.innerHeight - rect.bottom - 12;
      setAnchor(below >= 260 ? { top: rect.bottom + 8, left, width } : { bottom: window.innerHeight - rect.top + 8, left, width });
    }
    setConfirmDanger(false);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setConfirmDanger(false);
    triggerRef.current?.focus();
  }
  function choose(mode: ClaudePermissionMode) {
    const option = CLAUDE_PERMISSION_MODES.find(item => item.id === mode);
    if (option?.danger && value !== mode) { setConfirmDanger(true); return; }
    onChange(mode);
    close();
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return <div className="agent-permission">
    <button ref={triggerRef} type="button" className={`agent-permission-trigger${value === 'bypassPermissions' ? ' is-danger' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => open ? close() : show()}>
      <span className="agent-permission-label">Claude Code 权限</span>
      <span className="agent-permission-value">{current.label}</span>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </button>
    {open && createPortal(<>
      <button className="menu-scrim agent-permission-scrim" aria-label="关闭权限模式选择" onClick={close} />
      <div className="project-menu agent-permission-menu" role="dialog" aria-label="Claude Code 权限模式" style={mobile ? undefined : anchor}>
        <div className="action-sheet-group">
          <span className="action-sheet-title">Claude Code 权限</span>
          {confirmDanger
            ? <div className="agent-permission-confirm">
                <p>绕过权限会跳过所有权限检查。仅在你信任当前任务时使用。</p>
                <div>
                  <button type="button" onClick={() => setConfirmDanger(false)}>取消</button>
                  <button type="button" className="danger-text" onClick={() => { onChange('bypassPermissions'); close(); }}>仍然使用</button>
                </div>
              </div>
            : CLAUDE_PERMISSION_MODES.map(mode => <button key={mode.id} type="button" role="radio" aria-checked={value === mode.id} className={`agent-permission-option${mode.danger ? ' is-danger' : ''}${value === mode.id ? ' is-selected' : ''}`} onClick={() => choose(mode.id)}>
                <span><strong>{mode.label}</strong><small>{mode.description}</small></span>
                {value === mode.id && <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>}
              </button>)}
        </div>
        <button type="button" className="action-sheet-cancel" onClick={close}>取消</button>
      </div>
    </>, document.body)}
  </div>;
}
```

- [ ] **Step 2: Wire `AgentChoices` and `addAgent`**

In `App.tsx`, import the picker and type:

```ts
import { PermissionPicker } from './components/PermissionPicker';
import { type ClaudePermissionMode } from '../shared/permission-modes';
```

Add state in `App` near the other agent-picker state:

```ts
const [launchPermissionMode, setLaunchPermissionMode] = useState<ClaudePermissionMode>('default');
```

Extend `addAgent`:

```ts
async function addAgent(kind: Agent['kind'], config: { model?: string; reasoning?: string; permissionMode?: ClaudePermissionMode } = {}) {
  ...
  const created = await api<Agent>(`/api/panels/${panel.id}/agents`, { method: 'POST', body: JSON.stringify({ kind, ...config }) });
```

Update both `AgentChoices` call sites:

```tsx
<AgentChoices capabilities={state!.capabilities} busy={busy} launching={agentLaunching} error={agentError} permissionMode={launchPermissionMode} onPermissionMode={setLaunchPermissionMode} onChoose={(kind, mode) => void addAgent(kind, mode ? { permissionMode: mode } : {})} />
```

Replace `AgentChoices`; the permission control lives inside the Claude Code card so it can never be read as applying to Codex or Pi:

```tsx
function AgentChoices({ capabilities, busy, launching, error, onChoose, permissionMode, onPermissionMode }: {
  capabilities: AgentCapability[]; busy: boolean; launching?: Agent['kind'] | null; error?: string;
  permissionMode: ClaudePermissionMode; onPermissionMode: (mode: ClaudePermissionMode) => void;
  onChoose: (kind: Agent['kind'], permissionMode?: ClaudePermissionMode) => void;
}) {
  function choice(cap: AgentCapability, className?: string) {
    return <button className={className} disabled={!cap.available || busy} data-launching={launching === cap.kind || undefined} title={cap.reason} onClick={() => onChoose(cap.kind, cap.kind === 'claude' ? permissionMode : undefined)}>...</button>;
  }
  return <div className="agent-choices">{capabilities.map(cap => <div className="agent-choice-row" key={cap.kind}>
    {cap.kind === 'claude' && cap.available
      ? <div className="agent-choice-claude">{choice(cap, 'agent-choice-main')}<PermissionPicker value={permissionMode} onChange={onPermissionMode} label="权限" /></div>
      : choice(cap)}
  </div>)}{error && <p className="inline-error" role="alert">{error}</p>}{!capabilities.length && <p className="field-hint">没有可用的 Agent。可在「设置 → 连接状态」重新检测。</p>}</div>;
}
```

- [ ] **Step 3: Add styles to `src/styles.css`**

Append at the end:

```css
/* Launch permission mode: a settings-style row, portalled menu on desktop, action sheet on phones. */
.agent-choices .agent-permission-trigger{display:flex;align-items:center;gap:8px;width:100%;padding:10px 12px;border:1px solid #e2e5db;border-radius:10px;background:#fff;text-align:left;font-size:calc(11px * var(--ui-text-scale));color:#6f7467}
.agent-choices .agent-permission-trigger:hover:not(:disabled){background:#f7faf4;border-color:#b4c2ab;box-shadow:0 4px 14px #3f593b08;transform:translateY(-1px)}
.agent-permission-label{flex:none;color:#8b9184}
.agent-permission-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#33352e;font-weight:530}
.agent-permission-trigger.is-danger .agent-permission-value{color:#a64f44}
.agent-permission-trigger>svg{color:#9daa90}
.agent-permission-scrim{z-index:109!important}
.project-menu.agent-permission-menu{z-index:110;width:min(340px,calc(100vw - 32px));max-height:min(420px,calc(100vh - 24px));overflow-y:auto;padding:6px}
.agent-permission-menu .action-sheet-title{display:block;padding:6px 8px 8px;color:#8c8c83;font-size:calc(10px * var(--ui-text-scale));letter-spacing:.04em}
.agent-permission-menu .agent-permission-option{display:flex;align-items:flex-start;gap:10px;width:100%;min-height:44px;padding:8px;border-radius:6px;text-align:left}
.agent-permission-menu .agent-permission-option:hover:not(:disabled){background:#efefe6}
.agent-permission-menu .agent-permission-option>span{flex:1;min-width:0}
.agent-permission-menu .agent-permission-option strong{display:block;font-size:calc(12px * var(--ui-text-scale));font-weight:530;color:#33352e}
.agent-permission-menu .agent-permission-option small{display:block;margin-top:2px;font-size:calc(10px * var(--ui-text-scale));line-height:1.55;color:#9b9e91}
.agent-permission-menu .agent-permission-option.is-selected strong{color:#3f7254}
.agent-permission-menu .agent-permission-option>svg{color:#3f7254;margin-top:2px}
.agent-permission-menu .agent-permission-option.is-danger strong,.agent-permission-menu .agent-permission-option.is-danger small{color:#a64f44}
.agent-permission-menu .agent-permission-confirm{padding:10px 8px}
.agent-permission-menu .agent-permission-confirm p{margin:0 0 10px;font-size:calc(11px * var(--ui-text-scale));line-height:1.65;color:#8c6a5f}
.agent-permission-menu .agent-permission-confirm>div{display:flex;gap:8px;justify-content:flex-end}
.agent-permission-menu .agent-permission-confirm button{min-height:34px;padding:0 12px;border-radius:6px;background:#efefe6;font-size:calc(11px * var(--ui-text-scale))}
.agent-permission-menu .agent-permission-confirm button.danger-text{background:#f7eae5}
@media(max-width:959px){
  .project-menu.agent-permission-menu{left:8px;right:8px;bottom:calc(env(safe-area-inset-bottom) + 8px);width:auto;max-height:calc(100% - 24px);padding:0;border-radius:0;background:transparent;box-shadow:none}
  .agent-permission-menu .action-sheet-title{min-height:44px;padding:10px 16px;border-bottom:.5px solid rgba(85,85,75,.16);font-size:calc(13px * var(--ui-text-scale));line-height:24px;text-align:center}
  .agent-permission-menu .agent-permission-option{min-height:56px;padding:12px 16px;border-radius:0;border-bottom:.5px solid rgba(85,85,75,.16);background:transparent}
  .agent-permission-menu .agent-permission-option strong{font-size:calc(15px * var(--ui-text-scale))}
  .agent-permission-menu .agent-permission-option small{font-size:calc(11px * var(--ui-text-scale))}
  .agent-permission-menu .agent-permission-option.is-selected{background:rgba(63,114,84,.08)}
  .agent-permission-menu .agent-permission-confirm{padding:14px 16px}
  .agent-permission-menu .agent-permission-confirm p{font-size:calc(13px * var(--ui-text-scale))}
  .agent-permission-menu .agent-permission-confirm button{min-height:44px;font-size:calc(14px * var(--ui-text-scale))}
}
```

- [ ] **Step 4: Type-check and run tests**

Run: `npm run check && npm test`
Expected: PASS.

### Task 4: 文档与验收

**Files:**
- Modify: `docs/runtime.md`（Agent 启动参数一节）

- [ ] **Step 1: Document the launch argument**

Add one sentence near the launch-args description: Claude Agent 启动时可带 `--permission-mode`，取值来自 `shared/permission-modes.ts`，默认不传。

- [ ] **Step 2: Desktop and phone verification**

Run the app, open a panel without an Agent (or the add-agent dialog), verify:
- The permission row only appears when Claude is available.
- Selecting each option closes the list and updates the row.
- Selecting 绕过权限 shows the danger confirmation; 取消 keeps the previous value.
- Launching with `--permission-mode plan` reaches `agent.start` with the expected args (server log/test).
- Desktop 1440px and phone 390px both usable.

- [ ] **Step 3: Full verification**

Run: `npm run check`, `npm test`, `npm run build`
Expected: all pass.
