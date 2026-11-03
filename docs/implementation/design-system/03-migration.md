# 阶段 3–5：业务迁移、移动端收敛与收口计划

> 状态：draft，未执行任何仓库改动。
> 事实基线：`/Users/zhangyw/Developer/better-herder-ui`，分支 `fix/worktree-capability-probe`。写作期间工作区的未提交改动（侧栏宽度等）已被提交为 `ab188c5`；本文行号按该提交后的工作区核对。实施前仍需 `git log -1` 与 `git diff` 复核，后续提交可能让行号漂移。
> 依赖说明：阶段 1（`drafts/01-tokens.md`）与阶段 2（`drafts/02-primitives.md`）在写作时尚未产出。本文按 `tasks/shared-context.md` 已固定的原语名单与命名约定给出接口假设；若 02 的最终 API 不同，以 02 为准，只需要调整调用写法，不改变本计划的顺序与验收边界。

---

## 0. 结论与范围

### 0.1 结论

1. 阶段 3 可以拆成 **6 个彼此独立、可单独回滚的 PR**（3.1–3.6），全部遵守“先等价迁移、像素不变”的原则：只替换弹层/按钮/开关/选择控件/状态视图的**外壳与语义**，不改业务状态机、网络请求、草稿/滚动/运行逻辑。
2. 最高风险集中在 **共享 `Modal`（App.tsx:90-148）** 与 **Conversation 的输入区弹层**（Conversation.tsx:966-1046、1703-1712）。这两处同时牵动 history 栈、焦点陷阱、键盘、安全区与大量 Playwright 断言：`Modal` 必须最后做（PR 3.6），Conversation 在 PR 3.4 做但需同样谨慎；原语必须支持 className 透传。
3. 阶段 4 的重复 959 事实源 **共 4 个文件、9 处 JS/TS 定义**（App 2、Conversation 4、PwaPrompts 2、NotificationSettings 1），与共享上下文列出的位置一致；另有 `src/pwa.ts:261` 的 `display-mode` 查询与 `Conversation.tsx:87` 的 reduced-motion 查询属于同类“媒体查询事实源”问题。CSS 中 959/960 分布在 12 个文件，**CSS 无法共享 JS 常量**，只能用规范 + 检查脚本收敛，不能承诺“单一运行时事实源”。
4. 阶段 5 的 `draft-flight.ts` 已确认零引用（工作区 grep 为空），但其历史 commit 曾接入发送动画；删除前必须再做全分支检查。`LiveBrowser` 的 `mobile` 参数确认未使用，但测试 fixture 与模板字符串各有一处传参，必须同步清理，否则 `npm run check` 失败。
5. 30 个组件文件全部有归属（29 个 `.tsx` + `draft-flight.ts`），另加 `src/App.tsx`。没有遗漏的 UI 文件。

### 0.2 范围

- 覆盖：`src/App.tsx`、`src/components/*`（30 个文件）、`src/styles.css`、`src/components/*.css`（12 个）、`docs/mobile.md`、`tests/*`。
- 不覆盖：服务端 `server/`、`shared/` 类型与协议、`src/api.ts` 等数据层；不新增依赖、不引入 Tailwind/CSS-in-JS、不发布 npm 包。
- 不在本阶段做：视觉值统一（颜色/圆角/阴影/字号归并属于阶段 1，视觉统一在阶段 1 的“第二批”完成）；业务组件搬家；交互行为改版。

### 0.3 迁移硬性原则（所有 PR 共用）

1. **等价优先**：PR 内不改视觉值、不改文案、不改业务事件；唯一允许的变化是 DOM 语义更标准（role/aria）与弹层外壳复用。
2. **className 透传**：所有原语必须接受 `className`、`data-*`、`role`、`aria-*`、`style`，并在最外层原样渲染。原因：`tests/conversation.test.ts` 等 E2E 直接依赖 `.cv-action-sheet`、`.cv-sheet-layer`、`.cv-picker-sheet`、`.cv-config-pop` 等类名（见 1.2.8）。
3. **旧 CSS 分两步删**：先在新原语外层保留旧类名并让旧 CSS 继续生效；同一 PR 内确认该模块最后一个调用点迁移完后，再删旧类。删除必须与迁移在同一个可回滚 PR 内，但不混入视觉调整。
4. **一个弹层一个 history entry**：`useHistoryDismiss` 只能由 `Overlay`/`Sheet`/`FullscreenPage`/`Popover` 内部调用一次；迁移时必须删除业务组件里的同名调用（例如 PermissionPicker.tsx:22、ConfigPicker.tsx:72、SubagentSwitcher.tsx:41），否则返回要按两次。
5. **不改 props**：业务组件的对外 props 保持不变；仅阶段 5 删除已确认未使用的 `LiveBrowser.mobile`。`Modal` 的 props 也保持不变，只换内部实现，避免 9 个调用点同时改动。
6. **每个 PR 独立绿灯**：`npm run check`、`npm test`、`npm run build` 全部通过；不依赖后续 PR 才能编译。
7. **先取证再改**：每个 PR 开始前保存桌面 1440×900 与手机 390×844 的“改前”截图，结束时同尺寸“改后”截图并排审阅；像素等价是人工验收项，不是自动断言。

---

## 1. 逐业务组件迁移表

### 1.1 总表

风险：低 = 只换图标/按钮外壳；中 = 换弹层但无嵌套；高 = 牵动 history/焦点/键盘/手势或多个弹层。

