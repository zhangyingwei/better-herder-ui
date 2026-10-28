# 手机端会话切换器：Panel 头像簇

- 日期：2026-10-28
- 状态：待实现
- 范围：仅 `max-width: 959px` 的手机端顶部；桌面端与侧栏行为不变

## 1. 问题

手机端顶部目前叠了三层横条：

1. 标题栏（60px + 安全区）
2. Agent 标签行（44px，`peers.length > 1` 时出现）
3. 会话胶囊条 `.panel-switch-bar`（约 38px，`switchPanels.length > 1` 时出现）

具体问题：

- **视觉语言不一致**：Agent 行是贴边、细线的下划线标签；会话条却是左右留 14px 的悬浮胶囊，带外阴影和 `backdrop-filter`，像浮在正文上的第三层 UI。
- **语义重复**：两行都是「圆点 + 名称」，但圆点分别表示 Agent 状态和会话状态，用户难以区分。
- **内容被裁切**：胶囊条横向滚动，首项显示成「…端优化」，看起来像故障。
- **对比过重**：选中项是 `#33332d` 实心块，是顶部视觉重量最大的元素，与工作台整体低对比的暖灰调性冲突。
- **占用整行**：约 38px 加外边距，手机上很贵。

## 2. 目标

- 移除常驻的会话条，顶部从三层回到两层。
- 会话切换入口收进标题栏右上角，用头像簇表达，点击展开底部卡片。
- 会话状态仍然可感知（圆点 + 卡片内文字）。
- 不改 Agent 切换、侧栏、桌面端。

非目标：

- 不新增会话拖拽、重命名、关闭能力。
- 不改变 `selectPanel` / `newPanel` 的服务端行为。
- 不做左右滑动切换会话的手势。

## 3. 结构

手机端标题栏：

```
[菜单]  [标题 / 分支]  [会话头像簇]  [＋新增 Agent]  [工具面板]
```

- 头像簇只在 `mobile && switchPanels.length > 1` 时渲染；单会话时不显示，标题保持完整宽度。
- `＋` 保留在标题栏，不移到 Agent 行：Agent 行仅在多 Agent 时出现，不能作为稳定入口。
- 头像簇整组是一个按钮（不是每个圆各自可点），点击打开底部卡片。这样触控目标足够大，也不会误切会话。

## 4. 头像簇规则

### 4.1 组成与排序

- 当前会话固定排在第一位。
- 其余会话按 `Panel.updatedAt` 降序（最近更新的在前）；时间相同则保持 `switchPanels` 原顺序，保证稳定。
- 显示规则：
  - 总数 ≤ 3：显示全部圆，当前会话在第一位。
  - 总数 > 3：显示「当前会话 + 最近 1 个会话 + 计数圆」，计数为 `总数 - 2`，例如 `+4`。
- 最多占 3 个圆位；宽度约 64px。

### 4.2 圆形外观

| 属性 | 当前会话 | 其他会话 | 计数圆 |
| --- | --- | --- | --- |
| 尺寸 | 26×26 | 26×26 | 26×26 |
| 背景 | `#33332d` | `#efefe8` | `#f6f6f1` |
| 文字 | `#fff` | `#6d6d63` | `#8c8c83`，字号 9.5px |
| 描边 | 2px `#fff` | 2px `#fff` | 2px `#fff` + 1px 内描边 `#e1e1d8` |
| 内容 | 标题首个字素，10px / 650 | 同左 | `+N` |

- 相邻圆之间 `margin-left: -7px` 形成叠放；白描边负责分隔。
- 标题首字用 `Array.from(title.trim())[0]` 取，保证 emoji / 代理对不被截断；标题为空时用 `·`。
- 状态点：8×8，位于圆右下角，1.5px 白色描边。

### 4.3 状态映射

`panelState(agents, panelId)` 已有五种状态：

| 状态 | 颜色 | 卡片内文案 |
| --- | --- | --- |
| `running` | `#3f7254` + 轻微脉冲 | 进行中 |
| `blocked` | `#c9a44e` | 等待回答 |
| `error` | `#b16b60` | 失败 |
| `done` | `#a3a398` | 已完成（带 ✓） |
| `idle` | `#c5c5ba` | 就绪 |

- 状态用「颜色 + 符号」双编码：运行中是绿色脉冲点，已完成是中性灰 + `✓`，等待回答和失败带 `!`，就绪只有文字。避免仅靠相近的绿色区分运行中与已完成。
- 脉冲遵循 `prefers-reduced-motion`；其余状态点不播放动画。
- 状态点 `aria-hidden`，完整文案放在底部卡片中。

### 4.4 交互与无障碍

- 触发按钮：`aria-label="切换会话，共 N 个"`、`aria-haspopup="dialog"`、`aria-expanded`。
- 触发器加 `data-edge-swipe="ignore"`，避免与右边缘打开工具面板的手势冲突。
- 触控高度至少 44px（外层 padding，视觉圆仍为 26px）。
- 按压反馈：整组背景 `#f4f4ef`、缩放 0.97，过渡 120ms；`prefers-reduced-motion` 下取消缩放。

## 5. 底部卡片

