# §0 Herdr 契约验证

> 状态：**已完成实测**（2026-11-10，herdr 0.9.3）。三项契约均在 `/private/tmp` 的临时 git 仓库与临时 workspace 中验证，未修改生产代码，未触碰 `wY`、`w25` 及任何现有 worktree。
> 说明：所有 workspace 均用 `--no-focus` 创建，避免抢焦点；临时对象已全部关闭/删除，残留目录见文末「清理与残留」。

## 0.1 环境

| 项目 | 值 |
|---|---|
| 时间 | 2026-11-10 17:21–17:25 +08:00 |
| `herdr --version` | `herdr 0.9.3` |
| API protocol / schema | `protocol: 22`，`schema_version: 1` |
| 临时仓库 1 | `/private/tmp/session-workspace-contracts-20261110-1723/repo`（分支 `main`，1 个 commit） |
| 临时仓库 2 | `/private/tmp/swc-list-20261110-1735`（分支 `main`，1 个 commit） |
| 临时 workspace | `w26 w27 w28 w29 w2A w2B w2C w2D w2E w2F w2G w2H w2J w2K w2M w2N w2P w2Q`（全部已不存在） |
| 临时 worktree | `wt1`(contracts-wt-1723)、`wt2`(contracts-wt2-1723)、`wt3`(contracts-wt3-1723)、`wt-x`、`wt-y`（全部已移除） |
| 初始/结束 workspace 列表 | 均为 `wK wY w19 w1K w1M w1N w1Q w1T w1W w1Z w25` |

命令统一用真实 CLI；下文 JSON 保留关键字段，长数组以 `…` 截断。

## 0.2 结论摘要

1. **最后一个 tab 关闭后 workspace 不保留**：`tab.close` 返回 `ok`，但 workspace 随即消失（不自动补 tab），pane 与 pane 内前台进程一并终止。有多个 tab 时只关 tab，workspace 保留。
2. **`worktree.remove` 只接受「由 worktree.create/open 打开、且仍存活」的 linked workspace id**：普通 workspace（即使 cwd 就是该 checkout）报 `not_linked_worktree`；anchor 已关闭则报 `workspace_not_found`。remove 成功后 **该 anchor workspace 自身也被关闭**，checkout 删除，分支保留。多 workspace 共享同一 checkout 时，CLI **不检查也不清理**其他 workspace，需调用方先关闭。
3. **`already_open` 是完整对象**：`already_open: true` 时仍返回现有 `root_pane` / `tab` / `workspace` / `worktree`，没有单独的精简形状；且带 `--label` 时会**重命名现有 workspace**。无元数据的 linked checkout 可靠定位方式是 `worktree list --cwd <仓库内路径>`：用 `path` + `branch` + 是否出现 `open_workspace_id` 判断，再用 `worktree.open --path <绝对路径>` 重开。

---

## 1. 契约 1：`tab.close` 关闭最后一个 tab

### 1.1 目的

确认 workspace 是否保留、是否自动补 tab、Agent/pane 是否被终止。

### 1.2 步骤与原始返回

创建临时 workspace（cwd 为临时 git 仓库根）：

```console
$ herdr workspace create --cwd /private/tmp/session-workspace-contracts-20261110-1723/repo \
    --label contracts-20261110-1723 --no-focus
exit=0
{"result":{"root_pane":{"cwd":"/private/tmp/session-workspace-contracts-20261110-1723/repo",
  "pane_id":"w26:p1","tab_id":"w26:t1","workspace_id":"w26"},
 "tab":{"label":"1","number":1,"pane_count":1,"tab_id":"w26:t1","workspace_id":"w26"},
 "type":"workspace_created",
 "workspace":{"active_tab_id":"w26:t1","label":"contracts-20261110-1723",
  "pane_count":1,"tab_count":1,"workspace_id":"w26"}}}
```

关闭前状态：

```console
$ herdr workspace get w26          # exit=0
{"type":"workspace_info","workspace":{"active_tab_id":"w26:t1",
 "label":"contracts-20261110-1723","pane_count":1,"tab_count":1,"workspace_id":"w26"}}

$ herdr tab list --workspace w26   # exit=0
{"type":"tab_list","tabs":[{"label":"1","number":1,"pane_count":1,
 "tab_id":"w26:t1","workspace_id":"w26"}]}
```

