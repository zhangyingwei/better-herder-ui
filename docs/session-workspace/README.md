# 会话 = Workspace

> 状态：设计已确认（2026-11-10）；§0 三项 Herdr 契约已验证；实施从 `weeco/session-workspace` worktree 开始。
> 主方案：[plan.md](plan.md) · 审计：[audit.md](audit.md) · 契约：[contract-verification.md](contract-verification.md) · 原型：[../prototypes/session-workspace/](../prototypes/session-workspace/)

## 目标

把工作台的「会话」从 herdr tab 提升为 herdr workspace：

```text
项目 Project（工作台逻辑分组，按 canonical checkout 聚合）
└── 会话 Session = herdr workspace
    └── 对话 Panel = herdr tab（一次对话 / 一个 Agent）
        └── Pane = 手动分屏、浏览器 pane、终端 pane
```

新建会话 = `workspace.create`；新建对话 = `tab.create`；新对话只在自己的 tab root pane 启动 Agent，不再自动 `pane.split`。这样新对话始终拿到整宽 tab，屏幕解析不再因自动分屏被压窄。

## 已确认决策

- **层级**：会话 = workspace；会话内 tab = 对话；一次对话一个 Agent。
- **不自动 split**：新建对话只创建 root shell，不生成额外 pane。
- **不兼容旧 split**：旧的多 Agent split tab 不迁移、不做过渡 UI；研发版本允许旧 tab 功能暂时不完整，后续由独立 split 方案接管。
- **手机端 N1 状态轨**：导航栏下方常驻横向轨道，每张对话卡展示该对话全部分屏；状态不放进 Sheet。
- **分屏头像堆叠**：同一对话的 pane 图标重叠成 facepile；当前分屏在最前，状态点保留；最多 4 个，超出显示 `+N`；点堆叠打开分屏列表（iPad popover / 手机 sheet），列表项 44pt。
- **创建入口**：
  - 桌面 / iPad 横屏：对话导航在侧栏；顶栏 `+` 新建分屏，侧栏会话行 `+` 新建对话；分屏 tab 行只在多于一个 pane 时出现，行内不再有 `+`。
  - iPad 竖屏 / 手机：顶栏 `+` 或轨道末尾「＋ 新建对话」卡；对话卡内 `+` 新建分屏。
- **桌面页面内只保留一层 tab**：对话切换由侧栏第三级承担，页面内 tab 行只展示当前对话的多个分屏；顶栏补充当前对话名。
- **分屏方向固定为左右并排（垂直分隔线）**，`pane.split` 固定向右，不提供方向选择。
- **浏览器分屏不由工作台创建**；菜单只提示由 Agent 打开 terminal-browser。
- **终端分屏**保留在设计中，但需要服务端补一条不启动 Agent 的 `pane.split` 路径；未补前菜单可先隐藏。

## 明确不做

- 不兼容、不迁移旧的多 Agent split tab。
- 不把浏览器 pane 创建能力加进工作台。
- 不做分屏方向选择。
- 不在本次接入 EasyTier/公网入口。
- 不把状态或切换器藏回 Sheet。

## 文档与原型

| 产物 | 说明 |
| --- | --- |
| [plan.md](plan.md) | 完整数据模型、API、关闭/归档/worktree 规则、广播、测试与审计闭环 |
| [audit.md](audit.md) | Codex 对 v1 的只读审计与 P1/P2 问题 |
| [contract-verification.md](contract-verification.md) | 三项 Herdr 原生契约的实测命令、原始返回与结论 |
| [api-contract.md](api-contract.md) | 前端/服务端本轮统一的 Session/Panel/分屏/UI 路由与返回形状 |
| [tab-panes.html](../prototypes/session-workspace/tab-panes.html) | 桌面 A–D 的 tab/pane 展示原型；手机部分已被后续原型取代 |
| [mobile-switcher.html](../prototypes/session-workspace/mobile-switcher.html) | N1 横向状态轨（已选）与 N2 纵向总览（备选） |
| [create-tab-split.html](../prototypes/session-workspace/create-tab-split.html) | 桌面、iPad 横/竖屏、手机的新建对话/分屏与分屏列表；桌面两层 tab 已被单层分屏行取代，创建菜单与移动端仍有效 |

