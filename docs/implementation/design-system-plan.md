# Better Herdr 设计系统收敛实施计划

> 状态：计划定稿，未执行任何改造。
> 基线：分支 `fix/worktree-capability-probe`，HEAD `ab188c5`（2026-11-03）。实施前必须重新执行 `git log -1` 与 `git status`，行号可能漂移。
> 关联附录：`docs/implementation/design-system/01-tokens.md`、`02-primitives.md`、`03-migration.md`。附录是逐条细节；本文件是执行总纲和定稿决策。两者冲突时以本文件为准。

---

## 0. 结论摘要

**目标：把现有“有设计意图、没有设计系统”的代码，收敛成仓库内设计系统 `src/ui/`，让桌面端和手机端共用同一套 token、原语和交互语义。**

现状不是“两套 UI”，而是：

- **一套组件树 + 959px 响应式分支**：桌面和手机共享 Conversation、FileViewer、LiveBrowser、SettingsPage 等组件。
- **弹层与选择器内部各写各的**：8 处弹层实现、4 处开关、2 套分段控件、14 套图标、8 类列表行。
- **视觉值没有事实源**：1460 处硬编码 hex；全局 5 个颜色 token 中 3 个消费次数为 0。

**总工作量：约 52–68 人天**（按 senior 估算，含评审与真机验收）。两人并行约 7–10 周，单人串行约 11–14 周。

**关键路径：** 阶段 0 → 阶段 1（token A 批）→ 阶段 2（Overlay 家族）→ 阶段 3（弹层最重的 3.3/3.4/3.6）→ 阶段 4 → 阶段 5。

**最高风险：** 弹层迁移牵动 iOS 返回手势、history 栈、焦点陷阱和软键盘；必须最后做、分模块做、真机验收。

**本计划不执行：** 不改业务逻辑、不改接口契约、不发布 npm 包、不引入 Tailwind/CSS-in-JS、不把业务组件搬出 `src/components`。

---

## 1. 已验证基线

| 检查 | 结果 |
| --- | --- |
| `npm run check`（tsc --noEmit） | 通过 |
| `npm test` | 662 个测试，660 通过，0 失败，2 跳过，约 63s |
| `npm run build` | 计划阶段未执行（会写 dist）；实施阶段 0 首日执行并记录 |
| 硬编码 hex（13 个业务 CSS） | 1460 处 / 667 个不同值；415 个只出现 1 次 |
| rgba/rgb | 125 处 / 65 个不同值 |
| `var(--muted)` / `var(--line)` / `var(--surface)` 消费 | 0 / 0 / 0 |
| `var(--accent)` 消费 | 2 |
| `var(--ink)` 消费 | 1（`pwa-prompts.css:25` 的兜底写法） |
| `env(safe-area-inset-*)` | 51 处 / 10 个 CSS 文件 |
| 全局 z-index 字面量 | 18 处 / 16 个层级 |
| 弹层实现 | 8 处（含 LiveBrowser 页内 dialog） |
| 开关 | 4 处 |
| 分段控件 | 2 套 |
| 图标集合 | 14 套（其中 3 套品牌资源不并入） |
| JS 中重复的 959 定义 | 4 个文件、9 处 |

> 与早期调研的差异：safe-area 从 38 修正为 51；box-shadow 从 74 修正为 72 个不同声明；font-size 从 75 修正为 60 个不同值（572 个 `calc(Npx*scale)` 表达式）。以本表为准。

---

## 2. 目标架构

```text
src/ui/
├── tokens.css                 唯一视觉事实源
├── motion.ts                  动效常量的 TS 作者入口
├── index.ts                   唯一公共入口
├── internal/cx.ts             className 拼接
├── primitives/
│   ├── icon.tsx / icon.css
│   ├── button.tsx / button.css
│   ├── icon-button.tsx / icon-button.css
│   ├── switch.tsx / switch.css
│   ├── segmented-control.tsx / segmented-control.css
│   ├── list-row.tsx / list-row.css
│   ├── field.tsx / field.css
│   ├── state-view.tsx / state-view.css
│   ├── overlay-presentation.ts  纯函数
│   ├── overlay-stack.ts         纯函数 + 全局 Esc 栈
│   ├── overlay-focus.ts         纯函数 + 焦点 hook
│   ├── overlay-drag.ts          纯函数 + 拖拽 hook
│   ├── overlay-motion.ts        动效 preset
│   ├── overlay-surface.tsx      纯 DOM/ARIA 层
│   ├── overlay.tsx              引擎
│   ├── overlay.css              五套 surface
│   ├── sheet.tsx
│   ├── alert-dialog.tsx
│   ├── fullscreen-page.tsx
│   └── popover.tsx
├── gallery.tsx                dev-only 原语画廊
└── gallery-main.tsx
src/components/                业务组件保留原地，消费 src/ui
src/styles.css                 逐步瘦身为壳层布局
src/breakpoints.ts             断点数值唯一来源（阶段 0.5 提前）
```

**分层规则（用 grep 强制）：**

1. `primitives/` 只能 import React、token、同层原语；不得 import `src/api.ts`、`src/state.ts`、`src/components/*`、`shared/*`、`server/*`。
2. 唯一允许的根目录依赖是三个行为 hook：`useScrimDismiss`、`useHistoryDismiss`、`useIsMobile`/`MOBILE_QUERY`。
3. 业务组件只从 `src/ui` 公共入口导入，不直接引用 `primitives/<file>`。
4. 业务组件不得新增 hex、魔法圆角、魔法字号；由 `scripts/check-design-tokens.mjs` 拦住增量。

---

## 3. 已定决策与待确认项

### 3.1 已定

| # | 决策 |
| --- | --- |
| D1 | 做成仓库内设计系统，不发布 npm 包 |
| D2 | 不分叉桌面/手机两套组件；继续共享组件树，靠 959px 分支 |
| D3 | 原语固定 13 个：Icon、Button、IconButton、Switch、SegmentedControl、ListRow、Field、StateView、Overlay、Sheet、AlertDialog、FullscreenPage、Popover |
| D4 | Token 分 A/B 两批：A 批等价替换（像素不变），B 批视觉统一（允许变化） |
| D5 | 业务组件不搬家；`Modal` 先改内部实现、保持 props 不变 |
| D6 | 断点统一为 959/960，新增 `src/breakpoints.ts`，并在阶段 2 之前提前合并 |
| D7 | 原语必须支持 `className`/`data-*`/`role`/`aria-*`/`style` 透传，保证现有测试的类名耦合可逐步解除 |
| D8 | 一个弹层只允许一次 `useHistoryDismiss`，由 Overlay 内部调用 |
| D9 | 不新增 jsdom；行为测试用 Playwright，纯逻辑用 node:test |
| D10 | 旧 CSS 类先并存后删除，删除必须单独可回滚 |

### 3.2 需要用户/产品确认

| # | 事项 | 默认建议 |
| --- | --- | --- |
| Q1 | 是否允许 B 批视觉统一（灰色从 5 值收成 1、圆角 20 档收成 9 档） | 允许，但单独 PR、逐屏签字 |
| Q2 | iOS 系统色（`#8e8e93`、`#f2f2f7`）是否并入暖色阶 | 保持独立，不并 |
| Q3 | 工具面板专用深墨（`#343431`）是否并入 `--color-ink-soft` | 保持独立到原语重建后再定 |
| Q4 | ProjectPicker 手机端保持底部 sheet，还是改全屏页 | 保持现状（底部 sheet），改全屏页另开视觉 PR |
| Q5 | 是否接受 `--color-white` 作为原始色 token | 接受，作为第 0 层原始色 |
| Q6 | 错误红是否拆成文字/边框/按钮三档 | 阶段 1 先不拆，B4 出对照色板再定 |
| Q7 | 截图基线是否纳入仓库 | 放 `screenshots/design-system/`，只保留关键批次 |
| Q8 | 是否有可用的 GitHub Actions | 无则把检查脚本挂到本地/发布前 |

