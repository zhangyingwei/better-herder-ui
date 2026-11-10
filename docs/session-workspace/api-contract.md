# 前端/服务端接口约定（2026-11-10）

> 依据 client turn 1 提出的形状，负责人确认如下。与 plan §6 旧的 `/api/projects/:id/sessions` 不一致时，以本文为准；plan 表格后续同步。
> 服务端返回的对象都必须带 `sessionId`/`projectId`，且 `Session.id = herdr workspace_id`、`Panel.id = herdr tab_id`。

## 新建会话

```http
POST /api/sessions
Content-Type: application/json

{ "projectId": "p:…", "path": "/abs/checkout" }
```

- `projectId` 与 `path` 至少一个；两者都有时必须指向同一项目，否则 400/409。
- 服务端调用 `workspace.create`，返回新 workspace 的 root tab。
- 响应：

```ts
{ session: Session; panel?: Panel }
```

- `panel?` 可以省略；前端乐观插入 session，若返回 panel 则同时选中它。
- 不得用 `pane.split` 创建会话；一个会话至少一个 root tab。

## 新建对话

```http
POST /api/sessions/:id/panels
Content-Type: application/json

{}
```

- `tab.create`，只在新 tab 的 root pane 启动 Agent；**不自动 split**。
- 响应：`Panel`（含 `sessionId`、`projectId`）。

## 关闭会话

```http
DELETE /api/sessions/:id
```

- 只关闭该 workspace，不自动升级为关闭整个仓库组。
- 如果该 workspace 是 worktree 源/组，且 Herdr 返回 `workspace_group_close_required`，返回 409，让用户明确选择“关闭会话”还是走 Worktree 删除；不能静默 `close_group`。
- 运行中 Agent 的确认沿用现有 409 + `force` 语义。
- 响应：`{ ok: true }`。

## 关闭对话

```http
DELETE /api/panels/:id
```

- 最后一个 tab：服务端先返回 409（Herdr 实际会删除整个 workspace）；错误文案明确提示关闭会话。
- 运行中 Agent 的确认沿用现有 409 + `force` 语义。
- 响应：`{ ok: true }`。

## 新建分屏

```http
POST /api/panels/:id/agents
Content-Type: application/json

{ "kind": "claude" | "codex" | "pi", "model"?: string, "reasoning"?: string, "permissionMode"?: string, "split"?: boolean }
```

- 沿用现有路径；`split: true` 时才固定 `pane.split` 向右（左右并排），不提供方向参数。
- 不传 `split` 或 `false`：在目标 tab 的 root pane 启动首个 Agent，不 split。新对话启动首个 Agent 用这条路径。
- 新建分屏必须显式带 `split: true`；不要依赖服务端默认 split。
- 响应：`Agent`（服务端可直接返回 Agent 对象；若现有实现返回包了一层，需在本轮统一）。
- 新建对话不得复用这个接口来创建 tab；它是“当前对话再加一个 pane”或“在 root 启动首个 Agent”。

## UI 偏好

```http
PATCH /api/ui
Content-Type: application/json

{
  "activeSessionId"?: string,
  "collapsedSessions"?: string[],
  "lastPanels"?: Record<string, string>,
  "activePanelId"?: string,
  "collapsed"?: string[]
}
```

- `lastPanels` 的键是 **sessionId**，值是 panelId。
- `collapsed` 仍是合成 projectId；`collapsedSessions` 是 workspace id。
- 服务端合并写回，不要求客户端每次发完整 UiState。

## 快照与事件

- `Snapshot.sessions: Session[]`；`Entity` 包含 `'sessions'`。
- 增量 `StateEvent.record` 可以是 `Session`。
- 客户端遇到缺失 `sessions` 时按 `[]` 处理，不自行合成 session。

## 兼容

- 现有 `POST /api/projects/:id/panels` 保留为旧客户端别名，只做 `tab.create`，不做 split；新前端统一走 `/api/sessions/:id/panels`。
- 现有 `POST /api/projects` 仍可用于“新建项目”；它内部的 `workspace.create` 也返回 root tab，后续可复用同一 session 投影。
