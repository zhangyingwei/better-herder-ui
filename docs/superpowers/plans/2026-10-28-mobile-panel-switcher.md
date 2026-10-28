# 手机端 Panel 头像簇 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用标题栏右上角的 Panel 头像簇和底部切换卡片替换手机端常驻的会话胶囊条。

**Architecture:** 纯逻辑（排序、溢出折叠、首字、状态文案）放在无 React 依赖的 `src/panel-switcher.ts`，组件放在 `src/components/PanelSwitcher.tsx`。`App.tsx` 只负责传入同项目会话、Agent 列表和切换/新建回调，并删掉旧的 `.panel-switch-bar`。

**Tech Stack:** React 19、motion/react、TypeScript、node:test + tsx。

**Spec:** `docs/superpowers/specs/2026-10-28-mobile-panel-switcher-design.md`

---

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `src/panel-switcher.ts`（新建） | 纯函数：`panelState`、`panelOrder`、`panelStack`、`panelMark`、`PANEL_STATUS_TEXT` |
| `src/components/PanelSwitcher.tsx`（新建） | 头像簇触发器 + 底部切换卡片，含焦点管理 |
| `src/App.tsx`（修改） | 接入组件；删除旧会话条、`switchBarRef` 和滚动 effect |
| `src/styles.css`（修改） | 新增 `.panel-stack` / `.panel-avatar` / `.panel-sheet-*`；删除 `.panel-switch-*` |
| `tests/panel-switcher.test.ts`（新建） | 纯函数单测 |

---

## Task 1: 纯逻辑与单测

**Files:**
- Create: `src/panel-switcher.ts`
- Test: `tests/panel-switcher.test.ts`

- [ ] **Step 1: 写失败的测试**

创建 `tests/panel-switcher.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Panel } from '../shared/types';
import { PANEL_STATUS_TEXT, panelMark, panelOrder, panelStack } from '../src/panel-switcher';

function panel(id: string, title: string, updatedAt: string): Panel {
  return { id, projectId: 'project-1', title, branch: 'main', createdAt: updatedAt, updatedAt };
}

const a = panel('a', '端优化', '2026-10-28T10:00:00.000Z');
const b = panel('b', '手机端输入框卡顿', '2026-10-28T11:00:00.000Z');
const c = panel('c', '面板加号的 Agent 选择', '2026-10-28T12:00:00.000Z');
const d = panel('d', '第四个会话', '2026-10-28T09:00:00.000Z');
const e = panel('e', '第五个会话', '2026-10-28T08:00:00.000Z');
const f = panel('f', '第六个会话', '2026-10-28T07:00:00.000Z');

test('panelStack hides the stack for a single panel', () => {
  assert.deepEqual(panelStack([a], 'a'), { visible: [], overflow: 0 });
});

test('panelStack shows all panels up to three with the active one first', () => {
  const two = panelStack([a, b], 'b');
  assert.deepEqual(two.visible.map(p => p.id), ['b', 'a']);
  assert.equal(two.overflow, 0);

  const three = panelStack([a, b, c], 'a');
  assert.deepEqual(three.visible.map(p => p.id), ['a', 'c', 'b']);
  assert.equal(three.overflow, 0);
});

test('panelStack keeps the active panel plus the most recent one and counts the rest', () => {
  const four = panelStack([a, b, c, d], 'a');
  assert.deepEqual(four.visible.map(p => p.id), ['a', 'c']);
  assert.equal(four.overflow, 2);

  const six = panelStack([a, b, c, d, e, f], 'd');
  assert.deepEqual(six.visible.map(p => p.id), ['d', 'c']);
  assert.equal(six.overflow, 4);
});

test('panelStack falls back to the first panel when the active id is unknown', () => {
  const result = panelStack([a, b], 'missing');
  assert.deepEqual(result.visible.map(p => p.id), ['a', 'b']);
});

test('panelStack keeps input order when updatedAt ties', () => {
  const sameA = panel('same-a', '同时间 A', '2026-10-28T12:00:00.000Z');
  const sameB = panel('same-b', '同时间 B', '2026-10-28T12:00:00.000Z');
  const result = panelStack([sameA, sameB], 'same-a');
  assert.deepEqual(result.visible.map(p => p.id), ['same-a', 'same-b']);
});

test('panelOrder lists every panel with the active one first', () => {
  assert.deepEqual(panelOrder([a, b, c], 'b').map(p => p.id), ['b', 'c', 'a']);
  assert.deepEqual(panelOrder([], 'b'), []);
});

test('panelMark takes the first grapheme', () => {
  assert.equal(panelMark(a), '端');
  assert.equal(panelMark(panel('en', 'Claude Code', '2026-10-28T10:00:00.000Z')), 'C');
  assert.equal(panelMark(panel('num', '1. 修复', '2026-10-28T10:00:00.000Z')), '1');
  assert.equal(panelMark(panel('emoji', '🚀 发布', '2026-10-28T10:00:00.000Z')), '🚀');
});

test('panelMark falls back for empty titles', () => {
  assert.equal(panelMark(panel('empty', '', '2026-10-28T10:00:00.000Z')), '·');
  assert.equal(panelMark(panel('blank', '   ', '2026-10-28T10:00:00.000Z')), '·');
});

test('PANEL_STATUS_TEXT covers every panel state', () => {
  assert.deepEqual(PANEL_STATUS_TEXT, {
    blocked: '等待回答',
    error: '失败',
    running: '进行中',
    done: '已完成',
    idle: '就绪',
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `node --import tsx --test tests/panel-switcher.test.ts`
Expected: FAIL，报错 `Cannot find module '../src/panel-switcher'`。

- [ ] **Step 3: 写最小实现**

创建 `src/panel-switcher.ts`：

```ts
import type { Agent, Panel } from '../shared/types';

