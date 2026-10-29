# 完成未读与等待介入设计

日期：2026-10-29
状态：已确认

## 背景

同时运行多个 Agent 时，工作台只实时显示状态，不记录“这个完成我是否看过”。切到其他会话或项目后，刚完成的 Agent 没有任何痕迹；几个 Agent 同时完成时更分不清是哪一个。

另一类情况更紧急：Agent 进入 Herdr 的 `blocked` 状态，等待审批、选择或回答。Herdr 当前 API 把它映射为 `queued`，服务端已经读取 `pendingInput`。但一旦离开那个会话，等待就完全不可见，用户可能长时间不知道有 Agent 卡住。

## 目标

1. Agent 完成（`done`）或失败（`error`）后，如果用户没有在当前可见视图里看过，标记为未读，并在侧栏、项目、Agent 标签和手机切换器上显示。
2. 有 Agent 等待用户介入（`blocked` → `queued`）时，在全局显示常驻横幅，跨项目展示，可点击跳转。
3. 已读状态保存在服务端界面偏好中，桌面和手机共享，刷新页面不丢。

## 非目标

- 不把手动“标记未读”作为操作入口。
- 不发送系统桌面通知，不引入 PWA 推送。
- 不新增“待查看”汇总页；全局只做等待介入横幅。
- 不在消息流中插入合成的完成卡片。
- 不在工作台代答审批；横幅只负责提醒和跳转，回答仍在对话内或 Herdr 原生界面完成。

## 数据模型

```ts
// shared/types.ts
interface Agent {
  // …现有字段
  /** 本轮完成事件的序号；仅在 done/error 时存在。 */
  completedSeq?: number;
  /** 本轮等待介入事件的序号；仅在 queued 时存在。 */
  attentionSeq?: number;
}

interface UiState {
  // …现有字段
  /** agentId -> 已读的 completedSeq。 */
  completionSeen: Record<string, number>;
  /** agentId -> 已查看的 attentionSeq。 */
  attentionSeen: Record<string, number>;
}
```

- `completedSeq` 和 `attentionSeq` 单调递增，值可以跨 Agent 比较，但只用于比较同一个 Agent 的“已看水位”。
- `completionSeen` 和 `attentionSeen` 随 `.better-herdr/ui-preferences.json` 持久化；属于界面偏好，不包含消息内容。
- 旧偏好文件缺少这两个字段时按空对象处理。

## 服务端行为

### 完成与等待事件

服务端在每次 `read()` 生成 Agent 列表后统一计算，避免轮询重复发号：

- 维护 `transitions: Map<agentId, { status, completedSeq?, attentionSeq? }>`。
- `status` 首次进入 `done` 或 `error`：分配 `completedSeq`。
- `status` 首次进入 `queued`：分配 `attentionSeq`。
- 状态持续不变时沿用已分配的值，轮询不产生新序号。
- 离开对应状态后清空该字段；再次进入时产生新序号。
- 序号优先取 Herdr pane 的 `state_change_seq`；缺失时使用服务端自身单调递增的 `this.seq`（构造时以当前时间初始化，重启后仍更大）。
- pane 消失时清理 `transitions` 中对应条目，避免 pane id 复用后继承旧事件。

### 首次启动基线

工作台服务启动后的第一轮成功快照：

- 把所有当前 `completedSeq` 非空的 Agent 写入 `completionSeen`，作为基线。升级后第一次打开不会出现满屏旧未读。
- **不**给 `attentionSeen` 做基线。当前仍处于等待介入的 Agent 必须被提醒，宁可在服务重启后重复提醒一次，也不能漏掉。

代价：工作台服务重启期间完成的 Agent 不会显示未读。服务常驻时影响很小。

### 偏好写入

- 复用 `PATCH /api/ui`，新增 `completionSeen`、`attentionSeen` 两个可选字段。
- 服务端逐条校验：Agent 必须存在，值必须是有限的非负整数，且不超过该 Agent 当前的对应序号；超出时截断到当前值，防止前端掩盖未来事件。
- `Preferences.update()` 对这两个字段做深合并，其余 `UiState` 行为不变。

## 前端判定

新增纯函数模块 `src/unread.ts`：

```ts
isUnread(agent, completionSeen)        // completedSeq != null && seen < completedSeq
needsAttention(agent, attentionSeen)   // attentionSeq != null && seen < attentionSeq
countUnread(agents, panelId, seen)     // 会话内未读 Agent 数
countProjectUnread(agents, panels, projectId, seen)
attentionAgents(agents, seen)          // 顶层 Agent，按 attentionSeq 升序（等得最久的在前）
```

只统计 `parentAgentId === null` 的顶层 Agent；子代理不产生全局提醒。

## 已读与“已查看”判定

按已确认的 A 方案：

- 当前正在查看的 Agent 是 `agent`，且 `document.visibilityState === 'visible'`：
  - 该 Agent 的 `completedSeq` 更新时立即写入 `completionSeen`。
  - 该 Agent 的 `attentionSeq` 更新时立即写入 `attentionSeen`。
- 用户点击 Agent 标签、进入只有一个 Agent 的会话、点击横幅跳转：目标 Agent 成为当前 Agent 后按同一规则写入。
- 页面从后台切回前台时重新检查当前 Agent。
- 仅打开侧栏或手机抽屉浏览列表，不写已读。
- 同一序号只写一次；写入前比较本地 `*-Seen` 值，避免轮询导致重复请求。
- `error` 计入未读；`cancelled` 不计入，因为取消是用户主动操作。

## 呈现

### 完成未读

