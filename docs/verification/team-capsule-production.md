# C 方案生产实现 · 独立验收（Round 2）

- 验收人：verifier-prod（独立于实现者）
- 日期：2026-11-20
- 结论（Round 2）：**PASS，9.7 / 10**。无 P0；Round 1 的 3 个 P1 全部关闭，关闭态按已确认的产品边界复核。
- 历史：Round 1 = 8.0 / 不通过（桌面名册不可滚动、关闭态不可读、lint 1 error），见 §7。

## 0. Round 2 复核

| Round 1 问题 | 复核结果 | 证据 |
| --- | --- | --- |
| P1-1 桌面浮层名册 >5 行不可滚动 | **已修复** | `.team-list` 直接 `max-height:258px; overflow-y:auto`；14 人 `ch=258/sh=908`，滚到底 `st=649.5`（max 650），最后一行 bottom 703 < 浮层 723；40 人 `ch=258/sh=1885`，`st=1626.5`（max 1627），最后可见行 member-40 bottom 676 < 723；到底 `is-scrollable is-at-bottom`、fade 0。手机 sheet `ch=337/sh=2420` 可滚。截图 `r2-1440-fixture14-bottom.png`、`r2-1440-fixture40-bottom.png`、`r2-390-sheet40.png` |
| P1-2 关闭团队无法只读查看成员 | **按确认边界复核通过** | 生产 `chooseRun` 过滤 `run.closed === true`（`server/weeco-runs.ts:139`），lead 页面不会出现关闭团队；防御性关闭态：横幅「团队已关闭 · 仅可查看状态」、0 个 chevron、行状态全 `closed`、无「运行中」、点击成员只出提示「团队已关闭，无法打开成员会话」且不挂载 `.member-panel`。截图 `r2-1440-closed-team.png` |
| P1-3 `npm run lint` 1 error | **已修复** | `npm run lint` exit 0，**0 error / 40 warnings**（未清零 warning 不阻塞） |

Round 2 新增/修正的行为实测：

- failed 且无 session 的成员归入 attention：14 人 fixture 中 qa `state=failed`、`data-state="failed"`、组 `attention`；胶囊「1 失败」；分组 attention 2 / running 2 / submitted 4 / closed 4 / unbound 2 = 14。
- 胶囊头像排序：真实 5 人为 `v d d`（running → submitted），14 人为 `后 v 架`（blocked → running），符合 attention → running → submitted → closed。
- 关闭态成员行无 chevron（0/5），行 aria 含「不可打开：团队已关闭，无法打开成员会话」。
- 未绑定仍不可打开：点 contract 无 `.member-panel`，提示「weeco 未记录这个成员的会话，无法绑定」。
- 文档已同步：≤359px sheet 80dvh、生产不展示 closed run、名册内部纵向滚动（现与实现一致）。

### 回归命令（Round 2 实际执行）

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npm test` | exit 0；1589 tests，1585 pass，4 skip，0 fail（228s） |
| `npm run lint` | exit 0；0 error，40 warnings |
| `npm run build` | exit 0（build `2984be3de479`，134 个前端文件） |
| `git status --porcelain` | 只有预期文件；`TeamRoster` / `team-roster` 全仓无引用 |
| 4311 干净加载 6s | `Runtime.exceptionThrown = 0`，`consoleAPICalled` 0；仅 4×403（对话内 /tmp 图片）、1 SSL 脚本、2 PWA info 环境噪声 |

## 1. 环境与取证方式

- 工作树：`/Users/zhangyw/Developer/better-herder-ui-main`；验收实例 `https://127.0.0.1:4311/`（`server/main.ts`，cwd 即本工作树），token 取自 `/tmp/bh-team-c-4311/access-token`，入口 `/?agent=w4C%3Ap3#token=…`
- 真实团队 run `r-c7d53f3fbea172c9`：5 名成员（4 submitted + verifier-prod running）
- 14 / 40 / 关闭态为 CDP `Page.addScriptToEvaluateOnNewDocument` 包装 `window.fetch`，只替换 `/api/weeco/team` 响应；**未改源码**
- 视口：CDP `Emulation.setDeviceMetricsOverride`，1440×900 / 1100×800 / 390×844 / 320×700
- 每个 CDP 会话先 `Security.setIgnoreCertificateErrors`；否则 CSS 预加载失败会触发 ErrorBoundary，属环境噪声
- 截图：`docs/verification/team-capsule-shots/`（Round 2 前缀 `r2-`）

