# 团队展示原型 · 独立验收 Round 2

- 日期：2026-11-20
- 角色：verifier（只读原型/共享文件/生产代码；只在 `docs/prototypes/team-display/verification/` 写产物）
- 范围：A `a-collapsible-card`、B `b-rail-team`、C `c-pill-overlay`
- 结论：**P1 全部清零；A 9.50 / B 9.60 / C 9.55，三者 PASS（≥9.0，无核心状态错误）**。主路径 P2 通过；仍有一个 shared-shell 旁路 P2（`?open=<未绑定成员>` 的 toast）和若干非阻塞观察项。

---

## 1. 环境与执行

| 项 | 值 |
| --- | --- |
| 静态服务 | `http://127.0.0.1:4400/docs/prototypes/team-display/<variant>/index.html`（复用现有 4400，未启动 4310/5525） |
| 浏览器 | Playwright 1.64.1 · Chromium 1248 |
| 视口 | 1440×900、1100×800、390×844、320×568 |
| 参数 | `?clean=1`、`?clean=1&members=40`、`?clean=1&closed=1`、`?clean=1&open=backend` |
| 主脚本 | `verification/scripts/round2-verify.mjs` → `scripts/results-round2.json` |
| 补充脚本 | `round2-probe.mjs`（A 总人数/C fade）、`round2-keyboard.mjs`（Tab/Enter/Esc/返回）、`round2-status.mjs`（状态标签/时长/行高）、`round2-openparam.mjs`（未绑定 URL 旁路）、`round2-hit.mjs`（命中区）、`round2-demo.mjs`（demo 控制） |
| 截图 | `verification/shots/round2/{a,b,c}/`：A/B 各 18 张，C 20 张（全部本轮新截） |

主命令：

```bash
cd /Users/zhangyw/Developer/better-herder-ui-main
node docs/prototypes/team-display/verification/scripts/round2-verify.mjs
node docs/prototypes/team-display/verification/scripts/round2-probe.mjs
# 其余 round2-*.mjs 同目录
```

全流程 console error / pageerror / requestfailed：**0**（`results-round2.json` 的所有 `errors` 数组为空）。

---

## 2. P1 复核

### P1-1 A 总人数：PASS

复现：打开 A，分别 `?clean=1`、`?clean=1&members=40`；收起与展开；1440/1100/390/320；另测 1100 右栏打开后。

| 视口 | 14 人收起 | 14 人展开 | 40 人收起 | 40 人展开 |
| --- | --- | --- | --- | --- |
| 1440 | `14 人`，42px | `14 人`，42px | `40 人`，42px | `40 人`，42px |
| 1100 | `14 人`，42px | `14 人`，42px | `40 人`，42px | `40 人`，42px |
| 390 | `14 人`，35px | `14 人`，35px | `40 人`，35px | `40 人`，35px |
| 320 | `14 人`，34px | `14 人`，34px | `40 人`，34px | `40 人`，34px |

- 全部 `getBoundingClientRect().width > 4`、`scrollWidth === clientWidth`、`inScroll=false`（在标题行，不在内部滚动区）。
- 1100 右栏打开、卡片宽 454px 时仍为 `14 人`，42px 可见。
- 320 总人数 10px、摘要 10.5px；不再出现 1px 的 `tc-result`。
- 证据：`shots/round2/a/1440-default.png`、`a/1440-40-open.png`、`a/390-default.png`、`a/320-open.png`、`a/320-default.png`、`scripts/probe-round2.json → aTotals`。

### P1-2 B/C 14 人默认六状态：PASS

复现：`?clean=1` 打开团队/浮层；查 `[data-member]`、`hidden` 祖先、`data-state`、已结束组 `aria-expanded`；再测 40 人。

| 检查 | B | C |
| --- | --- | --- |
| 14 人 DOM 行 | 14 | 14 |
| 14 人未 hidden 行 | 14 | 14 |
| 14 人 `data-state` | 6 种 | 6 种 |
| 14 人已结束组 | `aria-expanded=true` | `aria-expanded=true` |
| 40 人 DOM / 可见 / 已结束 hidden | 40 / 33 / 7 | 40 / 33 / 7 |
| 40 人已结束组 | `aria-expanded=false` | `aria-expanded=false` |

- B/C 14 人打开后 14 行全部在 DOM 且无 `hidden`；部分行在内部滚动区下方属于正常滚动，不是隐藏。
- 四档宽度（1440/1100/390/320）均通过；40 人四档均保持 7 行 `closed` hidden。
- 证据：`b/1440-open.png`、`c/1440-open.png`、`b/1440-40-open.png`、`c/1440-40-open.png`、`c/1440-40-fade-top.png`；`results-round2.json → p1`。