---

## 4. 阶段总览

| 阶段 | 内容 | 人天 | 前置 | 可并行 |
| --- | --- | ---: | --- | --- |
| 0 | 基线冻结、截图、分支与 PR 约定 | 0.5–1 | 无 | 否 |
| 0.5 | `src/breakpoints.ts` 统一 959 事实源（从阶段 4 提前） | 0.5–1 | 0 | 可与 1 并行 |
| 1 | Token 层：A 批等价替换 + B 批视觉统一 | 13 | 0 | B1–B3 可与 2 并行 |
| 2 | 原语层 13 个 + 画廊 + 测试 | 21–29 | 1 | 基础原语与 Overlay 两人分头 |
| 3 | 业务组件迁移，6 个 PR | 13–17.5 | 2 | 3.1/3.2/3.3 可并行；3.4/3.5 可并行；3.6 最后 |
| 4 | 移动端事实源收口 + CSS 断点写法归一 + 双端回归 | 1.8–2.8 | 0.5、3.6 | 部分 |
| 5 | 死代码、参数、图标、文档、检查脚本 | 2–3.5 | 3、4 | 图标/文档可并行 |
| **合计** | | **52–68** | | |

> 口径说明：附录 `03-migration.md` 的 6.2 表把阶段 1 估为 4–6、阶段 2 估为 7–9，与本计划冲突。原因是该表只按迁移视角粗估，未计入 token 映射、原语实现和测试。**以本表为准**；阶段 3–5 仍采用 03 的细估。

**人员配置建议（2 人）：**

- A：阶段 1 token 全量 → 阶段 2 基础原语（Icon/Button/Switch/Segmented/ListRow/Field/StateView）→ 阶段 3.1–3.3。
- B：阶段 0.5 断点 → 阶段 2 Overlay 纯函数/引擎/门面 → 阶段 3.4–3.6。
- 两人共同做阶段 4/5 与真机验收。

---

## 5. 阶段 0：开工前准备（0.5–1 人天）

### 5.1 冻结基线

```bash
cd /Users/zhangyw/Developer/better-herder-ui
git log -1 --format='%H %s'
git status --porcelain
npm run check
npm test
npm run build
```

记录到 `docs/implementation/design-system-baseline.md`：测试数量、构建产物 hash、日期、分支、工作区状态。

### 5.2 视觉基线截图

用项目已有 Playwright，固定环境：`deviceScaleFactor: 2`、`locale: zh-CN`、`timezoneId: Asia/Shanghai`、`reducedMotion: reduce`、等待 `document.fonts.ready` + 500ms。

| 端 | 尺寸 | 场景 |
| --- | --- | --- |
| 桌面 | 1180×760 | 项目列表 + 会话 + 工具面板（files tab） |
| 桌面 | 980×760 | 窄侧栏 + 会话 |
| 桌面 | 1180×760 | 设置（双栏） |
| 桌面 | 1180×760 | 新建项目选择器 |
| 桌面 | 1180×760 | 文件预览（diff / markdown） |
| 手机 | 390×844 | 项目列表 |
| 手机 | 390×844 | 对话页 |
| 手机 | 390×844 | 输入区 + 附件 action sheet |
| 手机 | 390×844 | 设置 |
| 手机 | 390×844 | 文件预览 |
| 手机 | 390×844 | 工具页 |

存 `screenshots/design-system/baseline/<viewport>/<screen>.png`。

### 5.3 分支与 PR 约定

- 从确认后的基线开 `feat/design-system`。
- 阶段 1 每个 commit 独立可构建；阶段 3 每个模块一个 PR。
- PR 标题：`refactor(ui): <阶段/模块>`。
- 每个 PR 必须：`npm run check` + `npm test` + `npm run build` 通过；双端截图；无业务行为变化说明。
- 旧 class 保留一个版本周期，确认零引用后再删。

### 5.4 验收原则

1. A 批像素零差异；B 批差异逐项列出并人工签字。
2. 弹层改动必须在桌面 Chrome 与 iPhone 主屏 PWA 各验一次。
3. 测试绿不等于视觉正确；截图不等于行为正确。两者都要。
4. 真机项不能只用 959px 模拟代替。

---

## 6. 阶段 0.5：断点事实源提前（0.5–1 人天）

**为什么提前：** 阶段 3.4（Conversation）与 3.6（App）都要改这两个文件；先统一断点，避免同一文件二次触碰和 rebase 冲突。

### 6.1 新增 `src/breakpoints.ts`

```ts
export const MOBILE_MAX_WIDTH = 959;
export const DESKTOP_MIN_WIDTH = 960;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;
export const DESKTOP_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
export const DISPLAY_MODE_QUERY = '(display-mode: standalone)';

export function isMobileNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches;
}
```

`src/modal.ts` 改为 `export { MOBILE_QUERY } from './breakpoints';`，`useIsMobile` 继续保留，避免 15+ 处 import 改动。

### 6.2 逐处替换

| # | 位置 | 现状 | 改法 |
| --- | --- | --- | --- |
| 1 | `src/App.tsx:365` | `useState(window.innerWidth < 960)` | 删除；`const mobile = useIsMobile()`（已导入） |
| 2 | `src/App.tsx:396` | 自建 `matchMedia('(max-width: 959px)')` | 删除，由 `useIsMobile` 内部监听 |
| 3 | `Conversation.tsx:547-554` | 自建 `mobileLayout` state + 监听 | 改为 `useIsMobile()`，删除 547-554 |
| 4 | `Conversation.tsx:1015` | 内联 `matchMedia('(max-width: 959px)')` | 改用作用域内 `mobileLayout` |
| 5 | `Conversation.tsx:1240` | 内联 `matchMedia`（发送弹入） | 改用 `mobile`，必要时用 `mobileRef.current` 保持 `useCallback([])` |
| 6 | `PwaPrompts.tsx:39` | 本地 `PHONE_QUERY` | 删除，从 `breakpoints.ts` 导入 |
| 7 | `PwaPrompts.tsx:58-69` | 本地 `useMediaMatch` | 改用 `modal.ts` 的 `useMediaQuery` |
| 8 | `NotificationSettings.tsx:10-13` | 本地 `isStandaloneNow` | 改用 `src/pwa.ts` 的 `isStandaloneNow` |
| 9 | `src/pwa.ts:260-261` | 内联 `display-mode: standalone` | 改用 `DISPLAY_MODE_QUERY` |

### 6.3 CSS 写法归一（只改拼写，不改规则）

- 手机一律 `@media (max-width: 959px)`。
- 桌面一律 `@media (min-width: 960px)`。
- 禁止 `max-width: 960px`、`min-width: 959px`、`innerWidth < 960` 等变体。
- 由 `scripts/check-design-tokens.mjs` 的 `breakpoint` 规则阻止新增违规。

### 6.4 新增测试

`tests/breakpoints.test.ts`：断言常量、移动/桌面查询互补、`isMobileNow` 在 mock `matchMedia` 下的行为。

### 6.5 验收

`npm run check && npm test`；959→手机、960→桌面；旋转/缩放即时切换；`grep` 确认只剩两种规范写法。

---

## 7. 阶段 1：Token 层（13 人天）

完整细节见附录 `01-tokens.md`。本节只列执行骨架和每步改哪里。

### 7.1 产物

| 产物 | 作用 |
| --- | --- |
| `src/ui/tokens.css` | 唯一 token 定义文件，`main.tsx` 在 `styles.css` 之前导入 |
| `src/ui/motion.ts` | 动效常量的 TS 作者入口 |
| `tests/tokens.test.ts` | 防止 var 未定义、动效常量与 CSS 漂移、重复 `:root` |
| 13 个业务 CSS | A 批等价替换；B 批按聚类分 commit |
| 一次性 codemod（仓库外） | 生成 diff 与未映射清单，不提交仓库 |

