# 会话 = Workspace 改造方案 v2（Codex 审计后修订）

> 目标：把工作台的「会话」从 herdr tab 提升为 herdr workspace；会话内的 tab 对应 workspace 的 tab，一次对话一个 tab，默认不再自动分屏。
>
> 直接动机：分屏把 pane 压到 15–30 列后，屏幕解析（问答菜单、Claude 输入框、审批文本）开始失真或 fail closed。每 tab 只放一个 Agent 后，tab 恢复整宽，解析器回到稳定输入。
>
> v2 修订依据：Codex 只读审计（`main@1f54f84`）。审计结论：模型方向可行；原方案 P1 集中在删除顺序、身份字段冲突、归档恢复、外部关闭清理、路径来源、关闭规则、增量广播。本版逐条修正，并在 §18 给出审计问题闭环表。

> **状态（2026-11-10）**：设计与原型已由用户确认；实施从 `weeco/session-workspace` worktree 开始。原型见 `../prototypes/session-workspace/`；开工前先完成 §0 的三项 Herdr 契约验证。

---

## 0. Herdr 契约验证（已完成）

2026-11-10 已在 `herdr 0.9.3` 的隔离临时仓库/workspace 中实测，完整命令与原始返回见 [contract-verification.md](contract-verification.md)。三项结论：

1. `tab.close` 关闭**最后一个 tab** 后：workspace **直接消失**，不自动补 tab，pane 与前台进程一并终止；`tab.close` 仍返回 `ok`。因此服务端必须在关闭对话前拦截最后一个 tab 并返回 409。
2. `worktree.remove` 只接受 **由 `worktree.create`/`worktree.open` 打开、仍存活的 linked workspace**；普通 `workspace.create`（即使 cwd 相同）报 `not_linked_worktree`，anchor 已关闭报 `workspace_not_found`。remove 成功会**同时关闭 anchor 自身**、删除 checkout、保留分支。同 checkout 的其他 workspace 必须先关闭，CLI 不代劳。
3. `worktree.open` 的 `already_open:true` 仍返回**完整对象**（`root_pane`/`tab`/`workspace`/`worktree`），没有精简形状；带 `--label` 会重命名现有 workspace。无元数据的 linked checkout 用 `worktree list` 的 `path`/`branch` + 是否存在 `open_workspace_id` 定位；路径相等比较用 `checkout_path` 的 realpath，不用 `repo_root` 字符串。

额外确认：`worktree list` 只读、不隐式创建 workspace；`worktree.create/open` 只传 `--cwd` 且源 checkout 没有 workspace 时，会额外创建源 workspace，服务端应传 `--workspace <已有源 workspace id>`。`workspace.close --group` 只关整组、不删 checkout，且会毁掉 anchor，不能替代 `worktree.remove`。

未验证项：真实 Agent kind 的进程终止、运行中并发写入、`--focus`、信任边界、多个 linked worktree 的 group close 精确范围。实现不得把这些写成已保证。

---

## 1. 目标模型

```
项目 Project（工作台逻辑分组，按 canonical checkout 聚合）
└── 会话 Session = herdr workspace
    └── 对话 Panel = herdr tab（一次对话 / 一个 Agent）
        └── Pane = 手动分屏、浏览器 pane、终端 pane
```

不变量：

1. 新建会话 = `workspace.create`。
2. 新建对话 = `tab.create`。
3. **新建对话**只在它自己的 tab root pane 启动 Agent；不再自动 `pane.split`。
4. 一个 tab 一个对话/Agent。**旧的多 Agent split tab 不做兼容、不做迁移**，交给后续独立的 split 处理方案；本方案不新增任何多 Agent 单 tab 的 UI 或数据逻辑。
5. 关闭会话 = `workspace.close`；关闭对话 = `tab.close`。
6. 屏幕解析器继续 fail closed；手动分屏、浏览器 pane 造成的窄屏仍按只读降级处理，后续 split 方案接管。

### 0.1 遗留 split 的边界

- 本方案**完全不支持**旧的多 pane/多 Agent tab：不兼容、不迁移、不做过渡 UI、不补兼容测试。
- 这是研发版本，允许旧 tab 在这套改造后功能不完整；随后立即由独立的 split 方案接管。
- 后续 split 方案的设计方向：**tab 仍然是对话单元；一个 tab 内的多个 split pane 作为该 tab 的子视图，在 tab 标签/标签栏内展示和切换**，不拆成多个对话。
- 投影规则：一个 tab 投影成一个对话，主 Agent 取 `activeAgentId`（仍在该 tab 内时），否则取 pane 顺序的第一个顶层 Agent；同一 tab 的其余 Agent 本次不进入对话 UI，但**数据继续保留在快照里**，供后续 tab 内切换使用。
- 新流程只保证：**新建对话不会产生 split，因此新对话的屏幕始终是整宽 tab。**

---

## 2. 数据模型（shared/types.ts）