| # | 文件 | 当前自建 UI（行号） | 迁移到 | 旧 CSS 处理 | props 变化 | 风险 | 改动量 |
|---|---|---|---|---|---|---|---|
| 1 | `src/App.tsx` | `Modal` 90-148；`Glyph` 51-63；项目菜单 1238-1254；`SessionRow` 1438-1470；`AgentChoices` 1472-1487；工具抽屉 1412；对话框 1417-1433；设置入口 1259-1261、1389-1394 | `Overlay`/`Sheet`/`AlertDialog`/`FullscreenPage`/`Popover`、`Icon`、`Button`、`IconButton`、`ListRow`、`StateView` | `.modal-*`、`.menu-scrim`、`.project-menu`、`.action-sheet-*`、`.panel-item/.panel-row/.panel-swipe-*`、`.agent-choices` 逐步收口；`.workbench/.sidebar/.topbar` 业务布局保留 | 不变（`Modal` 签名不变） | 高 | 约 300–380 行 |
| 2 | `components/AgentMark.tsx` | 品牌 mark 5-24 | 不迁移（品牌资源） | 无 | 不变 | 低 | 0–5 行 |
| 3 | `components/AgentSwitcher.tsx` | 卡片 88-119；长按 51-85；关闭菜单 portal 120-129 | `Sheet`（action sheet）、`Button`；卡片保留业务 | `.agent-rail/.agent-card*` 保留；`.project-menu.action-sheet-*` 删除 | 不变 | 中 | 约 30 行 |
| 4 | `components/AttentionBanner.tsx` | 单人行 21-32；多人列表 34-51 | `ListRow`、`Icon`、`Button` | `.attention-*` 保留（业务状态样式） | 不变 | 低 | 约 10 行 |
| 5 | `components/BackgroundTasks.tsx` | 任务行 91-103；详情 78-88；状态 9-11 | `ListRow`、`StateView`、`Icon`、`Button` | `.bg-task-*` 保留 | 不变 | 低 | 约 20 行 |
| 6 | `components/ConfigPicker.tsx` | 模型 radio 162-177；思考强度分段 178-190；桌面 popover 200-205；手机 sheet 206-218；图标 54-62 | `Popover`、`Sheet`、`SegmentedControl`、`ListRow`、`Icon`、`Button` | `.cv-config-pop/.cv-config-sheet/.cv-config-grabber/.cv-sheet-*` 由原语替代后删；`.cv-config-*` 业务样式保留或改名 | 不变 | 中 | 约 80 行 |
| 7 | `components/Conversation.tsx` | `Icon` 89-112；发送状态 267-315；Composer 输入区 504-1053；斜杠/文件 popup 966-999；附件 action sheet 1026-1046；发送失败 action sheet 1703-1712 | `Popover`、`Sheet`、`FullscreenPage`、`AlertDialog`、`Icon`、`Button`、`IconButton` | `.cv-composer-popup/.cv-sheet-layer/.cv-action-sheet/.cv-picker-sheet/.cv-send-menu` 外壳删；`.cv-popup-*` 内容保留；`.cv-queue/.cv-capsule/.cv-rail` 等业务 CSS 不动 | 不变 | 高 | 约 120–160 行 |
| 8 | `components/EmptyState.tsx` | glyphs 6-14；组件 21-46；`PanelLoading` 49-51 | `StateView`（内部实现），保留 `EmptyState`/`PanelLoading` 导出 | `.empty-state*` 可保留为兼容类，最终由 `state-view*` 取代 | 不变 | 低 | 约 40 行（含内部重写） |
| 9 | `components/FileViewer.tsx` | 模式切换 264-271；工具按钮 272-273；图片缩放 pill 309-315 | `SegmentedControl`、`IconButton`、`IconButton` 组、`StateView` | `.file-viewer-modes/.file-viewer-button/.file-viewer-pill` 外壳收口；diff/代码视图保留 | 不变 | 中高 | 约 50 行 |
| 10 | `components/InputSettings.tsx` | 开关行 10-24 | `Switch` + `ListRow` | `.settings-switch*`（若无其他使用者则删） | 不变 | 低 | 约 15 行 |
| 11 | `components/LiveBrowser.tsx` | 地址栏 640-646；导航按钮 647-670；原生 select 654-669；文件选择 dialog 673-679；页面弹窗 684-698 | `IconButton`、`Field`、`AlertDialog`、`StateView`、`Icon` | `.tools-browser-*` 外壳收口；canvas/键盘/远程协议保留 | 阶段 5 删除 `mobile` | 高 | 约 60–90 行 |
| 12 | `components/ModelIcon.tsx` | provider 品牌 SVG 5-75 | 不迁移（品牌资源） | 无 | 不变 | 低 | 0 |
| 13 | `components/Notices.tsx` | glyph 19-31；卡片 41-69；堆栈 72-86；`InlineNotice` 89-98 | `Icon`、`Button`；通知栈保留业务 | `.notice-*` 保留 | 不变 | 低 | 约 20 行 |
| 14 | `components/NotificationSettings.tsx` | 本地 `isStandaloneNow` 10-13；状态说明 165-213；开关 214-230；代理输入 232-247 | `Switch` + `ListRow`、`Field`、`StateView`、`Button`；删除本地 `isStandaloneNow` | `.settings-push-note/.settings-switch*/.settings-add-*` 收口 | 不变 | 中 | 约 70 行 |
| 15 | `components/PdfPreview.tsx` | 画布与翻页 pill 203-216；状态用 `ViewerNotice` | `IconButton`、`StateView` | `.file-viewer-pdf*/.file-viewer-pill` 收口 | 不变 | 中 | 约 20 行 |
| 16 | `components/PermissionPicker.tsx` | 单选列表 63-68；触发器 71-76；popover 92-96；手机 sheet 80-91；危险确认 97-109；`Check` 7-9 | `Popover`、`Sheet`、`AlertDialog`、`ListRow`、`Icon`、`Button` | `.permission-pop/.permission-sheet/.permission-grabber/.permission-alert*` 外壳由原语替代后删；`.permission-row*` 保留 | 不变 | 中 | 约 70 行 |
| 17 | `components/PreviewScopeSettings.tsx` | 单选卡片 50-56；错误/加载 45-49 | `ListRow`（radio）、`StateView`、`Icon` | `.settings-choice*` 收口 | 不变 | 低 | 约 20 行 |
| 18 | `components/ProjectPicker.tsx` | 图标 10-21；行 210-219；位置/最近 237-256；手机两页 259-276；文件夹页 277-316；内联输入 220-233；底部 299-315 | `ListRow`、`Icon`、`Field`、`Button`；外层 presentation 由 App 的 Overlay/Sheet 提供 | `.picker-*` 业务样式保留；`.modal-picker` 由原语类替代 | 不变 | 中 | 约 90 行 |
| 19 | `components/PwaPrompts.tsx` | `PHONE_QUERY` 39；`useMediaMatch` 58-69；三个图标 71-90；提示卡 351-374 | `Button`、`IconButton`、`Icon`；媒体查询收口到 `breakpoints.ts`/`useMediaQuery` | `.pwa-prompt*` 保留 | 不变 | 中 | 约 25 行 |
| 20 | `components/PwaSettings.tsx` | 静态行 + 检查更新 29-40 | `ListRow`、`Button` | `.settings-*` 收口 | 不变 | 低 | 约 10 行 |
| 21 | `components/SettingsPage.tsx` | `SettingsGlyph` 13-28；桌面导航 123-134；分组 135-152；连接状态 95-118 | `Icon`、`ListRow`、`Button` | `.settings-nav*/.settings-row*` 收口；`.settings-page/.settings-pane` 保留 | 不变 | 中 | 约 60 行 |
| 22 | `components/Startup.tsx` | 波形 6-26 | 不迁移（品牌加载态）；可复用 `Wordmark` | `.startup*` 保留 | 不变 | 低 | 0 |
| 23 | `components/SubagentSwitcher.tsx` | 图标 11-21；头像堆 46-52；sheet 59-131（拖动 74-84、焦点陷阱 85-101、导航 113-117） | `Sheet`、`ListRow`、`Button`、`Icon` | `.subagent-sheet*` 外壳收口；`.subagent-avatar*` 保留 | 不变 | 中高 | 约 70 行 |
| 24 | `components/SubagentView.tsx` | 只读详情 17-33；工具折叠 54-117 | `ListRow`、`Icon`；保留 Markdown/details 业务 | `.tools-*` 保留 | 不变 | 低 | 约 15 行 |
| 25 | `components/TextSizeSettings.tsx` | 分段 20-40；预览 49-61 | `SegmentedControl` | `.settings-segmented/.settings-segment` 收口 | 不变 | 低 | 约 20 行 |
| 26 | `components/ToolIcon.tsx` | 11 个工具图标 3-21 | `Icon`（迁移后保留 `ToolIcon` 作为别名或直接删除并改 import） | 无独立 CSS | 不变 | 低 | 约 30 行（含调用点） |
| 27 | `components/Tools.tsx` | 标签 79-104；移动端 Done 101-103；文件树 116-160；搜索 190-193；子代理 211-221 | `FullscreenPage`（外层在 App）、`Button`、`IconButton`、`ListRow`、`Field`、`StateView` | `.tools-tab/.tools-tree-row/.tools-search` 收口；`.tools-*` 业务样式保留 | 不变 | 中 | 约 60 行 |
| 28 | `components/ViewerNotice.tsx` | glyphs 6-11；组件 14-29；`ViewerRetry` 31-36 | `StateView` 内部实现，保留导出 | `.file-viewer-notice*` 收口为 `state-view*` | 不变 | 低 | 约 35 行 |
| 29 | `components/WakeLockSettings.tsx` | 开关行 33-39 | `Switch` + `ListRow` | `.settings-switch*` 收口 | 不变 | 低 | 约 15 行 |
| 30 | `components/Wordmark.tsx` | 内嵌 PNG 品牌字标 1-8 | 不迁移（品牌资源） | 无 | 不变 | 低 | 0 |
| 31 | `components/draft-flight.ts` | 107 行发送飞行动画，零引用 | **删除**（阶段 5） | 无 | 不适用 | 低 | -107 行 |

### 1.2 逐文件明细与关键改法

#### 1.2.1 `src/App.tsx`（高）

- `Glyph`（51-63）→ `Icon`。当前 15 个名字（plus/close/menu/back/folder/folderOpen/chevron/panel/branch/more/check/alert/arrow/gear/refresh），迁移时保留同名别名，避免全文件替换出错。
- `Modal`（90-148）→ 内部改由 `Overlay` 渲染，**签名不变**（`title, children, onClose, wide, picker, settings, alert, focusInput`）。
  - 焦点陷阱 100-117、`useHistoryDismiss(true, onClose)` 96、sheet 拖拽 121-131、`headerAction` 138-142、`pageTransition` 145-147 全部下沉到 `Overlay`；`Modal` 只做 presentation 映射。
  - 必须保留 `modalClassNames` 的输出类名（`modal-scrim`、`modal modal-sheet`、`modal-wide`、`modal-alert`、`modal-settings`、`modal-picker`）至少一个版本，直到 `tests/modal.test.ts` 与手工截图验收完成。
  - `useHistoryDismiss` 移走后，Modal 内不能再调用，否则返回按两次。
- `RenameProjectDialog`（152-191）与 `WorktreeCreateDialog`（193-275）：业务表单不改；字段/下拉/按钮改用 `Field`、`Button`；`<select>`（252）先保留原生元素并包在 `Field` 中（iOS 原生选择器行为不在本阶段改）。
- 项目菜单 `renderProjectMenu`（1238-1254）：桌面 `Popover`（锚点 = 当前 `menuAnchor` 计算 1229-1237），手机 `Sheet`（action 变体）。`menu-scrim` 与 portal 由原语接管；保留 `.project-menu` 类名到 E2E 截图验收完成。
- `SessionRow`（1438-1470）：外层 `ListRow`，保留 `panel-swipe-action`/`panel-swipe-content` 左滑业务（1450-1451）与活动圆点（1453）。不把左滑手势并入 `ListRow`，避免影响 `tests/conversation` 与手机左滑。
- `AgentChoices`（1472-1487）：每个 choice 行改 `ListRow`/`Button`，`PermissionPicker` 调用点 1484 不变。
- 工具抽屉（1412）：桌面继续内联 `aside`（不是 overlay）；手机改用 `FullscreenPage` 的 `side="right"` 形态，保留 `toolsX` 动画与 `aria-modal`，但焦点陷阱交给 `FullscreenPage`；删除 App 1013-1031 的重复焦点陷阱与 Esc 逻辑（436 的全局 Esc 保留，用作“无 aria-modal 时才处理”的兜底）。
- 对话框（1417-1433）：
  - `createOpen`/`agentPickerOpen`/`settingsOpen`/`preview` → `Overlay`（手机：picker/sheet；wide：FullscreenPage）。
  - `closingProject`/`closingPanel`/`closingAgent` → `AlertDialog`（danger）。`close-project` 内的 `ios-option-row`（1424-1427）保留业务勾选行。
- 设置入口（1260、1392）→ `Button`/`IconButton`，仅统一触控尺寸与 hover。
- 不动：`SessionRow` 数据计算、worktree 分组、通知/深链、滚动、拖拽宽度、动画常量（84-88 的阶段 1 会替换为 token）。

#### 1.2.2 `Conversation.tsx`（高）

- `Icon`（89-112）→ `Icon`；22 个名字全部进入统一图标集。当前 path 字符串保留，先不重绘。
- `MessageView` 发送状态（267-315）：
  - 桌面菜单（310-313）→ `Popover`（锚定状态按钮）。
  - 手机菜单（307 触发 → 1703-1712）→ `Sheet`（action 变体），保留 `.cv-action-sheet`/`.cv-action-group`/`.cv-action-cancel` 类名直到 E2E 验收。
- Composer（504-1053）：
  - 斜杠/文件候选（966-979）→ `Popover`，但保留 `cv-composer-popup` 类名与 `role=listbox`、`aria-activedescendant`；`menuRoom` 的 visualViewport 计算（712-735）暂时保留在业务侧，因为它是输入区专属布局，不是通用 popover 问题。
  - 桌面项目文件 popover（992-999）→ `Popover`。
  - 手机项目文件页（980-991）→ `FullscreenPage`（当前是 `.cv-picker-sheet` 全高 sheet；任务建议“全屏页”，本 PR 按既有视觉选 FullscreenPage，但保持全高与顶部导航，像素等价）。
  - 附件 action sheet（1026-1046）→ `Sheet`，保留 `cv-sheet-layer`、`cv-action-sheet` 类名。
  - 发送失败 action sheet（1703-1712）→ `Sheet`。
  - `confirmCommand`（957-963）保持内联，不改成 `AlertDialog`：它是输入区内的确认条，改成模态会抢焦点并破坏草稿可见性。