在唯一的 pane 里启动一个可观察的前台进程：

```console
$ herdr pane run w26:p1 sleep 600  # exit=0
$ herdr pane process-info --pane w26:p1   # exit=0
{"process_info":{"foreground_process_group_id":4231,
 "foreground_processes":[{"argv":["sleep","600"],"cmdline":"sleep 600",
  "cwd":"/private/tmp/session-workspace-contracts-20261110-1723/repo",
  "name":"sleep","pid":4231}],
 "pane_id":"w26:p1","shell_pid":2309}}
```

关闭唯一 tab（即最后一个 tab）：

```console
$ herdr tab close w26:t1           # exit=0
{"result":{"type":"ok"}}
```

关闭后状态：

```console
$ herdr workspace get w26          # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w26 not found"}}

$ herdr tab list --workspace w26   # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w26 not found"}}

$ herdr pane process-info --pane w26:p1   # exit=1
{"error":{"code":"pane_not_found","message":"pane not found"}}

$ ps -p 4231 -o pid=,stat=,command=       # exit=1（无输出，进程已不存在）
```

`herdr workspace list` 中也不再有 `w26`。

### 1.3 对照：两个 tab 时只关一个

```console
$ herdr tab create --workspace w27 --cwd <同仓库> --label t2 --no-focus
{"result":{"tab":{"label":"t2","number":2,"tab_id":"w27:t2",...},"type":"tab_created",...}}

$ herdr tab close w27:t1            # exit=0
{"result":{"type":"ok"}}
$ herdr workspace get w27           # exit=0
{"type":"workspace_info","workspace":{"active_tab_id":"w27:t2","tab_count":1,
 "pane_count":1,"workspace_id":"w27"}}

$ herdr tab close w27:t2            # exit=0
{"result":{"type":"ok"}}
$ herdr workspace get w27           # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w27 not found"}}
```

### 1.4 结论

- **workspace 不保留**：最后一个 tab 关闭 = workspace 被删除；没有自动补 tab。
- **进程被终止**：pane 消失，先前的前台进程 `sleep 600`（pid 4231）已不存在。由此可推断同一 pane 内的 Agent 进程也会被终止；本次**未启动真实 Agent kind** 单独复跑（见「未验证项」）。
- **API 语义陷阱**：`tab.close` 对最后一个 tab 仍返回 `ok`，调用方若不先拦截，就会在“关闭对话”时顺带删除整个会话。plan §7.1 的「先返回 409」有原生行为依据。
- **linked worktree anchor 同样如此**：见 §2.4，关闭 linked anchor 的最后一个 tab 后 workspace 消失，checkout 留在磁盘，但此后 `worktree.remove` 无法再执行。

---

## 2. 契约 2：多 workspace 下的 `worktree.remove`

### 2.1 目的

同一 checkout 存在多个 workspace 时，`worktree.remove` 需要哪个 workspace_id、是否要求该 workspace 存活、linked anchor 的删除顺序。

### 2.2 基线：`worktree.create` 与 `worktree.list`

临时仓库 1 中创建 worktree：

```console
$ herdr worktree create --cwd /private/tmp/session-workspace-contracts-20261110-1723/repo \
    --branch contracts-wt-1723 \
    --path /private/tmp/session-workspace-contracts-20261110-1723/wt1 \
    --label contracts-wt-1723 --no-focus
exit=0
{"result":{"type":"worktree_created",
 "workspace":{"label":"contracts-wt-1723","tab_count":1,"workspace_id":"w29",
  "worktree":{"checkout_path":"/private/tmp/session-workspace-contracts-20261110-1723/wt1",
   "is_linked_worktree":true,
   "repo_key":"/private/tmp/session-workspace-contracts-20261110-1723/repo/.git",
   "repo_name":"repo","repo_root":"/private/tmp/session-workspace-contracts-20261110-1723/repo"}},
 "worktree":{"branch":"contracts-wt-1723","is_linked_worktree":true,
  "open_workspace_id":"w29",
  "path":"/private/tmp/session-workspace-contracts-20261110-1723/wt1"}}}

$ herdr worktree list --cwd /private/tmp/session-workspace-contracts-20261110-1723/repo
exit=0
{"result":{"source":{"repo_key":".../repo/.git","source_checkout_path":".../repo",
  "source_workspace_id":"w28"},
 "worktrees":[
  {"branch":"main","open_workspace_id":"w28","path":".../repo"},
  {"branch":"contracts-wt-1723","is_linked_worktree":true,
   "open_workspace_id":"w29","path":".../wt1"}]}}
```