### 7.2 A 批：等价替换（像素不变）

| 步骤 | 内容 | 涉及文件 | 预期改动 |
| --- | --- | --- | --- |
| A0 | 建 `tokens.css`、`motion.ts`、`tests/tokens.test.ts`；`main.tsx` 导入 | 4 个新/改文件 | +200 行 |
| A1 | 全局 z-index 18 处 → `var(--z-*)` | 5 个 CSS | 18 行 |
| A2 | 51 处 `env()` → `var(--safe-*)` | 10 个 CSS | 51 行 |
| A3 | 26 处曲线 + 83 处时长 → token；`App.tsx:84-87,1189-1194` 改用 `motion.ts` | 8 个 CSS + App | 约 110 行 |
| A4 | 试点：`notices.css`(17)、`agent-switcher.css`(11)、`startup.css`(验证 0 颜色替换) | 3 个文件 | 28 行 |
| A5 | `styles.css`：颜色 134 + rgba 23 + 圆角 68 + 阴影 11 | 1 个文件 | 约 236 处 |
| A6 | `settings.css`(75) + `project-picker.css`(42) | 2 个文件 | 约 117 处 |
| A7 | `tools.css`(122) + `file-viewer.css`(69) | 2 个文件 | 约 191 处 |
| A8 | `conversation.css`(167) + `empty-state.css`(20) + `subagents.css`(18) + `pwa-prompts.css`(15) + `background-tasks.css`(16) | 5 个文件 | 约 236 处 |
| A9 | 517 处字号 → `var(--text-*)` | 11 个 CSS | 517 处 |
| A10 | 删除已替换的局部 token 声明（notices 9、tools 2、file-viewer 2、conversation 1、styles 5） | 5 个文件 | −19 行 |
| A11 | 删除 `--mono`；12 处字体族 → `var(--font-*)` | 8 个 CSS | 约 25 处 |

### 7.3 逐文件替换量（13 个业务 CSS）

| 文件 | A 批声明数 | hex | rgba | 圆角 | 阴影 | z | env | 字号 | 难点 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `styles.css` | 272 | 134/386 | 23/62 | 68/112 | 11 | 13 | 23 | 126 | 单行压缩、20 处 `!important`、`:root` 迁出、渐变 |
| `settings.css` | 75 | 51/99 | 4/15 | 18/24 | 1 | 0 | 1 | 61 | `.modal label` 特异性 workaround；字号预览 3 处例外 |
| `project-picker.css` | 42 | 20/87 | 2/3 | 17/23 | 1 | 0 | 2 | 31 | 同一 calc 两个 env；桌面/手机两套形态 |
| `tools.css` | 122 | 73/226 | 11/18 | 29/42 | 3 | 0 | 6 | 116 | 局部 `--tools-*`；mask 渐变；iOS 16px 字面量 |
| `file-viewer.css` | 69 | 47/135 | 0 | 12/17 | 3 | 0 | 7 | 42 | 局部 `--fv-*`；CodeMirror；棋盘格渐变；容器查询 |
| `conversation.css` | 167 | 81/343 | 6/25 | 67/91 | 4 | 2 | 7 | 114 | 局部 `--cv-*`；122 处 cv 字号；clamp；文字渐变 |
| `notices.css` | 17 | 10/24 | 0 | 5/6 | 0 | 1 | 1 | 2 | 组件内 `:root`；跨文件 `--tools-muted` |
| `empty-state.css` | 20 | 10/30 | 0 | 6/8 | 3 | 0 | 1 | 14 | iOS 色 |
| `subagents.css` | 18 | 10/29 | 1/1 | 4/7 | 1 | 1 | 1 | 4 | `z-index:90` 与项目菜单共用 |
| `pwa-prompts.css` | 15 | 8/26 | 0 | 4/7 | 0 | 1 | 2 | 5 | `env(...,0px)`、`var(--ink, …)` 兜底 |
| `background-tasks.css` | 16 | 11/45 | 0 | 5/6 | 0 | 0 | 0 | 0 | 全 `em` 字号 |
| `agent-switcher.css` | 11 | 8/19 | 0 | 2/2 | 1 | 0 | 0 | 0 | 单行压缩；状态色多 |
| `startup.css` | 1 | 0/11 | 0 | 1/2 | 0 | 0 | 0 | 2 | 颜色全在 radial-gradient；A 批应零颜色替换 |
| **合计** | **845** | **463/1460** | **47/125** | **238/347** | **28/99** | **18/46** | **51/51** | **517/572** | 另：83 处时长 + 26 处曲线 |

### 7.4 关键改法

- `styles.css:1` 的 `:root` 删除 `--ink/--muted/--line/--accent/--surface`，迁入 `tokens.css`；保留字体、`color-scheme`、两个 `--*-text-scale` 默认值。
- `notices.css:2-15` 删除可映射的 9 个局部 token；`notices.css:101` 的 `var(--tools-muted, var(--notice-info))` 改为 `var(--color-muted)`；`styles.css:19` 的 `var(--notice-error, #a64f44)` 改为 `var(--color-danger)`。
- `tools.css` / `file-viewer.css`：先替换使用处，再删除 `--tools-line/--tools-mono`、`--fv-line/--fv-mono`。
- `settings.css:267,278,455` 的字号预览必须排除在字号 codemod 之外。
- 8 位 alpha hex（80 处）、多层阴影（53 种非匹配）、渐变整体、品牌色、`currentColor`/`transparent` 一律不自动替换。

### 7.5 codemod

放在仓库外 `/private/tmp/bh-token-codemod/`，一次性执行：

1. 白名单 13 个 CSS；排除 `tokens.css`、`dist`、`public`、`ModelIcon.tsx`、`draft-flight.ts`。
2. 先遮罩注释，再按 `{…}` 块解析声明，按属性处理：`box-shadow` 整条匹配、`font-family` 空白规范化、`border-radius` 单值、`z-index` 全局表、`font-size` 的 `calc(Npx*scale)`、`transition/animation` 时长曲线、剩余 hex/rgba。
3. 默认 dry-run；`--write` 前检查工作区干净；任何声明解析失败立即中止。
4. 报告：按文件/类别计数、未映射值频次、alpha hex 清单。
5. 二次运行必须 0 变更（幂等）。
6. `git diff --word-diff` 人工复核；`git diff --numstat` 确认没有重排。

### 7.6 字号方案

- 保留 `--ui-text-scale` / `--cv-text-scale` 两个作用域。
- `:root` 定义 11 个 `--text-*`；`.conversation/.cv-composer-area` **整组重声明**（CSS 自定义属性的 `var()` 在声明元素上解析，不能只覆盖 scale）。
- 520/572 个表达式可映射；实际替换 517 处（排除 3 处字号预览）。
- 非标值 11.5/10.5/12.5/9.5/8.5/13.5/14.5px 共 39 处留到 B8；`clamp()`、`em`、字面量 `12px`/`16px` 不替换。

### 7.7 B 批：视觉统一（允许变化）

| 步骤 | 内容 | 风险 |
| --- | --- | --- |
| B1 | 中性表面变体归并（`#f4f4ef`、`#fafaf8`、`#f1f1ed` 等） | 低 |
| B2 | 文本灰阶归并（`#8e8e86`、`#93938c`、`#a0a093` 等） | 低–中 |
| B3 | 边框归并（`#eaeae4`、`#ecece5`、`#e7e7dc` 等） | 中 |
| B4 | 强调/状态族归并（accent soft、warning、danger/error） | 中–高，需设计色板 |
| B5 | 圆角归并（3/5/7/9/11/13/14/15/18/23 → 最近 token） | 中 |
| B6 | 阴影归并（72 → 12–15 个 elevation） | 中 |
| B7 | iOS 色与暖色关系决策 | 高，需产品签字 |
| B8 | 非标字号归并 | 中 |
| B9 | `gap` 与行高 token 化（可延后到阶段 2） | 低 |