```ts
export interface Session {
  id: string;              // herdr workspace_id
  projectId: string;       // 合成 project id
  title: string;           // workspace label，fallback 项目名/「新会话」
  branch: string;
  createdAt: string;
  updatedAt: string;
}

export interface Panel {
  id: string;              // herdr tab_id，保持不变
  sessionId: string;       // herdr workspace_id
  projectId: string;       // 合成 project id
  title: string;
  branch: string;
  createdAt: string;
  updatedAt: string;
}
```

**注意：不要复用 `Agent.sessionId`。** 它现在保存原生 CLI 会话身份（`shared/types.ts:55`、`herdr-service.ts:524`），后台任务账本依赖它区分“同一个 pane 换了原生对话”（`herdr-service.ts:245`）。需要 workspace 关联时使用 `Panel.sessionId`；确需在 Agent 上直接访问，新增 `workspaceId`，含义明确。

其余：

- `Snapshot` 增加 `sessions: Session[]`；`Entity` 增加 `'sessions'`。
- `StateEvent.record` 联合类型增加 `Session`（`shared/types.ts:122`）。
- `UiState`：
  - `activeSessionId?: string`（可由 active Panel 推导，见 §10.3）；
  - `lastPanels` 键从 projectId 改为 sessionId（workspace id 不变，旧数据天然兼容）；
  - `collapsedSessions: string[]`；
  - `collapsed` 继续存 projectId（合成 id，需要迁移）。
- `ArchivedProject`：保留 `sessions: number` 兼容旧记录；新增按 checkout 分组的会话信息，见 §7.2。

---

## 3. 项目身份与分组（审计 P1-5 / P2-10）

### 3.1 Project id

```
id = 'p:' + sha256(canonicalCheckoutPath).slice(0, 16)
```

- 只对**稳定路径**生成哈希。
- 无法确定路径的 workspace 使用 `u:<workspace_id>` 作为独立项目：可见、只读，不参与文件/Worktree 操作，**不要哈希空路径**。
- `realpath` 失败按对象降级：该项目保留但标记不可用，不能让整轮 refresh 进入 offline（`herdr-service.ts:819`）。

### 3.2 稳定路径来源

`workspacePath()` 当前在没有 worktree 元数据时取第一个 tab 的 pane 路径（`herdr-service.ts:332`）；关闭第一个 tab 会导致同一个 workspace 换 project id。修订：

1. 优先使用 herdr `workspace.worktree.checkout_path`。
2. 其次使用本进程内**按 workspace_id 固定的首次观测路径**（`Map<workspace_id, path>`）；只在拿到更强的 worktree 元数据时更新。
3. 仍无路径：`u:<workspace_id>` 独立项目。
4. 该缓存随 workspace 关闭清理；进程重启后重新观测是可接受的。

### 3.3 repoKey canonicalization

- `git rev-parse --git-common-dir` 可能返回相对 `.git`；必须使用绝对化参数或相对 cwd 解析后再 `realpath`。
- 只用它推导 **UI 分组键**；不要直接与 herdr 的 `repo_key` 做字符串精确匹配，除非两边都规范化。
- 分组键应使用 canonical repo root（`worktree.repo_root`），不是 checkout 路径。
- 修复 `groupProjects` 的重复 key：同仓库根目录和子目录分别成为项目时，`mainByRepo` 会覆盖前项，两个 group 会得到相同 key（已由 Codex 复现）。规则：
  - 同 repo 只保留一个 main，选 `repo_root` 对应的主项目；
  - 其余主项目使用 `project:<id>`，避免 key 冲突；
  - worktree 子项挂在 main 下。

---

## 4. 原语映射与 root pane 契约（审计 P2-8）

| 工作台操作 | herdr 调用 |
|---|---|
| 新建项目 / 新建会话 | `workspace.create({cwd, label, focus:false})` |
| 新建对话 | `tab.create({workspace_id, cwd, focus:false})` |
| 启动 Agent | `agent.start({pane_id: rootPaneOf(tab), ...})` |
| 关闭对话 / 会话 | `tab.close` / `workspace.close` |
| 聚焦/重命名 | `tab.focus` / `tab.rename` / `workspace.focus` / `workspace.rename` |
| Worktree | `worktree.*({workspace_id: anchorWorkspace(project)})` |

### 4.1 root pane 识别

- `HerdrTab` 类型目前没有 `root_pane_id`（`herdr-service.ts:16`）。需要补：
  - 从创建响应记录：`workspace.create` / `tab.create` 的 `root_pane` 或 `pane` 字段（fixture 两种形状都存在，`app.test.ts:102/204`）；
  - 对已存在的 tab：按原生 pane 顺序取该 tab 的第一个 pane；
  - 缓存 `Map<tab_id, root_pane_id>`，tab 关闭时清理。
- 启动 Agent 的规则：
  1. 新对话：只使用该 tab 的 root pane；
  2. root pane 被非 Agent 进程占用：409，提示「当前对话的终端已被占用，请新建对话」；
  3. **不为旧 tab / 外部 tab 复用空闲 shell**，也不为它们做兼容分支；需要新 Agent 就新建对话。旧多 Agent tab 按 §0.1 只投影主 Agent，其余部分交给后续 split 方案。
