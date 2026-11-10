**结论：模型方向可行，但当前方案不宜直接实施。** 主要问题集中在删除顺序、身份字段冲突、归档恢复和关闭范围；取消自动 split 本身可以用更小的改动完成。

审计基于 `main@1f54f840`。以下严重度表示按方案实施的风险，不代表尚未实现的改造已经发生回归。

1. **P1：先关闭所有 worktree workspace，再执行 `worktree.remove`，会失去删除目标。**

   [方案:265](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:265)规定这个顺序，但当前接口以 **linked workspace id** 删除 worktree：[server/app.ts:1345](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1345)。测试契约也要求目标 workspace 仍存在并带 worktree 元数据：[server/app.test.ts:166](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:166)。

   **影响：**会话已被终止，磁盘 worktree 却删除失败。建议区分普通操作 anchor 和删除 anchor，保留有效的 linked workspace 供 `worktree.remove` 使用；多 workspace 共享 checkout 的删除顺序须先验证原生契约。

2. **P1：建议新增的 `Agent.sessionId` 已被占用，不能改存 workspace id。**

   [方案:127](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:127)建议写入 `pane.workspace_id`，但现有字段保存的是原生 Agent 会话身份：[shared/types.ts:55](/Users/zhangyw/Developer/better-herder-ui/shared/types.ts:55)、[server/herdr-service.ts:524](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:524)。后台任务账本依赖它判断是否进入新对话：[server/herdr-service.ts:245](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:245)。

   **影响：**同 pane 更换原生对话后，后台任务可能沿用旧账本。建议保留其语义，通过 `Panel.sessionId` 关联工作台会话；确需直接字段时命名为 `workspaceId`。

3. **P1：归档恢复把“取消隐藏”和“重建已消失会话”混在了一起。**

   [方案:251](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:251)正确保留“归档不动 Herdr”，但随后要求按标题逐个创建 workspace。当前恢复首先复用存活项目：[server/app.ts:1451](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1451)，测试明确要求正常恢复时 **零 `workspace.create`、零 `worktree.open`**：[server/app.test.ts:3467](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:3467)。

   **影响：**直接按标题恢复会重复创建；保留现有“项目存在就返回”分支，又不能补齐部分消失的会话。此外，`ArchivedWorktree` 只有路径和名称，无法表达 worktree 下多个会话：[shared/types.ts:6](/Users/zhangyw/Developer/better-herder-ui/shared/types.ts:6)。

   建议正常恢复只取消隐藏；若支持补建，记录应按 checkout 区分会话，并明确部分失败、重试和重名标题的处理。恢复多个空 workspace 也不等于恢复原有 Agent 对话。数量字段变化还需更新 [App.tsx:111](/Users/zhangyw/Developer/better-herder-ui/src/App.tsx:111) 的 `archiveMeta`。

4. **P1：外部关闭后的清理没有闭环，旧待发送消息可能命中新 Agent。**

   方案只讨论外部分屏：[方案:286](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:286)。但原生 pane id 会复用，服务端已有专门注释及缓存清理：[server/herdr-service.ts:455](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:455)。应用层 `queued` 消息在 Agent 消失后仍会保留：[server/app.ts:1014](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1014)，后续按同一个 Agent id 自动投递：[server/app.ts:995](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:995)。

   **影响：**外部关闭、随后 id 复用时，旧消息存在投给新对话的风险。建议对成功读取的原生快照做消失对象清理，并在投递前校验原生会话身份；不能只覆盖工作台发起的关闭。

   同时，[server/app.ts:1241](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1241) 的 `closePanels` 并未清理 terminal controller、pane mirror 及其 tickets，不能把复用它视为全部清理已完成。单 pane 路由另有这些处理：[server/app.ts:1663](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1663)。