- 不改：`PendingAnswer`（373-480）、虚拟列表（1245-1714）、滚动/胶囊/刻度（1055-1721）、发送/队列/附件上传逻辑（604-953）。
- `mobileLayout` 的 4 处定义属于阶段 4（见 3.1），不要在本 PR 顺手改。

#### 1.2.3 `ConfigPicker.tsx`（中）

- 触发器（192-199）→ `Button`。
- 模型列表（162-177）→ `ListRow`（radio），保留 `role=radiogroup` 和“选中即生效”（116-130）。
- 思考强度（178-190）→ `SegmentedControl`，保留 `--cv-levels`/`--cv-level-index` 的滑动 thumb 语义（测试断言此行为，见 1.2.8）。
- 桌面 popover（200-205）→ `Popover`；手机 sheet（206-218）→ `Sheet`。
- `useHistoryDismiss(open, ...)`（72）删除，交给 Overlay。
- 图标（54-62）→ `Icon`。

#### 1.2.4 `PermissionPicker.tsx`（中）

- 选项（63-68）→ `ListRow`（radio），保留 `permission-row` 类以维持危险色。
- 触发器（71-76）→ `Button`。
- 桌面 popover（92-96）→ `Popover`（锚点逻辑 24-35 交给原语，保留“下方空间不足向上翻转”）。
- 手机 sheet（80-91）→ `Sheet`（保留左上“取消”）。
- 危险确认（97-109）→ `AlertDialog`（`role=alertdialog`，焦点落在取消 61）。
- `useHistoryDismiss(open, close)`（22）删除。

#### 1.2.5 `Tools.tsx` + `FileViewer.tsx` + `LiveBrowser.tsx`（中高）

- Tools 标签（79-104）：保留自有 tablist（原语名单没有 Tabs；强行用 `SegmentedControl` 会改变导航语义与计数徽标）。只把关闭按钮（101-103）换成 `Button`/`IconButton`，文件树行（150、157）换 `ListRow`，搜索框（191）换 `Field`，空态换 `StateView`。
- FileViewer 模式切换（264-271）→ `SegmentedControl`；刷新/在面板打开（272-273）→ `IconButton`；图片缩放 pill（309-315）→ `IconButton` 组；`ViewerNotice` → `StateView`。
- LiveBrowser：
  - 导航按钮（649-652）→ `IconButton`；地址栏（640-646）→ `Field` + `Button`。
  - 三个原生 `<select>`（654-669）→ `Field` 包裹，**保留 `<select>`**；不改成自定义选择器，避免 iOS 原生选择器/无障碍回归。
  - 页面弹窗（684-698）→ `AlertDialog`；文件选择（673-679）→ `AlertDialog` 或 `Sheet`（手机），桌面保留小型 dialog。
  - `mobile` 参数（39）本 PR 保留，阶段 5 删除。

#### 1.2.6 其余低风险文件

- `SettingsPage`：只换 `SettingsGlyph` 与导航/状态行；桌面“源列表”布局与手机分组布局不动。
- `TextSizeSettings`/`PreviewScopeSettings`/`WakeLockSettings`/`InputSettings`/`PwaSettings`：只换分段、开关、单选行；`text-size.ts` 的存储与 scale 完全不动。
- `NotificationSettings`：只换开关/输入行/状态提示；推送逻辑、VAPID 检查、测试通知、代理保存全部不动。
- `SubagentSwitcher`：`Sheet` 接管拖动与焦点陷阱；`SubagentView` 业务渲染不动。
- `EmptyState`/`ViewerNotice`：改成 `StateView` 的薄封装，**保留原导出名与 props**（`icon/title/detail/action/loading/tone/variant/compact/className/style/role`），避免 30+ 调用点改动。
- `AgentMark`/`ModelIcon`/`Wordmark`/`Startup`：品牌资源，不迁移。`Wordmark` 内嵌 base64 PNG，不属于图标集。

#### 1.2.7 旧 CSS 类去留清单（按模块）

“删除”指该模块最后一个调用点迁移完成后，在同一 PR 删除；“保留”指业务样式，不随原语迁移删除。

| 模块 | 删除（原语接管外壳） | 保留（业务/布局） |
|---|---|---|
| App Modal | `.modal-scrim`、`.modal`、`.modal-wide`、`.modal-sheet`、`.modal-alert`、`.modal-settings`、`.modal-picker`、`.modal-nav-action`、`.modal-sheet-grabber`（styles.css:1、47-72） | `.modal-actions`（先保留，阶段 5 再换 `dialog-actions`）、`.form-description`、`.field-hint`、`.inline-error`、`.inline-warning`、`.ios-option-row` |
| 项目/Agent 菜单 | `.menu-scrim`、`.project-menu`、`.action-sheet-group`、`.action-sheet-title`、`.action-sheet-divider`、`.action-sheet-cancel`（styles.css:1；AgentSwitcher.tsx:120-129） | `.danger-text`、`.agent-menu` 定位变体（由 Popover 锚点取代后可删） |
| PermissionPicker | `.permission-scrim`、`.permission-pop`、`.permission-sheet`、`.permission-grabber`、`.permission-sheet-nav`、`.permission-sheet-cancel`、`.permission-alert-scrim`、`.permission-alert`、`.permission-alert-body`、`.permission-alert-actions`、`.permission-alert-cancel`、`.permission-alert-confirm`（styles.css:388-430） | `.permission-row`、`.permission-row-label`、`.permission-row-check`、`.permission-note`、`.agent-permission*` |
| ConfigPicker | `.cv-config-pop`、`.cv-config-sheet`、`.cv-config-grabber`、`.cv-config-head`、`.cv-config-close`、`.cv-config-footer`、`.cv-config-sheet-status`、`.cv-config-sheet-retry`、`.cv-sheet-layer`（conversation.css:524-580） | `.cv-config-*` 其余（trigger、search、models、option、level、hint） |
| Conversation sheets | `.cv-sheet-layer`、`.cv-sheet-nav`、`.cv-sheet-cancel`、`.cv-sheet-done`、`.cv-action-sheet*`、`.cv-picker-sheet`、`.cv-send-menu`（conversation.css:75-79、524-560） | `.cv-popup-*`、`.cv-composer-popup` 的内容样式、`.cv-queue*`、`.cv-pending*`、`.cv-capsule*`、`.cv-rail*`、`.cv-scroll*` |
| SubagentSwitcher | `.subagent-sheet-scrim`、`.subagent-sheet`、`.subagent-sheet-grab`、`.subagent-sheet-nav`（subagents.css:17 起） | `.subagent-avatar*`、`.subagent-stack`、`.subagent-sheet-list/row/name/state/tools` |
| Settings | `.settings-switch`、`.settings-switch-row`、`.settings-segmented`、`.settings-segment`、`.settings-choice`、`.settings-choice-input`、`.settings-choice-check`（settings.css:195-308） | `.settings-page`、`.settings-nav*`、`.settings-pane*`、`.settings-section*`、`.settings-card`、`.settings-row*`（若 ListRow 复用同名类则保留） |
| ProjectPicker | `.modal-picker` 的呈现覆盖（project-picker.css:1 附近） | `.picker-*` 全部路径/列表/页脚业务样式 |
| Tools | `.tools-nav-done`、`.tools-icon-button`、`.tools-tab` 的外观可由 Button/IconButton 接管；文件树行 `.tools-tree-row` 保留 | `.tools-*` 的树、搜索、子代理、后台、浏览器业务样式 |
| FileViewer | `.file-viewer-modes`、`.file-viewer-button`、`.file-viewer-pill` 的按钮外壳 | `.file-viewer-*` 的 diff/代码/图片/PDF 业务样式 |
| EmptyState / ViewerNotice | `.empty-state*`、`.file-viewer-notice*`（若 StateView 用同名兼容类则保留到验收后） | `.panel-loading*` |
| Notices / PwaPrompts / AttentionBanner | 无外壳可删；只换图标与按钮 | `.notice-*`、`.pwa-prompt*`、`.attention-*` 全部保留 |

#### 1.2.8 测试与类名的耦合（迁移前必读）

以下测试直接依赖类名/结构，PR 必须在同一提交内保持或同步更新：

- `tests/conversation.test.ts:465-482, 514-520`：`.cv-action-sheet`、`.cv-sheet-layer`、`.cv-picker-sheet`、`.cv-sheet-nav`、`.cv-popup-option[aria-pressed]`。
- `tests/conversation.test.ts:320-332`：`.cv-pending-inline`、`.cv-scroll`、`.cv-pending-jump`。
- `tests/conversation.test.ts:536-579`：`.cv-composer-popup`、`.cv-popup-option`、`.cv-popup-option.is-compact`。
- `tests/conversation.test.ts:670-688`：`.cv-send-menu`、`.cv-queue`、`.cv-queue-item`。
- `tests/config-picker.test.ts:98-176`：`cv-config-pop`、`cv-config-sheet`、`cv-config-level-track`、`cv-config-level-thumb`、`cv-config-option-icon`、`cv-config-apply` 等精确 class 字符串。
- `tests/subagent-switcher.test.ts:36-64`：`subagent-avatar`、`is-overflow`、`is-running`。
- `tests/live-browser.test.ts:84-101`：文本与 `role`，类名耦合较少。
- `tests/modal.test.ts`：只测 `modalClassNames`，若保留兼容类名则不改。

**结论**：原语必须支持 `className` 透传；`ConfigPicker` 若使用 `SegmentedControl` 改变内部结构，`tests/config-picker.test.ts` 的 2 个结构断言要在 3.3 内同步更新（行为断言保留：radio 数、选中数、滑动 thumb）。