原型说明见 [../prototypes/session-workspace/notes.md](../prototypes/session-workspace/notes.md)。

## Herdr 契约验证（已完成）

2026-11-10 已实测，详见 [contract-verification.md](contract-verification.md)。摘要：

1. `tab.close` 关闭最后一个 tab 会让 **workspace 直接消失**，不补 tab，进程终止；API 必须先拦截并返回 409。
2. `worktree.remove` 只接受**存活且由 worktree.create/open 打开的 linked anchor**；成功会连 anchor 一起关闭，删除 checkout、保留分支；同 checkout 的其他 workspace 必须先关；`workspace.close --group` 不能替代 remove。
3. `already_open:true` 返回完整对象（`root_pane`/`tab`/`workspace`/`worktree`），带 `--label` 会重命名；无元数据 checkout 用 `worktree list` 的 `path`/`branch` + `open_workspace_id` 定位，路径比较用 `checkout_path` realpath。

未验证项：真实 Agent kind 的进程终止、运行中并发写入、`--focus`、信任边界、多个 linked worktree 的 group close 精确范围。实现不得写成已保证。

## 实施工作区

- Worktree：`/Users/zhangyw/.herdr/worktrees/better-herder-ui/weeco-session-workspace`
- Branch：`weeco/session-workspace`
- Herdr workspace：`w25`（团队 pane `w25:p1`）
- Run：`r-1f7812a645d1fe7c`

## 实施阶段

1. **契约验证（已完成）**：三项 Herdr 契约已实测并写入 [contract-verification.md](contract-verification.md)。
2. **共享模型**：`shared/types.ts` 增加 Session、`sessions` 实体、`Panel.sessionId`、`UiState.activeSessionId`/`lastPanels`；不碰 `Agent.sessionId`。
3. **服务端映射**：`herdr-service.ts` 从 workspace → tab → pane 投影 sessions/panels；项目按 canonical checkout 分组；root pane、branch、transcript 读取按 tab 主 Agent。
4. **服务端 API**：`workspace.create`、`tab.create`、`workspace.close`、`tab.close`；worktree/归档/外部关闭清理按 plan §6–§8。
5. **前端层级**：项目 → 会话 → 对话；桌面侧栏承担对话导航，页面内单层分屏 tab 行；新建对话/分屏入口；乐观插入与回滚。
6. **手机/iPad**：N1 状态轨、facepile、`+N`、分屏列表 sheet、创建 sheet；桌面/iPad 横屏 popover；44pt。
7. **验证**：单测、构建、桌面与手机实机检查、契约记录、未验证项清单。

## 验收

- 新建对话不再产生 `pane.split`，新 tab 为整宽。
- 一个 workspace 下可创建多个 tab；关闭 tab 的行为符合 §0 验证结果。
- 同一项目路径的多个 workspace 聚合为一个项目；归档/恢复/关闭不误删。
- N1 状态轨能同时看到所有对话与分屏状态；facepile 状态点可见；`+N` 可展开。
- 桌面/iPad 横屏、iPad 竖屏、手机尺寸均无横向页面溢出，触控目标 44pt。
- `git status --porcelain` 干净（或明确列出未提交项），构建与测试通过。

## 开放项

- ~~三项 Herdr 契约验证结果~~：已完成，见 [contract-verification.md](contract-verification.md)。
- 终端分屏服务端路径是否随本次一起实现。
- 旧 split tab 在新 UI 中如何只读降级（当前决定：不兼容、不补 UI）。
- 合并、保留或删除 worktree 由用户决定。