### 7.8 验收

```bash
npm run check && npm test && npm run build
```

静态统计（排除 `src/ui`）：

```bash
grep -rhoE "#[0-9a-fA-F]{3,8}\b" src --include='*.css' --exclude-dir=ui | wc -l
# 基线 1460 → A 批后预期 997
grep -rho "safe-area-inset" src --include='*.css' --exclude-dir=ui | wc -l
# 基线 51 → A2 后 0
grep -rhoE "calc\([0-9.]+px\s*\*\s*var\(--(ui|cv)-text-scale" src --include='*.css' --exclude-dir=ui | wc -l
# 基线 572 → A9 后预期 55
```

截图：11 张，A 批 `compare -metric AE` 必须为 0；B 批记录变化比例，布局位移 < 0.5px。

### 7.9 回滚

- A 批每个文件/每类替换独立 commit，`git revert` 即可；`tokens.css`（A0）保留。
- 整批回滚从 A11 逆序到 A0：先撤消费方，再撤定义。
- B 批每个聚类独立 commit；优先做成“只改 token 值”，回滚一行。
- 不建议全局搜索把 `var(--color-*)` 改回 hex，也不建议用 feature flag 做运行时切换。

---

## 8. 阶段 2：原语层（21–29 人天）

完整 API 与行为见附录 `02-primitives.md`。本节列原语清单、关键语义和执行顺序。

### 8.1 原语清单

| 原语 | 关键 props | 替换的现有实现 | 测试 |
| --- | --- | --- | --- |
| `Icon` | `name, size=16, strokeWidth=1.55, label` | 14 套内联 SVG | 所有名字非空、24 网格、aria |
| `Button` | `variant: primary/secondary/danger/ghost/plain`, `size: sm/md/lg`, `block, loading, leading, trailing` | `.primary-button`/`.secondary-button`/`.danger-button`/各种 text-button | 默认 `type=button`、loading 禁用、submit 透传 |
| `IconButton` | `icon, label(必填), size, tone, active, expandedHitArea` | `.icon-button`/`.cv-icon-button`/`.tools-icon-button`/`.picker-icon-button` | aria-label、aria-pressed、44 命中区 |
| `Switch` | `checked, onCheckedChange, label, description, size, tone, controlOnly` | 4 处开关（3 套 DOM） | aria-checked、row/controlOnly、danger |
| `SegmentedControl` | `value, onChange, options, label, name, size` | 字号分段、思考强度分段 | `segmentIndex`、radio checked、thumb 隐藏 |
| `ListRow` | `title, detail, leading, trailing, selected, danger, size, role, as` | settings-row/permission-row/picker-row/subagent-sheet-row/panel-row 等 8 类 | 槽位、role+aria、`as=label` |
| `Field` | `label, optional, hint, error, action, id, children` | `.modal label/input`、`.field-hint`、`.inline-error`、`.settings-add-row` | for/id、describedby、aria-invalid |
| `StateView` | `kind: empty/loading/error/blank/unsupported, icon, title, detail, action, variant, compact, role` | EmptyState、PanelLoading、ViewerNotice、settings-load-* | kind→role/icon、loading spinner |
| `Overlay` | `open, presentation, size, title, description, children, footer, onClose, dismissible, closeOnScrim/Escape/Back, draggable, navAction, initialFocus, anchor` | 8 处弹层 | 见 8.3 |
| `Sheet` | Overlay 的 sheet 预设 | 子代理 sheet、action sheet | 拖拽、导航、桌面形态 |
| `AlertDialog` | `open, title, message, actions, onClose` | 关闭项目/会话/Agent、权限 bypass | actions 顺序、焦点、无 X |
| `FullscreenPage` | Overlay 的 fullscreen 预设 | 设置、文件预览、手机工具页、Composer 项目文件页 | 桌面尺寸、手机全屏、nav 覆盖 |
| `Popover` | `anchor, align, placement, width, gap, minSpace` | 模型/权限 popover、项目菜单 | `placePopover` 翻转/夹取 |

### 8.2 Overlay 的 presentation 映射

| 输入 | 桌面 | 手机 | 桌面关闭 | 手机导航 | 可拖 |
| --- | --- | --- | --- | --- | --- |
| `dialog` | 居中卡片 | 底部 sheet | 右上 X | 左上取消 | 手机是 |
| `sheet` | 底部贴边卡片（待视觉确认） | 底部 sheet | 右上 X | 右上完成 | 两侧是 |
| `fullscreen` | 宽卡片 1080×820 / 设置 880×660 | 全屏页 | 右上 X | 右上完成 | 否 |
| `alert` | 紧凑对话框，文案左对齐、动作右下 | 居中 iOS alert，双动作左右并排 | 无 | 无 | 否 |
| `popover` | 锚定浮层 | 底部 sheet | 右上 X | 右上完成 | 否 |

### 8.3 Overlay 行为

- **复用现有能力，不重写：** `useScrimDismiss`（scrim.ts:17）、`useHistoryDismiss`（use-history-dismiss.ts:49）、`useIsMobile`（modal.ts:3,18）、`usePaneBackDrag`（use-pane-back-drag.ts:29）、拖拽阈值 90px/600px/s。
- **Esc 唯一归属：** `overlay-stack.ts` 在 window capture 阶段监听一次，只关栈顶；栈顶 `dismissible=false` 时吞掉 Esc。原语内部不再注册 Esc。修掉 `App.tsx:486` 用 `aria-modal` 代理判断导致工具抽屉 Esc 失效的问题。
- **焦点陷阱唯一：** `topTrap` 判断，同一时刻只有一个陷阱；删掉 App 的两份和 SubagentSwitcher 的一份手写陷阱。
- **history 栈：** 每个打开的 Overlay 只调一次 `useHistoryDismiss`；迁移时删除业务组件里的同名调用（PermissionPicker.tsx:22、ConfigPicker.tsx:72、SubagentSwitcher.tsx:41）。
- **z-index：** `--z-overlay-base:100 + depth*20 + rank`，depth 上限 4，最高 184 < `--z-notice:200`；同一时刻只有一个 scrim 根节点承担 z-index。
- **动效：** 4 套 keyframes 收敛到 `overlay-motion.ts`，从 `src/ui/motion.ts` 导入；`prefers-reduced-motion` 只保留 fade 并禁用拖拽。
- **兼容层：** `Modal` 先改内部实现，props 不变；调用点零改动即可获得 Esc/焦点/层级修复。

### 8.4 测试

- 约 15 个 `tests/ui-*.test.ts`：纯函数（presentation/stack/focus/drag/motion/popover）+ SSR（surface/alert/fullscreen/各基础原语）。
- 所有断言必须带消息（项目既有坑：tsx 下无消息的 `assert.ok` 会挂起）。
- Playwright `scripts/ui-overlay-check.mjs` 针对 dev 画廊：dialog/sheet/fullscreen/alert/popover、嵌套 Esc、返回栈、z-order、reduced motion、工具抽屉 Esc、焦点循环、安全区。
- dev-only 画廊 `ui-gallery.html` + `src/ui/gallery.tsx`，不进 `vite build`。

### 8.5 执行批次

| 批次 | 内容 |
| --- | --- |
| P1 | `internal/cx` + Icon + Button + IconButton |
| P2 | Switch + SegmentedControl + ListRow + Field + StateView（可并行） |
| P3 | Overlay 纯函数 5 个（可并行） |
| P4 | overlay-surface → overlay.tsx → overlay.css（串行） |
| P5 | Sheet/AlertDialog/FullscreenPage/Popover（可并行） |
| P6 | index.ts、画廊、Playwright |
| P7 | 文档与阶段 3 交接 |

### 8.6 回滚

