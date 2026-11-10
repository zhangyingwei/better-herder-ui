# §0 Herdr 契约验证

> 状态：待验证。验证通过前不进入生产实现。
> 环境要求：隔离的临时目录/workspace，不触碰当前正在使用的会话与 worktree。

## 1. `tab.close` 关闭最后一个 tab

- 目的：确认 workspace 是否保留、是否自动补 tab、Agent 是否被终止。
- 记录：命令、返回 JSON、workspace/pane 前后状态、结论。
- 结论：待填。

## 2. 多 workspace 下的 `worktree.remove`

- 目的：同一 checkout 存在多个 workspace 时，删除需要哪个 workspace_id、是否要求该 workspace 仍存活。
- 记录：创建两个 workspace、关闭其中一个、调用 remove 的返回；保留 linked anchor 的顺序。
- 结论：待填。

## 3. `worktree.open` 的 `already_open`

- 目的：确认返回形状；无 worktree 元数据的 linked checkout 如何可靠定位。
- 记录：重复 open 的返回、linked checkout 的 path/branch/workspace 映射。
- 结论：待填。

## 验收

- 三项均有可复现命令与原始返回。
- 结论能直接回答 plan §6–§8 的关闭、删除、锚点顺序。
- 未验证或反例明确记录，不把推断写成事实。