**观察到的副作用**：此时源仓库没有 workspace，`worktree.create --cwd` 自动创建了**源 checkout 的 workspace `w28`**（`is_linked_worktree:false`）加上 linked workspace `w29`，共两个。仓库 2 复现为 `w2E` + `w2F`。若显式传已存在的源 workspace，则不会多建：

```console
$ herdr worktree create --workspace w2K --branch wt-y --path .../swc-list-20261110-1735-wt-y ...
exit=0   # 只新增 linked workspace w2M，复用源 workspace w2K
```

`worktree list` 本身**只读，不创建 workspace**：在全新仓库调用前后 `workspace list` 完全一致，且 `source` 中没有 `source_workspace_id` 键：

```console
$ herdr worktree list --cwd /private/tmp/swc-list-20261110-1735   # exit=0
{"result":{"source":{"repo_key":"/private/tmp/swc-list-20261110-1735/.git",
 "repo_name":"swc-list-20261110-1735","repo_root":"/private/tmp/swc-list-20261110-1735",
 "source_checkout_path":"/private/tmp/swc-list-20261110-1735"},
 "type":"worktree_list","worktrees":[{"branch":"main","is_linked_worktree":false,...}]}}
```

### 2.3 同一 checkout 上的第二个 workspace

用普通 `workspace.create` 在 linked checkout 上再开一个 workspace：

```console
$ herdr workspace create --cwd .../wt1 --label contracts-wt-1723-b --no-focus   # exit=0
{"result":{"workspace":{"label":"contracts-wt-1723-b","workspace_id":"w2A",
 "tab_count":1,"pane_count":1}}}          # 注意：workspace 对象里没有 worktree 字段

$ herdr workspace get w2A                                                        # exit=0
{"type":"workspace_info","workspace":{"workspace_id":"w2A","label":"contracts-wt-1723-b",...}}
                                                                                 # 仍没有 worktree 字段
```

`w2A` 与 anchor `w29` 同 cwd，但**不带工作台 worktree 元数据**。

### 2.4 删除契约实测

**(a) 用无元数据的 workspace id 删除**：

```console
$ herdr worktree remove --workspace w2A    # exit=1
{"error":{"code":"not_linked_worktree",
 "message":"workspace is not a Herdr-managed worktree checkout"}}
```

**(b) 用存活 anchor 删除，且同 checkout 还有另一个 workspace**：

```console
$ herdr worktree remove --workspace w29    # exit=0
{"result":{"forced":false,"path":"/private/tmp/session-workspace-contracts-20261110-1723/wt1",
 "type":"worktree_removed","workspace_id":"w29"}}

$ herdr workspace get w29                  # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w29 not found"}}
$ herdr workspace get w2A                  # exit=0（仍然存活）
{"type":"workspace_info","workspace":{"workspace_id":"w2A","label":"contracts-wt-1723-b",...}}
$ ls -d .../wt1                            # exit=1（checkout 已删除）
```

随后 `herdr pane process-info --pane w2A:p1` 显示 `zsh` 的 cwd 仍指向已删除的 `.../wt1`：

```json
{"process_info":{"foreground_processes":[{"name":"zsh","cwd":".../wt1","pid":11492}],
 "pane_id":"w2A:p1","shell_pid":11492}}
```

即 **remove 不检查、不关闭、不清理同 checkout 的其他 workspace**；调用方必须在 remove 前关闭它们，否则会留下 cwd 失效的孤儿会话。

**(c) 先关闭 anchor，再 remove**：