### 1.3 30 文件覆盖核对

`src/components` 下共 30 个文件：29 个 `.tsx` + `draft-flight.ts`。逐项归属：

- 迁移：AgentSwitcher、AttentionBanner、BackgroundTasks、ConfigPicker、Conversation、EmptyState、FileViewer、InputSettings、LiveBrowser、Notices、NotificationSettings、PdfPreview、PermissionPicker、PreviewScopeSettings、ProjectPicker、PwaPrompts、PwaSettings、SettingsPage、SubagentSwitcher、SubagentView、TextSizeSettings、ToolIcon、Tools、ViewerNotice、WakeLockSettings（25 个）
- 保留品牌/加载态：AgentMark、ModelIcon、Startup、Wordmark（4 个）
- 删除：draft-flight.ts（1 个）
- 另加 `src/App.tsx`（1 个）。
- 合计 30 + 1 = 31 项，无遗漏。

---

## 2. 分阶段 PR 计划（阶段 3）

### 2.0 公共验收模板

每个 PR 结束必须执行：

```sh
npm run check
npm test
npm run build
```

按模块可加跑：

```sh
node --import tsx --test tests/modal.test.ts tests/scrim.test.ts tests/subagent-switcher.test.ts
node --import tsx --test tests/config-picker.test.ts tests/project-picker.test.ts
node --import tsx --test tests/tools.test.ts tests/file-viewer.test.ts tests/live-browser.test.ts
node --import tsx --test tests/conversation.test.ts
```

手工双端（沿用 `docs/mobile.md` 的验收语言）：

1. 桌面 Chrome 1440×900：打开该 PR 涉及的全部入口，用 Esc、遮罩、X 分别关闭；Tab/Shift+Tab 循环不逃逸；缩放窗口跨 959/960 边界，形态即时切换。
2. 手机 390×844（DevTools 模拟 + 真机至少其一）：底部 sheet 左上“取消”、全屏页右上“完成”；下滑关闭；系统返回只关栈顶；软键盘弹出时内容不被遮挡；`safe-area-inset-*` 生效；字号“标准/特大”切换后无溢出。
3. 截图：改前/改后各一组，保存到 `/private/tmp/bh-design-plan/analysis/pr-<id>/`，人工并排审阅。

回滚：`git revert <merge-commit>`。全部 PR 均无数据/协议变更；唯一持久化是浏览器 localStorage 偏好，回滚后仍兼容。

### 2.1 PR 3.1：设置系列（低风险试点）

- 目标：用最小风险验证 `Switch`/`SegmentedControl`/`ListRow`/`Field`/`StateView` 五个原语，并让 `EmptyState`/`ViewerNotice` 先以兼容封装接入 `StateView`。
- 涉及文件：`src/components/SettingsPage.tsx`、`TextSizeSettings.tsx`、`PreviewScopeSettings.tsx`、`WakeLockSettings.tsx`、`InputSettings.tsx`、`PwaSettings.tsx`、`NotificationSettings.tsx`、`EmptyState.tsx`、`ViewerNotice.tsx`、`src/components/settings.css`、`empty-state.css`。
- 替换内容：
  - `SettingsGlyph`（SettingsPage.tsx:13-28）→ `Icon`；导航（123-134）→ `ListRow` 的 `aria-current` 行；连接状态行（100-117）→ `ListRow` + `StateView`。
  - 字号分段（TextSizeSettings.tsx:25-39）→ `SegmentedControl`；预览块（51-55）保留。
  - 预览范围（PreviewScopeSettings.tsx:50-56）→ `ListRow` radio。
  - 两个开关（WakeLockSettings.tsx:35-38、InputSettings.tsx:11-23）→ `Switch` + `ListRow`。
  - 通知开关（NotificationSettings.tsx:214-230）→ `Switch` + `ListRow`；代理输入（232-247）→ `Field` + `Button`；六类状态提示（165-213）→ `StateView variant="inline"`。
  - 删除 `NotificationSettings.tsx:10-13` 的本地 `isStandaloneNow`，改用 `src/pwa.ts:258`（该项也可并入阶段 4，建议本 PR 一起做，减少一次触碰）。
  - `EmptyState.tsx:21-46` 与 `ViewerNotice.tsx:14-29` 改为 `StateView` 的薄封装：保留全部导出名与 props，外层保留 `.empty-state` / `.file-viewer-notice` 兼容类，确保 30+ 调用点和 `tests/*` 的文本/aria 断言不受影响。
- 前置依赖：阶段 1 token；阶段 2 的 `Icon/Button/Switch/SegmentedControl/ListRow/Field/StateView`。
- 验收：`npm run check && npm test && npm run build`；设置五个 pane 桌面/手机逐项；字号四档 × 双作用域；通知权限开启/关闭/测试通知；代理保存失败提示。
- 回滚：单独 revert；`settings.css` 删除的类若被其他文件引用，`grep` 后再删。
- 人天：1.5–2。
- 风险：中低。`settings.css` 的 `.settings-switch` 同时被三处使用，必须最后删；`NotificationSettings` 有真实网络副作用，只改展示层。

### 2.2 PR 3.2：ProjectPicker（dialog/sheet 形态）

- 涉及文件：`src/components/ProjectPicker.tsx`、`src/components/project-picker.css`。
- 替换内容：
  - 图标（10-21）→ `Icon`；最近/位置行（210-219、237-256、289-296）→ `ListRow`；内联“前往/新建文件夹”条（220-233）→ `Field` + `Button`；底部按钮（299-315）→ `Button`。
  - 外层 presentation 保持现状：桌面 `Modal picker` 卡片、手机 `modal-sheet` 底部 sheet（`src/modal.ts:29-37`）。**任务描述中的“桌面 popover / 手机全屏页”与现状不符**：当前不是 popover，手机也不是全屏页。本 PR 只做等价迁移；若产品要改成全屏页，作为独立视觉变更另开 PR，不混入等价迁移。
- 前置依赖：阶段 2 的 `Icon/Button/ListRow/Field/StateView` 与 `Overlay`（手机 sheet 由 Modal→Overlay 提供；若 3.6 尚未合并，保持 Modal wrapper）。
- 验收：新建项目全流程（最近项目、位置、进入子目录、⌘⇧G、新建文件夹、接入失败留在弹窗）；手机两页返回；键盘弹出时不遮挡底部“接入”。
- 回滚：单独 revert；`project-picker.css` 先保留 `.picker-*`，不删业务类。
- 人天：1.5–2。
- 风险：中。路径状态机（`browse`/`requestRef`/`AbortController`）不能动；只换渲染。

### 2.3 PR 3.3：ConfigPicker / PermissionPicker（popover 与 sheet）

- 涉及文件：`src/components/ConfigPicker.tsx`、`PermissionPicker.tsx`、`src/components/conversation.css`、`tests/config-picker.test.ts`。
- 替换内容：见 1.2.3 与 1.2.4。重点是：
  - 两个组件都删除自己的 `useHistoryDismiss`，由 `Popover`/`Sheet` 接管；验收“打开 popover 按一次返回只关 popover”。
  - 模型/权限列表保留 radio 语义；思考强度用 `SegmentedControl`，同时保留 `aria-checked` 与滑动 thumb 的视觉。
  - 危险确认用 `AlertDialog`，焦点先落“取消”。
- 前置依赖：`Popover/Sheet/AlertDialog/SegmentedControl/ListRow/Icon/Button`。
- 验收：桌面 popover 上下翻转；手机 sheet 下滑关闭；权限 `bypassPermissions` 二次确认；模型切换排队/失败重试；选择即生效（无“应用”按钮）；`tests/config-picker.test.ts` 全绿。
- 回滚：单独 revert。若 `SegmentedControl` 引起测试结构变化，revert 同时恢复测试。
- 人天：2–2.5。
- 风险：中。`ConfigPicker` 测试对 class 字符串敏感；必须同步更新断言而不是删除断言。

### 2.4 PR 3.4：Conversation（添加菜单、发送失败、项目文件全屏页）

- 涉及文件：`src/components/Conversation.tsx`、`src/components/conversation.css`、`tests/conversation.test.ts`（仅在 selector 必须变化时）。
- 替换内容：见 1.2.2。分三个提交，便于局部回滚：
  1. `Icon` 与按钮（89-112、1026、1032-1036）。
  2. 斜杠/文件候选 popover（966-999）与附件 action sheet（1026-1046）。
  3. 发送失败菜单（303-315、1703-1712）。
- 前置依赖：`Popover/Sheet/FullscreenPage/AlertDialog/Icon/Button/IconButton`。
- 验收：
  - 输入 `@` 弹出文件候选、`/` 弹出命令；↑↓/Enter/Tab/Esc；软键盘弹出时候选区不超出可视区（`menuRoom` 712-735）。
  - 手机“+”→ 项目文件（全屏页、取消/添加）、拍照、上传图片/文件；桌面 popover。
  - 发送失败：桌面气泡旁菜单；手机底部 action sheet；重发/删除后菜单关闭。
  - 断网/排队/草稿恢复不受影响。
  - `tests/conversation.test.ts` 全绿；若类名保留则不更新测试。
- 回滚：按三个提交分别 revert；业务逻辑未动，回滚无数据风险。
- 人天：2.5–3.5。
- 风险：高。输入区同时处理 IME、visualViewport、焦点保持（1012-1019、1032-1036），任何 Overlay 焦点管理都可能抢走 textarea 焦点。必须验收“选择文件后输入框仍聚焦”和“发送后键盘按偏好保持/收起”。

### 2.5 PR 3.5：Tools / FileViewer / LiveBrowser

