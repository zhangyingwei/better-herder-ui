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

不满足条件时，团队条仍显示成员状态，但成员不可打开；`submitted` 显示“已提交（等待验收）”，永不显示“已完成”。

## 右栏语义

- 瞬态模式：只由团队条进入；关闭右栏、切会话、团队消失、成员失配即清除。不写入 `ToolTab`/`PanelUi`/localStorage/URL。
- 与中间面板共享：消息、runs、pending、草稿（按 agentId）、审批、模型配置。
- 视图本地隔离：滚动位置使用 `member:<agentId>`，虚拟测量也按该 key 存储。
- 不抢焦点：打开成员不自动聚焦输入框；写操作不调用 `workspace.focus` / `pane.focus`。
- 文件链接使用成员自己的 project 打开。

## 发送语义

右侧发送就是**该成员会话里的普通消息**（`POST /api/agents/:id/messages` → `agent.prompt`），不调用 `weeco send`，不推进 `turn/revision/seen`，也不会让团队条上的轮次变化。需要正式返工轮次时仍走 lead 的 weeco 工作流。

离线重试会把 `runId + memberKey + expectedSession` 一起持久化；成员 session 变化时丢弃该队列项，避免重试打到新会话。

## 时长

- 只有仍有 `running` 成员时才显示“已运行”（按最早 `attempts[0].at` 到当前）。
- 全员结束后，只有每个成员都有 weeco `accepted_at` 才显示“总用时”；缺少可信结束时间就省略，不拿 `lastActivityAt`（尝试开始时间）冒充结束。

## 已知边界

- 团队 DTO 不返回 session/task/report/dir；成员正文读的是当前快照尾部；历史分页当前仅 Claude 支持。
- `submitted`/`failed` 成员仍可在右栏继续对话（与中间面板一致）；是否允许直接指挥成员属于产品策略，不在此 UI 层拦截。
- 手机右栏是全屏 sheet；`← 团队` 关闭右栏回到带团队条的 lead 页面。