### P1-3 核心状态不得回归：PASS

- 14 行状态标签全部匹配：`blocked→等待审批`、`running→运行中`、`submitted→已提交（等待验收）`、`failed→运行失败`、`closed→已结束`、`unbound→未绑定`；**`bad=[]`**（`probe-status.json`）。
- 团队可见文本无「完成」；`qa` 行是「已提交（等待验收）」。
- 时长来自 fixture：backend `已运行 1 小时 20 分`，qa `用时 39 分钟`，ops `用时 22 分钟`；无伪造结束时间。
- 未绑定 `contract` 点击：A/C 右栏不打开，B 停留在「团队」层且无 `.pt-member`；三者都有可读 toast。
- 关闭态：团队根内无「运行中」；12 已结束 + 2 未绑定；关闭成员 `textarea.disabled=true`；C 额外禁用 lead composer（A/B lead composer 仍可用，符合本轮只读范围）。
- 证据：`a/1440-closed.png`、`b/1440-closed.png`、`c/1440-closed.png`、`a/1440-closed-member.png`、`b/1440-closed-member.png`、`c/1440-closed-member.png`、`a/1440-unbound-toast.png`、`scripts/probe-status.json`。

---

## 3. P2 复核

| P2 | 结果 | 证据 |
| --- | --- | --- |
| 4. A 320 姓名/状态完整、角色隐藏、摘要 ≥10.5px | **PASS**：14/14 `tc-name`、14/14 `tc-state` 未裁切；`tc-role` 14/14 `display:none`；`tc-summary` 10.5px；总人数 34px。 | `a/320-open.png`、`a/320-default.png`、`probe-round2.json`、`results-round2.json → p2.a320` |
| 5. B 计数加性 | **PASS（1440 完整、窄屏紧凑）**：1440 入口 `2 进行中 · 1 待批 · 1 失败`；概览 `2 需要处理 / 2 进行中 / 4 待验收`；筛选/组头同源；40 入口 `10 进行中 · 5 待批 · 6 失败`；概览/筛选 `11 / 10 / 12 / 7`，合计 40，不再出现 3 运行与进行中 2 并存。 | `b/1440-default.png`、`b/1440-open.png`、`b/1440-40-open.png`、`b/390-40-open.png` |
| 6. C 计数与失败 | **PASS**：14 胶囊 `2 进行中 · 1 待批 · 1 失败 · 4 待验收`；40 胶囊 `10 进行中 · 5 待批 · 6 失败 · 12 待验收`；1440/1100 失败人数可见；表头同源。 | `c/1440-default.png`、`c/1100-default.png`、`c/1440-40-open.png` |
| 7. C 40 popover | **PASS**：1440/1100 高度 420px；列表 `sh=1742 / ch=288`；顶部 `c-scrollable=true, c-at-bottom=false, fade opacity=1`；滚到底 `at-bottom=true, fade=0`；搜索「成员39」可见 1 行。 | `c/1440-40-fade-top.png`、`c/1440-40-fade-bottom.png`、`c/1440-40-search-39.png` |
| 8. 内部词 | **主路径 PASS，旁路残留**：14/40/关闭态页面可见文本、`aria-label`/`title`/`placeholder`、点击未绑定 toast 中 `pane`/`session`/`gate` 均为 0（`run.json`/`workspace` 作为观察项存在）。但 shared shell 的 `?clean=1&open=contract|observer` 仍会 toast「…它的 session」「…pane 已被…」。 | `results-round2.json → words`；`round2-openparam.mjs` |
| 9. 共享回归 | **PASS**：390/320 成员面板返回键 44×44；320 `.pt-subline` 单行（高 13px、nowrap、ellipsis）；14/40 `[data-member]` 唯一无重复；未绑定仍不可打开。 | `probe-keyboard.json`、`shared` 结果、`b/320-default.png` |

**P2-5 说明**：B 在 1100 进入顶栏紧凑模式，入口只显示「团队 14」；320/390 入口也只显示总数，320 的筛选数字隐藏。这不是矛盾计数，展示出来的数字全部加性；窄屏收敛符合 brief「窄桌面收成图标 + 数字」。若 lead 要求所有宽度都显示入口/筛选计数，需要另开一条响应式规格。

**P2-8 残留**：`shell.js` 的 `openMember()` 内部 toast 仍是旧文案（`session` / `pane`），只在 URL 直接打开未绑定成员时露出；产品内点击路径已被三个变体各自 guard。这是 shared-shell 的旁路，不是变体界面回归，但按本轮 P2 文本要求应补修。