- 涉及文件：`src/components/Tools.tsx`、`ToolIcon.tsx`、`FileViewer.tsx`、`LiveBrowser.tsx`、`PdfPreview.tsx`、`SubagentSwitcher.tsx`、`SubagentView.tsx`、`BackgroundTasks.tsx`、`src/components/tools.css`、`file-viewer.css`、`background-tasks.css`、`subagents.css`。
- 替换内容：见 1.2.5；同时把 Tools 的“空态/错误态”统一到 `StateView`。
- 前置依赖：`FullscreenPage`（手机工具页外壳，App 侧在 3.6 接入，但 Tools 内部先可独立迁移）、`AlertDialog`、`StateView`、`Button`、`IconButton`、`ListRow`、`Field`。
- 验收：
  - 桌面右栏：文件树展开/折叠、搜索、刷新、选中文件预览、子代理、后台任务、远程浏览器。
  - 手机：工具页右上“完成”、系统返回关闭、地址栏键盘、网页点击/滚动、页面弹窗（alert/confirm/prompt）接受/取消。
  - PDF：翻页、双指缩放、滚轮缩放、拖拽；图片缩放 pill。
  - `tests/tools.test.ts`、`tests/file-viewer.test.ts`、`tests/live-browser.test.ts` 全绿。
- 回滚：单独 revert；`LiveBrowser.mobile` 不在本 PR 删除，降低回滚面。
- 人天：3–4。
- 风险：高。LiveBrowser 的画布输入/键盘/远程协议非常敏感；`AlertDialog` 不能抢走远程页面的 textarea 焦点。保留原生 `<select>`。

### 2.6 PR 3.6：App 共享 Modal 与项目/Agent action sheet

- 涉及文件：`src/App.tsx`、`src/components/AgentSwitcher.tsx`、`AttentionBanner.tsx`、`Notices.tsx`、`src/styles.css`、`src/components/notices.css`、`src/modal.ts`（仅当 presentation 映射调整）、`src/scrim.ts`（若不改接口则不动）。`PwaPrompts.tsx` 的图标/按钮与媒体查询一起放到 PR 4.1，避免同一文件双改。
- 替换内容：见 1.2.1。
  - `Modal` 内部改 `Overlay`，签名不变；保留 `modalClassNames` 兼容类名。
  - 项目菜单桌面 `Popover`、手机 `Sheet`；Agent 关闭菜单同一套。
  - 三个关闭确认改 `AlertDialog`；设置/文件预览的手机形态改 `FullscreenPage`；工具抽屉手机形态改 `FullscreenPage` 并删除 App 内重复焦点陷阱（1013-1031）。
  - 所有 `Glyph` 调用改 `Icon`；连接状态/设置入口改 `Button`/`IconButton`。
- 前置依赖：`Overlay/Sheet/AlertDialog/FullscreenPage/Popover/Icon/Button/IconButton/ListRow`；3.3–3.5 已合并（降低同一文件冲突）。
- 验收：
  - 9 个 `Modal` 调用点逐一打开/关闭：新建项目（App.tsx:1417）、添加 Agent（1419）、文件预览（1420）、关闭项目（1422）、关闭会话（1431）、关闭 Agent（1432）、设置（1433）、重命名项目（175）、新建 Worktree（242）。
  - 返回栈：对话页 → 项目菜单 → 关闭项目确认；一次返回只关一层；菜单→确认连续关闭后不会多出一次“空返回”。
  - 手机：sheet 下拉关闭、全屏页右上“完成”、系统返回、软键盘、安全区。
  - 桌面：Esc、遮罩点击、Tab 循环、焦点回到触发按钮。
  - `tests/modal.test.ts`、`tests/scrim.test.ts`、`tests/history-overlay.test.ts`、`tests/mobile-pane.test.ts` 全绿。
- 回滚：单独 revert；`Modal` 兼容层保证所有调用点无需改动。
- 人天：2.5–3.5。
- 风险：高。history 栈、焦点陷阱、`aria-modal` 冲突（App.tsx:436 与工具抽屉）都集中在此 PR；必须最后做。

---

## 3. 阶段 4：统一移动端事实源

### 3.1 逐处清单（已回查）

| # | 位置 | 现状 | 改法 | 影响面 | 验收点 |
|---|---|---|---|---|---|
| 1 | `src/App.tsx:365` | `useState(window.innerWidth < 960)` | 删除；`const mobile = useIsMobile()`（`useIsMobile` 已在 `App.tsx:22` 导入，供 Modal 使用） | App 首次渲染的形态判断；断点边界 | 959→手机、960→桌面；旋转/缩放即时切换 |
| 2 | `src/App.tsx:396` | 自建 `matchMedia('(max-width: 959px)')` 监听 | 删除；由 `useIsMobile` 内部监听 | 少一个重复监听器 | 同上；无重复 setState |
| 3 | `src/components/Conversation.tsx:547-554` | 自建 `mobileLayout` state + `matchMedia` 监听 | 改为 `const mobileLayout = useIsMobile()`；删除 547-554 | Composer 的拍照入口、sheet/popover 分支、发送后键盘 | 手机旋转；桌面缩窄；`tests/conversation.test.ts` 全绿 |
| 4 | `src/components/Conversation.tsx:1015` | 内联 `window.matchMedia('(max-width: 959px)')`（pointerdown 聚焦） | 改用作用域内的 `mobileLayout` | iOS 键盘不滚动页面 | 手机点输入框，页面不跳；桌面行为不变 |
| 5 | `src/components/Conversation.tsx:1240` | 内联 `matchMedia`（发送弹入动画） | 改用 `mobile`（ConversationContent.tsx:1102 已有 `useIsMobile`）；若担心 `mountMessage` 依赖变化，用 `mobileRef.current` 保持 `useCallback([])` | 手机消息弹入动画 | 手机发送有弹入；桌面即时出现；reduced-motion 无动画 |
| 6 | `src/components/PwaPrompts.tsx:39` | `const PHONE_QUERY = '(max-width: 959px)'` | 删除；从 `src/breakpoints.ts` 导入 `MOBILE_QUERY` | PWA 安装提示是否显示 | 手机/桌面提示条件不变 |
| 7 | `src/components/PwaPrompts.tsx:58-69` | 本地 `useMediaMatch`（与 `modal.ts:6-16` 重复） | 删除；改用 `useMediaQuery`（`src/modal.ts:6`） | 两个媒体查询订阅 | 安装提示、standalone 变化 |
| 8 | `src/components/NotificationSettings.tsx:10-13` | 本地 `isStandaloneNow`（与 `src/pwa.ts:258` 重复） | 删除；`import { isStandaloneNow } from '../pwa'`，第 41 行调用不变 | 通知安装前置判断 | iPhone Safari 标签页显示安装说明；主屏幕应用显示开关 |
| 9 | `src/modal.ts:3` | `MOBILE_QUERY` 定义处 | 保留为再导出：`export { MOBILE_QUERY } from './breakpoints'`，避免 15+ 处 import 改动 | 全仓类型/值 | `npm run check` |
| 10 | `src/pwa.ts:260-261` | 内联 `display-mode: standalone` 查询 | 从 `breakpoints.ts` 导入 `DISPLAY_MODE_QUERY` | standalone 判定 | `tests/pwa.test.ts` |
| 11 | CSS 12 个文件 | 34 个媒体查询块，写法 3 种（`@media(max-width:959px)`、`@media (max-width:959px)`、`@media (max-width: 959px)`） | 统一为 `@media (max-width: 959px)` 与 `@media (min-width: 960px)`；由检查脚本阻止新写法 | 所有手机样式 | 959/960 边界截图；检查脚本 0 违规 |

补充发现（不是 959，但同属“媒体查询事实源”）：

- `src/components/Conversation.tsx:87` 的 `reducedMotion()` 与 motion 的 `useReducedMotion()` 并存；阶段 5 可统一，但不在阶段 4 强改，避免动画回归。
- `src/components/Conversation.tsx:1015` 之外的 `pointer: fine/coarse`、`max-width: 640px`（conversation.css）是独立设计条件，保留，不并入 959。

### 3.2 新文件 `src/breakpoints.ts`

```ts
export const MOBILE_MAX_WIDTH = 959;
export const DESKTOP_MIN_WIDTH = 960;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;
export const DESKTOP_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
export const DISPLAY_MODE_QUERY = '(display-mode: standalone)';

export function isMobileNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches;
}
```

- `src/modal.ts`：`export { MOBILE_QUERY } from './breakpoints';`，`useIsMobile` 继续存在（内部可改用 `MOBILE_QUERY`）。这样 `modal.ts` 仍是组件层的稳定入口。
- 不在 `App.tsx` 保留 `useState` + effect；`useIsMobile` 的初始值直接读 `matchMedia`，不会出现首帧桌面/次帧手机的闪动。
- 不改 `src/text-size.ts`：字号 scale 与断点是两套独立事实源。

### 3.3 CSS 断点策略（必须说清限制）

CSS 的媒体查询不能读取 JS 常量，也没有构建期预处理器。因此：

1. **事实源**：`src/breakpoints.ts` 是唯一数值来源；`docs/design-system.md` 记录同一数值；`scripts/check-design-tokens.mjs` 校验 CSS 里的字面量。
2. **规范**：手机一律 `@media (max-width: 959px)`，桌面一律 `@media (min-width: 960px)`；禁止 `max-width: 960px`、`min-width: 959px`、`innerWidth < 960` 等变体（`App.tsx:365` 是本次要删除的最后一处）。
3. **检查**：脚本发现非规范写法即失败（见 4.5），因此“改了 JS 常量却忘了 CSS”会被 CI/本地检查拦住。
4. **不承诺**：不新增 PostCSS 插件、不生成 CSS，避免引入构建依赖；这是有意的取舍。

### 3.4 阶段 4 执行顺序与验收