阶段 2 是纯加法：删除 `src/ui/`、`ui-gallery.html`、`tests/ui-*.test.ts`、`tests/helpers/load-ui.tsx`、`scripts/ui-overlay-check.mjs` 即回到原状。单个原语可单独删除对应文件与导出。

---

## 9. 阶段 3：业务组件迁移（13–17.5 人天）

完整逐文件明细见附录 `03-migration.md`。本节列归属、PR 顺序和关键改法。

### 9.1 31 项归属

- 迁移 25 个：AgentSwitcher、AttentionBanner、BackgroundTasks、ConfigPicker、Conversation、EmptyState、FileViewer、InputSettings、LiveBrowser、Notices、NotificationSettings、PdfPreview、PermissionPicker、PreviewScopeSettings、ProjectPicker、PwaPrompts、PwaSettings、SettingsPage、SubagentSwitcher、SubagentView、TextSizeSettings、ToolIcon、Tools、ViewerNotice、WakeLockSettings。
- 保留品牌/加载态 4 个：AgentMark、ModelIcon、Startup、Wordmark。
- 删除 1 个：`draft-flight.ts`。
- 另加 `src/App.tsx`。
- 合计 31 项。下表第 27 行把 4 个品牌/加载态合并为一行，其余 26 行逐文件列出。

### 9.2 逐文件迁移表（摘要）

| # | 文件 | 当前自建 UI | 迁移到 | 风险 |
| --- | --- | --- | --- | --- |
| 1 | `App.tsx` | Modal 90-148；Glyph 51-63；项目菜单 1238-1254；SessionRow 1438-1470；AgentChoices 1472-1487；工具抽屉 1412；对话框 1417-1433 | Overlay/Sheet/AlertDialog/FullscreenPage/Popover、Icon、Button、IconButton、ListRow、StateView | 高 |
| 2 | `AgentSwitcher.tsx` | 卡片 88-119；长按 51-85；关闭菜单 120-129 | Sheet、Button；卡片保留 | 中 |
| 3 | `AttentionBanner.tsx` | 行 21-51 | ListRow、Icon、Button | 低 |
| 4 | `BackgroundTasks.tsx` | 行 91-103；详情 78-88 | ListRow、StateView、Icon、Button | 低 |
| 5 | `ConfigPicker.tsx` | 模型 radio 162-177；思考强度 178-190；popover 200-205；sheet 206-218 | Popover、Sheet、SegmentedControl、ListRow、Icon、Button | 中 |
| 6 | `Conversation.tsx` | Icon 89-112；发送状态 267-315；Composer 504-1053；popup 966-999；action sheet 1026-1046、1703-1712 | Popover、Sheet、FullscreenPage、AlertDialog、Icon、Button、IconButton | 高 |
| 7 | `EmptyState.tsx` | glyphs 6-14；组件 21-46；PanelLoading 49-51 | StateView 薄封装，保留导出名/props | 低 |
| 8 | `FileViewer.tsx` | 模式切换 264-271；工具按钮 272-273；缩放 pill 309-315 | SegmentedControl、IconButton、StateView | 中高 |
| 9 | `InputSettings.tsx` | 开关 10-24 | Switch + ListRow | 低 |
| 10 | `LiveBrowser.tsx` | 地址栏 640-646；按钮 647-670；原生 select 654-669；dialog 673-698 | IconButton、Field、AlertDialog、StateView、Icon | 高 |
| 11 | `Notices.tsx` | glyph 19-31；卡片 41-69；堆栈 72-86 | Icon、Button | 低 |
| 12 | `NotificationSettings.tsx` | 本地 isStandaloneNow 10-13；状态 165-213；开关 214-230；代理 232-247 | Switch+ListRow、Field、StateView、Button | 中 |
| 13 | `PdfPreview.tsx` | 画布/翻页 203-216 | IconButton、StateView | 中 |
| 14 | `PermissionPicker.tsx` | 选项 63-68；触发器 71-76；popover 92-96；sheet 80-91；alert 97-109 | Popover、Sheet、AlertDialog、ListRow、Icon、Button | 中 |
| 15 | `PreviewScopeSettings.tsx` | 单选卡 50-56 | ListRow(radio)、StateView | 低 |
| 16 | `ProjectPicker.tsx` | 行 210-219；位置/最近 237-256；文件夹页 277-316；内联输入 220-233 | ListRow、Icon、Field、Button；外层保持 Modal | 中 |
| 17 | `PwaPrompts.tsx` | PHONE_QUERY 39；useMediaMatch 58-69；图标 71-90；提示卡 351-374 | Button、IconButton、Icon；断点收口 | 中 |
| 18 | `PwaSettings.tsx` | 静态行 29-40 | ListRow、Button | 低 |
| 19 | `SettingsPage.tsx` | SettingsGlyph 13-28；导航 123-134；分组 135-152 | Icon、ListRow、Button | 中 |
| 20 | `SubagentSwitcher.tsx` | 图标 11-21；sheet 59-131 | Sheet、ListRow、Button、Icon | 中高 |
| 21 | `SubagentView.tsx` | 详情 17-33；工具折叠 54-117 | ListRow、Icon | 低 |
| 22 | `TextSizeSettings.tsx` | 分段 20-40；预览 49-61 | SegmentedControl | 低 |
| 23 | `ToolIcon.tsx` | 11 个图标 3-21 | 并入 Icon，保留别名一版 | 低 |
| 24 | `Tools.tsx` | 标签 79-104；文件树 116-160；搜索 190-193 | Button、IconButton、ListRow、Field、StateView | 中 |
| 25 | `ViewerNotice.tsx` | glyphs 6-11；组件 14-29 | StateView 薄封装 | 低 |
| 26 | `WakeLockSettings.tsx` | 开关 33-39 | Switch + ListRow | 低 |
| 27 | 其余 4 个品牌/加载态 | — | 不迁移 | 低 |

### 9.3 6 个 PR

| PR | 内容 | 人天 | 验收重点 |
| --- | --- | ---: | --- |
| 3.1 | 设置系列：SettingsPage/TextSize/PreviewScope/WakeLock/Input/Notification/Pwa/EmptyState/ViewerNotice | 1.5–2 | 五个 pane 双端；字号四档；通知权限/测试推送；空态文案 |
| 3.2 | ProjectPicker | 1.5–2 | 新建项目全流程；手机两页返回；键盘不遮底部「接入」 |
| 3.3 | ConfigPicker / PermissionPicker | 2–2.5 | popover 上下翻转；sheet 下滑；权限 bypass 确认；选择即生效 |
| 3.4 | Conversation | 2.5–3.5 | @ 文件候选、/ 命令、键盘保持、发送失败菜单、附件全屏页 |
| 3.5 | Tools/FileViewer/LiveBrowser/Subagent/Background | 3–4 | 文件树、PDF 缩放、远程浏览器键盘、子代理 sheet、工具栏 Esc |
| 3.6 | App 共享 Modal + 项目/Agent action sheet | 2.5–3.5 | 9 个 Modal 调用点；返回栈逐层；焦点循环；工具抽屉 Esc |

**关键约束：**

- `Modal` 签名不变；先换内部实现，调用点零改动。
- 所有列表/按钮/状态原语必须透传 `className`，因为 `tests/conversation.test.ts`、`tests/config-picker.test.ts` 直接断言类名。
- 迁移到 Overlay 后删除业务组件里的 `useHistoryDismiss`，否则返回要按两次。
- 一个 PR 一个模块；3.6 最后做。

### 9.4 阶段 3 回滚

每个 PR 独立 `git revert`；旧组件和旧 CSS 在迁移前保持可用；`Modal` 兼容层保证调用点不受影响。

---

## 10. 阶段 4：移动端事实源收口（1.8–2.8 人天）

阶段 0.5 已提前完成主要 JS 替换，本阶段只做：