---

## 4. 全矩阵回归

| 检查 | A | B | C |
| --- | --- | --- | --- |
| 四档加载 console/pageerror/requestfailed | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| 页面横向滚动 | 无（四档） | 无 | 无 |
| 团队区域横向滚动 | 无 | 无 | 无 |
| 14 人 `[data-member]` / 唯一 | 14 / 14 | 14 / 14 | 14 / 14 |
| 14 人六状态 | 六种在 DOM、未 hidden | 同 | 同 |
| 40 人行数 / 唯一 / hidden closed | 40 / 40 / 7 | 40 / 40 / 7 | 40 / 40 / 7 |
| 搜索「成员39」 | 1 行 | 保持 40 DOM，1 行可见 | 1 行 |
| 打开 `member-39` | 「成员会话 · 成员39」 | 同 | 同 |
| backend / 返回 | 打开「成员会话 · 后端」，返回后焦点回行/卡片 | 返回团队列表并聚焦 backend 行 | 返回后关闭右栏，焦点回胶囊 |
| Esc | 关右栏/卡片，焦点回入口 | 关整个右栏，焦点回入口 | 关浮层，焦点回胶囊 |
| Tab → Enter | 21 步可达，Enter 打开 | 同 | 同 |
| 手机点击区 | 行 52、入口 54、返回 44 | 行 52、入口 44、返回 44 | 行 52、入口有效 44、取消 62×44、返回 44 |
| 关闭态 | 无「运行中」，成员 composer 禁用 | 同 | 同；lead composer 也禁用 |
| demo 控制（14/40/关闭） | 切换后行数/摘要正确，错误 0 | 入口 40/关闭摘要正确 | 胶囊 40/关闭摘要正确 |
| 截图 | 18 张 | 18 张 | 20 张 |

说明：B 搜索后 DOM 仍保留 40 行（`hidden`），可见行 1；这满足“行数不丢、搜索只剩目标”。页面内所有 14/40 行均唯一，无重复。

---

## 5. 评分

### 5.1 总分

| 维度 | 分值 | A | B | C |
| --- | --- | --- | --- | --- |
| 信息层级与扫读 | 2.0 | 1.80 | 1.90 | 1.80 |
| 大团队可扩展 | 2.0 | 2.00 | 1.90 | 1.90 |
| 空间占用 | 1.5 | 1.30 | 1.40 | 1.50 |
| 状态真实性 | 1.5 | 1.50 | 1.50 | 1.50 |
| 交互完整 | 1.5 | 1.50 | 1.50 | 1.50 |
| 视觉工艺 | 1.0 | 0.90 | 0.90 | 0.85 |
| 响应式与可达性 | 0.5 | 0.50 | 0.50 | 0.50 |
| **合计** | **10** | **9.50** | **9.60** | **9.55** |
| 判定 | | **PASS** | **PASS** | **PASS** |

### 5.2 A · 9.50 / PASS（Round 1 9.20，+0.30）

- **信息 1.8**：总人数 14/40 稳定可见（P1 修复），收起态三问齐；扣分是摘要 `3 进行中` 与组头 `进行中 2` 仍是重叠口径（blocked 计入 running），40 人 `13 进行中` vs 组头 10。
- **大团队 2.0**：40 行、搜索 1 行、已结束折叠、筛选、内部滚动，无横向。
- **空间 1.3**：收起 56px；展开 403/413/363px；320 仅约 2 行可见，仍不遮 composer。
- **状态 1.5 / 交互 1.5 / 视觉 0.9**：状态标签、时长、未绑定、关闭态全对；Tab/Enter/Esc/返回完整；双列、组头、渐隐维持 Round 1 水准。
- **响应式 0.5**：四档无横滚；320 姓名/状态完整、角色隐藏、摘要 10.5、总人数 34px；54px 入口/52px 行/44px 返回。
- 证据：`a/1440-default.png`、`a/1440-open.png`、`a/320-open.png`、`a/1440-40-open.png`。

### 5.3 B · 9.60 / PASS（Round 1 9.45，+0.15）