| 步骤 | 内容 | 人天 | 依赖 | 验收 |
|---|---|---|---|---|
| 4.1 | 新增 `breakpoints.ts`，改 App/Conversation/PwaPrompts/NotificationSettings/modal.ts/pwa.ts；顺带完成 `PwaPrompts` 的图标/按钮迁移（本地 `useMediaMatch` 删除） | 0.5–1 | 无（建议在 3.1 前合并，减少 App/Conversation 冲突） | `npm run check && npm test`；959/960 边界手工切换 |
| 4.2 | 新增 `tests/breakpoints.test.ts`：断言常量、移动/桌面查询互补、`isMobileNow` 在 mock matchMedia 下的行为 | 0.3 | 4.1 | 新测试全绿 |
| 4.3 | CSS 写法归一（12 文件，仅改 `@media` 拼写，不改规则） | 0.5 | 4.1 | `grep -rHo "@media[^{]*"` 输出只剩两种规范写法；双端截图无变化 |
| 4.4 | 双端回归（含真机） | 0.5–1 | 4.3 + 3.6 | 见第 5 节矩阵 |

**阶段 4 总人天：1.8–2.8。**

---

## 4. 阶段 5：收口

### 4.1 删除 `src/components/draft-flight.ts`

- 证据：
  - 工作区 `grep -rn "draft-flight" src tests server shared` 无输出（已执行）。
  - `git log --oneline -- src/components/draft-flight.ts` 只有 `156675b feat: 让消息从输入框飞进队列再落到消息列表`。
  - 现有测试反而在断言“没有飞行”：`tests/conversation.test.ts:649` 与 `:938` 检查 `.cv-flight` 数量为 0；样式表已无 `.cv-flight` 定义。
  - 设计结论（记忆 `message-motion-tuning`）：不做任何跨屏飞行；桌面即时出现，手机 iMessage 式弹入。
- 步骤：
  1. 删除前做全分支检查：`git grep -n "draft-flight" $(git for-each-ref --format='%(refname)' refs/heads refs/remotes)`；若有其他分支引用，先通知负责人，不直接删。
  2. `git rm src/components/draft-flight.ts`。
  3. `npm run check && npm test && npm run build`。
  4. 保留 `tests/conversation.test.ts:649,938` 的 `.cv-flight` 断言作为回归护栏。
- 回滚：`git revert` 恢复文件即可；无引用方。
- 人天：0.1。

### 4.2 清理 `LiveBrowser` 未使用的 `mobile` 参数

- 证据：`LiveBrowserProps` 声明 `mobile`（LiveBrowser.tsx:39），函数参数只解构 `{ project, panel, ui, onUi }`（115），组件体内无 `mobile` 引用。
- 同步修改：
  - `src/components/LiveBrowser.tsx:39` 删除字段；
  - `src/components/Tools.tsx:106` 删除 `mobile={mobile}`；
  - `tests/live-browser.test.ts:30` 删除 fixture 的 `mobile: false`（`npm run check` 会检查 tests）；
  - `tests/live-browser.test.ts:131` 模板字符串里的 `mobile={false}` 一并删除（运行期不报错，但保持干净）。
- 验收：`npm run check && npm test && npm run build`；远程浏览器桌面/手机功能不变。
- 回滚：单独 revert。
- 人天：0.2。

### 4.3 统一图标集清单

目标：`src/ui/primitives/icon.tsx` 提供唯一 `Icon`；业务组件不再自己维护 SVG path。品牌资源（AgentMark/ModelIcon/Wordmark）不并入。

| 来源（文件:行） | 现有名字 | 处理 |
|---|---|---|
| `App.tsx:51-63` `Glyph` | plus, close, menu, back, folder, folderOpen, chevron, panel, branch, more, check, alert, arrow, gear, refresh | 全部并入；`folderOpen` → `folder-open`，`arrow` → `arrow-up-right`（命名规范化） |
| `Conversation.tsx:89-112` `Icon` | file, send, stop, down, up, close, plus, spark, brain, tool, terminal, retry, folder, check, image, upload, camera, chevron | 全部并入；`down`/`up` → `chevron-down`/`chevron-up` 或保留 `arrow-down/up`（以阶段 2 命名为准） |
| `SettingsPage.tsx:15-28` `SettingsGlyph` | globe, file, bell, window, link, type, refresh, check, close | 全部并入 |
| `ProjectPicker.tsx:10-21` `Icon` | folder, folder-plus, chevron, back, clock, go, close | 全部并入；`go` → `arrow-right` |
| `ConfigPicker.tsx:54-62` | check, chevron, close | 并入 |
| `PermissionPicker.tsx:7-9,75` | check, chevron | 并入 |
| `EmptyState.tsx:6-14` | file, folder, search, agents, browser, task, alert | 并入；`agents` → `users`；`task` → `terminal` 或独立 `task`（保留语义名） |
| `ViewerNotice.tsx:6-11` | empty, blank, error, unsupported（再加 loading 态） | 并入；`empty` → `folder`，`blank`/`unsupported` → `file`/`file-off`，`error` → `alert` |
| `Notices.tsx:19-31` | check, alert, info, close | 并入 |
| `LiveBrowser.tsx:20-30` `BrowserIcon` | back, forward, reload, stop, go, globe, lock, chevron | 并入 |
| `SubagentSwitcher.tsx:11-21` | back, chevron | 并入 |
| `FileViewer.tsx:42-56` | fit, eye, code, diff | 并入 |
| `PwaPrompts.tsx:71-90` | refresh, install/download, close | 并入 |
| `NotificationSettings.tsx:226` | check（内联 9×9） | 并入，用 `size=9` |
| `ToolIcon.tsx:3-21` | close, refresh, search, file, folder, chevron, agents, lock, tool, terminal, panel | 并入；`ToolIcon` 改为 `export { Icon as ToolIcon }` 一个版本，然后改调用点 |
| `AgentMark.tsx:5-24` | claude/codex/pi 品牌 | 保留（品牌资源） |
| `ModelIcon.tsx:5-75` | provider 品牌 | 保留（品牌资源） |
| `Wordmark.tsx:4-8` | 品牌字标（内嵌 PNG） | 保留（品牌资源） |

统一规范：

- 24×24 viewBox、`fill="none"`、`stroke="currentColor"`、`stroke-linecap/linejoin="round"`、`aria-hidden="true"`、`focusable="false"`。
- 默认 `strokeWidth=1.5`；13px 以下可传 `1.7`。阶段 3 先保留各来源原线宽，阶段 5 再统一，避免视觉回归混进迁移 PR。
- `Icon` 只接受语义名，不接受任意 path；新增图标要改 `icon.tsx` 并在 `docs/design-system.md` 登记。
- 品牌图标单独导出 `BrandMark` 类型，避免被误当成通用图标复用。

### 4.4 新增 `docs/design-system.md` 目录

```text
docs/design-system.md
1. 目的与适用范围（仓库内设计系统，不发布 npm）
2. 分层与依赖方向
   2.1 tokens.css
   2.2 src/ui/primitives/*
   2.3 src/components/*（业务保留原地）
   2.4 禁止方向：primitives 不得 import 业务模块
3. Token 参考
   3.1 颜色 / 3.2 字号与行高 / 3.3 间距 / 3.4 圆角
   3.5 阴影 / 3.6 层级 z-index / 3.7 动效 / 3.8 安全区
   3.9 旧值 → 新 token 映射（链接 01-tokens.md 的映射表）
4. 原语 API
   4.1 Icon / 4.2 Button / 4.3 IconButton / 4.4 Switch
   4.5 SegmentedControl / 4.6 ListRow / 4.7 Field / 4.8 StateView
   4.9 Overlay / 4.10 Sheet / 4.11 AlertDialog / 4.12 FullscreenPage / 4.13 Popover
   每个原语：props 表、DOM/ARIA、默认尺寸、双端映射、最小示例
5. 弹层选择指南
   5.1 决策树（dialog/sheet/fullscreen/alert/popover）
   5.2 双端映射表（桌面 → 手机）
   5.3 关闭语义矩阵（遮罩/Esc/系统返回/下拉/导航按钮）
   5.4 焦点与 history 栈规则
6. 移动端约定（摘要 + 指向 docs/mobile.md）
7. 图标清单与新增流程
8. 可访问性（触控 44pt、focus-visible、aria-modal、键盘循环）
9. 动效与 prefers-reduced-motion / reduced-transparency
10. 迁移与回滚（兼容类名、PR 粒度）
11. 检查脚本与 CI
12. 变更记录
```

### 4.5 token 回潮检查脚本设计

文件：`scripts/check-design-tokens.mjs`（Node ESM，无新依赖）。

职责：扫描 `src/**/*.css`，阻止“已经收敛的值”再次以硬编码形式出现；不是一次性清理 1460 处 hex（那是阶段 1 的 codemod），而是**增量护栏**。

规则：

| 规则 | 检测 | 默认级别 |
|---|---|---|
| `hex-color` | `#[0-9a-fA-F]{3,8}`，`src/ui/tokens.css` 除外 | error |
| `rgb-color` | `rgb(` / `rgba(` / `hsl(` / `hsla(` | error |
| `raw-z-index` | `z-index:\s*\d+` | error |
| `safe-area` | `env(safe-area-inset-*)` 直接出现在业务 CSS | error |
| `breakpoint` | `@media` 中的 959/960 写法不匹配规范 | error |
| `raw-duration` | `transition/animation` 里的裸 `\d+ms`、`\d*\.?\d+s` | warn（阶段 5 只警告） |
| `raw-ease` | `cubic-bezier(...)` 出现在 token 文件之外 | warn |

实现要点：

- 逐行扫描，记录 `{ file, line, rule, text }`。
- 基线文件 `scripts/design-token-baseline.json`：按 `file + rule` 记录当前历史数量；`--baseline` 模式下**只对新增违规失败**，这样阶段 5 可以先落地而不要求一次清空 1460 处。
- 允许清单 `scripts/design-token-allowlist.json`：只允许 `src/ui/tokens.css`、`public/` 内联样式、受控的第三方覆盖；每条要有 reason。
- 输出：默认人类可读；`--json` 输出机器可读。
- 退出码：
  - `0`：通过（无新增违规；warn 不失败）。
  - `1`：发现新增 error。
  - `2`：脚本/配置/基线读取失败（区别于“有违规”，避免 CI 误判）。