5. **P1：路径哈希适合作为派生 id，但当前路径来源不够稳定。**

   [方案:108](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:108)直接复用 `workspacePath`；该函数在无 worktree 元数据时，取第一个 tab 的 pane 路径：[server/herdr-service.ts:332](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:332)。关闭第一个 tab 后，剩余 tab 若在另一目录，同一个 workspace 会被投影到另一个 project id。

   仓库还明确支持没有 pane/path 的外部 workspace：[server/herdr-service.test.ts:489](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.test.ts:489)。直接 `realpath` 无降级策略，可能让整轮刷新进入 offline 分支：[server/herdr-service.ts:819](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:819)。

   **影响：**项目重新归组，折叠偏好、归档匹配及文件根目录随之变化。建议先明确稳定的 workspace checkout 来源；未知路径保持独立、可见且不可执行文件操作，不统一哈希空路径。路径规范化失败应按对象降级。

6. **P1：关闭规则没有覆盖所有入口，`close_group` 与逐个关闭也可能重复。**

   当前三个入口各自设有下限：[关闭 Panel:1388](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1388)、[关闭 Agent:1627](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1627)、[关闭普通 pane:1659](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1659)。后两者未进入方案 API 变更表；一个 tab 一个 Agent 后，旧“至少保留一个 Agent”规则会直接阻止关闭。

   [方案:246](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:246)同时要求逐 session 关闭并执行 `close_group`，但现有 group close 会连带移除多个 workspace：[server/app.test.ts:136](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:136)。

   **影响：**可能绕过 session 的 last-tab 规则、重复关闭已消失对象，或确认范围小于实际终止范围。建议统一关闭策略：先确定实际影响集合，再检查运行状态和保留规则，执行后按成功关闭的对象清理。关闭一个 session 不应自动升级为关闭整个仓库组。

   原生 last-tab 行为仍属待验证项；当前 mock 只是删除 tab，不能据此确定方案 A 正确。

7. **P1：漏掉 WebSocket 增量实体名单；只加 Snapshot 和 reducer 不够。**

   [方案:133](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:133)覆盖了完整快照，但广播实体是写死的：[server/app.ts:2587](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:2587)，其中没有 `sessions`。`StateEvent.record` 联合类型也需扩展：[shared/types.ts:122](/Users/zhangyw/Developer/better-herder-ui/shared/types.ts:122)。

   **影响：**本机乐观插入正常，其他客户端和外部创建、重命名、关闭 session 却不同步，直到 reset。建议把 session 的 upsert/remove、事件重放及与完整快照一致性明确列入实现和测试。

8. **P2：root pane 的读取契约，以及旧“添加 Agent”入口，尚未接通。**

   [方案:91](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:91)使用 `tab.root_pane_id`，但当前快照类型没有这个字段：[server/herdr-service.ts:16](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:16)。fixture 的创建返回还有 `pane`、`root_pane` 两种形状：[server/app.test.ts:102](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:102)、[server/app.test.ts:204](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:204)。

   现有顶栏“添加 Agent”仍向当前 Panel 请求启动：[App.tsx:1107](/Users/zhangyw/Developer/better-herder-ui/src/App.tsx:1107)。改成占用返回 409 后，该入口会在正常单 Agent 对话中失败。

   建议明确创建、重新加载、外部 tab 三种情况下如何识别启动目标；将“添加 Agent”接入当前 session 的“新建 tab → 启动”流程，空 tab 首次启动继续复用 shell。不要把“找到任意空 shell”当作 root-only。

9. **P2：通用 anchor 不应隐式创建 workspace，新建 session 也需明确继承信任边界。**

   [方案:100](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:100)允许无 session 时自动创建 anchor，导致 worktree 列表读取也可能产生 workspace。当前列表接口只读取：[server/app.ts:1300](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1300)。

   当前规则明确把信任校验放在创建边界：[server/trust.ts:6](/Users/zhangyw/Developer/better-herder-ui/server/trust.ts:6)，已有项目可读与创建 workspace 分开处理：[server/app.ts:1276](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1276)。

   建议 anchor 只选择存活 workspace；没有时返回明确结果，由显式创建操作处理。新增 `POST .../sessions` 和恢复补建须复用路径、信任校验。项目本来就从存活 workspace 投影而来，“有 project 无 session”也需先说明如何出现。

