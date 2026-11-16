# Herdr 是唯一会话来源

## 主会话验收方案

1. Workspace→项目、Tab→会话、Agent 所在 Pane→同级 Agent，ID 全部使用 Herdr 的稳定 ID。重启工作台后不会造出另一套项目/会话。
2. 消息按 Herdr agent_session 精确读取对应原生记录，仅读；无法读取结构化记录时显示 Herdr 实时终端输出，明确标注来源。新建 Claude/Codex/Pi 尚未生成原生记录、或 Herdr 还没发布 `agent_session`，且不在等待终端交互时保持空对话，不展示启动画面。
3. 不在工作台数据库/JSON/事件日志中保存会话、消息、Agent、Run 或历史副本。仅界面布局偏好可落盘；草稿和实时快照仅内存。旧数据保留离线备份，停止使用。
4. 新建 Workspace、Tab、启动 Agent、发送、停止由 Herdr 执行。异常/超时不盲目重发，不接管现有用户 Agent。
5. Herdr 外部变化在 UI 实时出现；停止工作台不会停止 Herdr Agent。Herdr 断开显示明确离线，恢复后重取状态。
6. 文件预览、路径输入/选择、消息路径弹窗和过渡继续保留。由主会话使用 Computer use 验收；破坏性流程只在新建的隔离 Herdr 测试会话中执行。

## 分工

- 主会话：整体映射/同步、无领域持久化的服务与 API、原生操作路由、集成验收。
- 传输子代理：Herdr Unix API 请求与事件连接、隔离 socket 测试。
- 记录子代理：按精确 session ID/path 只读原生消息，无缓存落盘。
- UI 子代理：真实来源、未知能力/终端回退与原生操作的界面反馈。

## 主会话验收结果（2026-10-28）

- 正式服务只读显示 Herdr default 的 `wK`、`wV`、`wY` 三个 Workspace 和 4 个真实 Tab；没有导入早期独立项目或虚构 Agent。
- 在独立 Herdr 会话 `better-herdr-source-qa` 中，通过 Computer use 创建 Workspace、3 个 Tab、原生 Claude 和 Pi Pane。同一 Tab 实际有 Claude 与 Pi 时只显示这两个 Agent。
- 通过页面调用 Herdr 发送只读提示，收到 `HERDR_LIVE_SYNC_OK`；直接 `Herdr agent.read` 也能读到同一标记。页面裸文件名链接 `agent-state.mjs` 能打开真实文件弹窗。
- 在 Herdr 侧将 Tab 改名为「Herdr外部改名验收」，页面无需刷新即同步。
- 重启 Web 服务后，Herdr 的原 Agent、UUID 和回复仍存在，页面从源重新读回；Web 服务关闭没有停止 Herdr Agent。
- 实际停止第二个 Claude 的生成后，Herdr 原 Agent 仍存在并回到就绪。已完成运行不发送中断；重复停止只有一次原生提交。
- Pi 首次启动出现原生目录信任菜单，工作台展示真实终端并禁用误发送，没有自动选择信任。
- 正式与测试数据目录均没有新建 `state.sqlite`。偏好 JSON 仅含布局键，未包含草稿或验收消息标记。旧数据库已移至 `backups/legacy-local-state-20261028.sqlite`，不再读写。
- 文件管理器在真实 Herdr Workspace 中实际搜索并显示 PNG；多格式弹窗与移动端结果见前一轮界面验收。当前未知子代理记录明确提示不可获取，不报告虚假的数量。
- 两项代码审查问题已修复并复核：完成态误中断、同 Pane 更换 session 后的旧终端内容串用。测试覆盖原生消息只读关联、终端回退、断线恢复、原生操作幂等与持久化边界。

截图：[真实 Herdr 数据与预览](../evidence/herdr-source-live.jpg)。测试会话在验收后停止；用户原有 default 会话未停止或改动。

### 当前边界