- 创建响应的 `pane` / `root_pane` 统一归一化，避免两套形状。

### 4.2 顶栏「添加 Agent」

现有入口向当前 Panel 请求启动（`App.tsx:1107`）。一个 tab 一个 Agent 后，该入口改为「新建对话」：`tab.create` → 在新 tab 的 root pane `agent.start`。不要保留“找到任意空 shell 就启动”的默认行为。

---

## 5. 服务端投影（server/herdr-service.ts）

- `projects`：按 canonical checkout 分组，一个路径一个 Project；`name = basename(path)`。
- `sessions`：每个 native workspace 一条，`title = label || 项目名`，`branch` 按 workspace checkout 计算（复用 30s 缓存）。
- `panels`：每个 native tab 一条，增加 `sessionId`、`projectId`；`dedupeTitles` 按 session 作用域；`branchFor` fallback 用 session checkout。
- `agents`：投影不变；**不写 `Agent.sessionId`**，需要时用 `Panel.sessionId`。
- `browserPanes` / `terminalPanes` / `paneOrder`：不变（panelId 仍是 tab_id）。
- `projectForTransport` / `resetSnapshot`：带 `sessions`。
- `source.workspaces()` 与 `GET /api/workspaces` 继续返回**原生长 workspace**，不要偷偷改成聚合 project（`herdr-service.ts:835`）。

---

## 6. API 变更（server/app.ts）

| 现有 | 新语义 |
|---|---|
| `POST /api/projects` | 路径已有 workspace：返回 project + 最近 session + 其 panel；否则 `workspace.create` |
| `POST /api/projects/:id/panels` | 保留旧别名，只 `tab.create`；新前端不再用它新建会话 |
| — | `POST /api/sessions`（新建会话/workspace；body `{projectId,path}`；返回 `{session,panel?}`，见 [api-contract.md](api-contract.md)） |
| — | `POST /api/sessions/:id/panels`（新建对话/tab） |
| `DELETE /api/panels/:id` | 关闭对话；最后一个 tab 的行为按 §7.1 |
| `PATCH /api/panels/:id` | **新增**：`tab.rename`（对话重命名） |
| `POST /api/panels/:id/focus` | 不变（tab.focus） |
| — | `DELETE /api/sessions/:id`（workspace.close） |
| — | `POST /api/sessions/:id/focus`（workspace.focus） |
| — | `PATCH /api/sessions/:id`（workspace.rename） |
| `PATCH /api/projects/:id` | 移除项目重命名；项目名由路径派生 |
| `POST /api/panels/:id/agents` | 按 §4.1；新对话流程不 split |
| `DELETE /api/projects/:id` | 按 §7.1 统一关闭策略 |
| 归档/恢复 | 按 §7.2 |
| Worktree 路由 | 按 §7.3，`anchorWorkspace` 不隐式创建 |
| 文件/下载/站点路由 | 不变；`project(id)` 解析路径，未知路径项目返回 409 |

### 6.1 关闭策略统一（审计 P1-6）

所有关闭入口先计算**实际影响集合**，再检查运行状态/保留规则，执行后按成功关闭的对象清理：

- 关闭对话：`tab.close`；最后一个 tab 必须先返回 409（见 §7.1，契约已确认会删 workspace）。
- 关闭 Agent：**删除旧的「每个 Panel 至少保留一个 Agent」规则**（一个 tab 一个 Agent 后会阻止关闭）；改为允许关闭最后一个 Agent，但保留 tab。
- 关闭 pane：保留现有语义；如果关闭的是 root pane，后续启动 Agent 需要新 tab。
- 关闭会话：只关闭该 workspace，**不得自动升级为关闭整个仓库组**。源 workspace 有 linked worktree 时，`workspace.close` 会返回 `workspace_group_close_required`；这时不能偷偷改成 group close，必须让用户确认“关闭整组”或走 worktree 删除。
- 关闭项目：先确定组内所有 session + worktree；只有用户明确选择“关闭整组”时才用 `close_group`，且**不要**再逐个 `workspace.close` 同一批对象。`close_group` 不删除 checkout，也会让 linked anchor 失效，因此不能当作 worktree 删除。
- 错误码映射：`confirmation_required`、`workspace_group_close_required`、`dirty_worktree_requires_force`、`not_linked_worktree`（两种 message）、`workspace_not_found`、`not_git_worktree`、`pane_not_found` 都要转成明确 API 错误，不能吞掉。
- 所有路径都要清理：浏览器 session、browserTickets、terminal controller/mirror/tickets、pending、agent config。不能只复用 `closePanels()`（它不清理 terminal controller/mirror/tickets，`app.ts:1241`）；需要与单 pane 路由的清理逻辑（`app.ts:1663`）合并。

### 6.2 anchorWorkspace（审计 P2-9）

