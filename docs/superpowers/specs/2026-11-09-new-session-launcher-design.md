# 新建会话的 Agent / 终端启动器

- 日期：2026-11-09
- 状态：待实施
- 范围：没有 Agent 的 tab 的启动页；创建动线不变

## 1. 问题

点「新建会话」时，服务端先 `tab.create`（`server/app.ts:1358`），Herdr 的新 tab 自带一个 shell pane。终端视角上线后，这个 pane 成为 `TerminalPane`；`resolvePaneSelection`（`src/panes.ts`）在没有 Agent、没有显式选中时回退到 `entries[0]`，于是新 tab 一创建就显示终端，原来的「启动一个 Agent」页永远不出现。

## 2. 目标

- 空会话页同时提供 Agent 与终端，Agent 仍是主路径。
- 选择终端后记住这个 pane，之后回到该 tab 直接显示终端。
- 只有终端 pane 的 tab 不再被自动选中；显式选择仍然生效。

非目标：

- 不做「Agent / 终端」两级选择。
- 不推迟 tab 创建，不修改服务端创建接口。
- 不改变浏览器 pane 的自动回退。

## 3. 交互

- 新建会话动线不变：tab 立即创建，空会话页显示。
- 空会话页：
  - 标题：「启动 Agent，或使用终端。」
  - Agent 行沿用 Claude / Codex / Pi。
  - 一条「或」分隔线之后是「终端」行，说明「直接使用这个会话的 shell，不启动 Agent」。
  - 点终端行 = 选中该 tab 的第一个终端 pane（`choosePane`），立即显示 Ghostty 终端。
- tab 里有 browser pane 但没有 Agent 时，仍显示 browser（维持现状）。
- 「添加 Agent」弹窗不变，不出现终端行。

## 4. 选择规则

`resolvePaneSelection` 的优先级：

1. 显式记住且仍存在的 pane；
2. 记住的 Agent，其次第一个 Agent；
3. 第一个 browser pane；
4. 其余（只有终端 pane 或空 tab）→ `undefined`，显示启动页。

显式选中终端后，`activePaneId` 持久化在面板 UI 偏好里，刷新或重进仍显示终端。

## 5. 数据与接口

无服务端改动。终端选择复用 `PATCH /api/ui`，即 `patchPanelUi({ activePaneId })`。

## 6. 错误处理

- 选择终端只是 UI 选择，不启动进程；失败沿用现有 `updateUi` 错误路径。
- 启动页可见期间终端 pane 消失：`resolvePaneSelection` 返回 `undefined`，回到启动页，不渲染空终端。

## 7. 测试与验收

- `tests/panes.test.ts`：只有终端且无显式选择 → `undefined`；显式终端 → terminal；browser-only 不变；terminal + browser 无 Agent → browser；Agent 优先不变。
- 桌面与手机：新建会话 → 启动页同时出现 Agent 和终端 → 点终端显示终端 → 离开再回来仍显示终端；点 Agent 走原流程。
- `npm test`、`npm run build` 通过。

## 8. 已知限制

- 用 Herdr CLI 在外部创建、且从未在 workbench 里选过终端的纯终端 tab，第一次打开会看到启动页；选一次终端后记住。
