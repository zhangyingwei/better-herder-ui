# Claude Code 启动权限模式

- 日期：2026-10-31
- 状态：待实施
- 范围：新建 Agent 时的 Claude Code 权限模式；运行中切换不做

## 1. 问题

工作台启动 Agent 时只向 Herdr `agent.start` 传 `--model` / `--effort`（`server/app.ts:689-693`），没有 `--permission-mode`。工作台也没有终端视图，用户既不能在启动时指定权限模式，也不能在会话中按 Shift+Tab 切换。

官方 Herdr Web UI 的做法是：启动默认来自设置页的全局「New agents」选项（`src/lib/agentLaunchMode.ts`），运行中依赖真实终端的 Shift+Tab 透传。本工作台没有终端，因此本次先补启动时的能力。

## 2. 目标

- 每次启动 Claude Code Agent 时，可以在启动面板选择权限模式。
- 选择随 `agent.start` 的 args 传到 CLI，启动后即为该模式。
- 非 Claude Agent 不显示、也不接受该参数。
- 默认「跟随 CLI 设置」，不改变现有启动行为。

非目标：

- 不做运行中切换（Shift+Tab、状态栏回读）。
- 不做设置页全局默认值。
- 不接 Codex 的 sandbox / approval 映射。
- 不把选择持久化到磁盘或跨刷新保留。

## 3. 交互

启动面板（`AgentChoices`，欢迎页与「添加 Agent」弹窗共用）中的 Claude Code 选项是一个卡片：上半部分是启动按钮，下半部分是「权限」子行。权限控件只存在于 Claude 卡片内部，Codex / Pi 的卡片不显示、也不接收该参数——避免出现「选了 Claude 权限再点 Codex」这种无法解释的组合。

点击后打开 iOS 分组列表：桌面是锚定触发器的 material popover，手机是带导航栏、grabber 和分组 inset 列表的底部 sheet。每行只有英文模式名和右侧绿色勾选，当前模式的说明放在列表下方一行；危险项使用红色。选择 `bypassPermissions` 时显示 iOS 风格的居中 alert（取消 / 启用），而不是在列表内展开确认条。

| 选项 | 值 | 说明 |
| --- | --- | --- |
| default | `default` | 不添加参数，由 Claude Code 自身配置决定 |
| manual | `manual` | 大多数修改文件、执行命令或访问网络前询问 |
| acceptEdits | `acceptEdits` | 自动接受文件编辑，命令仍按规则询问 |
| plan | `plan` | 只研究并给出计划，不修改源代码 |
| auto | `auto` | 由分类器审查命令，减少询问 |
| dontAsk | `dontAsk` | 不弹出权限询问，仍受规则限制 |
| bypassPermissions | `bypassPermissions` | 跳过所有权限检查，危险 |

模式名与 Claude Code CLI 的 `--permission-mode` 取值一致，不做翻译；说明保持中文。

- 选中即生效，不加「应用」按钮；列表关闭，行内显示新值。
- 选择只影响下一次启动；当前页面会话内保留，刷新回到 `default`。
- 选择 `bypassPermissions` 时先弹出确认（取消 / 使用），确认后行内以危险色显示。
- 点 Agent 启动时把当前选择放进 `POST /api/panels/:id/agents` 请求。

## 4. 数据与接口

新增 `shared/permission-modes.ts`：

- `CLAUDE_PERMISSION_MODES`：模式 id、中文标签、说明、`danger`。
- `isClaudePermissionMode(value)`：白名单校验。
- `permissionModeArgs(kind, mode)`：`claude` 且 mode 非 `default` 时返回 `['--permission-mode', mode]`；其余返回 `[]`。

`POST /api/panels/:id/agents`：

- body 增加 `permissionMode?: string`。
- 校验：只允许 `claude`；值必须在白名单内；`default` 视为不传。
- 参数顺序：`--permission-mode` 在前，`--model` / `--effort` 在后，与官方一致。
- 非法组合返回 400，文案明确。

客户端：

- `AgentChoices` 保存当前选择（组件内 state）。
- 启动请求只带实际选择；`default` 不带字段。

## 5. 安全

- 服务端不信任前端，重复校验 kind 与值。
- `bypassPermissions` 不设为默认，不做持久化；每次选中都要确认。
- 不自动代替用户接受 Claude 首次的危险模式确认弹窗；启动失败按现有错误路径显示。

## 6. 错误处理

- 非 Claude 带 `permissionMode`：400「只有 Claude Code 支持权限模式」。
- 非法值：400「无效的权限模式」。
- Herdr 启动失败：沿用现有 `agent.start` 错误提示，不重试、不假装成功。

## 7. 测试与验收

- 单测：
  - `shared/permission-modes`：参数构造、白名单、`default` 不传参数。
  - `server/app.test.ts`：启动 args 包含 `--permission-mode` 且顺序正确；非法值 400；Codex 携带值 400。
- 组件测试/渲染：选择器仅在 Claude 可用时出现；选项文案与危险项确认。
- 实测：隔离环境启动 `manual` / `acceptEdits` / `plan` / `dontAsk`，检查进程参数与启动成功。
- `bypassPermissions` 单独验证首次启动是否需要额外确认，并记录结果。
- 桌面与手机双端 UI 验收；`npm test`、`npm run check`、构建通过。

## 8. 已知限制

- `auto` 可能因账号、模型或组织设置不可用，CLI 会降级为 manual；本次不回读状态栏，界面显示的是请求值。
- 选择不跨刷新保留，刷新后回到「跟随 CLI 设置」。