```console
$ herdr tab close w2B:t1                 # exit=0（w2B 是另一 worktree wt2 的 anchor）
$ herdr workspace get w2B                # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w2B not found"}}

$ herdr worktree list --cwd .../repo     # exit=0
{"result":{"worktrees":[
 {"branch":"main","open_workspace_id":"w28","path":".../repo"},
 {"branch":"contracts-wt2-1723","is_linked_worktree":true,"path":".../wt2"}]}}
# 注意：wt2 条目已没有 open_workspace_id

$ herdr worktree remove --workspace w2B  # exit=1
{"error":{"code":"workspace_not_found","message":"workspace w2B not found"}}
```

`worktree.remove` 只有 `--workspace / --force / --trust-repository`，**没有 `--path`/`--cwd`**；anchor 一旦关闭，CLI 无法直接删除该 checkout，只能先 `worktree.open` 重开 anchor。

**(d) 失败路径：dirty worktree**：

```console
$ touch .../wt3/dirty.txt
$ herdr worktree remove --workspace w2D  # exit=1
{"error":{"code":"dirty_worktree_requires_force",
 "message":"fatal: '.../wt3' contains modified or untracked files, use --force to delete it"}}
# workspace w2D 与 checkout 均保持原样

$ herdr worktree remove --workspace w2D --force   # exit=0
{"result":{"forced":true,"path":".../wt3","type":"worktree_removed","workspace_id":"w2D"}}
```

**(e) 用非 linked / 已关闭 id 删除**：

```console
$ herdr worktree remove --workspace w28  # exit=1（源 checkout 的 workspace）
{"error":{"code":"not_linked_worktree","message":"workspace is not a linked worktree checkout"}}

$ herdr worktree remove --workspace w2D  # exit=1（w2D 已被上次 remove 关闭）
{"error":{"code":"workspace_not_found","message":"workspace w2D not found"}}
```

注意 `not_linked_worktree` 在两种情况下 message 不同：
- 普通 workspace（无 worktree 元数据）：`workspace is not a Herdr-managed worktree checkout`
- 源 checkout 的 workspace（有元数据但非 linked）：`workspace is not a linked worktree checkout`

**(f) 删除后分支保留**：

```console
$ git -C .../repo branch --list
  contracts-wt-1723
+ contracts-wt2-1723
  contracts-wt3-1723
* main
```

`worktree.remove` 只删 checkout 与 anchor workspace，不删 git 分支。

### 2.5 补充：源 workspace 的关闭保护

当仓库仍有打开的 linked worktree 时，关闭**源 checkout workspace** 的最后 tab 会被原生拦截：

```console
$ herdr tab close w2K:t1          # exit=1（w2K 为源 checkout workspace，w2M 为其 linked worktree）
{"error":{"code":"confirmation_required",
 "message":"closing this tab would close a worktree group"}}

$ herdr workspace close w2K       # exit=1
{"error":{"code":"workspace_group_close_required",
 "message":"workspace has linked worktree workspaces; use --group (close_group=true in the API) to close the group"}}

$ herdr workspace close w2K --group   # exit=0（help 未列出 --group，但可执行）
{"result":{"type":"ok"}}
```

`--group` 关闭了 `w2K`、`w2M` 两个 workspace，但 **checkout `wt-y` 仍留在磁盘**；`worktree list` 中该条目失去 `open_workspace_id`。之后要删除 checkout 只能重新 `worktree.open` 建 anchor。API schema 中 `WorkspaceCloseParams.close_group` 为 boolean。

### 2.6 结论

| 问题 | 实测答案 |
|---|---|
| 需要哪个 workspace_id | 必须是 **由 `worktree.create` / `worktree.open` 打开、带 linked worktree 元数据的 workspace**（`worktree list` 的 `open_workspace_id`）。普通 `workspace.create` 即使 cwd 相同也不可用。 |
| 是否要求该 workspace 仍存活 | **是**。anchor 被关闭后 `workspace_not_found`，且 CLI 无按路径删除的入口。 |
| remove 对 anchor 的影响 | **remove 成功会同时关闭 anchor workspace**，删除 checkout，保留分支。 |
| 多 workspace 共享 checkout 的顺序 | **先关闭其他 workspace，再用 anchor remove**。CLI 不会替调用方检查/清理；先关 anchor 会让删除永久失败（直到重开）。 |
| 删除失败时 | dirty 会返回 `dirty_worktree_requires_force`，anchor 与 checkout 均保留；不会误删会话。 |
| 源 workspace 关闭 | 有 linked worktree 存活时，`tab.close` / `workspace.close` 被原生阻止；`workspace.close --group` 可关闭整组 workspace，但不删 checkout。 |