## 2. 矩阵结果（Round 2）

### 2.1 数据与代码

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 14 人计数互斥、相加 14 | 通过 | attention 2 / running 2 / submitted 4 / closed 4 / unbound 2 = 14；14 个唯一行 |
| blocked / failed 只在 attention | 通过 | backend blocked、qa failed 均在 attention；failed 无 session 不再落入未绑定 |
| `submitted` 全文案 | 通过 | 「已提交（等待验收）」，浮层无「已完成」 |
| 未绑定保留原因、不打开成员 | 通过 | 点 contract 无 `.member-panel`，提示原因 |
| 关闭团队无「运行中」 | 通过 | 5 行全 `closed`，计数「5 已结束」，无「运行中」 |
| 40 人 40 行、closed 折叠 7 行、搜索「成员39」1 行 | 通过 | 40 个唯一 `data-member`；closed 7 行 `hidden`、`aria-expanded=false`；搜索 `member-39` 1 行；计数 10/5/6/12 + 7 = 40 |
| 时长语义 | 通过 | running 才用 now；有 `endedAt` 才「用时」（qa 用时 40 分）；无团队总用时；`lastActivityAt` 不冒充结束 |
| 文案不含 pane/session/gate | 通过 | 浮层与成员面板 header 的可见文本/aria 扫描为空 |
| mismatch 文案 | 通过 | `server/weeco-runs.ts:194` + 单测断言 |
| 只有 lead 有胶囊；非 lead / 无团队不渲染 | 通过 | 非 lead 会话、无团队项目均无胶囊；回 lead 恢复 |
| 旧 TeamRoster 无残留 | 通过 | 全仓 grep 无结果 |
| 成员打开走 openMember + claim + 右栏 | 通过 | 真实 designer-c 打开/返回通过 |

### 2.2 真实 4311 实例

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 1440 / 1100 / 390 / 320 胶囊在 composer 上方、无横向滚动 | 通过 | 1100 右栏打开：胶囊 228×30 @(242,631)，composer 起点 242；对话列 446、右栏 436；四档 `scrollWidth == clientWidth` |
| 320 胶囊不越界 | 通过 | 40 人 fixture 下胶囊 295×32，right=305 < 320；文字完整，仅右侧 caret 被 `overflow:hidden` 裁 5px（`sw 298 / cw 293`） |
| 桌面 popover | 通过 | `data-kind=popover`，role=dialog，360px，锚在胶囊上方 |
| 手机 sheet | 通过 | 390：608px = 72dvh；320：560px = 80dvh（≤359 规则）；左上「取消」44px |
| 搜索 / 筛选 / 分组 | 通过 | designer-c → 1 行；待验收 → 4 行；分组顺序 attention/running/submitted/closed/unbound |
| 14 / 40 桌面滚动与 fade | 通过 | 见 §0；到底 `is-at-bottom`、fade 0；打开后 `is-scrollable` |
| 40 手机滚动 | 通过 | sheet 内 `st` 到 2083（max 2083），可见 9 行 |
| 真实成员 designer-c（桌面/手机） | 通过 | 浮层/sheet 关闭 → `.member-panel`「成员会话 · designer-c」→「团队」返回 lead，右栏关闭 |
| 未绑定 | 通过 | 无右栏，提示可读 |
| 键盘 | 通过 | Enter 打开；桌面焦点进搜索；Esc 关闭且焦点回胶囊（`aria-expanded=false`）；Tab 不逃出 overlay；手机取消回焦 |
| 关闭 mock | 通过 | 胶囊「团队 5 · 已关闭」、横幅只读、无 chevron、点击不打开、提示正确 |
| 应用 pageerror | 通过 | 0 exception / 0 console error（环境噪声已区分） |

## 3. 评分（Round 2）

