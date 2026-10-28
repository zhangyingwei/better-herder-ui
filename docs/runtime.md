# Herdr 实时数据适配

生产入口为 `server/app.ts`。`HerdrClient` 通过 Herdr Unix JSONL API 通信，`HerdrService` 将真实 Workspace、Tab、Pane 和 Agent 投影为界面对象。早期独立 Native CLI fallback 不再参与生产会话路径。

## 读取与同步

Herdr 协议 22 提供 `session.snapshot`、`agent.read`、`agent.prompt`、`agent.start` 等接口。工作台每 750 ms 刷新真实快照，元数据和消息变化通过 WebSocket 增量推送；重连时发送新的完整快照。事件序号只用于当前工作台连接，不保存事件日志。

消息优先由 `server/transcripts.ts` 按 Herdr 的 `agent_session` 关联读取：Claude 使用精确 cwd 编码目录和 UUID；Codex/Pi 按精确 UUID 或路径查找，并验证原生 header 的 session/cwd。原始日志只读，关联不成立时不寻找「最近一次会话」。内存缓存每次校验 realpath、inode、mtime 和 size，不落盘。

原生记录缺失或无法识别时，读取 `agent.read` 的真实终端内容，界面显示「Herdr 实时终端输出」。终端文字不会被拆成虚构的用户/助手消息。未取得可靠子代理记录时显示空状态。

## 写操作

项目创建对应 `workspace.create`；新建会话对应 `tab.create`；添加 Agent 对应可用 Pane 中的 `agent.start`，必要时使用 `pane.split`，均指定 `focus:false`。已有同类 Agent 只切换到其真实 Pane。

发送调用 `agent.prompt`，停止调用 `agent.send_keys`。模型、推理级别与审批由原生 Agent 管理。请求的幂等标识只留在内存中，提交超时不自动重发。工作台退出只关闭自身 socket 和预览资源，不关闭或停止 Herdr 的 Agent。

关闭项目会调用 `workspace.close`，界面确认明确说明进程终止后果；不删除磁盘文件。不会用 `close_group` 绕过 Herdr 的工作区组保护。

## 持久化边界

`Preferences` 只将布局、选中的 Tab、工具面板等偏好保存为 JSON。草稿保留在内存，保存偏好时明确剔除。生产路径不使用 SQLite，不保存消息、Agent、Run、会话列表或事件副本。旧数据库已封存，不参与读取。

文件接口仍执行允许根目录、真实路径、符号链接和大小验证。Herdr 元数据可展示工作区身份；这不会扩大文件接口的根目录权限。
