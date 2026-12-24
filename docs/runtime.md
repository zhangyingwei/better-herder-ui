# Herdr 实时数据适配

生产入口为 `server/app.ts`。`HerdrClient` 通过 Herdr 的 JSONL API 通信（Unix 为本机 socket，Windows 为 `%APPDATA%\herdr\herdr.sock` 对应的命名管道；地址由 `server/herdr-socket.ts` 的 `resolveHerdrSocketPath` 按 Herdr 的规则解析），`HerdrService` 将真实 Workspace、Tab、Pane 和 Agent 投影为界面对象。使用 `herdr terminal session control` 的子进程通过 `HERDR_SOCKET_PATH` 接收 Herdr 自身约定的路径：Windows 上是裸路径，由 `herdrSocketEnvPath` 去掉 Node 连接所需的 `\\.\pipe\` 前缀（Herdr 会自行加前缀并派生 `-client.sock`）。早期独立 Native CLI fallback 不再参与生产会话路径。

## 读取与同步

Herdr 协议 22 提供 `session.snapshot`、`agent.read`、`agent.prompt`、`agent.start` 等接口。工作台每 750 ms 刷新真实快照，元数据和消息变化通过 WebSocket 增量推送；重连时发送新的完整快照。事件序号只用于当前工作台连接，不保存事件日志。

消息优先由 `server/transcripts.ts` 按 Herdr 的 `agent_session` 关联读取：Claude 使用精确 cwd 编码目录和 UUID；Codex/Pi 按精确 UUID 或路径查找，并验证原生 header 的 session/cwd。原始日志只读，关联不成立时不寻找「最近一次会话」。内存缓存每次校验 realpath、inode、mtime 和 size，不落盘。

原生记录缺失或无法识别时，读取 `agent.read` 的真实终端内容，界面显示「Herdr 实时终端输出」。终端文字不会被拆成虚构的用户/助手消息。新建 Claude/Codex/Pi 尚未生成原生记录、或 Herdr 还没发布 `agent_session`，且不在等待终端交互时，保持空对话，不把启动画面显示为消息；一旦从工作台发送过消息或完成过一轮，Herdr 未提供 `agent_session` 的 Agent 回退真实终端（Codex 目前会走到这里），Pi 的 Herdr 名称未注册（`agent_not_ready`）时改为向 TUI 输入同一段文字。Pi 的首轮目录信任显示为输入区确认卡片，点击「信任此目录」等同在终端菜单选择 Trust，其他选项仍需在 Herdr 中处理，首轮之后的审批等交互仍展示真实终端。

Claude 把每个子代理写在 `<project>/<sessionId>/subagents/agent-<id>.jsonl`，旁边是同名 `.meta.json`（描述、关联的 tool_use、是否完成）。工作台只读取同一会话目录下的这些文件，只在解析出真实消息后把它作为子代理显示在桌面端右栏「子代理」或手机端顶栏头像簇（跟随当前选中的 Agent/标签页）；只有元数据或读取失败时不展示伪内容。子代理文件会随运行追加，缓存戳同时包含子文件的 mtime/size，因此后台子代理的进度无需等父日志变化即可刷新。Codex/Pi 没有统一的子代理记录格式，不推断或复制。

## 写操作

项目创建对应 `workspace.create`；重命名对应 `workspace.rename`，工作台不再保存本地显示名，Herdr 的 workspace label 是所有客户端的唯一名称来源；新建会话对应 `tab.create`；添加 Agent 对应可用 Pane 中的 `agent.start`，必要时使用 `pane.split`，均指定 `focus:false`。每次添加 Agent 都会在当前会话中打开新的 Agent 标签页，已有 Agent 保持不变，可随时切换。启动 Claude Agent 时可选择权限模式，工作台把 `--permission-mode <mode>` 放在其他参数之前传给 `agent.start`；默认不传，由 Claude Code 自身配置决定；非 Claude Agent 拒绝该参数。切换只发生在启动时，不做运行中切换。

MCP 也应在启动时注入，但四类 Agent 的通道不同：Claude 用 `--mcp-config <file>`，Codex 用 `-c mcp_servers...`，Pi 用 `-e <extension>`，OMP 没有启动参数、只能读取项目 `.claude/mcp.json`。工作台当前尚未提供 MCP 入口；实测记录和实现建议见 [MCP 注入实测](implementation/mcp-injection.md)。

发送调用 `agent.prompt`，停止调用 `agent.send_keys`。Herdr 的 `agent.prompt` 成功只表示输入已排队，不表示 Agent 开始了新一轮；因此普通文本消息会带 `wait: { until: ['working', 'blocked'] }` 请求确认，斜杠命令和 Pi 的兜底输入不等待。若返回 `agent_prompt_stalled`，工作台先刷新一次快照，以运行状态或原生会话中的这条消息为准，仍无证据才标记「可能未送达」，绝不自动重发；若读到 Claude 输入框里仍是这条消息的原文，则只补按一次 Enter（绝不重复输入文本），再以原生会话确认，失败才显示「补发/清空」；失败结果不留在幂等缓存里，用户再次发送会重新投递。输入区的模型/思考强度选择会转换成原生 Agent 的 `/model`、`/effort`（Claude）、`/model --reasoning=`（Codex）和 `/thinking`（Pi）命令；只允许本机 CLI 声明的选项，Agent 忙碌时排队到空闲后自动执行。Claude 的原生命令会同时写入其默认配置，Codex 只影响当前会话。当前值优先读原生记录（Claude 的 assistant/命令记录、Codex 的 `turn_context` 或底栏、Pi 的 `model_change`），Herdr 本身不提供模型字段。

输入 `/` 时，工作台按 Agent 所属项目的目录读取只读命令清单：Claude 的内置安全命令、`.claude/commands`、`.claude/skills` 和已启用插件；Pi 的 `.pi/prompts`、`.pi/skills`。只在对话内可完成的命令进入补全；终端命令、对话框命令和 Agent 自带菜单隐藏的命令只保留用于发送校验（需要终端/对话框时直接拒绝并提示去 Herdr）。命令目录按 CLI 与项目缓存 60 秒，发送时用同一份清单判断终端、对话框和危险命令；斜杠命令不能附带文件上下文。Codex 的命令目录尚未接入。审批与信任仍由原生 Agent 管理。请求的幂等标识只留在内存中，提交超时不自动重发。工作台退出只关闭自身 socket 和预览资源，不关闭或停止 Herdr 的 Agent。

关闭项目会调用 `workspace.close`，界面确认明确说明进程终止后果；不删除磁盘文件。不会用 `close_group` 绕过 Herdr 的工作区组保护。若主仓库下面还有已打开的 Worktree，界面会在确认文案里列出数量，并以 `close_group: true` 一起关闭这些工作区；磁盘目录和分支保留。关闭单个 Worktree 工作区只关 Workspace，不删检出。

Worktree 操作直接使用 Herdr 的 `worktree.list`、`worktree.create`、`worktree.open`、`worktree.remove`。创建时工作台只传分支名、基线、可选目录和显示名称；显式指定目录时，目标必须位于 `trustedRoots`（设置页「文件与访问 → 访问目录 → 信任目录」中的信任目录）内，否则返回 409 `trust_required`；不指定目录时交给 Herdr 的默认行为。分支名交给 `git check-ref-format` 校验。`worktree.remove` 会删除磁盘检出，必须二次确认；有未提交改动时要求显式 `force`。项目是否显示 Worktree 入口由 `git -C <path> worktree list` 是否成功决定，不依赖 Herdr 是否已经记录 `workspace.worktree`；后者只用于已有 Worktree 的分组。侧栏按 `repo_key` 分组，不另外保存映射。默认信任主目录，Herdr 默认 `~/.herdr/worktrees` 下的检出自然落在信任范围内。

关闭会话中的 Agent 标签页对应 `pane.close`；界面先确认，运行中的 Agent 会提示进程将被终止。每个会话至少保留一个 Agent，关闭当前激活的 Agent 后自动切到同会话的其他 Agent。待发消息随该 Agent 一并丢弃。

## 持久化边界

`Preferences` 只将布局、选中的 Tab、工具面板等偏好保存为 JSON。草稿保留在内存，保存偏好时明确剔除。生产路径不使用 SQLite，不保存消息、Agent、Run、会话列表或事件副本。旧数据库已封存，不参与读取。

「当前看哪个会话 / 哪个 Agent / 右栏开没开」由每个客户端自己决定：服务端那份 `activePanelId`、`panels[id].activeAgentId` 与右栏字段只作为默认值保存，客户端收到远端 `ui` 事件时不会覆盖本机选择。右栏的展开状态、标签、宽度和选中文件按设备记在 localStorage（`better-herdr:tool-ui`，最多 80 个会话）；浏览器 URL、视口和缩放仍共享，因为它们描述的是服务端那一台浏览器。

## 信任目录与文件访问

`settings.json` 保存 `trustedRoots`（允许创建 Workspace、新建文件夹和显式指定 Worktree 目标目录的根，包含所有子目录）和 `previewRoots`（`previewScope === "roots"` 时允许预览的绝对路径目录），两者互相独立。空数组是合法值，表示没有信任目录或预览目录。旧环境变量 `BETTER_HERDR_ROOTS` 已弃用：首次启动时，对设置文件里尚未保存的 `trustedRoots` / `previewRoots` 字段分别按逗号一次性导入，并打印弃用提示；某个字段一旦保存，就不再被环境变量覆盖。

文件接口区分三种检查：通过项目 id 取已有 Herdr 项目路径时，只做真实路径、符号链接和大小校验，不检查创建信任，已有 Herdr 项目始终可读；新建 Workspace、新建文件夹和显式指定 Worktree 目标目录时，目标必须位于 `trustedRoots` 内，否则返回 409 `trust_required`；`previewScope === "roots"` 的绝对路径预览只检查 `previewRoots`。目录浏览不设访问边界，任何可读绝对目录都可以列出，`/api/directories` 返回的 `roots` 只是位置快捷入口。Herdr 元数据可展示工作区身份；这不会扩大文件接口的目录权限。