- **侧栏会话行**：名称右侧显示未读标记。1 个显示圆点，多个显示数字；与“进行中”文案并存时仍保留未读标记。手机端行高与点按区保持不变。
- **项目头**：项目内任一会话有未读时，在项目名旁显示圆点；项目折叠时仍然可见。
- **Agent 标签**：Agent 名称旁显示未读圆点，与现有状态点并列。状态点继续表达 `done`，未读圆点表达“还没看过”。
- **手机会话切换器**：会话行与头像上显示未读标记。

颜色：未读使用现有强调色 `--accent: #3f7254`；不新增语义色。标记必须带形状，不能只靠颜色传达。

### 等待介入横幅

新增 `src/components/AttentionBanner.tsx`，渲染在 `App` 的 `main-workspace` 内、顶栏之下，占据正常布局高度，不悬浮遮挡内容：

- 存在等待 Agent 时显示，跨项目、跨会话，不随当前选中项变化。
- 标题：`1 个 Agent 在等你` / `N 个 Agent 在等你`。
- 单条时直接显示一行：`项目 · 会话 · Agent · 等待内容摘要`，整行可点击。
- 多条时：显示标题与第一条摘要，提供“展开”按钮；展开后纵向列出全部，最多 5 条，超出时内部滚动。
- 排序：`attentionSeq` 升序，等待最久的在最前。
- 摘要来源：`pendingInput.questions[0].question`，否则取 `pendingInput.text` 第一行并截断到 60 字，否则显示“等待你的确认”。
- 点击任意一条：
  1. 切换到该 Agent 所属项目与会话；
  2. 把该会话的 `activeAgentId` 设为该 Agent；
  3. 写入 `attentionSeen`，横幅立即移除该条。
- 不提供自动消失计时，也不提供“忽略全部”；只有查看对应 Agent 才会消除。
- 视觉：暖琥珀底 `#fbf1e2`、边框 `#ecd9b8`、文字 `#8a6420`；与离线横幅同一语言，但通过标题和图标区分。桌面 38px 最小高度；手机 44px，可换行，位于顶栏下方，不遮挡输入框和键盘。
- 与离线横幅同时存在时按现有时序纵向堆叠。

### 无障碍

- 横幅使用 `role="region"` 和 `aria-label="需要你处理的 Agent"`；数量变化通过一个隐藏的 `role="status"` 区域播报一次，展开/收起不重复播报。
- 每条是一个按钮，`aria-label` 包含项目、会话、Agent 和等待摘要；手机点按区不小于 44pt。
- 侧栏会话行和 Agent 标签的 `aria-label` 追加未读或等待信息，例如“2 个已完成未读”“等待你的回答”。
- 未读圆点、等待圆点对读屏隐藏，信息由文字标签提供。
- `prefers-reduced-motion` 下等待圆点不做脉冲动画。

## 交互边界

- 多个 Agent 同时完成：侧栏计数累加，进入会话只清除当前查看的 Agent，其余仍显示未读。
- 当前查看的 Agent 完成：立即视为已读，不出现未读标记。
- 等待 Agent 在用户查看后仍未回答：横幅保持移除；只有它离开 `queued` 后再次进入 `queued`，才产生新的 `attentionSeq` 并重新提醒。
- 页面不可见时完成或进入等待：不写已读，恢复可见后若正在该 Agent 才写入。
- 服务重启：完成未读按首轮基线重置；仍处于等待的 Agent 会重新提醒一次。
- pane 关闭：未读与等待标记随 Agent 消失；偏好中的过期记录不参与渲染，可在后续迭代清理。

## 文件

- 修改：`shared/types.ts`
- 修改：`server/herdr-service.ts`（事件序号、首轮基线、清理）
- 修改：`server/preferences.ts`（两个映射的深合并与持久化）
- 修改：`server/app.ts`（`PATCH /api/ui` 校验）
- 新增：`src/unread.ts`
- 新增：`src/components/AttentionBanner.tsx`
- 修改：`src/App.tsx`（已读 effect、跳转、侧栏与标签标记、横幅挂载）
- 修改：`src/components/PanelSwitcher.tsx`（手机端标记）
- 修改：`src/styles.css`

## 验证

自动测试：

- `server/herdr-service.test.ts`
  - `done` / `error` 首次进入分配 `completedSeq`，持续轮询不重复；
  - 离开后再完成产生新序号；
  - `queued` 首次进入分配 `attentionSeq`，离开后再进入产生新序号；
  - 首轮基线只写 `completionSeen`，不写 `attentionSeen`；
  - pane 关闭后 `transitions` 清理。
- `server/preferences.test.ts`：两个映射深合并并持久化，旧文件缺少字段时兼容。
- `server/app.test.ts`：`PATCH /api/ui` 接受合法序号；拒绝未知 Agent、负数、非数字；超出当前序号时截断。
- `tests/unread.test.ts`：未读判定、会话/项目计数、等待列表排序、忽略子代理。
- `npm test`、`npm run check`、`npm run build`。

手动验收：

- 桌面：两个项目各开一个会话，一个 Agent 运行中、一个等待回答；切走后确认项目圆点、会话行未读/等待标记、Agent 标签标记。
- 全局横幅：点击跳转到正确项目、会话和 Agent，横幅对应条目消失；在对话内继续等待不重复出现，回答后再次提问会重新出现。
- 页面切到后台再回来：期间完成的 Agent 显示未读；当前查看的 Agent 直接已读。
- 手机（959px 以下）：横幅不挡输入框，点按区不小于 44pt，会话切换器显示标记。
