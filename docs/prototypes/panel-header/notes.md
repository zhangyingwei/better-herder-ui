# 顶栏元数据优化 · 原型说明

- 日期：2026-11-05
- 原型：`docs/prototypes/panel-header/index.html`（直接双击打开，无网络请求）
- 场景：Worktree 会话顶栏里，分支 chip、`worktree` 徽标、repo 名并排

## 当前问题

1. `worktree` 徽标和 repo 名共享同一个 `project?.worktree?.isLinked` 条件；repo 名存在时，徽标没有新增信息。
2. 分支 chip 的绿（`#e9f1e9 / #d5e3d6 / #3c6849`）和徽标的绿（`#eaf1eb / #d7e3d9 / #4f745b`）只差几个色阶，却是两种不同语义。
3. 三个元素的规格不一致：padding 2px / 1px / 0，圆角 5 / 4 / —，字号 11 / 9 / 10。
4. 绿色 chip 的视觉重量接近甚至超过 14px 的标题。

## 四个方案

| 方案 | 做法 | 适用 |
|---|---|---|
| 当前 | 保持原样，作为对照 | — |
| A 收敛 | 去掉 repo 存在时的 worktree pill；repo 名承担 worktree 信息；绿色只给分支；元数据统一 20px 高、10.5px、6px 圆角 | 推荐，改动最小 |
| B 纯文字 | 去掉所有 pill，只留图标、分支名、repo 名 | 如果分支 chip 不支持点击，避免按钮误导 |
| C 面包屑 | `repo › 分支`，分支仍是绿色 chip | Worktree 多、需要强调仓库归属 |

## 六种状态

- 工作分支 + Worktree（截图场景）
- 主干分支 + Worktree
- 普通项目（非 Worktree）
- 未关联 Git
- 超长分支
- Worktree 但拿不到仓库名

方案 A/B/C 在「拿不到仓库名」时才补一个中性 `worktree` 标记；手机上 repo 名隐藏，也保留这个中性标记，避免信息丢失。

## 交互

- 点击分支名复制完整分支名，出现 toast。
- 分支 chip 有 hover / active / focus-visible。
- 如果最终不支持复制/切换，建议选 B，或去掉 chip 的按钮语义。

## 待确认

- 主干分支在 Worktree 里时，还要不要保留 worktree 标识？
- 分支 chip 是否支持点击复制 / 切换？
- 手机是否接受「纯文字分支 + 中性 worktree 标记」？
- `worktree` 保留英文小写，还是统一成 `Worktree` / 中文「工作区」？