10. **P2：Git 推导的 repoKey 不能直接与 native repo_key 混用，分组函数有额外前提。**

    [方案:263](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:263)使用 `--git-common-dir`，但该命令在本仓库实际返回 `.git`；带绝对路径选项才返回完整路径。现有分组按字符串精确匹配：[src/worktree.ts:13](/Users/zhangyw/Developer/better-herder-ui/src/worktree.ts:13)。

    另外，同仓库根目录和子目录分别成为 project 时，`mainByRepo` 会覆盖前项，group key 也会重复：[src/worktree.ts:19](/Users/zhangyw/Developer/better-herder-ui/src/worktree.ts:19)。已用现有函数复现两个相同 group key。

    建议统一用于 UI 的 canonical repo 分组键，明确 checkout 根目录与项目目录的关系，并让 worktree 父节点选择和 group key 唯一。路径哈希优于 anchor workspace id，但不能替代这些规则。

11. **P2：`selection.ts` 不能保持不变，偏好更新也漏了独立调用点。**

    [方案:226](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:226)称其只处理不透明 id，实际 sibling 选择按 `projectId` 分组：[src/selection.ts:27](/Users/zhangyw/Developer/better-herder-ui/src/selection.ts:27)。同项目顺序为 `A1、B1、A2` 时，关闭 A2 会选中 B1，已复现。

    通知/注意事项跳转独立写 `lastPanels[projectId]`：[App.tsx:889](/Users/zhangyw/Developer/better-herder-ui/src/App.tsx:889)；服务端也重新派生旧键：[server/app.ts:1568](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1568)。刷新回退只修复 `activePanelId`：[server/herdr-service.ts:808](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:808)。

    建议按 session 优先选择邻居，统一选择入口及服务端派生逻辑。存在 active Panel 时，Session 可从它推导，减少两个共享 active 字段失配；“最近 session”的选择规则则需单独定义。

12. **P2：不能因“一个 Agent”移除 pane 切换能力，旧自动分屏也不会自然消失。**

    [方案:213](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:213)保留了删除 `AgentSwitcher` 的选项，但手机端 Agent、浏览器和终端共用它：[App.tsx:1833](/Users/zhangyw/Developer/better-herder-ui/src/App.tsx:1833)。组件已经按合并后的 pane 数量隐藏单 pane 情况：[AgentSwitcher.tsx:49](/Users/zhangyw/Developer/better-herder-ui/src/components/AgentSwitcher.tsx:49)。

    **影响：**一个 Agent 加一个浏览器也需要切换；旧多 Agent tab、外部 split 仍需要 `activeAgentId`、`activePaneId`。建议保留现有多 pane 兼容路径，明确本次只保证新建对话不自动 split。“单 pane 恒为 120×40”也应改为实测环境结论，原生终端尺寸仍可变化。

明确通过的部分：

- **原语方向通过：**独立命名和关闭的会话映射 workspace、对话映射 tab，能够表达目标层级；取消自动 split 的方向正确。
- **旧 `lastPanels` 存储兼容判断通过：**旧 workspace 键正好成为新 session 键，旧 tab 值也可保留；需要改的是读写调用点。
- **多数 pane/tab 偏好保留通过：**`panels`、草稿、建议关闭记录和已读水位不需要因 project id 改变而整体迁移。[shared/types.ts:106](/Users/zhangyw/Developer/better-herder-ui/shared/types.ts:106)
- **项目未读聚合可更小：**既然保留 `Panel.projectId`，现有 `countProjectUnread` 可以继续直接聚合，无需强制绕过 sessions；只需新增 session 级聚合。[src/unread.ts:17](/Users/zhangyw/Developer/better-herder-ui/src/unread.ts:17)
- **`tab.focus`、原生日志读取和窗口裁剪方向通过：**tab/pane id 保持时，这些边界可以保留。启动超时不重试、延迟投影不重复启动的现有保障也应保留。[server/app.test.ts:1366](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:1366)