- 只选择存活 workspace；**不隐式创建**。
- 只读接口（如 `worktree.list`）没有 anchor 时返回空/明确结果，不能因为列表读取产生 workspace（契约已确认 `worktree list` 只读）。
- `POST /sessions`、恢复补建等显式创建操作负责建 workspace，并复用现有的路径/信任校验（`trust.ts:6`、`app.ts:1276`）。
- `worktree.create/open` 已确定源 workspace 时必须传 `--workspace <id>`，避免只传 `--cwd` 时 Herdr 额外创建源 checkout workspace。
- `already_open:true` 返回完整对象；已有 session 的 open 不要传新 `--label`，否则会重命名现有 workspace。
- “有 project 无 session”在正常投影中不应出现；只可能出现在关闭过程中的瞬时状态，需要明确返回 404/409。

---

## 7. 关闭、归档、Worktree

### 7.1 关闭对话与会话

- 关闭对话：`tab.close`。
- **最后一个 tab（契约已确认）**：`tab.close` 会让 workspace 直接消失、进程终止；API 必须先在 `tab_count == 1` 时返回 409，提示「这是会话的最后一个对话，请关闭会话」。linked worktree anchor 更要拦截，因为 anchor 消失后 `worktree.remove` 只能报 `workspace_not_found`。
- 关闭会话：`workspace.close`；确认框列出该 workspace 下所有对话与运行中 Agent。源 workspace 有 linked worktree 时，原生会返回 `workspace_group_close_required`；不要自动升级为 group close，先让用户选择关闭会话还是关闭整组。
- 关闭整组：只有用户明确选择时才 `close_group`；它不删除 checkout，也不保留 anchor。

### 7.2 归档恢复（审计 P1-3）

- 归档仍然只写偏好，不动 herdr。
- **正常恢复**：项目仍存活时只移除归档记录，**零 `workspace.create`、零 `worktree.open`**（现有测试 `app.test.ts:3467` 必须保持通过）。
- **补建**：仅当项目中存在已消失的会话时，才逐个创建；与正常恢复分开，明确提示“会新建空会话，不恢复原 Agent 对话”。
- 记录结构：
  - 旧记录 `sessions: number` 继续兼容；
  - 新记录按 checkout 分组：`{ path, sessions: string[] }[]`，worktree 下也能表达多个会话；
  - `ArchivedWorktree` 不足以表达多会话，需要扩展。
- 恢复多个空 workspace 不等于恢复原有 Agent 对话，文案要写清楚。
- `App.tsx:111` 的 `archiveMeta` 需要适配新的数量字段。
- 补建失败、重名标题、重试策略要明确；不能部分成功却显示完全恢复。

### 7.3 Worktree（审计 P1-1）

- `worktree.open` 返回的 workspace 是一个 session；`already_open` 时直接复用返回的现有 `root_pane`/`tab`/`workspace`，不重复创建；不要给已有 session 传新 `--label`，否则会重命名 workspace。
- 同一 worktree 下再建会话：`workspace.create(cwd = worktree checkout)`；分组靠路径 + canonical repoKey（§3.3）。
- **`worktree.remove` 的顺序（契约已确认）**：
  1. 从 `worktree list` 找到 linked anchor：`open_workspace_id` 存在，且对应 workspace 带 `is_linked_worktree:true`；只读接口不会创建 workspace。
  2. 关闭同一 checkout 下**除 anchor 之外**的 session workspace；不关闭会留下 cwd 已删除的孤儿会话，remove 不会代劳。
  3. 用 anchor 的 workspace_id 调 `worktree.remove`；成功会删除 checkout、保留分支，并**自动关闭 anchor 自身**。
  4. 删除成功后再清理 anchor 的本地状态。
  5. 删除失败（如 `dirty_worktree_requires_force`）时 anchor 与 checkout 都保留；先报告用户，再决定是否 `--force`，不要提前关闭 anchor。
  6. 不要用 `workspace.close --group` 代替删除：它不删 checkout，还会毁掉 anchor；anchor 已丢失但 checkout 仍在时，先 `worktree.open --path` 重建 anchor 再删除。
- 现有接口以 linked workspace id 删除（`app.ts:1345`），测试要求目标 workspace 仍存在且有元数据（`app.test.ts:166`），因此本顺序是硬约束。

---

## 8. 外部变化与关闭清理（审计 P1-4）

外部 herdr 操作（用户在原生端关闭 tab/pane/workspace、移动 pane）必须闭环：

1. `source.read()` 成功拿到快照后，扫出消失的 workspace/tab/pane：
   - 清理 `pending` 中对应 agent 的队列（或标记失败，不能静默保留）；
   - 清理 `browserTickets`、浏览器 session、terminal controller/mirror/tickets；
   - 清理 `agentConfig`、`panelUi`、`lastPanels`、`activeSessionId` 等失效引用。