- 命令：
  ```json
  "scripts": {
    "check:design": "node scripts/check-design-tokens.mjs --baseline scripts/design-token-baseline.json",
    "check:design:strict": "node scripts/check-design-tokens.mjs --strict"
  }
  ```
- CI 接入：仓库当前**没有** `.github/workflows`（已核对），所以：
  1. 先在本机与 `npm run check` 并行使用 `check:design`；
  2. 阶段 5 结束时新增 `.github/workflows/design.yml`：
     ```yaml
     name: design
     on: [pull_request]
     jobs:
       tokens:
         runs-on: ubuntu-latest
         steps:
           - uses: actions/checkout@v4
           - uses: actions/setup-node@v4
             with: { node-version: 22, cache: npm }
           - run: npm ci
           - run: npm run check:design
           - run: npm run check
           - run: npm test
     ```
  3. 若团队不使用 GitHub Actions，则把同一命令挂到现有发布脚本前；脚本本身不依赖 CI。
- 不做的：不在本阶段接入 stylelint/postcss（新增依赖），不要求一次清空历史违规。

### 4.6 `docs/mobile.md` 需要同步的段落

| 位置 | 现状 | 改法 |
|---|---|---|
| 30 行（ProjectPicker 手机形态） | “全高 bottom sheet” | 若 3.2 保持现状则不改；若改成 FullscreenPage，改为“全屏页，右上完成”并补返回语义 |
| 95-99 行（导航按钮） | 手写“手机模态层统一使用 iPhone 导航栏语言” | 保留规则，补一句“由 `Sheet`/`FullscreenPage` 原语统一实现，业务组件不再手写取消/完成按钮”，并指向 `docs/design-system.md` |
| 121-128 行（其余手势） | 只写“底部 sheet 支持把手拖动关闭（项目表单、添加 Agent、子代理面板）” | 改为“所有 `Sheet` 支持把手拖动；项目菜单/发送失败/附件 action sheet 是否可拖由 `Sheet draggable` 决定”，列清新纳入的 sheet |
| 140 行（420ms 曲线） | 写死 `420ms cubic-bezier(.32,.72,0,1)` | 改为引用 token（`--dur-page`/`--ease-page`），保留数值说明；TS 与 CSS 的事实源见 `01-tokens.md` |
| 142-180 行（验收） | 手写 13 条真机步骤 | 增补：所有 Overlay 的返回栈只关栈顶；sheet 下拉；键盘不遮挡；大字号；Popover 在 959/960 切换 |
| 184 行（已知边界） | 冷启动先到列表 | 追加“CSS 断点字面量由检查脚本约束，不是运行时单一来源”；如产品仍接受 iOS 26 右缘前进现象，保留 119 行说明 |

---

## 5. 双端验收矩阵

记号：L=布局/尺寸/无溢出，C=关闭动作（取消/完成/X），B=返回手势与 history 栈，K=键盘/焦点，S=安全区，D=下滑关闭，T=字号缩放（小/标准/大/特大），F=焦点循环/Esc，R=reduced-motion。

| 界面 | 桌面 Chrome（1440×900，另测 959/960 边界） | iPhone PWA（390×844；390/430/320 宽） | 必须真机 |
|---|---|---|---|
| 启动 / 登录 / 断线重连 | L,C=不适用,F,R | L,K（令牌输入）,S,T | 是（键盘与安全区） |
| 项目列表 / 项目卡 / 会话行 | L,C,F,R；左滑不启用；hover | L,B（无返回，根页）,S,T,D=不适用；左滑关闭；长按菜单 | 是（左滑、安全区） |
| 对话流 / 折叠 / 胶囊 / 刻度 | L,F,R；滚动与虚拟列表 | L,B（左缘返回）,S,T；胶囊回跳；刻度点按 | 是（左缘手势、动画冻结） |
| 输入区 + 附件菜单 | L,C=Esc/遮罩,F,R；popover 不遮挡 | L,K,D,C=取消,S,T；拍照入口；发送后键盘偏好 | 是（键盘、visualViewport） |
| 斜杠命令 / 文件候选 popover | L,C=Esc,方向键/Enter,F | L,K（候选不超出可视区）,C=Esc/点外部 | 是（键盘） |
| 模型与思考强度 | L,C=点外部/Esc,F；上下翻转 | L,C=完成/下滑,D,S,T | 是（下滑、安全区） |
| 权限模式 | L,C=点外部/Esc,F；危险确认焦点 | L,C=取消/完成,D,S；危险确认 alert | 是（焦点与安全区） |
| 项目文件选择（Composer） | L,C=点外部/取消,F | L,C=取消/添加,B,K,S,T；全屏页 | 是（键盘、返回） |
| 新建项目选择器 | L,C=取消/X,F；路径与分栏 | L,C=取消/接入,B,S,K；两页导航 | 是（键盘、返回） |
| 设置（5 个 pane） | L,C=X/Esc,F；桌面源列表 | L,C=完成,B,S,T,D=不适用（全屏页） | 是（安全区、字号） |
| 文件预览（文本/图片/PDF/HTML） | L,C=X/Esc,F；滚轮缩放、拖拽 | L,C=完成,B,S,T；双指缩放、翻页 | 是（双指、安全区） |
| 工具面板（文件/子代理/后台/浏览器） | L,C=X/Esc,F；右栏拖宽 280–720 | L,C=完成,B,S,K（远程浏览器键盘）,T | 是（键盘、返回、安全区） |
| 子代理 sheet | L,C=X/Esc,F；桌面无此入口 | L,C=完成,B,D,S,T | 是（下滑、返回） |
| Agent 切换器 / 关闭菜单 | L,F；桌面标签栏 | L,C=取消,B,D,S,T；长按 520ms；横滑 | 是（长按、横滑） |
| 项目菜单 / 关闭项目/会话/Agent | L,C=Esc/点外部,F；popover 翻转 | L,C=取消,B,D,S,T；危险确认 alert | 是（下滑、返回） |
| 通知横幅 / PWA 提示 | L,C,F,R | L,C=上滑关闭,S,D；输入聚焦时隐藏；主屏幕应用条件 | 是（上滑、输入框焦点） |
| 全局 | 959/960 边界；拖拽 resize；hover/focus | 系统返回逐层；安全区；键盘；reduced-motion；大字号 | 是 |

**必须真机、不能用 959px 模拟代替的项**：

1. iOS 主屏幕 PWA 是否存在系统返回/前进，以及自定义左缘手势的叠加（`docs/mobile.md:111,119` 已记录 iOS 26 右缘前进）。
2. 软键盘：`visualViewport` 高度、`--app-height`、输入区是否被遮挡、发送后键盘保持/收起（依赖 `InputSettings`）。
3. 安全区：刘海、Home indicator、横屏；`env(safe-area-inset-*)` 在 390/430/320 宽的真实值。
4. Sheet 下拉：手指从把手拖动的速度/位移阈值，以及中途被 iOS 系统手势抢走后的恢复（记忆 `ios-pwa-frozen-animations`）。
5. 通知点击/冷启动深链与“单条通知消失”推断（`PwaPrompts.tsx:189-311`）。
6. `focus-visible` 在 iOS Safari 的表现：脚本 focus 可能画出不期望的焦点环（SubagentSwitcher.tsx:88-90 的注释已说明）。
7. 原生 `<select>` 弹层（LiveBrowser 654-669）与远程页面键盘输入。
8. 性能：1000+ 消息虚拟列表上同时打开 sheet/popover 的滚动帧率（`Conversation.tsx:1250` 起）。

---

## 6. 总时间线与依赖

### 6.1 甘特式顺序（以 2 名工程师并行、1 人天=1 工作日估算）

```text
第 1 周   P0 基线冻结/截图 ── P1 tokens ──────────────┐
第 2 周   P2a 低风险原语 ── P2b Overlay 家族 ─────────┤
第 3 周   [P4.1 断点事实源] ── P3.1 设置 ── P3.2 项目选择器
第 4 周   P3.3 模型/权限 ── P3.4 对话（1） ── P3.5 工具（1）
第 5 周   P3.4 对话（2） ── P3.5 工具（2） ── P3.6 App 共享 Modal
第 6 周   P4.2/4.3 断点与 CSS ── P5 收口 ── 双端验收/真机
```

### 6.2 分阶段人天

| 阶段 | 内容 | 人天 | 前置 | 可并行 |
|---|---|---|---|---|
| 0 | 基线冻结、截图、验收清单 | 0.5–1 | 无 | 否 |
| 1 | token 层（01-tokens） | 4–6 | 0 | 否（关键路径） |
| 2a | Icon/Button/IconButton/Switch/SegmentedControl/ListRow/Field/StateView | 3–4 | 1 | 与 2b 部分并行 |
| 2b | Overlay/Sheet/AlertDialog/FullscreenPage/Popover | 4–5 | 1；与 2a 共享 token | 与 2a 部分并行（关键路径） |
| 3.1 | 设置系列 | 1.5–2 | 2a | 与 3.2/3.3 并行 |
| 3.2 | ProjectPicker | 1.5–2 | 2a+2b | 与 3.1/3.3 并行 |
| 3.3 | Config/Permission | 2–2.5 | 2a+2b | 与 3.1/3.2 并行 |
| 3.4 | Conversation | 2.5–3.5 | 2b | 与 3.5 并行 |
| 3.5 | Tools/FileViewer/LiveBrowser | 3–4 | 2b | 与 3.4 并行 |
| 3.6 | App 共享 Modal/action sheet | 2.5–3.5 | 2b；建议在 3.3–3.5 后 | 否（关键路径） |
| 4 | 移动端事实源 + CSS + 双端回归 | 1.8–2.8 | 3.6（4.1 可提前） | 部分 |
| 5 | 收口（死代码/参数/图标/文档/脚本） | 2–3.5 | 3/4 | 图标与文档可并行 |
| **合计** | | **28–40** | | |