1. 新增 `tests/breakpoints.test.ts`（若 0.5 未做）。
2. CSS 12 个文件的 `@media` 写法归一（只改拼写，不改规则）。
3. 双端回归：959/960 边界、旋转、缩放、键盘、安全区、字号四档。
4. 把 `Conversation.tsx:87` 的 `reducedMotion()` 与 motion 的 `useReducedMotion()` 关系记录为已知项，不在本阶段强改。

**限制要说清：** CSS 媒体查询无法读取 JS 常量，因此不能承诺“单一运行时事实源”。事实源是 `src/breakpoints.ts` + `docs/design-system.md` + 检查脚本三者锁定。

---

## 11. 阶段 5：收口（2–3.5 人天）

### 11.1 删除死代码

- `src/components/draft-flight.ts`：全仓零引用；删除前做全分支检查 `git grep -n "draft-flight" $(git for-each-ref ...)`；保留 `tests/conversation.test.ts:649,938` 的 `.cv-flight` 零断言作为回归护栏。
- `LiveBrowser` 的 `mobile` 参数：删除 `LiveBrowser.tsx:39`、`Tools.tsx:106`、`tests/live-browser.test.ts:30,131`。

### 11.2 图标统一

- 14 套来源并入 `Icon`；品牌资源（AgentMark/ModelIcon/Wordmark）不并入。
- 同名不同路径以 App `Glyph` 为准；`alert` 与 `alert-circle`、`chevron` 与 `chevron-down` 分开命名。
- 统一 24×24 viewBox、`stroke="currentColor"`、`aria-hidden`、`focusable="false"`；线宽由 `strokeWidth` 保留。
- `ToolIcon` 先改为 `export { Icon as ToolIcon }`，再改调用点。

### 11.3 文档

新增 `docs/design-system.md`，目录：

1. 目的与适用范围
2. 分层与依赖方向
3. Token 参考（颜色/字号/间距/圆角/阴影/层级/动效/安全区）
4. 原语 API（13 个）
5. 弹层选择指南（决策树、双端映射、关闭语义、焦点/history 规则）
6. 移动端约定（摘要 + 指向 `docs/mobile.md`）
7. 图标清单与新增流程
8. 可访问性
9. 动效与 reduced-motion
10. 迁移与回滚
11. 检查脚本与 CI
12. 变更记录

同步修改 `docs/mobile.md:95-99,121-128,140,142-180,184`：

- 导航按钮段补“由 Sheet/FullscreenPage 统一实现”。
- 手势段列出新纳入的可拖 sheet。
- 420ms 曲线改为引用 token。
- 验收段补“返回栈只关栈顶、sheet 下拉、键盘不遮挡、大字号、959/960 切换”。
- 会话行 52pt 与 CSS 44px 的不一致，以 CSS 为准并改文档。

### 11.4 检查脚本

`scripts/check-design-tokens.mjs`（Node ESM，无新依赖），规则：

| 规则 | 检测 | 级别 |
| --- | --- | --- |
| `hex-color` | `#rgb/#rrggbb`，`tokens.css` 除外 | error |
| `rgb-color` | `rgb()/rgba()/hsl()/hsla()` | error |
| `raw-z-index` | `z-index: <数字>` | error |
| `safe-area` | 业务 CSS 直接出现 `env(safe-area-inset-*)` | error |
| `breakpoint` | 非 959/960 规范写法 | error |
| `raw-duration` | 裸 `ms/s` | warn |
| `raw-ease` | token 文件外的 `cubic-bezier()` | warn |

- 基线文件 `scripts/design-token-baseline.json`：只对新增违规失败，便于分阶段落地。
- 退出码：0 通过、1 新增 error、2 脚本/配置失败。
- npm scripts：`check:design`、`check:design:strict`。
- 仓库当前无 `.github/workflows`；先本地使用，CI 可用时再接入。

---

## 12. 总时间线与工作量

### 12.1 顺序

```text
第 1 周   0 基线 ── 0.5 断点 ── 1 token A 批
第 2 周   1 token A 批 ── B1–B3 ── 2 基础原语
第 3 周   2 Overlay 纯函数/引擎 ── 2 门面/画廊
第 4 周   3.1 设置 ── 3.2 ProjectPicker ── 3.3 Config/Permission
第 5 周   3.4 Conversation ── 3.5 Tools/FileViewer/LiveBrowser
第 6 周   3.6 App Modal ── 4 断点/CSS/双端回归
第 7 周   5 收口 ── B4–B8 视觉统一（可选）
第 8–10 周 真机验收、返工、缓冲
```

### 12.2 人天

| 阶段 | 人天 |
| --- | ---: |
| 0 基线 | 0.5–1 |
| 0.5 断点 | 0.5–1 |
| 1 Token（A+B） | 13 |
| 2 原语 | 21–29 |
| 3 业务迁移 | 13–17.5 |
| 4 断点/CSS/回归 | 1.8–2.8 |
| 5 收口 | 2–3.5 |
| **合计** | **51.8–67.8** |

### 12.3 可选裁剪

如果只需要“机制先跑通、视觉后收敛”：

- 只做阶段 0/0.5 + 1 的 A0–A5 + 2 的 Icon/Button/Switch/SegmentedControl/ListRow/StateView/Overlay/Sheet：约 **30–35 人天**，可支撑设置页与项目选择器两个试点模块。
- B 批视觉统一、3.4/3.5/3.6 可作为第二阶段单独排期。

---

## 13. 验收矩阵

记号：L=布局、C=关闭动作、B=返回/历史栈、K=键盘/焦点、S=安全区、D=下滑关闭、T=字号缩放、F=焦点循环/Esc、R=reduced-motion。

| 界面 | 桌面 Chrome 1440×900 + 959/960 边界 | iPhone PWA 390×844 | 真机 |
| --- | --- | --- | --- |
| 项目列表/项目卡/会话行 | L,C,F,R；左滑不启用 | L,B,S,T；左滑关闭；长按菜单 | 是 |
| 对话流/折叠/胶囊 | L,F,R；虚拟列表 | L,B,S,T；胶囊回跳 | 是 |
| 输入区 + 附件菜单 | L,C,F,R；popover 不遮挡 | L,K,D,C,S,T；拍照；键盘保持 | 是 |
| 斜杠/文件候选 | L,C,方向键/Enter,F | L,K,C | 是 |
| 模型/思考强度 | L,C,F；上下翻转 | L,C,D,S,T | 是 |
| 权限模式 | L,C,F；危险确认焦点 | L,C,D,S；alert | 是 |
| 项目文件选择 | L,C,F | L,C,B,K,S,T | 是 |
| 新建项目选择器 | L,C,F；路径分栏 | L,C,B,S,K | 是 |
| 设置 5 个 pane | L,C,F | L,C,B,S,T | 是 |
| 文件预览 | L,C,F；滚轮/拖拽缩放 | L,C,B,S,T；双指/翻页 | 是 |
| 工具面板 | L,C,F；右栏拖宽 | L,C,B,S,K,T | 是 |
| 子代理 sheet | C,F | L,C,B,D,S,T | 是 |
| Agent 切换/关闭菜单 | L,F | L,C,B,D,S,T；长按/横滑 | 是 |
| 项目菜单/关闭确认 | L,C,F | L,C,B,D,S,T | 是 |
| 通知横幅/PWA 提示 | L,C,F,R | L,C,S,D；输入聚焦隐藏 | 是 |

**必须真机、不能模拟：** iOS 左缘返回与系统返回叠加、iOS 26 右缘前进、软键盘 visualViewport、安全区真实值、下拉手势被系统抢走后恢复、通知冷启动深链、`focus-visible` 在 iOS Safari 的表现、LivBrowser 原生 select、1000+ 消息虚拟列表性能。

---