2. **投递前校验原生会话身份**：pane id 会被复用（`herdr-service.ts:455` 已有注释）；队列消息不能只按 agentId 投递，必须比对原生 session identity，避免投给新对话。
3. 跨 workspace 移动 tab/pane 时，使用返回的新 id（Herdr 会重新分配 workspace-qualified id），旧缓存必须失效。
4. 这些清理逻辑要覆盖“工作台发起”和“外部发起”两条路径，不能只覆盖前者。
5. 契约已确认：外部关闭最后一个 tab 时 workspace **直接消失**（不会留下空 workspace），可按 workspace 粒度清理；linked anchor 被外部关闭后，`worktree list` 条目仍保留 `path`/`branch` 但失去 `open_workspace_id`，删除前必须用 `worktree.open --path` 重建 anchor。

---

## 9. 偏好与迁移

- `initial()` 增加 `activeSessionId`、`collapsedSessions`。
- `lastPanels`：旧键 workspace id = 新 session id，天然兼容；需要改的是所有读写调用点（见 §10.3）。
- `collapsed`：旧键 workspace id → 新合成 project id，一次性迁移：
  - 首次 refresh 后建立 `workspace_id -> project_id` 映射；
  - 重写 `collapsed`，去重；
  - 未知键保留但无效；
  - 迁移要幂等，重启后不重复改写。
- `archivedProjects`：见 §7.2。
- `activePanelId` 继续存在；`activeSessionId` 可由 active Panel 推导时，优先推导，减少两个字段失配（见 §10.3）。

---

## 10. 前端改造

### 10.1 侧栏层级

- `projectGroups` 保留：主项目 + worktree。
- 项目下渲染 session 行；session 下渲染 conversation 行。
- 会话行：标题、分支、运行/等待、未读、时间。
- 对话行：标题、状态、未读；桌面的对话切换只走侧栏，页面内不再重复一层对话 tab。
- 页面内只在多于一个 pane 时显示分屏 tab 行；顶栏 `+` 新建分屏，侧栏会话行 `+` 新建对话；顶栏 meta 行补充当前对话名。
- `newSession(projectId)`、`newPanel(sessionId)`；选中 Agent 后走“新建对话 → 启动”。
- `collapsed` 控制项目；`collapsedSessions` 控制会话。
- 项目菜单去掉重命名；新增会话重命名。
- 关闭确认文案按实际影响集合生成。

### 10.2 移动端

- 新增 `mobileOpenSession`；导航：项目 → 会话 → 对话。
- `mobile-pane.ts` 的初始视图、返回路径、手势返回要覆盖新增层级。
- 新建会话/对话入口放在会话行与对话列表末尾。

### 10.3 选择与跳转（审计 P2-11）

`selection.ts` **不能保持不变**：

- `siblingPanelId` 现在按 projectId 分组（`selection.ts:27`）；改为**同 session 优先**，再回退项目。
- 通知/注意事项跳转独立写 `lastPanels[projectId]`（`App.tsx:889`）；改为 `lastPanels[sessionId]`。
- 服务端派生旧键（`app.ts:1568`）同步改。
- 刷新回退只修复 `activePanelId`（`herdr-service.ts:808`），需要同时修复 `activeSessionId` 或改为推导。
- 建议：存在 active Panel 时，session 由 `panel.sessionId` 推导，不额外存一个容易失配的字段；只有“无 active Panel 时的最近 session”才需要单独规则。

### 10.4 Pane/Agent 切换（审计 P2-12，按“不兼容旧 split”修订）

- 本方案**不给旧 split 留过渡 UI**：不保留多 Agent 单 tab 的切换、不为它写迁移、不为它补测试。
- 后续 split 方案的设计方向是：tab 内多个 pane 作为子视图，在 tab 标签/标签栏内展示和切换。因此本次**保留 `activeAgentId`、`activePaneId` 和 tab 内全部 pane 的投影数据**，避免后续二次迁移；但本次不实现切换 UI。
- 手机端分屏与对话切换已定为「顶栏分屏头像 + 手风琴对话标签」（§19.1）：分屏状态不再挤占轨道宽度，轨道只负责对话切换；研发版本允许这段时间旧的多 pane 切换功能不完整。
- 新对话只有一个 Agent，新建流程不依赖任何多 pane 切换组件。
- 新建对话、新建分屏的入口与固定方向见 §19.2：分屏固定左右并排（垂直分隔线），不提供方向选择。
- “单 pane 恒为 120×40”只能作为实测环境结论，不能写成产品保证。

### 10.5 状态与乐观更新

- `state.ts` 增加 `sessions` 实体；新增 `addSession`、`addPanel(sessionId)`。
- 新建会话返回后立即插入 session + root panel；新建对话立即插入 panel 并选中。
- 乐观插入必须与后续 upsert/reset/remove 一致，不能只测重复插入（`state.test.ts:294`）。

---

## 11. 广播与事件（审计 P1-7）

- `broadcast` 的实体名单是写死的（`app.ts:2587`），必须加入 `sessions`。
- `StateEvent.record` 联合类型加入 `Session`。
- 客户端 reducer 支持 `upsert` / `remove` / reset。
- 测试：session 创建、重命名、关闭在**其他客户端**和**外部 herdr 操作**下的增量同步；事件重放与全量快照一致。