| 维度 | 满分 | 得分 | 说明 |
| --- | --- | --- | --- |
| 数据/分组/时长正确性 | 2.0 | 2.0 | 计数互斥相加、failed 归 attention、submitted 文案、时长语义全部通过 |
| 生产接线与回归 | 2.0 | 2.0 | lead-only 接线、旧组件删除、tsc/test/lint/build 全 0；关闭 run 由服务端 fail closed，防御态不打开成员 |
| 交互与焦点 | 2.0 | 1.9 | 打开/关闭/搜索/筛选/未绑定/键盘/手机取消全通过；滚动提示出现略晚（P2） |
| 视觉与空间 | 1.5 | 1.4 | 名册可滚动、四档不越界；fade 在打开后约 0.5–2.5s 才出现，320 caret 裁 5px |
| 响应式与可达性 | 1.5 | 1.5 | 四档无横向滚动、44px 触控、sheet 72/80dvh、焦点恢复 |
| 文档与测试证据 | 1.0 | 0.9 | 文档已同步滚动/关闭/80dvh；新增 failed-orphan 测试；fade 时序未写 |
| **合计** | **10** | **9.7** | ≥9.0 且无核心状态错误 → **PASS** |

## 4. 剩余 P2（不阻塞）

1. **fade 提示出现晚**：打开 40 人名册后 `is-scrollable` 约 0.5s 才加，fade 透明度约 2.5s 到 1（首次滚动立即触发）。功能正确，属观感。
2. **320 胶囊 caret 被裁 5px**：`sw 298 / cw 293`，文字完整；40 人大计数时最右 caret 略贴边。
3. 1100 右栏打开时对话列 446px（非任务预估 ~502），已记录为实际值。
4. 关闭态是已确认产品边界：生产 `discoverTeam` 不返回 closed run，关闭态只做状态快照、不打开成员、不发送；未改 claim/写路径。

## 5. 变更范围

```
 M docs/weeco-team.md
 M server/weeco-runs.test.ts
 M server/weeco-runs.ts
 M src/App.tsx
 M src/components/Conversation.tsx
 M src/components/MemberPanel.tsx
 D src/components/TeamRoster.tsx
 D src/components/team-roster.css
 M tests/weeco-member-surface.test.ts
?? .reports/            （团队临时目录）
?? docs/prototypes/team-display/   （其他成员产物）
?? docs/verification/   （本次验收）
?? src/components/TeamCapsule.tsx
?? src/components/team-capsule.css
?? src/team-capsule.ts
```

## 6. 截图

Round 2：

| 文件 | 内容 |
| --- | --- |
| `r2-1440-fixture14.png` | 14 人：attention 2（含 failed）、胶囊 2/1/1/4 |
| `r2-1440-fixture14-bottom.png` | 14 人滚到底，最后一行在视口内 |
| `r2-1440-fixture40-bottom.png` | 40 人滚到底，member-40 完整可见 |
| `r2-1440-closed-team.png` | 关闭态：仅可查看状态、无 chevron |
| `r2-1440-member.png` | 真实 designer-c 右栏 |
| `r2-1100-member.png` | 1100 右栏 + 胶囊完整 |
| `r2-390-closed.png` / `r2-390-sheet40.png` | 390 胶囊 / 40 人 sheet 滚动 |
| `r2-320-capsule40.png` / `r2-320-sheet40.png` | 320 胶囊不越界 / 80dvh sheet |

Round 1：`1440-closed.png`、`1440-popover-clean.png`、`1440-fixture14.png`（修复前裁切）、`1440-fixture40.png`、`1440-unbound-notice.png`、`1100-*.png`、`390-*.png`、`320-*.png`、`1440-member-designer-c.png`、`1440-nonlead.png`、`1440-closed-team.png`、`1440-closed-member*.png`。

## 7. Round 1 历史（已修复）

- 8.0 / 不通过；P1：桌面名册不可滚动（`clientHeight == scrollHeight`，14 人 908/40 人 1885）、关闭态成员不可读且客户端无 closed 守卫、lint 1 error。
- P2：failed 无会话归入未绑定、320 sheet 80dvh 未写文档、文档滚动描述与实现相反、头像取原始前 3、关闭时 lead composer、1100 宽度。
- Round 2 已逐条复核：前三项修复/确认，P2 除 fade 时序与 320 caret 外均已收口。

## 8. 未验证 / 限制

- 真实 closed run 不可达（生产 fail closed，也不能关闭 r-c7d）；关闭态仅用 fetch 注入验证。
- 真实 40 人团队不存在，用 fixture 注入；行高/折叠/搜索为真实渲染。
- 仅 Chromium（ego lite），未上真机 iOS / 微信；`dvh`、safe-area、软键盘未实测。
- 未测 sheet 下滑关闭；未构造真实 mismatch（另一个窗口占用）场景。