---

## 3. 契约 3：`worktree.open` 的 `already_open`

### 3.1 目的

确认重复 open 的返回形状；无 worktree 元数据的 linked checkout 如何可靠定位。

### 3.2 第一次打开（anchor 已被关闭的 checkout）

```console
$ herdr worktree open --cwd .../repo --path .../wt2 \
    --label contracts-wt2-1723-reopen --no-focus
exit=0
{"result":{"already_open":false,
 "root_pane":{"pane_id":"w2C:p1","tab_id":"w2C:t1","workspace_id":"w2C",
  "cwd":".../wt2","focused":false,...},
 "tab":{"label":"1","tab_id":"w2C:t1","workspace_id":"w2C",...},
 "type":"worktree_opened",
 "workspace":{"active_tab_id":"w2C:t1","label":"contracts-wt2-1723-reopen",
  "workspace_id":"w2C","worktree":{"checkout_path":".../wt2","is_linked_worktree":true,...}},
 "worktree":{"branch":"contracts-wt2-1723","open_workspace_id":"w2C","path":".../wt2",...}}}
```

### 3.3 第二次打开同一 worktree

```console
$ herdr worktree open --cwd .../repo --path .../wt2 \
    --label contracts-wt2-1723-reopen2 --no-focus
exit=0
{"result":{"already_open":true,
 "root_pane":{"pane_id":"w2C:p1","tab_id":"w2C:t1","workspace_id":"w2C",
  "cwd":".../wt2","focused":false,...},
 "tab":{"label":"1","tab_id":"w2C:t1","workspace_id":"w2C",...},
 "type":"worktree_opened",
 "workspace":{"active_tab_id":"w2C:t1","label":"contracts-wt2-1723-reopen2",
  "workspace_id":"w2C","worktree":{...}},
 "worktree":{"branch":"contracts-wt2-1723","open_workspace_id":"w2C","path":".../wt2",...}}}

$ herdr workspace get w2C        # exit=0
{"type":"workspace_info","workspace":{"label":"contracts-wt2-1723-reopen2",
 "workspace_id":"w2C",...}}
```

结论：

- `already_open:true` 时返回**与首次完全相同的字段集合**（`root_pane`/`tab`/`workspace`/`worktree`/`type`），只是布尔为 true；没有 `workspace_created`/`worktree_opened` 以外的精简形状。
- 返回的是**现有对象的真实 id**（`pane_id`、`tab_id`、`workspace_id` 都与已打开对象一致），可直接用于聚焦。
- **副作用：`--label` 会重命名已存在的 workspace**。第二次调用传了不同的 label，`workspace get` 显示 label 已变成 `...-reopen2`。若只想聚焦，已有 session 的调用不应传新 label。
- 用 `--branch`（不传 `--path`）重复打开同样返回 `already_open:true`，指向同一个 `w2C`。

### 3.4 无 worktree 元数据的 linked checkout 定位

构造方式：直接用 `git worktree add` 创建 linked checkout（Herdr 未参与），不为其打开 workspace。

```console
$ git -C .../repo worktree add .../wt3 -b contracts-wt3-1723   # exit=0
$ herdr worktree list --cwd .../repo                            # exit=0
{"result":{"worktrees":[
 {"branch":"main","open_workspace_id":"w28","path":".../repo"},
 {"branch":"contracts-wt2-1723","open_workspace_id":"w2C","path":".../wt2"},
 {"branch":"contracts-wt3-1723","is_linked_worktree":true,
  "path":".../wt3"}]}}                    # 没有 open_workspace_id 键
```

可靠定位方式：

1. `herdr worktree list --cwd <仓库内任意路径>`（源 checkout 或 linked checkout 都可以；在 linked checkout 内调用同样解析到同一仓库）。
2. 用 `path` 找到 checkout；`branch` 用于校验；**条目中是否出现 `open_workspace_id`** 表示 Herdr 是否已有 workspace 打开它。
3. 需要打开时用 `worktree.open --cwd <仓库内路径> --path <checkout 绝对路径>`：
   - 若确实未打开：`already_open:false`，新建 anchor workspace（`w2D`）。
   - 再次调用：`already_open:true`，返回同一 anchor。