---

## 12. 解析稳定性收益与残余风险

收益（新建对话不自动 split）：

- 每个新 tab 只有一个 Agent，布局独立；
- 问答选项不换行/不截断；
- Claude 输入框上下边线可见；
- 审批对话框高度足够；
- 提示行、IDE pill 不因窄屏换行被误判。

残余风险（均由后续 split 方案处理，本方案只保留 fail closed）：

1. 用户手动分屏 → 窄 pane；解析器 fail closed。
2. terminal-browser 自己 split → 同一 tab 出现兄弟 pane，Agent 变窄。工作台无法阻止；可加 UI 提示，不要自动 `pane.move`（移动后 id 变化）。
3. 外部 herdr 操作。
4. 原生终端尺寸本身可变，“整宽”不是固定值。

---

## 13. 风险与待验证项

1. §0 三项原生契约。
2. 无 worktree 元数据的 workspace 路径稳定性（§3.2）。
3. 路径别名/符号链接导致同一 checkouts 生成不同 project id。
4. 归档补建的失败/重试/重名策略。
5. 项目重命名移除后的用户命名路径（只能重命名会话）。
6. 外部关闭与 id 复用的清理完整性（§8）。
7. 关闭最后一个 tab / 最后一个 pane / 最后一个 workspace 的交互分支。
8. 旧多 Agent split tab 只投影主 Agent，其余 Agent 在 split 方案落地前不可操作；这是研发版本明确接受的空窗，新对话不受影响。
9. 两个服务实例的偏好写入竞争（现有问题）。

---

## 14. 实施步骤

1. **契约验证**：§0 三项，在隔离 herdr 环境记录返回形状与错误码。
2. **类型与投影**：Session、Panel.sessionId、Snapshot/Entity/StateEvent；herdr-service 分组、稳定路径缓存、repoKey canonicalization。
3. **API**：sessions 路由、关闭策略、anchor、worktree 顺序、归档恢复、panel rename。
4. **清理**：外部变化扫描、pending/tickets/terminal 清理、投递前身份校验。
5. **偏好迁移**：UiState 字段、collapsed 迁移、归档记录扩展。
6. **前端**：三级侧栏、移动端、selection/跳转、广播 reducer、乐观插入。
7. **测试与文档**：mock fixture、集成测试、`docs/runtime.md`、全量测试与双端手工验收。

---

## 15. 测试矩阵（含审计补充）

服务端集成（mock herdr）：

- 新建项目 / 会话 / 对话的 id 关系与调用次数（`workspace.create` / `tab.create`）。
- **root 被占用但存在空兄弟 pane**：新流程仍不 split，返回 409。
- 旧多 Agent split tab：不做兼容断言、不做迁移测试；只确认投影按 §0.1 取主 Agent，新流程不会创建新的 split。
- 快照仍保留 tab 内全部 agent/browser/terminal pane 与 `activeAgentId`/`activePaneId`，供后续 tab 内切换复用。
- 根 pane 顺序不同、浏览器 pane 占用、启动结果不确定。
- 原生最后 pane / 最后 tab / 最后 workspace；group close 实际范围（mock 目前未模拟原生规则，`app.test.ts:153`）。
- 外部关闭后 id 复用；pending 消息与 tickets 清理；跨 workspace 移动 tab（`herdr-service.test.ts:527`）。
- 重复 `worktree.open` / `already_open` 响应形状；无 metadata 的 linked checkout。
- 正常恢复零原生调用（`app.test.ts:3467`）；第二个 session 创建失败后重试；worktree 多 session；部分失败报告。
- session 增删改名的增量广播、重放与 reset 一致性（`app.test.ts:695`）。
- 首 tab 关闭、缺失路径、路径别名；折叠迁移去重、未知键、重启幂等（`preferences.test.ts:42`）。
- 选择：同 session 邻居、通知跳转、多设备本地选择（`selection.test.ts:28`）。
- 乐观插入后接真实 upsert/reset/remove；新增路由 404/错误归属（`state.test.ts:294`）。

前端/手工：

- 桌面三级展开/折叠、新建/切换/关闭。
- 手机四级导航与返回。
- 每个新对话 tab 的实际宽度（用 `herdr pane layout` 验证）。
- 审批卡、问答菜单、输入框草稿检测。
- Worktree 行下多会话。
- 两个客户端同时在线时的 session 增量同步。

---

## 16. 影响面