### 6.3 关键路径与串行边界

- **必须串行**：0 → 1（token 决定原语外观）→ 2b（Overlay 家族）→ 3.3/3.4/3.6（弹层最复杂）→ 4（若 4.1 不提前）→ 5。
- **可并行**：2a 与 2b 在 token 完成后可两人分头；3.1/3.2/3.3 三个 PR 文件重叠少，可并行；3.4 与 3.5 文件不重叠，可并行。
- **不要并行**：3.4 与 3.6 都改 App/Conversation 的弹层边界（3.6 改 App，3.4 改 Conversation，重叠只在 `Conversation.tsx` 的 ConfigPicker 调用——如果 3.3 已完成，3.4 不应再改 App）。为降低 rebase，3.6 最后。
- **4.1 提前**：建议把断点事实源作为 3.1 之前的小 PR 合并；否则 3.4/3.6 完成后还要再改一次 App/Conversation，增加冲突。
- **单人串行估算**：约 6–9 周；两人并行：约 4–6 周（含真机验收窗口）。

### 6.4 各 PR 人天汇总

| PR | 人天 |
|---|---|
| 3.1 设置 | 1.5–2 |
| 3.2 ProjectPicker | 1.5–2 |
| 3.3 Config/Permission | 2–2.5 |
| 3.4 Conversation | 2.5–3.5 |
| 3.5 Tools/FileViewer/LiveBrowser | 3–4 |
| 3.6 App Modal/action sheet | 2.5–3.5 |
| **阶段 3 合计** | **13–17.5** |

---

## 7. 风险登记

| # | 风险 | 触发条件 | 影响 | 缓解 | 验证/回滚 |
|---|---|---|---|---|---|
| 1 | 返回手势与 history 栈错层 | 原语与业务同时调用 `useHistoryDismiss`；菜单→确认连续关闭；清理延迟 | 一次返回关两层/退不出弹层/多一次空返回 | 每个 Overlay 只允许一次 hook；迁移时删除业务 hook；保留 `cleanupDelayMs`；用 `history-overlay.test.ts` 的栈语义做回归 | 手工：对话→菜单→确认；刷新后按返回；单独 revert PR |
| 2 | iOS 主屏 PWA 退后台后动画冻结 | 退后台时 sheet 处于打开/过渡中；iOS 冻结 CSS 动画 | sheet 停在半开、列表 inert 假死 | 复用 `src/animation-resume.ts` 与 `clearPaneDrag` 的 backstop；Overlay 关闭状态以 React state 为准，不依赖动画结束事件 | 真机：打开 sheet→退后台→回前台；真机记录；必要时回滚 3.6 |
| 3 | 弹层焦点陷阱冲突 | Modal/Subagent/Tools 三套陷阱同时存在；全局 Esc（App.tsx:436）与工具抽屉的 `aria-modal` | Tab 逃逸到背景、Esc 关错层、输入框失焦 | 陷阱只保留在 Overlay/Sheet；同 PR 删除 1013-1031 与 SubagentSwitcher 85-101；统一 `aria-modal` 判定 | Tab/Shift+Tab/Esc 手工矩阵；`tests/modal.test.ts`、`tests/scrim.test.ts` |
| 4 | 视觉回归 | 原语 CSS 与旧 CSS 叠加/覆盖；SegmentedControl 重绘；阴影/圆角差异 | 像素变化、密度不一致 | 阶段 3 只等价迁移；旧类名保留；阶段 1 的视觉统一另批；改前/改后截图 | 每个 PR 截图；发现差异回滚单个 PR |
| 5 | 并发改动冲突 | 3.4/3.6 同改 App/Conversation；3.1/3.3 同改 settings/conversation CSS | rebase 冲突、测试互相踩 | 按 6.3 分波次；短分支、每日 rebase；文件级 owner；3.6 最后 | CI/本地 `npm run check`；冲突大时重排 PR |
| 6 | 测试覆盖缺口 | Settings/Notification/Permission 无组件级测试；SSR 测试只覆盖首屏 | 迁移后行为回归未被发现 | 每个原语加最小测试；为 Settings/Notification 加 SSR 文本/aria 断言；双端手工矩阵 | `npm test` + 手工矩阵；缺口列入 8 节 |
| 7 | z-index 冲突 | 现有裸值散落：菜单 50/51（styles.css:1 内联）、PWA 提示 69（pwa-prompts.css:6）、工具面板 80（styles.css:1 内联）、子代理 sheet 90（subagents.css:17）、Modal 100、权限 scrim/pop 109/110（styles.css:390,392）、权限确认 129/130（styles.css:413-414）、通知栈 200（notices.css:21）；新 Overlay 若再写裸值会叠错层 | 横幅被遮、弹层在错误层、确认框被 sheet 盖住 | 阶段 2 定义 `--z-*` 阶梯并保持现有语义：content 0–20、popover/menu 50、pwa-prompt 69、tool-drawer 80、sheet 90、modal/fullscreen 100、picker 110、alert 130、notice 200；业务不再写裸值 | 双端同时打开通知/弹层；回滚 3.6 |
| 8 | 安全区/键盘双重内边距 | Overlay 自带 `env(safe-area-inset-*)`，业务 CSS 也加 | 底部多出空白/内容被顶起 | 原语负责外层安全区，业务只负责内容内边距；迁移时 grep 38 处并逐项去重 | 真机 390/430/320；横屏；键盘开/关 |
| 9 | 远程浏览器键盘被抢 | `AlertDialog`/`Sheet` 打开时焦点陷阱接管 `textarea` | 无法向网页输入 | LiveBrowser 的弹窗不使用全局焦点陷阱，或只在 dialog 内 trap；保留 `keysRef` 手动聚焦 | 真机：网页弹 prompt→输入→确定；回滚 3.5 |
| 10 | 数据/草稿丢失 | Overlay 卸载 Conversation；焦点/滚动副作用 | 草稿、滚动位置、流式输出丢失 | 不改变组件树挂载关系；只换弹层外壳；`Conversation` key 不变；回归 `tests/conversation.test.ts` | 发送中打开/关闭所有弹层；回滚单 PR |

---

## 8. 计划阶段无法验证、必须实施时验证的项

1. **像素等价**：所有界面的改前/改后截图对比；本计划只能给出方法和检查点，不能给出“像素一致”的结论。
2. **iOS 真机手势**：左缘返回、iOS 26 右缘前进、Sheet 下拉、通知横幅上滑；模拟器与 959px 视口不能代替。
3. **软键盘**：`visualViewport` 高度、`--app-height`、输入框是否被遮挡、发送后键盘保持/收起；必须 iPhone 真机。
4. **安全区真实值**：320/390/430 宽、横屏、刘海/Home indicator；必须真机截图。
5. **焦点可见性**：iOS Safari 对脚本 focus 的 `:focus-visible` 行为（SubagentSwitcher.tsx:88-90 已记录）；必须真机。
6. **原生 `<select>`**：LiveBrowser 的三个选择器在 iOS 上的弹层样式/定位；计划保留原生控件，但渲染效果待验证。
7. **性能**：1000+ 消息虚拟列表 + 打开 sheet/popover 的滚动帧率；需在真机/低端设备剖面。
8. **history 行为**：刷新后多弹层残留、菜单→确认连续关闭、iOS 前进栈；需真机 + `tests/history-overlay.test.ts` 之外的集成验证。
9. **`prefers-reduced-motion` / `prefers-reduced-transparency`**：现有 CSS 有多处媒体查询，原语新增动画后需逐项验证。
10. **文字缩放极限**：`small/normal/large/xlarge` × 两个作用域，在 320px 宽和 1440px 宽下的换行/截断；需截图。
11. **视觉统一批次**：颜色/圆角/阴影归并后的差异属于阶段 1 的“视觉统一”，不在本计划的等价迁移验收内；必须单独走视觉确认。
12. **CI 实际接入**：仓库当前无 `.github/workflows`；新增 workflow 是否被团队采用、是否有远端 CI，待负责人确认。

---

## 9. 核对与证据索引

- 组件清单：`ls src/components/*.tsx` = 29；`draft-flight.ts` = 1；合计 30。
- 断点：`grep -rn "959\|960" src --include=*.ts --include=*.tsx` 命中 `App.tsx:365,396`、`modal.ts:3`、`Conversation.tsx:547,549,1015,1240`、`PwaPrompts.tsx:39`；`grep -rn "display-mode: standalone"` 命中 `pwa.ts:261`、`PwaPrompts.tsx:99`、`NotificationSettings.tsx:11`。
- history/焦点：`src/use-history-dismiss.ts:49-85`、`src/App.tsx:96,100-117,1013-1031,1132-1143`、`SubagentSwitcher.tsx:85-101`。
- 弹层清单：`App.tsx:90-148,1238-1254,1412,1417-1433`；`PermissionPicker.tsx:77-110`；`ConfigPicker.tsx:200-218`；`SubagentSwitcher.tsx:59-131`；`Conversation.tsx:966-1046,1703-1712`；`AgentSwitcher.tsx:120-129`。
- 开关：`WakeLockSettings.tsx:35`、`NotificationSettings.tsx:219`、`InputSettings.tsx:13`、`App.tsx:1426`。
- 选择控件：`ConfigPicker.tsx:162-190`、`TextSizeSettings.tsx:25-39`、`PermissionPicker.tsx:63-68`、`PreviewScopeSettings.tsx:50-56`。
- 死代码：`grep -rn draft-flight` 为空；`LiveBrowser.tsx:39` 声明 `mobile`、`:115` 未解构。
- 测试耦合：见 1.2.8 的行号。
- 文档：`docs/mobile.md:95-99,121-128,140,142-180,184`。

> 未验证项：阶段 1/2 的最终 token 名与原语 props 尚未产出；本文的 `Overlay`/`Sheet`/`Popover` 用法是接口假设。若 02 改变 API，本计划的 PR 顺序、验收矩阵与风险登记仍成立，只需替换示例中的 props 名。