### 5.1 形态

新组件 `PanelSwitchSheet`，不复用 `Modal wide`（后者是全屏页面）。

- 遮罩 `#29291b55`，点击关闭。
- 卡片贴底，顶部圆角 18px，背景 `#fdfdf8`，内边距 `8px 10px calc(14px + env(safe-area-inset-bottom))`。
- 从底部滑入：`motion` spring（stiffness 330 / damping 36），遮罩淡入 160ms；退出反向。
- 顶部一条 34×4 的视觉拖动条，仅作暗示，不实现拖拽。
- 高度自适应，最大 `70dvh`，超出时列表滚动。

### 5.2 内容

- 标题「切换会话」+ 右上关闭按钮。
- 列表行（最小高度 48px）：
  - 圆形头像，24px，透明描边；
  - 标题，单行省略；
  - 当前行在标题后显示「当前」小标签，右侧仍展示真实状态，避免当前会话的运行状态被隐藏；
  - 其他行右侧显示状态文案；
  - 当前行背景 `#efefe7`。
- 列表顺序与头像簇一致：当前第一，其余按 `updatedAt` 降序。
- 底部操作行「＋ 新建会话」，调用 `newPanel(project.id)`，成功后关闭卡片。

### 5.3 行为

- 打开：焦点落到当前行；`Tab` 在卡片内循环；`Esc` 关闭。
- 选择会话：调用 `selectPanel(item)`，关闭卡片，焦点回到触发按钮。
- 点击遮罩或关闭按钮：只关闭，不切换。
- 卡片打开时，标题栏与对话区 `inert`（与现有 Modal 行为一致）。

## 6. 代码改动

### 6.1 移除

- `src/App.tsx`：删除 `.panel-switch-bar` JSX 块、`switchBarRef`、以及让当前会话滚入视野的 `useEffect`。
- `src/styles.css`：删除 `.panel-switch-bar` 及其子选择器；`PanelStateIcon` 若不再被其他位置使用，一并删除。

### 6.2 新增

- `src/components/PanelSwitcher.tsx`：
  - `panelStack(panels, activeId)` 纯函数，返回 `{ visible: Panel[]; overflow: number }`，供头像簇和卡片共用排序。
  - `panelMark(panel)`：标题首字提取。
  - `panelStatusCopy(state)`：状态文案。
  - `PanelStack` 触发器组件。
  - `PanelSwitchSheet` 底部卡片组件。
- `src/styles.css`：在 `@media (max-width: 959px)` 内新增 `.panel-stack`、`.panel-avatar`、`.panel-sheet-*` 样式；不在桌面断点渲染。

### 6.3 数据流

```
snapshot.panels ──filter(projectId)──> switchPanels
      │                                    │
      └── agents ──panelState()──> 状态点   └──panelStack()──> visible + overflow
                                                     │
                                          PanelStack ──点击──> PanelSwitchSheet
                                                     │
                                          selectPanel(id) ──> updateUi({ activePanelId })
```

## 7. 边界与异常

- 无会话 / 单会话：不渲染触发器；底部卡片不可能被打开。
- 会话在卡片打开期间被删除：服务端快照更新后，列表自动收缩；若当前会话消失，由现有逻辑回退到 `panels[0]`。
- 标题为空或只有空白：使用 `·` 作为圆内文字，卡片内显示「未命名会话」。
- 标题含 emoji 或组合字符：按字素取首字符，避免半个代理对。
- 长标题：圆内只取首字；卡片内单行省略，`title` 属性提供完整文本。
- 状态为 `blocked` 时，圆点用琥珀色，卡片刻意与 `error` 区分文案。
- 减少动态：`prefers-reduced-motion` 下取消滑入 spring 与脉冲，改为淡入。

## 8. 测试

新增 `tests/panel-switcher.test.ts`（纯函数，node:test）：

- `panelStack`：
  - 1 个会话 → `visible` 为空（调用方不渲染）。
  - 2 个、3 个 → 全部显示，当前第一。
  - 4 个 → 当前 + 最近 1 个，`overflow = 2`。
  - 6 个 → 当前 + 最近 1 个，`overflow = 4`。
  - `updatedAt` 排序正确；时间相同保持输入顺序。
- `panelMark`：
  - 中文、英文、数字取首字符。
  - emoji 取完整字素。
  - 空标题返回 `·`。
- `panelStatusCopy`：五种状态各自文案。

手工验证（375×812 与 390×844，Safari/Chrome 模拟）：

- 单会话、双会话、三会话、六会话四种头部截图。
- 打开卡片、选中另一会话、返回、滚动列表。
- `Esc`、遮罩点击、关闭按钮、`⌘+点击` 无异常。
- 圆簇不与右边缘手势冲突。
- 桌面宽度（≥960px）不出现任何新元素。

## 9. 验收标准

- 手机端顶部从三层变为两层（无常驻会话条）。
- 多会话时，右上角显示不超过 3 个圆；点击可在一个卡片内完成切换。
- 当前会话与状态在头部和卡片中都可辨认。
- 桌面端视觉与交互零变化。
- `npm test` 与 `npm run check` 通过。