| 文件 | 改动 |
|---|---|
| `shared/types.ts` | Session；Panel.sessionId；Snapshot/Entity/StateEvent；UiState；ArchivedProject |
| `server/herdr-service.ts` | 项目分组、稳定路径缓存、sessions、panels.sessionId、广播数据 |
| `server/app.ts` | 路由、关闭策略、anchor、worktree 顺序、归档、清理、广播名单、UI 校验 |
| `server/preferences.ts` | 新字段、collapsed 迁移、归档记录 |
| `src/App.tsx` | 三级侧栏、移动端、菜单、新建/关闭、通知跳转 |
| `src/state.ts` | sessions 实体、乐观插入 |
| `src/worktree.ts` | groupProjects key 唯一性、sessionBranch |
| `src/unread.ts` | session 级聚合（project 级可直接沿用 Panel.projectId） |
| `src/selection.ts` | 同 session 优先的邻居选择 |
| `src/components/Conversation.tsx` | 会话/对话层级；移除多 Agent 切换依赖 |
| `src/components/AgentSwitcher.tsx` | 本方案不实现切换 UI；组件由后续 split 方案重做，保留 `activeAgentId`/`activePaneId` 数据 |
| `src/mobile-pane.ts` | 新增会话层 |
| `server/app.test.ts` / `herdr-service.test.ts` / `tests/*` | fixture、断言、反例 |
| `docs/runtime.md` | 新映射 |

---

## 17. 更小的替代方案（审计建议，保留为决策项）

**保留 Project=workspace，每次新增 Agent 时 `tab.create`，并只在新 tab 的 root pane 启动。**

- 现成路径：`/api/projects/:id/panels` 已经调用 `tab.create`（`app.ts:1374`）。
- 解决：新对话不再被自动分屏压窄。
- 避免：合成 project id、归档多会话、worktree anchor、额外导航层级、外部关闭清理的扩展面。
- 不提供：同一项目下多个独立 workspace 会话。
- 如果“多 workspace 会话”是明确产品需求，完整方案的结构成本有价值；如果主要动机仍是解析稳定性，应先按审计建议验证小方案。

---

## 18. 审计问题闭环

| # | 审计问题 | 本版处理 |
|---|---|---|
| P1-1 | worktree.remove 前关闭所有 workspace 会失去删除目标 | §7.3 改为保留 linked anchor，先关其他 session，再 remove，再清理 |
| P1-2 | `Agent.sessionId` 已被原生会话身份占用 | §2 禁止复用；用 `Panel.sessionId` 或新增 `workspaceId` |
| P1-3 | 归档恢复混淆“取消隐藏”和“重建” | §7.2 正常恢复零创建；补建独立；记录按 checkout 分组 |
| P1-4 | 外部关闭清理与 pending 投递身份 | §8 增加消失对象扫描、tickets/terminal 清理、投递前身份校验 |
| P1-5 | workspacePath 不稳定、未知路径 | §3.2 固定首次观测路径、`u:<id>` 降级、realpath 失败按对象降级 |
| P1-6 | 关闭入口、close_group、保留规则 | §6.1 统一关闭策略；删除旧“至少保留一个 Agent”；禁止 session 关闭升级为 group |
| P1-7 | WebSocket 增量实体名单漏 sessions | §11 广播名单、StateEvent、reducer、重放测试 |
| P2-8 | root pane 契约与“添加 Agent”入口 | §4.1/4.2 补 root pane 缓存、创建响应归一化、入口改新建对话 |
| P2-9 | anchor 隐式创建 workspace | §6.2 只选存活；只读接口不创建；显式创建复用信任校验 |
| P2-10 | repoKey 混用与 group key 重复 | §3.3 canonical repo root、绝对化 git-common-dir、group key 唯一 |
| P2-11 | selection.ts 与 lastPanels 调用点 | §10.3 同 session 邻居、通知跳转、服务端派生、推导 activeSession |
| P2-12 | 移除 AgentSwitcher、旧 split 兼容 | 完全不做兼容：§0.1/§10.4 不保留过渡 UI、不迁移、不补兼容测试；§19 明确 split 后续在 tab 标签内展示/切换，本次保留 `activeAgentId`/`activePaneId` 数据 |

---

## 19. 后续 split 方案：tab 内展示与切换（不在本次实施）

设计方向（用户确认）：

- 会话内的 tab 仍然是对话单元。
- 一个 tab 里的多个 split pane（Agent / 浏览器 / 终端）作为该 tab 的**子视图**，在 tab 标签/标签栏内展示和切换，而不是拆成多个对话、也不是多个 Panel。
- 本次改造必须为它留好数据基础，但**不实现切换 UI**。

对本次改造的约束：

1. `Panel` 仍对应 tab；split pane 不产生新的 `Panel`。
2. 快照继续投影 tab 内所有 agent / browserPane / terminalPane 和 `paneOrder`。
3. **保留 `activeAgentId`、`activePaneId`**，不要因为“一个 tab 一个 Agent”把字段删掉；后续 tab 内切换直接复用。
4. `AgentSwitcher` 的数据依赖（agents/browserPanes/terminalPanes 按 panelId 聚合）保留；组件本身由后续方案重做。
5. tab 标签栏需要为“一个 tab 多个子视图”预留视觉/交互位置（数量、图标、切换手势），本次只记录约束，不实现。
6. 本次投影只把主 Agent 暴露为对话内容；其余 pane 仍在快照中，但暂不展示。

解析边界（重要）：