export type PanelState = 'blocked' | 'error' | 'running' | 'done' | 'idle';

export const PANEL_STATUS_TEXT: Record<PanelState, string> = {
  blocked: '等待回答',
  error: '失败',
  running: '进行中',
  done: '已完成',
  idle: '就绪',
};

/** A panel's state is its busiest Agent: waiting for the user first, then failures and work. */
export function panelState(agents: Agent[], panelId: string): PanelState {
  const statuses = agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId).map(agent => agent.status);
  if (statuses.includes('queued')) return 'blocked';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('running')) return 'running';
  if (statuses.includes('done')) return 'done';
  return 'idle';
}

function byUpdatedAt(a: Panel, b: Panel): number {
  const at = Date.parse(a.updatedAt) || 0;
  const bt = Date.parse(b.updatedAt) || 0;
  return bt - at;
}

/** Active panel first, then the most recently updated ones. Sort is stable on ties. */
export function panelOrder(panels: Panel[], activeId: string | undefined): Panel[] {
  const active = panels.find(item => item.id === activeId) ?? panels[0];
  if (!active) return [];
  return [active, ...panels.filter(item => item.id !== active.id).sort(byUpdatedAt)];
}

/**
 * What the header can show: at most three slots. Up to three panels show in full;
 * beyond that, the active panel plus the most recent one plus an overflow count.
 * A single panel returns an empty stack so callers can use `visible.length` as the render guard.
 */
export function panelStack(panels: Panel[], activeId: string | undefined): { visible: Panel[]; overflow: number } {
  const ordered = panelOrder(panels, activeId);
  if (ordered.length < 2) return { visible: [], overflow: 0 };
  if (ordered.length <= 3) return { visible: ordered, overflow: 0 };
  return { visible: ordered.slice(0, 2), overflow: ordered.length - 2 };
}

/** The first grapheme of a panel title, safe for emoji and surrogate pairs. */
export function panelMark(panel: Panel): string {
  const first = Array.from(panel.title.trim())[0];
  return first ?? '·';
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `node --import tsx --test tests/panel-switcher.test.ts`
Expected: 全部测试 PASS，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/panel-switcher.ts tests/panel-switcher.test.ts
git commit -m "feat: 手机端会话头像簇的排序与折叠逻辑"
```

---

## Task 2: 组件与样式

**Files:**
- Create: `src/components/PanelSwitcher.tsx`
- Modify: `src/styles.css`（文件末尾追加）

- [ ] **Step 1: 创建组件**

创建 `src/components/PanelSwitcher.tsx`：

```tsx
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Agent, Panel } from '../../shared/types';
import { PANEL_STATUS_TEXT, panelMark, panelOrder, panelStack, panelState, type PanelState } from '../panel-switcher';