## 14. 风险登记（合并定稿）

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| 1 | 返回手势/history 栈错层 | 一次返回关两层/退不出 | 每 Overlay 只调一次 hook；删业务重复调用；`history-overlay.test.ts` 回归 |
| 2 | iOS PWA 退后台动画冻结 | sheet 半开、列表假死 | 复用 `animation-resume.ts` 与 `clearPaneDrag`；关闭状态以 React state 为准 |
| 3 | 焦点陷阱冲突 | Tab 逃逸、Esc 关错层 | 新栈 `topTrap` 唯一；删三份手写陷阱 |
| 4 | 视觉回归 | 像素变化、密度不一致 | A 批 AE=0；B 批单独 PR + 签字 |
| 5 | 并发冲突 | rebase 冲突、测试互踩 | 按 PR 波次；3.6 最后；短分支每日 rebase |
| 6 | 测试类名耦合 | 迁移后测试失败 | 原语透传 className；保留旧类一版；同步更新断言 |
| 7 | z-index 冲突 | 弹层叠错 | depth+rank 方案；Playwright `elementFromPoint` |
| 8 | 安全区/键盘双重内边距 | 底部多空白/内容被顶 | 原语管外层安全区，业务只管内容 |
| 9 | 远程浏览器键盘被抢 | 无法向网页输入 | LiveBrowser 弹窗不挂全局焦点陷阱 |
| 10 | 草稿/滚动丢失 | 用户内容丢失 | 不改组件树挂载关系；只换弹层外壳 |
| 11 | 8 位 alpha hex/多层阴影被拆 | 颜色/阴影整体漂移 | codemod 只整条匹配，不自动转换 |
| 12 | 字号 scale 泄漏 | 非对话区字号错误 | 3 处预览例外；确认无 portalled cv；四档截图 |
| 13 | 行号漂移 | 按错行号改文件 | 实施前 `grep -n` 复核；以函数名/选择器为锚 |
| 14 | 范围膨胀 | B 批做成大重构 | 严格 commit 边界；B9 可延后 |

---

## 15. 计划阶段无法验证的项

1. 所有像素等价结论（只能靠实施时截图 AE）。
2. iOS 真机手势、软键盘、安全区、VoiceOver。
3. 原生 `<select>` 在 iOS 的弹层表现。
4. 1000+ 消息虚拟列表 + 弹层打开时的帧率。
5. history 栈的集成行为（刷新后 stale、菜单→确认连续关闭）。
6. `prefers-reduced-motion`/`prefers-reduced-transparency` 的实际观感。
7. 四档字号 × 320/390/430/1440 宽的换行/截断。
8. B 批视觉统一的具体差异。
9. GitHub Actions 是否可用。
10. 阶段 2 桌面 `Sheet` 的视觉（当前没有桌面调用点）。

---

## 16. 下一步

1. 用户确认 3.2 的 Q1–Q8，尤其是 B 批视觉容忍度和 ProjectPicker 手机形态。
2. 执行阶段 0，记录基线并拍 11 张截图。
3. 按阶段 0.5 → 1（A 批）→ 2（基础原语 → Overlay）→ 3.1 试点推进。
4. 每个 PR 按第 13 节矩阵验收，不跳真机项。

---

## 17. 实施记录（2026-11-03）

### 17.1 已完成

- **阶段 0.5（断点事实源）**：新增 `src/breakpoints.ts`；替换 9 处 JS/TS 959 定义；删除 `PwaPrompts` 的 `PHONE_QUERY`/`useMediaMatch`、`NotificationSettings` 的本地 `isStandaloneNow`；新增 `tests/breakpoints.test.ts`。
- **阶段 1 A 批（等价替换）**：新增 `src/ui/tokens.css`、`src/ui/motion.ts`、`tests/tokens.test.ts`；13 个业务 CSS 完成颜色/rgba/圆角/阴影/层级/安全区/字号/动效/字体替换；`main.tsx` 在 `styles.css` 前导入 tokens。
- **测试 fixture 适配**：`tests/conversation.test.ts`、`tests/live-browser.test.ts` 在隔离页面注入 `tokens.css`，未改断言。

### 17.2 实际统计（相对实施前基线）

| 指标 | 基线 | 计划预期 | 实际 |
| --- | ---: | ---: | ---: |
| hex 总数 | 1460 | 997 | **976** |
| hex 不同值 | 667 | 622 | **607** |
| rgba | 125 | 78 | **72** |
| `safe-area-inset` | 51 | 0 | **0** |
| 字号 `calc(Npx*scale)` | 572 | 55 | **55** |
| 全局 z-index 字面量 | 18 | 0 | **0** |
| `cubic-bezier(.32` | 19 | 0 | **0** |
| `var(--color-` 消费 | 0 | ≈510 | **520** |

与计划预期的差异已核对：

- 25 处 hex 位于整条替换为 `--shadow-*`/`--ring-*` 的声明内；2 处只存在于删除的死 token 声明；6 处渐变/非匹配阴影内的等值替换已按要求回退。故 hex 从 970 回到 976，仍低于 997。
- codemod 实测可替换颜色 446 处（计划估算 463），可替换时长 79 处（计划 83），差额来自整条阴影/渐变匹配和局部 token 删除。
- `var(--color-` 消费高于估算，是因为局部变量使用点与跨文件兜底也一并替换。

### 17.3 审计修复

Codex 审计发现并已修复：

1. `notices.css` 的 `.is-info` 从 `--color-muted` 改回 `var(--tools-muted, var(--color-info))`，恢复 `.tools` 内 `#85857f` 的实际颜色。
2. `conversation.css` 恢复不含 Menlo 的 `--cv-mono` 字体栈，9 处消费改回 `var(--cv-mono)`。
3. `pwa.isStandaloneNow` 的 display-mode 读取补回 `try/catch`，并在 `tests/pwa.test.ts` 增加抛错用例。
4. `.sidebar` 渐变与 `.cv-running-pill` 渐变/非匹配阴影内的 6 处 token 替换回退为字面量。

### 17.4 验证

- `npm run check`：通过。
- `npm test`：680 个测试，678 通过，0 失败，2 跳过（负责人环境；修复后）。
- `npm run build`：通过。
- Playwright 冒烟：桌面 1180×760 与手机 390×844 均正常加载，无 console/page error，无横向溢出。
- Codex 审计：AST 对照未发现值变化；其沙箱无法启动 Chromium，全量测试门禁由负责人环境结果承担。

### 17.5 未完成

- 11 张截图的 AE=0 像素对比：实施期间并发会话提交了右栏宽度功能（`7e52e96`），基线截图被 UI 变化污染；本批以 AST 展开值对照 + 双端冒烟替代，像素门禁需要在干净基线上重跑。
- 四档字号截图、959/960 真机旋转、iPhone 主屏 PWA 手势/键盘/安全区。
- B 批视觉统一、阶段 2 原语、阶段 3 业务迁移均未开始。

> 实施时 HEAD 已从计划的 `ab188c5` 前进到 `7e52e96`（并发右栏宽度提交）；本批改动基于该提交，后续行号以当前 HEAD 为准。

### 17.6 阶段 2 原语层（2026-11-03）

已完成，纯加法，未迁移任何业务调用点：

- 基础原语：`Icon`（50 个语义名）、`Button`、`IconButton`、`Switch`、`SegmentedControl`、`ListRow`、`Field`、`StateView`，各自 TSX + CSS。
- Overlay 家族：`Overlay`、`Sheet`、`AlertDialog`、`FullscreenPage`、`Popover`，以及 `overlay-presentation/stack/focus/drag/motion` 纯函数模块和 `overlay.css`。
- 公共入口：`src/ui/index.ts`；开发画廊：`ui-gallery.html` + `src/ui/gallery.tsx`（不进入 `vite build`）。
- 阶段 1 补齐：`tokens.css` 增加 `--z-overlay-base/step`；`motion.ts` 增加 `base/slow/fast`，`overlay-motion.ts` 直接消费，不再保留第二份时长常量。
- 测试：新增 `tests/ui-basics.test.ts` 与 11 个 `tests/ui-overlay-*.test.ts`；全量 859 个测试、855 通过、0 失败、4 跳过。
- 行为验证：`scripts/ui-overlay-check.mjs` 在画廊上通过 59 项检查（桌面/手机 × dialog/sheet/fullscreen/alert/popover、嵌套 Esc 只关栈顶、同帧三层顺序、焦点陷阱与归还、z-order、reduced motion、真实拖拽、阻断层恢复历史、无 console/pageerror）。
- Codex 审计两轮：修复了 props 透传、header=false 命名、空焦点陷阱、手机 settings 全屏、桌面 Sheet 拖拽柄、栈注册顺序、history 恢复顺序；最终结论为无剩余代码阻断。
- 构建：`npm run build` 通过；画廊未进入 `dist`。