- tab 标签切换只改变工作台**显示**哪个 pane，不改变 herdr 里 pane 的实际列宽。
- 屏幕解析读的是真实 pane 尺寸，所以“tab 内切换”本身不能解决 split pane 的窄屏解析问题；它解决的是“工作台如何查看多个 pane”。
- 后续 split 方案需要单独决定：
  - 选中 pane 时用 `pane.zoom` 临时放大（会改变用户布局，需谨慎）；
  - 或接受窄屏时 fail closed；
  - 或改用不依赖可视宽度的读取方式（目前 herdr 没有）。
- 本次方案的保证仅限：**新建对话不产生 split，因此新对话的解析输入是整宽 tab。**

### 19.1 手机端（已定）：顶栏分屏头像 + 手风琴对话标签

- 导航栏标题是**会话名**，副行显示「对话数 · 分屏数 · 等待数」；右侧依次是**分屏头像堆叠**、⋯（对话操作）和工具面板。
- **分屏头像堆叠**展示当前对话的全部分屏：当前分屏在最前并带强调描边；每个头像内是 Agent 类型标记（Claude/Codex/Pi），左下角是状态点：绿=运行/未读，琥珀=等待回答，红=出错，灰=空闲。头像重叠 9pt，最多显示 3 个，超出显示 `+N`。
- 点整排头像打开分屏 sheet（iPad 竖屏 popover）：列出全部分屏（44pt，行内显示头像、名称、类型与状态），当前项打勾；sheet 内保留「新建分屏」。单个头像不作为独立点击目标，避免 24–28pt 小目标误触。
- 只有 1 个分屏时仍显示该头像，空对话显示虚线 `+`，作为新建分屏的固定入口。
- 导航栏下方是 44px 的**对话标签轨**（方角）：当前对话宽 168pt（iPad 竖屏 190pt）并显示单行标题（超长省略）。**默认平铺**：横向放得下时其余标签也显示标题（100pt，iPad 128pt）；只有放不下时才合并成手风琴，其余标签收成 54pt 窄卡（iPad 58pt），只显示 Agent 标记与状态点，相邻重叠 10pt。标签仍可横向滚动，当前标签自动进入视野。
- 点标签切对话，内容 120ms 淡入；活动标签宽度 220ms 展开/收起，强调线属于标签底部随盒子一起伸缩；折叠标签标题立即隐藏，展开标签在宽度够用时（130ms 后）淡入，避免中途出现截断文字；在对话区左右滑也可切换相邻对话（左缘 24px 留给返回手势，输入框、代码块/表格横向滚动和标签轨不触发）。右端固定 44pt 的 ＋ 用于新建对话。状态**不放进 Sheet**。
- 原型：`../prototypes/session-workspace/mobile-top-tabs.html`。

### 19.2 创建入口（已定）

**新建对话（tab）**

- 桌面 / iPad 横屏：对话导航在侧栏；侧栏会话行 `+` 新建对话。点击立即 `tab.create`，选中新 tab，显示 Agent 选择页。
- iPad 竖屏 / 手机：对话标签轨右端的 ＋。
- 新对话只创建 root shell，不自动 `pane.split`。

**新建分屏（split）**

- 桌面 / iPad 横屏：顶栏 `+` → popover，选择 Agent（Claude/Codex/Pi）或终端。分屏 tab 行只在多于一个 pane 时出现，行内不再放 `+`。
- iPad 竖屏 / 手机：顶栏分屏头像堆叠 → iPad popover / 手机 sheet →「新建分屏」；只给当前对话新建，成功后自动切到新分屏。
- 方向固定为**左右分屏（垂直分隔线）**，`pane.split` 固定向右，**不提供方向选择**。
- 浏览器不在工作台创建；菜单只提示“由 Agent 打开 terminal-browser”。
- 新建后乐观插入，失败回滚。当前对话已有 3 个分屏时提示变窄；超过 3 个时顶栏头像先折叠为 `+N`。
- 现有 `POST /api/panels/:id/agents` 的“总是 `pane.split` 向右”只作为分屏路径使用；新建对话必须走 `tab.create`，不能再复用该入口。

**iPad**

- 959px 断点：横向走桌面布局，纵向走手机布局（顶栏分屏头像 + 手风琴对话标签）。
- 触控目标 44pt；`+` 常显，不依赖 hover；iPad 用锚定 popover，手机用底部 sheet；长按关闭。

原型：`../prototypes/session-workspace/create-tab-split.html`。

## 20. 结论

- §0 三项 Herdr 契约已于 2026-11-10 实测完成（[contract-verification.md](contract-verification.md)），可以进入实现；关键约束是 last-tab 必拦、worktree 删除用存活 anchor 且先关 sibling、`already_open` 复用完整对象。
- 本版已修正审计的全部 P1；P2 纳入实现清单。
- 旧的多 Agent split tab 完全不支持、不迁移、不做过渡 UI；split 由后续独立方案接管。本方案只保证新建对话不产生 split。
- 若产品目标只是“新对话不再被压窄”，§17 的小方案成本更低；若明确需要“同项目多个独立 workspace 会话”，按本方案执行。