测试矩阵还需补齐以下反例；“现有测试全绿”不能替代这些验收：

| 优先级 | 必补场景 | 现有证据／缺口 |
|---|---|---|
| P1 | root 被占用但有空兄弟 pane；pane 顺序不同；浏览器占用；启动结果不确定 | 旧测试仍要求自动 split：[app.test.ts:1317](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:1317) |
| P1 | 原生最后 pane、最后 tab、最后 workspace；group close 实际范围 | mock 没有模拟原生最后对象规则：[app.test.ts:153](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:153) |
| P1 | 重复 `worktree.open`、`already_open` 响应形状；无 metadata 的真实 linked checkout | 分支存在但现有打开测试只打开新路径一次：[app.test.ts:1046](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:1046) |
| P1 | 正常恢复零原生调用；第二个 session 创建失败后重试；worktree 多 session；部分失败报告 | 当前并发恢复只覆盖一次创建：[app.test.ts:3610](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:3610) |
| P1 | 外部关闭后 id 复用；待发送消息与 tickets 清理；跨 workspace 移动 tab | 现有外部移动测试未改变 workspace id：[herdr-service.test.ts:527](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.test.ts:527) |
| P1 | session 增删改名的增量广播、重放与 reset 一致性 | 可扩展现有事件重放测试：[app.test.ts:695](/Users/zhangyw/Developer/better-herder-ui/server/app.test.ts:695) |
| P2 | 首 tab 关闭、缺失路径、路径别名；折叠迁移去重、未知键和重启幂等 | 当前迁移测试未覆盖真实 workspace→project 映射：[preferences.test.ts:42](/Users/zhangyw/Developer/better-herder-ui/server/preferences.test.ts:42) |
| P2 | 多设备本地选择、通知跳转、同 session 邻居、四层移动导航和返回 | 现有选择测试只有 project 边界：[selection.test.ts:28](/Users/zhangyw/Developer/better-herder-ui/tests/selection.test.ts:28) |
| P2 | session+root panel 乐观插入后接真实 upsert/reset/remove；新增路由错误归属与 404 | 现有乐观测试只重复调用 `addPanel`：[state.test.ts:294](/Users/zhangyw/Developer/better-herder-ui/tests/state.test.ts:294) |

另外应补全 `PATCH /api/panels/:id` 的对话重命名路由；方案映射表写了 `tab.rename`，API 表没有对应入口。[方案:97](/Users/zhangyw/Developer/better-herder-ui/docs/session-workspace/plan.md:97) `/api/workspaces` 及 `source.workspaces()` 也应明确继续返回原生 workspace，避免改为遍历聚合 project 后悄悄改变接口身份。[server/herdr-service.ts:835](/Users/zhangyw/Developer/better-herder-ui/server/herdr-service.ts:835)

**更小的替代方案是保留 Project=workspace，每次新增 Agent 创建 tab，并只在新 tab 的 shell 启动。** 现成的 `tab.create` 路径已经存在：[server/app.ts:1374](/Users/zhangyw/Developer/better-herder-ui/server/app.ts:1374)。它能解决新对话被自动分屏压窄的问题，避免引入项目 id、归档、多 session anchor 和额外导航层级。

这个替代方案不提供“同项目下多个独立 workspace 会话”。如果后者是明确产品需求，本方案的结构成本有价值；如果主要动机仍是解析稳定性，目前证据不足以证明跨层重构值得。即使采用完整方案，也可保留现有 pane 状态、直接项目未读聚合，并从 active Panel 推导所属 Session，减少新增耦合。

本次主会话复跑相关纯逻辑测试 **42 项通过**，TypeScript 检查通过，并复现了跨 session 邻居选择及重复 group key。全程未修改文件；未跑需写临时目录的完整服务端测试，也未操作真实 Herdr，因此原生 last-tab、root shell 错误码和 `already_open` 返回形状仍待隔离环境验证。