本轮未做：阶段 3 业务迁移、B 批视觉统一、图标线宽统一、旧 keyframes 删除。桌面 `Sheet` 视觉、iOS 真机安全区/键盘/手势仍需实施时验证。

### 17.7 阶段 3 第一波：设置系列与选择器（2026-11-03）

已完成 PR 3.1（设置系列）与 3.3（ConfigPicker / PermissionPicker），在隔离 worktree `feat/design-system-stage3` 上实施，避免与并发会话的下载/Windows 路径改动混合。

- PR 3.1：`SettingsPage`、`TextSizeSettings`、`PreviewScopeSettings`、`WakeLockSettings`、`InputSettings`、`PwaSettings`、`NotificationSettings`、`EmptyState`、`ViewerNotice` 迁移到 `Icon/Button/Switch/SegmentedControl/ListRow/Field/StateView`；`settings.css`、`empty-state.css` 收口。`EmptyState` 输出与 `StateView` 同构的 DOM，保留旧导出、props、兼容类与“无默认 role”行为。
- PR 3.3：`ConfigPicker` / `PermissionPicker` 删除各自的 `useHistoryDismiss`、Esc、遮罩与锚点逻辑，交给 `Popover` / `Sheet` / `AlertDialog`；模型与权限行改用 `ListRow` radio，思考强度改用 `SegmentedControl`，危险确认由 `AlertDialog` 接管。`tests/config-picker.test.ts` 仅同步结构断言，行为断言全部保留。
- 等价性：以 `screens/baseline/` 的桌面 1440×900 与手机 390×844 截图为基线逐项对照；修复了代理输入边框、字号分段高度、导航 hover、选中行底色、手机 Config sheet footer 重叠、权限行底色、手机确认框布局等回归。桌面通知代理行、设置行高、开关尺寸、权限 popover 与危险确认框均已恢复基线外观。
- 验证：`npm run check` exit 0；`npm test` 831 项、829 通过、0 失败、2 跳过；`npm run build` exit 0；双端实拍无 console/pageerror。历史行为实测：确认框打开时一次 Esc 只关顶层，初始焦点在“取消”，关闭后焦点回触发器。
- 接受的轻微差异：Sheet 标题栏 60px vs 基线 50px、grabber 4px vs 5px（原语既定外壳）；通知六类状态提示与 `ViewerNotice` 因 `StateView` tone/类名不匹配保留旧标记，未强行替换。
- 暂缓：PR 3.2 ProjectPicker 依赖并发会话未提交的 `src/path-utils.ts` 与 `ProjectPicker.tsx` 改动，待其提交后再迁移；PR 3.4 Conversation、3.5 Tools/FileViewer/LiveBrowser、3.6 App 共享 Modal 与 action sheet 未开始。真机 iOS 安全区/键盘/返回手势仍待验证。

### 17.8 阶段 3 第二波：对话、工具、App 弹层（2026-11-03）

在 `feat/design-system-stage3b` 分支（基于 5b29f71）完成 3.1b、3.2、3.4、3.5、3.6。因另一会话同时在改 HTTPS 证书与 `AccessSettings`，本波先在独立 worktree 验证，待其提交后再 rebase 合入。

- 3.1b AccessSettings：路径行/添加表单/移除/添加/取消 → `ListRow`/`Field`/`Button`，保留分组、文案、错误与 busy 逻辑。
- 3.2 ProjectPicker：本地图标 → 共享 `Icon`；输入条 → `Field`；按钮 → `Button`；侧栏/最近/位置/子目录行 → `ListRow`，保留新改版的浏览/输入路径、信任步骤与手机两页导航；行内 `title` 以标题 span 恢复路径 tooltip。
- 3.4 Conversation：桌面斜杠/文件候选、`+` 菜单、项目文件与发送失败菜单 → `Popover`；手机附件/发送失败 → `Sheet`，项目文件页 → `FullscreenPage`；删除业务侧 history/Esc/遮罩，手机内联自动补全刻意保留。接受差异：桌面候选 popover 的透明遮罩会先关闭菜单再落光标；手机附件菜单改为标准 Sheet 导航。
- 3.5 Tools/FileViewer/LiveBrowser：文件树行/搜索/关闭/刷新 → `ListRow`/`Field`/`IconButton`；FileViewer 模式 → `SegmentedControl`，缩放/翻页 → `IconButton`；LiveBrowser 导航/地址/原生 select 外壳与页面弹窗 → `IconButton`/`Field`/`AlertDialog`。接受差异：LiveBrowser 弹窗由面板内小卡片变为 app 级 AlertDialog，文件选择改为模态。
- 3.6 App：共享 `Modal` 内部改为 `Overlay`（签名与 `modalClassNames` 不变），项目菜单 → 桌面 `Popover` / 手机 `Sheet`，`SessionRow`/`AgentChoices` → `ListRow`，关闭项目/会话/Agent → `AlertDialog`。接受差异：桌面关闭确认改为 340px AlertDialog 造型（无 X）；手机菜单由底部独立取消块改为 Sheet 导航栏取消。
- 验证（隔离 worktree）：`npm run check` exit 0；`npm test` 900 项、896 通过、0 失败、4 跳过；`npm run build` exit 0；Playwright 双端覆盖新建项目、添加 Agent、设置、项目菜单、三个关闭确认、嵌套 Esc、959/960、手机全屏页/Sheet/工具抽屉，未在真实输入框输入或发送。截图在 `/private/tmp/bh-stage3/screens/{3.2,3.4,3.5,3.6}/`。
- 未验证：iOS 真机安全区/键盘/返回手势；运行中的 4310 服务仍是旧构建，`/api/directories` 缺少新 `roots`，新建项目截图使用测试路由补齐，正式验收前需用最新源码重建并重启服务。

### 17.9 阶段 3 收口与审计（2026-11-03）

- 上游并发提交已吸收部分迁移：`fbb2911` 带入 3.4 Conversation，`c852272` 在新版跨平台位置选择器上带入 3.1b/3.2 的原语外壳，`fd83b65` 带入 HTTPS 证书设置。分支 rebase 到 `fd83b65` 后自动丢弃重复补丁，仅保留 3.5、3.6、文档与审计修复。
- Codex 最终只读审计首轮发现三项：R1 上传中取消后旧结果可能落到下一次 chooser；R2 手机工具抽屉的 Tab trap 与 LiveBrowser portal AlertDialog 争抢；R3 ≤220px 文件预览模式 radio 丢失可访问名称。修复后复核通过：取消/关闭在上传中禁用、上传结果按 chooser 身份丢弃；App 改用 `useOverlayOpen` 让出键盘；窄模式标签改为视觉隐藏。
- 负责人环境（rebase 后）：`npm run check` exit 0；`npm test` 929 项、925 通过、0 失败、4 跳过；`npm run build` exit 0。双端截图覆盖设置、选择器、对话、工具与 App 弹层。
- 未验证：iOS/Android 真机安全区、键盘、系统返回手势、触摸左滑；真实远程页面文件上传与原生文件选择；生产发布流程。审计方沙箱无 Chromium，浏览器证据来自其隔离模拟页面与负责人 Playwright。