4. `worktree list` 在非 git 目录下明确失败：

```console
$ herdr worktree list --cwd /private/tmp/session-workspace-contracts-20261110-1723
exit=1
{"error":{"code":"not_git_worktree",
 "message":"Herdr worktree actions require a path inside a Git work tree"}}
```

其它定位相关观察：

- `worktree open --cwd <checkout>` **不带 `--path`/`--branch`** 会直接 usage error（exit=2）：
  `usage: herdr worktree open [--workspace ID | --cwd PATH] (--path PATH | --branch NAME) ...`
- 路径别名会被识别为同一 checkout：用 `/tmp/...` 调 `--path` 返回 `already_open:true`；返回的 `worktree.checkout_path` 规范化为 `/private/tmp/...`。但同次响应里 `worktree.repo_root` 仍回显输入侧的 `/tmp/...`（非 canonical），所以**路径相等比较必须用 `checkout_path` 的 realpath，不能依赖 `repo_root` 字符串**。
- `worktree open` / `create` 使用 `--cwd` 且源 checkout 没有 workspace 时，会**自动创建源 workspace**（仓库 2 中为 `w2N` + linked `w2P`）。如果工作台希望自己控制会话数量，应传 `--workspace <已存在的源 workspace id>`，此时只新增 linked workspace（`w2K` + `w2M`）。

### 3.5 结论

- `already_open` 形状 = 完整 `worktree_opened` 结果 + `already_open:true`，包含现有 `root_pane`/`tab`/`workspace`/`worktree`。
- `already_open:true` 时 `--label` 会改现有 workspace 名，调用方必须避免无意义地传 label。
- 无元数据 linked checkout 的可靠定位 = `worktree list` 的 `path`/`branch` + `open_workspace_id` 是否存在；打开用 `worktree.open --path` 绝对路径。不要用 `repo_root` 做字符串相等判断。

---

## 4. 对 plan §6–§8 的直接影响

### §7.1 最后一个 tab

- **确认**：关闭最后一个 tab 会删除 workspace 并终止进程，`tab.close` 仍返回 `ok`。因此“关闭对话”必须在服务端先判断 `tab_count == 1` 并返回 409（或要求显式确认），否则一次普通关对话会连会话一起删除。
- linked worktree 的 anchor 更敏感：关掉最后一个 tab 后 checkout 还在，但 `worktree.remove` 只能报 `workspace_not_found`。这也是必须拦截 last-tab 关闭的理由。

### §7.3 Worktree 删除顺序

实测支持的顺序（与 plan 的 1–5 步一致，且补充两点）：

1. 从 `worktree list` 确定 linked anchor（`open_workspace_id`，对应 workspace 带 `is_linked_worktree:true` 元数据）。
2. 关闭同一 checkout 下**除 anchor 外**的 session workspace（`w2A` 之类）；不关闭会留下 cwd 已删除的孤儿会话，remove 不会代劳。
3. 用 anchor id 调 `worktree.remove`：成功会删除 checkout 并**自动关闭 anchor 自身**，分支保留。
4. 删除失败（如 `dirty_worktree_requires_force`）时 anchor 与 checkout 都保留，应先向用户报告，再决定是否 `--force`；不要在此之前关闭 anchor。
5. **不要用 `workspace.close --group` 代替删除**：它只关闭整组 workspace，不删 checkout，而且会毁掉所有 anchor，导致之后 `worktree.remove` 变成 `workspace_not_found`（需先 `worktree.open` 重建）。
6. 若 anchor 已丢失但 checkout 还在，可 `worktree.open --path` 重建 anchor 后再 remove；注意 `--cwd` 形式还可能顺带创建源 workspace。

### §6.1 关闭策略

- `tab.close` 的 last-tab 行为是原生硬约束；关闭 Agent 不再有“保留一个”的必要，因为 tab 本身可以没有 Agent。
- `workspace.close` 在源 workspace 上会因 linked worktree 存在而返回 `workspace_group_close_required`；`--group` 可关闭整组 workspace，但不删 checkout。项目删除与项目关闭必须区分：
  - 只关闭会话：`workspace.close`；
  - 删 worktree：先关 sibling，再 anchor remove；
  - 关整组：`close_group`（schema 字段 `close_group`，CLI 隐藏参数 `--group`），不能与逐个 `workspace.close` 混用，否则重复关闭。
