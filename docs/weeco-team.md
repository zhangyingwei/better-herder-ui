# weeco 团队与右栏成员会话

lead 会话通过 weeco 创建团队后，工作台会把团队信息挂在 **lead 的对话页**，并允许把某个成员的原生会话打开在**右侧工具栏**。右侧不是副本：它挂载的是同一个 `Conversation` 组件，读写的是同一个 Herdr Agent。

## 数据来源

- `~/.weeco/runs/<runId>/run.json`：团队与成员记录。由 weeco 写，本工作台只读，并按可能读到半截 JSON 设计（解析失败保留上一次成功结果）。
- Herdr 实时快照：Agent 的 pane、session、状态、pendingInput。
- 二者取交集才是“可操作的团队”。

## 绑定规则（失败即关闭）

1. **lead → run**：`lead_pane` 必须是当前顶层 Agent 的 pane，`lead_session` 与其实时 session 精确相等，`tab_id` 若存在必须等于当前 panel，run 未 `closed`。同一 lead 有多个候选时按 run.json mtime 取最新；最新两个 mtime 完全相同时不显示团队。
2. **成员 → Agent**：`run.json` 里该成员的 `session` 非空，且在实时快照里唯一匹配一个顶层 Agent（`kind` 也匹配）。`pane_id` 只是提示，pane 会被复用。
3. **写入**：成员面板的每条写操作都携带 `runId + memberKey + expectedSession`。服务端的 `preHandler` 会重新读取 run.json 并重新解析 lead/成员，三项必须一致，目标 `:id` 也必须是解析出的成员 Agent；随后各路由还会在刷新后与 per-Agent 锁内再校验一次。任何不一致返回 409 `session_mismatch`，不会触碰 transport。
4. **打开前校验**：`GET /api/weeco/member` 用同一套 claim 检查成员 pane 是否仍属于记录的 session，避免在名册轮询的空窗里读到复用后 Agent 的正文。

不满足条件时，团队胶囊仍显示成员状态，但成员不可打开；`submitted` 显示“已提交（等待验收）”，永不显示“已完成”。

## 团队展示（C：胶囊 + 名册浮层）

- **胶囊**：composer 正上方一条 30–32px 的概览，显示团队人数、进行中、待处理、失败、待验收；有待处理成员时给暖色边。它是唯一默认常驻的团队入口。
- **桌面浮层**：点击胶囊在它上方打开 360px 宽的浮层；**手机**自动变成底部 sheet（约 72dvh；≤359px 为 80dvh），左上“取消”，可下滑关闭。浮层内是搜索、筛选（全部 / 待处理 / 待验收 / 已结束）和按状态分组的成员名册；名册内部纵向滚动，底部有渐隐提示。
- **分组**：需要你处理 → 进行中 → 已提交 · 等待验收 → 已结束 → 未绑定。计数互斥且相加等于总人数；等待审批或回答的成员只算“待处理”，不重复算“进行中”。
- **折叠**：20 人及以下已结束组默认展开；超过 20 人默认折叠，搜索时自动展开。搜索匹配姓名、角色和成员 key。
- **打开成员**：点可读成员后浮层关闭，右栏打开该成员的原生会话；未绑定成员不打开，行内给出原因，点击时错误提示条说明原因。
- **关闭的 run**：生产发现层本来就不返回 `closed` 的 run（fail closed），所以 lead 页面不会出现关闭团队；防御性的关闭态只展示状态快照，不打开成员会话，也不发送。
- **键盘**：胶囊是 `aria-haspopup="dialog"` 按钮；桌面打开后焦点进入搜索框，Esc/点外部关闭并把焦点还给胶囊；Tab 被限制在浮层内。
- 40 人时不出现横向滚动：名册内部纵向滚动，底部有渐隐提示。

## 右栏语义

- 瞬态模式：只由团队胶囊进入；关闭右栏、切会话、团队消失、成员失配即清除。不写入 `ToolTab`/`PanelUi`/localStorage/URL。
- 与中间面板共享：消息、runs、pending、草稿（按 agentId）、审批、模型配置。
- 视图本地隔离：滚动位置使用 `member:<agentId>`，虚拟测量也按该 key 存储。
- 不抢焦点：打开成员不自动聚焦输入框；写操作不调用 `workspace.focus` / `pane.focus`。
- 文件链接使用成员自己的 project 打开。

## 发送语义

右侧发送就是**该成员会话里的普通消息**（`POST /api/agents/:id/messages` → `agent.prompt`），不调用 `weeco send`，不推进 `turn/revision/seen`，也不会改变团队胶囊里的成员状态。需要正式返工轮次时仍走 lead 的 weeco 工作流。

离线重试会把 `runId + memberKey + expectedSession` 一起持久化；成员 session 变化时丢弃该队列项，避免重试打到新会话。

## 时长

- 每个成员行独立计算：`startedAt` 到 `endedAt` 为“用时”；仍在运行的成员到当前时间为“已运行”。
- 已提交/已结束/失败但没有可信 `endedAt` 的成员不显示时长；不拿 `lastActivityAt`（尝试开始时间）冒充结束。
- 不展示团队级“总用时”，避免把不同成员的尝试时间拼成一个看似完整的数字。

## 已知边界

- 团队 DTO 不返回 session/task/report/dir；成员正文读的是当前快照尾部；历史分页当前仅 Claude 支持。
- `submitted`/`failed` 成员仍可在右栏继续对话（与中间面板一致）；是否允许直接指挥成员属于产品策略，不在此 UI 层拦截。
- 手机右栏是全屏 sheet；`← 团队` 关闭右栏回到带团队胶囊的 lead 页面。