- **信息 1.9**：桌面入口「团队 14 · 2 进行中 · 1 待批 · 1 失败」，概览/筛选/组头全部加性；1100/手机顶栏进入紧凑模式只显示团队数（brief 允许），扣 0.1。
- **大团队 1.9**：40 行 + 搜索 + 5 筛选 + 折叠；14 人六状态默认在 DOM（已结束默认展开），但展开后 14 行需内部滚动，因此不是“一屏全见”。
- **空间 1.4**：28px 顶栏入口、420/380px 独立右栏、关闭即恢复对话。
- **状态 1.5 / 交互 1.5 / 视觉 0.9**：状态与时长正确；返回团队列表保留行焦点；未绑定 toast 干净；概览与紧凑列表仍是三者最像产品的。
- **响应式 0.5**：四档无横滚；入口 44、行 52、返回 44；320 少量省略，无重叠。
- 证据：`b/1440-open.png`、`b/1440-40-open.png`、`b/390-40-open.png`、`b/320-open.png`。

### 5.4 C · 9.55 / PASS（Round 1 9.15，+0.40）

- **信息 1.8**：胶囊加性给出 14/2 进行中/1 待批/1 失败/4 待验收，失败人数 1440/1100 可见；表头与分组同源。扣分是 14 人浮层仍需滚动才能看完六组。
- **大团队 1.9**：40 行、搜索、互斥分组、已结束 7 折叠；420px 高度内滚，底部渐隐可感知且到底消失；40 人可见列表仍只有约 4–5 行。
- **空间 1.5**：39px 槽位、360px popover、70dvh sheet、点外部/Esc 快速退回。
- **状态 1.5 / 交互 1.5**：submitted/failed/unbound/closed 全对；成员与 lead composer 只读；焦点陷阱、Esc、外点、返回均通过。
- **视觉 0.85**：fade 修复了硬切，胶囊加性计数仍略宽（320 `sw-cw=6px`，无页面横滚），表头 9–9.5px 偏密。
- **响应式 0.5**：sheet 在 320/390 视口内；行 52、取消 44、胶囊有效 44；320 隐藏「待验收」但保留失败。
- 证据：`c/1440-default.png`、`c/1440-open.png`、`c/1440-40-fade-top.png`、`c/1440-40-fade-bottom.png`、`c/320-open.png`。

---

## 6. 与 Round 1 对比 / 新回归

| 变体 | Round 1 | Round 2 | 变化 | 原因 |
| --- | --- | --- | --- | --- |
| A | 9.20 | 9.50 | +0.30 | 总人数 P1 修复；320 姓名/状态与摘要修复；响应式 +0.10、信息 +0.20 |
| B | 9.45 | 9.60 | +0.15 | 14 人默认六状态 P1 修复；加性计数；返回键 44 |
| C | 9.15 | 9.55 | +0.40 | 14 人默认展开、加性计数、失败常显、fade、返回键 44 |

未发现新的功能回归（14/40 行数、搜索、关闭、成员打开/返回、Esc/焦点、demo 控制均通过）。剩余非阻塞观察：

1. **A 摘要计数仍重叠**：`3 进行中` 含 1 待批；40 人为 `13 进行中` 而组头 10。不是本轮 P2 的 B 范围，但与 B/C 的加性口径不一致，建议后续统一。
2. **B 窄屏计数收敛**：1100 入口、320 筛选数字被隐藏；无矛盾，但无法在窄屏入口直接读出 2 进行中/1 待批/1 失败。
3. **C 胶囊宽度**：320/390 `pill.scrollWidth` 比 `clientWidth` 大 4–6px（不造成页面横滚，失败字样仍可见）；可再压 1–2px。
4. **Internal-word 旁路**：见 P2-8，`shell.js` 的未绑定 toast 仍用 `session`/`pane`；修 shared shell，不动三个变体。
5. `run.json`、`workspace` 作为观察项出现在 14/关闭态的角色文案中（A/B/C 同）；按本轮规则不判 P1。

---

## 7. 结论

- **P1-1 / P1-2 / P1-3 全部清零**，无核心状态错误。
- 全矩阵通过：四档无横滚、0 console/pageerror/requestfailed、14/40 行数唯一、搜索/成员/未绑定/关闭/Esc/44px 均通过。
- 评分：**A 9.50、B 9.60、C 9.55，均 PASS**（≥9.0）。
- 唯一未清的 P2 是 shared shell 的 `?open=<未绑定>` toast 内部词，不改变 PASS，但建议 lead 在 shell 层收口。

## 8. 未验证 / 限制

- 仅 Chromium headless；未跑 Firefox/Safari、iOS 真机安全区/软键盘/VoiceOver；headless `safe-area-inset-*` 为 0。
- 未接真实 weeco API/run.json；所有数据来自 fixture；真实审批/发送/半截数据未测。
- 视觉评分为截图 + 计算样式判断，不含真实设备主观评审；C 的 9–9.5px 辅助字未做 WCAG 对比计算。
- 未启动/重启 4310/5525/4400；未修改原型、共享文件或生产代码。