- 新增错误码需要映射到 API 返回：`confirmation_required`、`workspace_group_close_required`、`dirty_worktree_requires_force`、`not_linked_worktree`（两种 message）、`workspace_not_found`、`not_git_worktree`、`pane_not_found`。

### §6.2 anchorWorkspace

- **只读接口确认安全**：`worktree list` 在无 workspace 的仓库上不会创建 workspace（调用前后 `workspace list` 完全一致）。
- **隐式创建发生在 create/open**：`worktree.create` / `worktree.open` 只传 `--cwd` 时，若源 checkout 没有 workspace，会额外创建一个源 workspace；传 `--workspace <源 workspace id>` 则复用、不额外创建。服务端做显式创建时应传已确定的 session id，避免投影里突然多出一个会话。
- 源 checkout workspace 的 `worktree` 元数据可能不在 create 响应中，而 `workspace get` 后续才有（`w2K` 案例）；linked checkout 上普通 `workspace.create` 的 workspace **始终没有** worktree 元数据（`w2A`）。因此 anchor 判定必须读 `worktree list` / `workspace get` 的实时结果，不能缓存 create 响应。

### §8 外部变化

- 外部关闭最后一个 tab 在快照层表现为 **workspace 直接消失**（不是保留空 workspace），消失对象清理逻辑可以按 workspace 粒度处理。
- linked anchor 被外部关闭后，`worktree list` 中对应条目保留 `path`/`branch` 但失去 `open_workspace_id`，可作为“checkout 存在、无可用删除 anchor”的稳定信号；删除前必须重开 anchor。

---

## 5. 未验证项

- **真实 Agent 进程终止**：只验证了 pane 内 `sleep 600` 前台进程随 pane 终止；没有启动 `claude`/`codex` 等真实 Agent kind。结论“Agent 被终止”是基于 pane/workspace 销毁的推断。
- **`--focus` 行为**：所有临时对象均用 `--no-focus`，未验证聚焦时的额外副作用。
- **信任边界**：本次全程没有使用 `--trust-repository`，临时仓库也没有触发信任拦截；因此未验证不受信任仓库时的错误形状。真实项目删除 worktree 是否需要 `--trust-repository` 未知。
- **并发/进行中进程**：未验证 checkpoint 仍有写入、Agent 正在运行时 remove/close 的行为（只验证了空闲 shell 的孤儿 cwd）。
- **`is_prunable` / checkout 被手工删除**：未构造“checkout 目录已消失但 git 仍有 worktree 记录”的场景。
- **`confirmation_required` 的确认入口**：CLI `tab.close` 无确认参数；只确认了该错误会阻止关闭，未验证 UI/API 侧如何确认。
- **`workspace.close --group` 的精确影响集合**：只观察了“源 workspace + 一个 linked workspace”的组；未验证存在多个 linked worktree、以及组内有运行中 Agent 时的行为。
- **远端/多机**：未验证 `--remote` / `--machine` 下这些契约是否一致。
- **`worktree.remove` 对 checkout 内文件权限/锁文件**：只验证了 dirty 与 clean 两种。

## 6. 清理与残留

- 所有临时 workspace 已关闭：结束状态 `workspace list` = 初始 11 个（`wK wY w19 w1K w1M w1N w1Q w1T w1W w1Z w25`）。
- 所有临时 worktree 已移除：`worktree list` 只剩各临时仓库的 `main`；任务前的主仓库 `worktree list`（`better-herder-ui` + `weeco-session-workspace`）未被改动。
- 临时目录仍留在磁盘：
  - `/private/tmp/session-workspace-contracts-20261110-1723`
  - `/private/tmp/swc-list-20261110-1735`
  删除命令被 weeco guard 拦截（`destructive target outside the run directory`），因此未清空；它们只是普通 git 目录，与 Herdr 状态无关联。
- 生产代码与主仓库未改动；`git status --porcelain` 仅显示本交付文档。