Herdr 没有提供完整的结构化消息/子代理协议。工作台只读精确关联的原生记录。Claude 会话按尾部窗口分页读取，向上滚动继续加载更早的消息，因此不再因为整份日志超过 64 MiB／10,000 条而整段回退；Codex 和 Pi 尚未适配分页，仍受这两个上限约束并回退为真实终端。新建 Claude/Codex/Pi 尚未生成原生记录、或 Herdr 还没发布 `agent_session`，且不在等待终端交互时保持空对话，不把启动 banner 当作消息；已经读到过原生消息的 Agent 即使某次快照缺少 `agent_session` 也不会变空。Pi 的信任提示不改变原生 idle 状态，因此只在首轮前读取可见屏幕来判断，对话区保持空，输入区给出「信任此目录」确认（等同终端菜单的 Trust，其他选项仍需在 Herdr 中处理）；首轮之后的审批等交互仍回退真实终端。始终拿不到 `agent_session` 的 Codex Pane 只在所在目录恰好有一个最近仍在写入、且未被其他 Pane 占用的顶层 rollout 时才采用该会话；同目录有多个活跃会话时保持真实终端，不做猜测。Pi 被 Herdr 判为 `agent_not_ready`（名称未注册）时，改为向 TUI 输入同一段文字，原生日志随后接管。Claude 子代理从同一会话目录的 `subagents/agent-*.jsonl` 只读关联；Codex 子代理按其 rollout 的 `session_meta.parent_thread_id` 只读关联，只有解析出真实消息的子代理才显示在右栏；Pi 不推断或复制。审批与信任仍在原生 Agent 中处理。模型与推理可从输入区切换：工作台只发送原生 `/model`、`/effort`、`/thinking` 命令，选项限于本机 CLI 的本地声明，Agent 忙碌时排队到空闲；当前值从原生记录或 Codex 底栏读取，切换后以终端确认和下一次原生记录校验。

#### 已知案例：Codex 为什么不报 `agent_session`

Codex 0.169 把会话托管在共享的 `codex app-server --managed-daemon` 里。Herdr 的 SessionStart hook（`~/.codex/herdr-agent-state.sh`）在 daemon 上下文执行，而 daemon 环境没有 `HERDR_ENV`、`HERDR_PANE_ID`、`HERDR_SOCKET_PATH`，脚本第 20–22 行静默 `exit 0`；pane 里的 TUI 进程虽然有这些变量，但它只是连接到 daemon 的客户端。表现为 Codex 面板退回终端实时输出，子代理也不出现。

排查顺序：`herdr agent get <pane>` 看缺不缺 `agent_session`；`herdr pane process-info --pane <pane>` 找 pane 内 Codex PID；`ps eww -p <pid>` 确认 TUI 有 `HERDR_*`；再从 `~/.codex/app-server-daemon/daemon.pid` 取 daemon PID，`ps eww` 确认它没有这些变量；`~/.codex/logs_2.sqlite` 里能看到 `rpc.method="thread/start"`、`rpc.transport="unix_socket"`。失败是静默的，不会写进 Codex/Herdr 日志，所以先查这里，不要先怀疑 transcript 解析器。

上游正确修法应由 hook 在缺少 pane 环境时用 hook 输入的 `cwd` 查询 `pane.list`，唯一匹配 Codex pane 后再上报；`--no-daemon` 能让会话回到 pane 进程，但会失去共享 daemon 的队列与 resume 能力，不作为默认方案。工作台侧已有兜底：`server/herdr-service.ts` 的 `codexFallback` 按 cwd 选择唯一活跃顶层 rollout，存在歧义时保持终端。

最终自动测试 316 项：314 通过、2 项 opt-in 真实 CLI 测试跳过；生产构建通过。模型/推理切换另在隔离 Herdr 会话中实测 Claude、Codex、Pi 的 `/model`、`/effort`、`/thinking`，并验证忙碌时排队到空闲后自动执行。真实 Herdr 发送、停止、外部变更、服务重启与图片预览另经 Computer use 完成。局域网 `0.0.0.0` 监听按用户明确要求保留。