const CloseIcon = () => (
  <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

function PanelAvatar({ panel, state, active }: { panel: Panel; state: PanelState; active: boolean }) {
  return (
    <span className={`panel-avatar${active ? ' is-active' : ''}`} aria-hidden="true">
      <span className="panel-avatar-mark">{panelMark(panel)}</span>
      <i className={`panel-avatar-state is-${state}`} />
    </span>
  );
}

function PanelSwitchSheet({ panels, activeId, agents, onSelect, onNewPanel, onClose }: {
  panels: Panel[];
  activeId: string;
  agents: Agent[];
  onSelect: (panel: Panel) => void;
  onNewPanel: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const ordered = panelOrder(panels, activeId);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]') ?? [])];
    (ref.current?.querySelector<HTMLElement>('[aria-current="true"]') ?? focusable()[0])?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key !== 'Tab') return;
      const items = focusable(); const first = items[0]; const last = items.at(-1);
      if (!ref.current?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);

  return (
    <motion.div className="panel-sheet-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <motion.div ref={ref} className="panel-sheet" role="dialog" aria-modal="true" aria-label="切换会话"
        initial={reduced ? { opacity: 0 } : { y: '100%' }} animate={reduced ? { opacity: 1 } : { y: 0 }} exit={reduced ? { opacity: 0 } : { y: '100%' }}
        transition={reduced ? { duration: .12 } : { type: 'spring', stiffness: 330, damping: 36 }}>
        <div className="panel-sheet-grab" aria-hidden="true" />
        <header><h2>切换会话</h2><button className="icon-button" aria-label="关闭切换会话" onClick={onClose}><CloseIcon /></button></header>
        <ul className="panel-sheet-list">
          {ordered.map(item => {
            const active = item.id === activeId;
            const state = panelState(agents, item.id);
            return <li key={item.id}>
              <button type="button" className={`panel-sheet-row${active ? ' is-active' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => { onSelect(item); onClose(); }}>
                <PanelAvatar panel={item} state={state} active={active} />
                <span className="panel-sheet-name" title={item.title || '未命名会话'}>{item.title || '未命名会话'}</span>
                <span className="panel-sheet-state">{active ? '当前' : PANEL_STATUS_TEXT[state]}</span>
              </button>
            </li>;
          })}
        </ul>
        <button type="button" className="panel-sheet-new" onClick={() => { onNewPanel(); onClose(); }}><span aria-hidden="true">＋</span>新建会话</button>
      </motion.div>
    </motion.div>
  );
}

export function PanelSwitcher({ panels, activeId, agents, onSelect, onNewPanel }: {
  panels: Panel[];
  activeId: string;
  agents: Agent[];
  onSelect: (panel: Panel) => void;
  onNewPanel: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { visible, overflow } = panelStack(panels, activeId);
  if (visible.length < 2) return null;

  return <>
    <button ref={triggerRef} type="button" className="panel-stack" aria-label={`切换会话，共 ${panels.length} 个`} aria-haspopup="dialog" aria-expanded={open} data-edge-swipe="ignore" onClick={() => setOpen(true)}>
      {visible.map(item => <PanelAvatar key={item.id} panel={item} state={panelState(agents, item.id)} active={item.id === activeId} />)}
      {overflow > 0 && <span className="panel-avatar is-overflow" aria-hidden="true">+{overflow}</span>}
    </button>
    <AnimatePresence>
      {open && <PanelSwitchSheet panels={panels} activeId={activeId} agents={agents} onSelect={onSelect} onNewPanel={onNewPanel} onClose={() => { setOpen(false); triggerRef.current?.focus(); }} />}
    </AnimatePresence>
  </>;
}
```

- [ ] **Step 2: 追加样式**

在 `src/styles.css` 文件末尾追加：

```css
/* Phone header: the current panel leads a small avatar stack; the full list lives in a bottom sheet. */
.panel-stack{display:flex;align-items:center;flex:none;height:44px;padding:0 2px;border-radius:999px;transition:background .12s ease,transform .12s ease}
.panel-stack:hover{background:#f4f4ef}
.panel-stack:active{transform:scale(.97)}
.panel-avatar{position:relative;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:#efefe8;color:#6d6d63;border:2px solid #fff;font-size:10px;font-weight:650;line-height:1;flex:none}
.panel-avatar+.panel-avatar{margin-left:-7px}
.panel-avatar.is-active{background:#33332d;color:#fff}
.panel-avatar.is-overflow{background:#f6f6f1;color:#8c8c83;box-shadow:inset 0 0 0 1px #e1e1d8;font-size:9.5px;font-weight:550}
.panel-avatar-state{position:absolute;right:-1px;bottom:-1px;width:8px;height:8px;border-radius:50%;border:1.5px solid #fff;background:#c5c5ba}
.panel-avatar-state.is-blocked{background:#c9a44e}
.panel-avatar-state.is-error{background:#b16b60}
.panel-avatar-state.is-running{background:#5e886c}
.panel-avatar-state.is-done{background:#75907a}
.panel-sheet-scrim{position:fixed;inset:0;z-index:90;display:flex;align-items:flex-end;background:#29291b55}
.panel-sheet{width:100%;max-height:70dvh;display:flex;flex-direction:column;background:#fdfdf8;border-radius:18px 18px 0 0;padding:8px 10px calc(14px + env(safe-area-inset-bottom));box-shadow:0 -12px 40px #2020181f}
.panel-sheet-grab{width:34px;height:4px;border-radius:2px;background:#dddcd2;margin:0 auto 6px;flex:none}
.panel-sheet>header{display:flex;align-items:center;justify-content:space-between;padding:0 4px 4px 8px}
.panel-sheet>header h2{font-size:15px;font-weight:600;margin:0}
.panel-sheet-list{list-style:none;margin:0;padding:0;overflow-y:auto;min-height:0}
.panel-sheet-row{display:flex;align-items:center;gap:10px;width:100%;min-height:48px;padding:6px 8px;border-radius:9px;text-align:left;font-size:13px;color:#3c3c35}
.panel-sheet-row.is-active{background:#efefe7}
.panel-sheet-row .panel-avatar{border-color:transparent}
.panel-sheet-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.panel-sheet-state{font-size:10px;color:#a3a398;flex:none}
.panel-sheet-row.is-active .panel-sheet-state{color:#527a5e}
.panel-sheet-new{display:flex;align-items:center;gap:8px;min-height:48px;padding:6px 8px;margin-top:4px;border-top:1px solid #ecece3;color:#3f7254;font-size:13px;font-weight:550;text-align:left}
.panel-sheet-new>span{font-size:16px;line-height:1}
```

- [ ] **Step 3: 类型检查**

Run: `npm run check`
Expected: 无错误退出。

- [ ] **Step 4: 提交**

```bash
git add src/components/PanelSwitcher.tsx src/styles.css
git commit -m "feat: 手机端会话头像簇与底部切换卡片"
```

---

## Task 3: 接入 App 并删除旧会话条

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: 加 import**

在 `src/App.tsx` 的组件 import 区（`import { AgentMark } ...` 附近）加：

```tsx
import { PanelSwitcher } from './components/PanelSwitcher';
```

- [ ] **Step 2: 删除旧的 Panel 状态图标与本地 panelState**

删除这段（位于文件顶部 `type PanelState` 到 `PanelStateIcon` 结束）：

```tsx
type PanelState = 'blocked' | 'error' | 'running' | 'done' | 'idle';
/** A panel's state is its busiest Agent: waiting for the user first, then failures and work. */
function panelState(agents: Agent[], panelId: string): PanelState {
  const statuses = agents.filter(agent => agent.panelId === panelId && !agent.parentAgentId).map(agent => agent.status);
  if (statuses.includes('queued')) return 'blocked';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('running')) return 'running';
  if (statuses.includes('done')) return 'done';
  return 'idle';
}
function PanelStateIcon({ state }: { state: PanelState }) {
  const mark = state === 'blocked' ? '!' : state === 'error' ? '!' : state === 'done' ? '✓' : '';
  return <span className={`panel-switch-icon is-${state}`} aria-hidden="true">{mark}</span>;
}
```

`Agent` 类型在其他位置仍在用，保留其 import。

- [ ] **Step 3: 删除 switchBarRef 与滚动 effect**

删除：

```tsx
  const switchBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // With many panels the switcher scrolls; keep the panel you are viewing in sight.
    const active = switchBarRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [panel?.id, switchPanels.length]);
```

上面的 `const switchPanels = ...` 保留。

- [ ] **Step 4: 在标题栏插入头像簇**

在 `topbar` 的 JSX 中，把：

```tsx
<div className="title-group">…</div>{!connected && <span className="offline-label" role="status">离线</span>}{panel && <button className="icon-button" title="在当前会话新增 Agent 标签"
```

改成：

```tsx
<div className="title-group">…</div>{!connected && <span className="offline-label" role="status">离线</span>}{mobile && panel && <PanelSwitcher panels={switchPanels} activeId={panel.id} agents={state?.agents ?? []} onSelect={item => { void selectPanel(item); }} onNewPanel={() => { void newPanel(panel.projectId); }} />}{panel && <button className="icon-button" title="在当前会话新增 Agent 标签"
```

（`…` 指原有内容，不要改动。）

- [ ] **Step 5: 删除旧会话条 JSX**

删除：

```tsx
          {panel && switchPanels.length > 1 && <div className="panel-switch-bar" role="tablist" aria-label="切换会话" ref={switchBarRef} data-edge-swipe="ignore">
            {switchPanels.map(item => <button key={item.id} role="tab" aria-selected={item.id === panel.id} className={item.id === panel.id ? 'active' : ''} onClick={() => void selectPanel(item)}><PanelStateIcon state={panelState(state?.agents ?? [], item.id)} /><span>{item.title}</span></button>)}
          </div>}
```

- [ ] **Step 6: 删掉旧样式**

用脚本精确移除旧的会话条样式（`styles.css` 是压缩格式，手工替换容易漏）：

```bash
node -e '
const fs = require("fs");
let css = fs.readFileSync("src/styles.css", "utf8");
css = css.replace(".mobile-only,.drawer-scrim,.panel-switch-bar{display:none}", ".mobile-only,.drawer-scrim{display:none}");
css = css.replace(/\.panel-switch-bar\{display:flex;[\s\S]*?\.panel-switch-icon\.is-done\{[^}]*\}/, "");
fs.writeFileSync("src/styles.css", css);
'
```

- [ ] **Step 7: 验证没有残留引用**

Run: `grep -rn "panel-switch\|switchBarRef\|PanelStateIcon" src/ || true`
Expected: 无输出。

- [ ] **Step 8: 跑检查与全量测试**

Run: `npm run check && npm test`
Expected: 类型检查通过；所有测试 PASS。

- [ ] **Step 9: 构建**

Run: `npm run build`
Expected: 构建成功，无 TypeScript 错误。

- [ ] **Step 10: 提交**

```bash
git add src/App.tsx src/styles.css
git commit -m "refactor: 手机端顶部改用会话头像簇"
```

---

## Task 4: 真机/模拟器验收

**Files:** 无代码改动。

- [ ] **Step 1: 启动应用**

Run: `npm run build && npm start`
Expected: 服务启动并输出本地地址与访问令牌。

- [ ] **Step 2: 在 390×844 下检查**

用浏览器设备模拟或手机打开：

1. 单个会话：右上角没有头像簇，标题完整。
2. 两个、三个会话：分别显示 2 个、3 个圆，当前项深色，状态点颜色正确。
3. 四个及以上：显示「当前 + 最近 1 个 + `+N`」。
4. 点击头像簇：底部卡片滑入，当前行高亮并显示「当前」，其余行显示状态文案。
5. 选择另一会话：卡片关闭，对话切换，焦点回到头像簇。
6. 卡片内「新建会话」：创建成功后关闭卡片。
7. 点击遮罩、按 `Esc`：卡片关闭，不切换。
8. 从右边缘滑动：仍然打开工具面板，不被头像簇拦截。
9. 桌面宽度（≥960px）：没有任何新增元素，侧栏行为不变。

- [ ] **Step 3: 记录截图**

把 1/3/4/5 四种状态的截图存到 `screenshots/panel-stack-*.png`，用于后续回归对比。

---

## 自审记录

- 规格中的「最多 3 个圆位、>3 时当前 + 最近 1 个 + 计数」由 `panelStack` 覆盖。
- 「按 `updatedAt` 降序、同时间稳定」有单测。
- 「首字按字素、空标题回退 `·`」有单测。
- 「状态点颜色、当前项深色、底部卡片、`＋` 留在标题栏」在组件与样式中实现。
- 「桌面端不渲染」由 `mobile &&` 条件保证。
- 旧样式删除用脚本避免压缩 CSS 中漏删。
