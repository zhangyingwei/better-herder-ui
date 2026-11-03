# 阶段 1：Token 层详细方案

> 实施记录见主计划第 17 节。本文的 997/463/83 等数字是计划估算；实际结果为 hex 976、颜色替换 446、时长替换 79，差异原因已在主计划 17.2 说明。


> 基线：仓库 `/Users/zhangyw/Developer/better-herder-ui`，分支 `fix/worktree-capability-probe`，HEAD `ab188c5`，工作区干净。
> 本文所有数字都由本机在 HEAD 上重新统计，命令附在各节；与共享上下文不一致的地方已单列纠偏。
> 图例：✅ 已核验（附 `file:line` 或命令）；⚠️ 需视觉确认；❓ 未验证/待决定。

---

## 0. 结论与范围

**结论：可行，但要分成性质完全不同的两批。**

- **A 批（等价替换，像素不变）**：把与目标 token **值完全相等**的颜色、圆角、阴影、层级、安全区、字号、动效曲线替换成 `var(--token)`。共约 **1,470 处声明级替换**，全部可机械执行，可用截图逐像素比对把「0 像素变化」作为硬门槛。
- **B 批（视觉统一，允许变化）**：把「同一语义、不同色值」的变体归并到主值。现有 667 个不同 hex 里，**415 个只出现 1 次**，252 个出现 ≥2 次；B 批只能覆盖有统计意义的聚类（出现 ≥3 次的 131 个值），其余留给阶段 2/3 随原语重建时处理。
- **阶段 1 不做的事**：不建原语组件、不改业务逻辑、不引入暗色模式、不迁移间距 / 文本行高 / 行高（row height）的业务消费（只定义 token 并说明消费边界）、不合并桌面/手机两套形态。

**阶段 1 交付物（建议 5 个文件 + 1 次迁移）：**

| 产物 | 作用 |
| --- | --- |
| `src/ui/tokens.css`（新建） | 唯一 token 定义文件；在 `main.tsx` 中随主 chunk 导入（放在 `styles.css` 之前，但不要依赖打包顺序，见 1.5） |
| `src/ui/motion.ts`（新建） | 动效常量（曲线/时长）的 TS 事实源，与 tokens.css 由测试锁定 |
| `tests/tokens.test.ts`（新建） | 防回退：var 引用必须已声明、动效常量与 CSS 一致、无重复 `:root` 定义 |
| 13 个既有 CSS 文件 | A 批替换；B 批按聚类分 commit |
| 一次性 codemod（仓库外） | 生成替换 diff 与未映射清单，见第 7 节 |

**明确不在本阶段范围内：**

- 品牌色与模型图标色：`src/components/ModelIcon.tsx:8-39`（33 处 hex）、`--color-claude #d97757`（`styles.css:1` 的 `.agent-mark.is-claude`）——这些是品牌资产，不进入 token。
- 死代码 `src/components/draft-flight.ts:73`（`rgb(243,243,240)`），全仓库无引用，不迁移。
- `index.html:6` 的 `<meta name="theme-color" content="#f5f5f3">` 无法引用 CSS 变量；B 批可考虑改成 `#f6f6f3` 与 `--color-chrome` 对齐，但收益极低，建议不动。
- 运行时变量 `--app-height` / `--app-top`（`App.tsx:294-295`、`304-305`）、`--tool-width`（`App.tsx:972,1412`）、`--h/--delay/--dur`（`Startup.tsx:21`）、`--cv-levels/--cv-level-index`（`ConfigPicker.tsx:183,185`）——它们是运行时布局输入，不是设计 token，继续留在 TS。

---

## 1. 现状核验（基线数字）

### 1.1 文件规模

```bash
wc -l src/styles.css src/components/*.css
```

| 文件 | 行数 | 字节 |
| --- | ---: | ---: |
| `src/styles.css` | 614 | 74,092 |
| `components/conversation.css` | 602 | 64,980 |
| `components/tools.css` | 378 | 38,612 |
| `components/file-viewer.css` | 229 | 23,107 |
| `components/settings.css` | 485 | 21,639 |
| `components/project-picker.css` | 643 | 14,304 |
| `components/background-tasks.css` | 63 | 5,448 |
| `components/empty-state.css` | 54 | 5,541 |
| `components/notices.css` | 157 | 3,907 |
| `components/pwa-prompts.css` | 149 | 3,737 |
| `components/subagents.css` | 40 | 3,633 |
| `components/startup.css` | 128 | 3,187 |
| `components/agent-switcher.css` | 41 | 2,429 |
| **合计** | **3,583** | **264,616** |

> 共享上下文写「总计约 280KB」，当前实测 264,616 字节；`styles.css` 也从「约 41KB」增长到 74KB。以本节数字为准。

### 1.2 颜色

```bash
grep -rhoE "#[0-9a-fA-F]{3,8}\b" src --include='*.css' | tr 'A-F' 'a-f' | sort | uniq -c | sort -rn
```

- ✅ **1,460 处 hex，667 个不同值**：与共享上下文「约 1460 处」一致。
- ✅ 分布：出现 1 次 **415** 个；≥2 次 **252** 个；≥3 次 **131** 个；≥5 次 **41** 个。
- ✅ 无大写 hex；无 4 位简写；**80 处 8 位带 alpha 的 hex**（如 `#3f725414`、`#2020181f`）。
- ✅ rgba/rgb：**125 处，65 个不同值**。
- ✅ 覆盖率事实：出现次数最高的 60 个值只覆盖 1460 次的 **39.0%**（top10 21.2%、top20 26.1%、top40 33.4%）。长尾极重，这是 B 批必须限范围的根本原因。

### 1.3 其他维度

| 维度 | 实测 | 命令/证据 |
| --- | ---: | --- |
| `border-radius` 声明 | 347 处 / 24 个不同值 | `grep -rhoE "border-radius:[^;}]+"` |
| `box-shadow` 声明 | 99 处 / 72 个不同值（含 15 处 `none`） | `grep -rhoE "box-shadow:[^;}]*"` |
| `font-size` 声明 | 540 处 / 60 个不同值 | `grep -rho "font-size:"` |
| `calc(Npx * var(--…-text-scale))` | 572 个表达式 / 29 个不同基准 px | 见 5.1 |
| `env(safe-area-inset-*)` | **51 处 / 10 个文件** | 见 6.1（共享上下文写 38，已纠正） |
| `z-index` 声明 | 46 处 / 25 个不同值 | 见 2.7 |
| `!important` | 22 处（styles 20、conversation 2） | `grep -rc "!important"` |
| `gap` 声明 | 270 处 / 20 个不同值 | 见 2.4 |
| `line-height` 声明 | 136 处 / 26 个不同值 | 见 5.4 |
| `min-height` 声明 | 257 处 / 41 个不同值 | 见 2.5 |
| `currentColor` | 8 处（conversation 5、notices 2、startup 1） | 不改 |
| `transparent` | 72 处，多在渐变/边框 | 不改 |
| 内联 `style={{…}}` | 15 处，无颜色（`ModelIcon` 品牌色除外） | 不改 |
| 动态 `className={\`…\`}` | 88 处 | 与 token 无关，但验收要覆盖状态态 |

### 1.4 现有 token 与消费情况

`styles.css:1` 的 `:root` 定义了：`--ink:#262622`、`--muted:#8c8c83`、`--line:#e8e8e3`、`--accent:#3f7254`、`--surface:#f5f5f2`、`--mono`、`--cv-text-scale:1`、`--ui-text-scale:1`。

实际消费（`grep -ro "var(--x[),]" src --include='*.css' | wc -l`）：

| token | 值 | 消费次数 | 说明 |
| --- | --- | ---: | --- |
| `--ink` | `#262622` | 1 | 仅 `pwa-prompts.css:25` 的 `var(--ink, #262622)` 兜底 |
| `--muted` | `#8c8c83` | **0** | 死 token |
| `--line` | `#e8e8e3` | **0** | 死 token |
| `--surface` | `#f5f5f2` | **0** | 死 token |
| `--accent` | `#3f7254` | 2 | `styles.css:214-215`（未读点/计数） |
| `--mono` | 等宽栈 | 16 | 真正在用 |
| `--ui-text-scale` | 1 | 447 | 全局 UI 字号 |
| `--cv-text-scale` | 1 | 126（conversation 123、settings 3） | 对话字号 |

四套局部 token（✅ 已核验）：

| 文件 | 行号 | 声明 |
| --- | --- | --- |
| `conversation.css` | 2-7 | `--cv-ink:#262624` `--cv-muted:#85857f` `--cv-line:#e7e7e2` `--cv-soft:#f5f5f2` `--cv-mono` |
| `tools.css` | 2-5 | `--tools-ink:#343431` `--tools-muted:#85857f` `--tools-line:#eaeae5` `--tools-mono` |
| `file-viewer.css` | 2-4 | `--fv-line:#eaeae5` `--fv-muted:#85857b` `--fv-mono` |
| `notices.css` | 2-15 | `--notice-*` 共 12 个（唯一在组件文件里写 `:root` 的块） |

跨文件依赖（迁移时必须一起处理）：

- `styles.css:19` 的 `.herdr-notice.is-offline` 使用 `var(--notice-error, #a64f44)` 与 `var(--notice-error-soft, #fbefeb)`，而 `--notice-*` 定义在 `notices.css:2`——**全局样式依赖组件 CSS chunk 的变量**，Notices 未加载时靠兜底值。A 批直接换成 `var(--color-danger)` / `var(--color-danger-soft)`，删掉兜底。
- `notices.css:101` 使用 `var(--tools-muted, var(--notice-info))`，同样跨文件，换成 `var(--color-muted)`。

### 1.5 CSS 加载顺序（影响 token 生效方式）

- `main.tsx:8` 导入 `./styles.css`；12 个组件 CSS 由各自组件 `import`（如 `Conversation.tsx:21`、`Tools.tsx:14`、`SettingsPage.tsx:11`）。
- ✅ 构建产物 `dist/assets/index-qXL4mMzy.css` 的实际拼接顺序并**不**等于 `main.tsx` 的 import 顺序：`tools.css`（偏移 15,869）、`project-picker.css`（5,026）、`notices.css` 的 `:root`（73,855）都在 `styles.css` 的 `:root`（134,398 的 `--ui-text-scale:1`）之前。
- 结论：**不能依赖导入顺序解决同名 token 覆盖**。做法是让 `tokens.css` 成为 `--color-* / --radius-* / --space-* / --text-* / --shadow-* / --z-* / --ease-* / --dur-* / --safe-*` 的唯一定义处，并删除 `notices.css:2` 与 `styles.css:1` 里同名前缀的定义（第 8 节 A10），用 `tests/tokens.test.ts` 防止再出现第二份定义。
- `FileViewer-*.css` 与 `Tools-*.css` 是懒加载 chunk；它们只消费 token，不定义，所以 token 必须随主 chunk 先到位（`main.tsx` 导入即可）。

### 1.6 与共享上下文的差异（纠偏清单）

| 共享上下文 | 实测（HEAD `ab188c5`） | 处理 |
| --- | --- | --- |
| `env(safe-area-inset-*)` 38 处 10 文件 | **51 处**，10 个文件；其中 4 处带 `, 0px` 兜底（`pwa-prompts.css:5,118`、`notices.css:106`、`conversation.css:236`） | 以 51 为准 |
| box-shadow 74 种 | **72 个不同声明**（99 处，15 处 `none`） | 以 72 为准 |
| font-size 唯一声明 75 个 | **60 个不同 `font-size` 值**；`calc(Npx*scale)` 表达式 572 个、29 个基准 px | 两个口径都列出，见 5.1 |
| styles.css 约 41KB | **74,092 字节** | 以实测为准 |
| `var(--accent)` 仅 2 次 | ✅ 一致（`styles.css:214-215`） | — |
| `--muted/--line/--surface` 0 消费 | ✅ 一致 | — |
| 4 套局部 token | ✅ 一致 | — |

---

## 2. Token 完整清单

### 2.1 分层与命名

```
第 0 层  原始色（pigment）        --color-white / --color-black
第 1 层  语义角色（role）         --color-ink / --color-canvas / --color-accent …
第 2 层  几何与节奏                --radius-* --space-* --row-* --text-* --shadow-*
第 3 层  系统层                    --z-* --ease-* --dur-* --safe-*
```

- A 批只消费**值精确相等**的 token：同一个值只有一个 token，不按属性拆分，保证机械替换不会改像素。
- `--color-white` 单独作为原始色存在，因为 `#fff` 同时用于 77 次背景、20 次文字、17 次边框/阴影；强行叫 `--color-canvas` 会在 20 处「深色按钮上的白字」上语义错误。阶段 2 的原语再用 `--color-canvas: var(--color-white)`、`--color-on-accent: var(--color-white)` 这类角色别名。
- 不引入暗色模式；所有 token 都定义在 `:root`，`color-scheme: light` 保留。

### 2.2 颜色 token

#### 2.2.1 文本与墨色

| Token | 值 | 语义 | A 批消费 |
| --- | --- | --- | ---: |
| `--color-white` | `#ffffff` | 纯白（背景/反白文字/高光） | 114 |
| `--color-ink` | `#262622` | 主文本、标题、选中态最强文字 | 35 |
| `--color-ink-soft` | `#44443d` | hover/激活态文字 | 9 |
| `--color-ink-secondary` | `#55554c` | 次级正文、按钮文字 | 14 |
| `--color-muted` | `#8c8c83` | 说明、时间戳、次级标签 | 46 |
| `--color-muted-mid` | `#96968d` | 元信息中间层（对话/工具） | 6 |
| `--color-muted-faint` | `#a3a398` | 弱化元信息 | 7 |
| `--color-placeholder` | `#b3b3a8` | 占位符、禁用文字 | 4 |

#### 2.2.2 表面与填充

| Token | 值 | 语义 | A 批消费 |
| --- | --- | --- | ---: |
| `--color-surface` | `#fafaf7` | 次级卡片/预格式块/安静面板 | 13 |
| `--color-surface-raised` | `#fcfcf8` | 模态、sheet、菜单的纸面 | 7 |
| `--color-chrome` | `#f6f6f3` | 工作台侧栏、工具面板底色 | 6 |
| `--color-fill` | `#f2f2ee` | 搜索框、分段轨道、基础填充 | 20 |
| `--color-fill-hover` | `#f0f0ea` | 白底上的 hover / pressed | 9 |
| `--color-fill-strong` | `#e9e9e2` | 桌面列表行 hover | 5 |
| `--color-fill-selected` | `#e3e3dc` | 桌面列表行选中 | 7 |

> `#f4f4ef`（6 次，手机 agent 卡/设置侧栏）刻意**没有**在 A 批建 token：它与 `--color-chrome` ΔRGB=3、与 `--color-fill` Δ3，属于 B 批要归并的变体（见 3.3）。

#### 2.2.3 分隔线与 iOS 系统色

| Token | 值 | 语义 | A 批消费 |
| --- | --- | --- | ---: |
| `--color-line` | `#eaeae5` | 桌面 1px 实线分隔 | 4 |
| `--color-ios-line` | `#ececef` | iOS 清单/文件预览分隔底色 | 5 |
| `--color-ios-label` | `#1c1c1e` | iOS 主标签（系统 label） | 8 |
| `--color-ios-label-2` | `#3c3c43` | iOS 次标签 | 8 |
| `--color-ios-label-3` | `#8e8e93` | iOS 三级标签/占位 | 9 |
| `--color-ios-fill` | `#f2f2f7` | iOS grouped background | 5 |
| `--color-ios-grabber` | `#d5d5cf` | sheet 抓手 | 3 |
| `--color-ios-separator` | `rgba(60,60,67,.16)` | iOS 分隔线 | 4 |
| `--color-ios-separator-soft` | `rgba(60,60,67,.12)` | iOS 弱分隔线 | 10 |
| `--color-ios-separator-strong` | `rgba(60,60,67,.22)` | iOS 强分隔线（alert 动作栏） | 4 |
| `--color-hairline` | `rgba(85,85,75,.16)` | 手机暖色 hairline | 7 |
| `--color-hairline-soft` | `rgba(85,85,75,.14)` | 手机暖色弱 hairline | 9 |
| `--color-press` | `rgba(120,120,128,.12)` | iOS 按压高亮 | 8 |
| `--color-scrim` | `rgba(0,0,0,.32)` | action sheet 遮罩 | 2 |
| `--color-scrim-soft` | `rgba(0,0,0,.08)` | 列表页压暗 | 3 |

> iOS 系统色单独成族，不并进暖色中性阶：它们对应 `systemLabel/secondaryLabel/systemGroupedBackground`，手机端的设计意图就是系统原生感。B 批再决定是否向暖色靠拢（`docs/mobile.md` 只规定了形态，没有规定色温）。

#### 2.2.4 强调与状态

| Token | 值 | 语义 | A 批消费 |
| --- | --- | --- | ---: |
| `--color-accent` | `#3f7254` | 主色（按钮、选中、链接强调） | 40 |
| `--color-accent-strong` | `#35624a` | 主色按下/深色强调 | 3 |
| `--color-accent-soft` | `#edf2ee` | 主色浅底（选中行、chip） | 4 |
| `--color-accent-line` | `#d5e3d6` | 主色描边 | 1 |
| `--color-accent-ink` | `#3c6849` | 浅底上的主色文字 | 2 |
| `--color-danger` | `#a64f44` | 破坏性动作、错误强调 | 8 |
| `--color-danger-soft` | `#fbefeb` | 错误浅底 | 4 |
| `--color-danger-line` | `#edcdc3` | 错误描边 | 4 |
| `--color-error-text` | `#a46565` | 行内错误文字/增删统计的减 | 7 |
| `--color-error-dot` | `#b16b60` | 错误状态点 | 5 |
| `--color-ios-red` | `#ff3b30` | iOS 动作表单的破坏色 | 4 |
| `--color-warning` | `#9a7228` | 警告文字（离线、等待） | 7 |
| `--color-warning-ink` | `#8a6420` | 警告浅底上的文字 | 4 |
| `--color-warning-dot` | `#c08a2f` | 警告状态点 | 5 |
| `--color-warning-soft` | `#fbf1e2` | 警告浅底 | 1 |
| `--color-warning-line` | `#ecd9b8` | 警告描边 | 1 |
| `--color-link` | `#55719a` | 工具/文件预览中的链接蓝 | 4 |
| `--color-focus` | `#6995ca` | 全局 focus ring | 4 |
| `--color-focus-soft` | `#96b4df` | 工具面板 focus ring | 4 |
| `--color-focus-accent` | `#9db8a4` | 输入框主色 focus 边框 | 4 |
| `--color-info` | `#6d7c87` | 通知 info | 1 |
| `--color-info-soft` | `#eef1f3` | 通知 info 浅底 | 1 |
| `--color-progress` | `#5f7d69` | 通知 progress | 1 |

#### 2.2.5 字体族

| Token | 值 | A 批消费 |
| --- | --- | ---: |
| `--font-sans` | `Inter,-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft Yahei",sans-serif` | 1（`:root`） |
| `--font-ios` | `-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",sans-serif` | 7 |
| `--font-ios-compact` | `-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif` | 3 |
| `--font-mono` | `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace` | 16 处 `var(--mono)` + 3 处字面量 |
| `--font-serif` | `Georgia,"Songti SC",serif` | 1 |

> CSS 字体列表中的空白不参与匹配，codemod 先规范化空白再比对，能把 `-apple-system,BlinkMacSystemFont,"SF Pro Text",…`（4 次）与 `-apple-system, BlinkMacSystemFont, "SF Pro Text", …`（3 次）合成 7 处 `--font-ios`。现有 20 处 `-apple-system` 栈、9 种写法，A 批覆盖 `--font-ios` 7 + `--font-ios-compact` 3 + `--font-sans` 1 + `--font-serif` 1 = 12 处；其余 8 处（含 `Segoe UI`、`Microsoft Yahei`、无中文回退的写法）在 B 批决定是否统一。

### 2.3 圆角

| Token | 值 | 语义 | A 批消费 |
| --- | --- | --- | ---: |
| `--radius-xs` | `4px` | 小 chip / 内联按钮 | 13 |
| `--radius-sm` | `6px` | 输入框、小按钮、项目行 | 32 |
| `--radius-md` | `8px` | 按钮、卡片、图标底 | 35 |
| `--radius-lg` | `10px` | 卡片、手机行图标底 | 45 |
| `--radius-xl` | `12px` | sheet 卡片、面板 | 28 |
| `--radius-2xl` | `16px` | 手机 sheet 顶角 | 4 |
| `--radius-3xl` | `20px` | 手机会话气泡、空态图标 | 4 |
| `--radius-pill` | `999px` | 胶囊 | 19 |
| `--radius-circle` | `50%` | 圆形 | 58 |

- 24 个不同圆角值里，A 批精确覆盖 9 个 token 值，共 **238/347** 声明。
- 剩余 **71** 处是 3/5/7/9/11/13/14/15/18/23px 这 10 个非标值（其中 7px 22 处、9px 18 处最多），进入 B 批（见 8.2 B5）；另外 29 处 `border-radius:0` 与 9 处多值圆角（`16px 16px 0 0` 等）保持字面量，不属于 B 批。

### 2.4 间距

**设计决定：阶段 1 定义 token，但不在 13 个业务 CSS 里替换 `padding/margin`。**

理由（已核验）：现有间距值是 1–56px 的连续整数，`padding/margin/gap` 合计里 8px(187)、10px(140)、12px(122)、6px(109)、14px(101)、4px(91)、2px(88)、5px(65)、7px(61)、9px(52) 全部高频。它不是 4px 栅格，强行归并会改变换行与点击区，属于「视觉统一」而不是「等价替换」。

```css
/* 4px 基准，含半档；只给阶段 2 的原语用 */
--space-0: 0;
--space-2xs: 2px;
--space-xs: 4px;
--space-sm: 6px;
--space-md: 8px;
--space-lg: 10px;
--space-xl: 12px;
--space-2xl: 14px;
--space-3xl: 16px;
--space-4xl: 18px;
--space-5xl: 20px;
--space-6xl: 24px;
--space-7xl: 28px;
--space-8xl: 32px;
--space-10xl: 40px;
--space-touch: 44px;
```

- `gap` 里 185/270 正好落在上述值上（`gap:8px` 42 处最多）；B 批可选做一次 `gap` 精确替换，但**不改** 5/7/9/11/13px 这些非栅格值（各 4–65 处，会移动基线）。
- `padding/margin` 的消费推迟到阶段 2 原语重建，避免 1,000+ 处无视觉收益的 diff。

### 2.5 行高（line-height）与行高（row height）token

行高 136 处、26 个不同值，最高频是 1.5(19)、1.6(18)、1.4(14)、1.55(10)、1.35(9)。同样不做 A 批替换（会改变所有文本块高度），只定义目标阶：

```css
--leading-tight: 1.25;
--leading-snug: 1.4;
--leading-base: 1.5;
--leading-relaxed: 1.65;
--leading-prose: 1.85;
```

行高 token 与 `--row-*` 一样，在阶段 2 随原语落地。

行高（row height，列表行 / 控件高度）：

| Token | 值 | 语义 | 现网相近值 |
| --- | --- | --- | --- |
| `--row-compact` | `36px` | 桌面紧凑列表行、设置导航项 | 36px(10)、37px(1) |
| `--row-control` | `44px` | 触控最小命中高度 | 44px(52) |
| `--row-list` | `52px` | 手机会话行 | 52px(7)、50px(8) |
| `--row-list-lg` | `56px` | 手机项目/worktree 行 | 56px(7) |

> 行高 token 在 A 批同样不消费：`min-height` 有 41 个不同值，36/44/52/56 只是其中 4 个；替换一半会让代码看起来更不一致，收益要到原语阶段才出现。

### 2.6 阴影与 focus ring

```css
--shadow-raised-soft: 0 1px 2px #24242004;
--shadow-raised: 0 1px 1px #24242008;
--shadow-float: 0 2px 8px #00000009;
--shadow-composer: 0 2px 14px #00000006;
--shadow-menu: 0 5px 20px #33331a18;
--shadow-menu-lg: 0 6px 24px #00000012;
--shadow-popover: 0 18px 50px rgba(30,30,20,.18), 0 2px 8px rgba(30,30,20,.08);
--shadow-sheet: 0 -12px 40px #2020181f;
--shadow-sheet-strong: 0 -12px 40px rgba(30,30,20,.18);
--shadow-modal: 0 24px 70px #20201822;
--shadow-modal-strong: 0 24px 70px #20201833;
--shadow-alert: 0 24px 70px rgba(32,32,24,.3);
--shadow-switch: 0 1px 3px rgba(0,0,0,.2);
--shadow-inset-line: inset 0 0 0 1px #ebebe4;
--shadow-inset-danger: inset 0 0 0 1px #f2e1db;
--ring-accent: 0 0 0 3px #3f725414;
--ring-neutral: 0 0 0 1px #d8d8cc, 0 1px 2px #24241c0f;
--ring-selected: 0 0 0 1.5px #b9ccbe, 0 1px 2px rgba(20,40,25,.07);
--ring-selected-soft: 0 0 0 1.5px #b9ccbe;
```

- A 批只做**整条声明精确匹配**：28/99 处（`styles.css` 11、conversation 4、empty-state 3、file-viewer 3、tools 3、agent-switcher/subagents/project-picker/settings 各 1）。
- 其余 53 个不同阴影（含多层、inset、带 alpha hex）不拆开替换——多层阴影里替换其中一层会改变叠加效果，必须整条匹配。B 批按「浮层高度」归并到 12–15 个 elevation token（见 8.2 B6）。

### 2.7 层级（z-index）

只把**跨组件的全局层** token 化；组件内部的局部层（-1、0、1–7）保持字面量，因为它们只在本组件内部有意义，token 化反而制造假依赖。

| Token | 值 | 使用处（已核验） |
| --- | ---: | --- |
| `--z-mobile-page` | 10 | `styles.css:278` |
| `--z-mobile-conversation` | 20 | `styles.css:311` |
| `--z-menu-scrim` | 50 | `styles.css:1` `.menu-scrim` |
| `--z-menu` | 51 | `styles.css:1` `.project-menu` |
| `--z-pwa-prompt` | 69 | `pwa-prompts.css:6` |
| `--z-mobile-tools` | 80 | `styles.css:1` `.right-tools` |
| `--z-sheet-scrim` | 90 | `styles.css:171`、`subagents.css:17` |
| `--z-sheet` | 91 | `styles.css:172` |
| `--z-conversation-sheet-scrim` | 95 | `conversation.css:524` |
| `--z-conversation-sheet` | 96 | `conversation.css:525` |
| `--z-modal-scrim` | 100 | `styles.css:1` `.modal-scrim` |
| `--z-permission-scrim` | 109 | `styles.css:390` |
| `--z-permission` | 110 | `styles.css:392,425` |
| `--z-alert-scrim` | 129 | `styles.css:413` |
| `--z-alert` | 130 | `styles.css:414` |
| `--z-notice` | 200 | `notices.css:21` |

- A 批替换 **18/46** 处；剩余 28 处是局部层级（1–7 等），保留。
- 注释必须写明层级关系（例如 `--z-permission: 110` 在 `--z-modal-scrim: 100` 之上），否则后续很容易加错层。

### 2.8 动效

```css
--ease-standard: ease;
--ease-pane: cubic-bezier(.32,.72,0,1);   /* 手机页面推进 */
--ease-out: cubic-bezier(.22,1,.36,1);    /* 内容入场 */
--ease-pop: cubic-bezier(.2,.8,.2,1);     /* 弹层出现 */

--dur-instant: 100ms;
--dur-fast: 120ms;
--dur-quick: 150ms;
--dur-base: 160ms;
--dur-slow: 180ms;
--dur-slower: 200ms;
--dur-popover: 220ms;
--dur-dialog: 240ms;
--dur-sheet: 340ms;
--dur-pane: 420ms;
```

- 曲线 A 批精确覆盖 **26/26** 处：`cubic-bezier(.32,.72,0,1)` 19、`cubic-bezier(.22,1,.36,1)` 5、`cubic-bezier(.2,.8,.2,1)` 2。
- 时长 A 批精确覆盖 **83 处**（上表 10 个值）；循环动画时长（2s、5.6s、14s）不是 UI 转场，保持字面量。
- `--ease-standard: ease` 只定义给原语用，A 批不替换裸 `ease`（数量太大且无收益）。

### 2.9 安全区

```css
--safe-top: env(safe-area-inset-top, 0px);
--safe-right: env(safe-area-inset-right, 0px);
--safe-bottom: env(safe-area-inset-bottom, 0px);
--safe-left: env(safe-area-inset-left, 0px);
```

- 只用 top/bottom：top 20 处、bottom 31 处，共 51 处，10 个文件（明细见 6.1）。
- `env(safe-area-inset-top)` 无兜底 → 改成 `var(--safe-top)` 后在定义处带 `0px` 兜底，语义更稳。
- 用法保持原样：`calc(var(--safe-bottom) + 8px)`、`max(9px, var(--safe-bottom))`、`padding: var(--safe-top) 10px 0`。

### 2.10 `src/ui/tokens.css` 完整草案

```css
/* Design tokens for the workbench.
   This is the only file that defines these names. Component CSS only consumes.
   A-batch values are value-equal to the old literals (CSS whitespace normalized). */
:root {
  color-scheme: light;

  /* ── Font families ─────────────────────────────────────────── */
  --font-sans: Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft Yahei", sans-serif;
  --font-ios: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
  --font-ios-compact: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --font-serif: Georgia, "Songti SC", serif;

  /* ── Type scale ──────────────────────────────────────────────
     var() inside a custom property is resolved on the element that
     DECLARES it, so a --text-scale indirection would not re-resolve in
     descendants. The conversation scope therefore re-declares the whole
     text scale below (see the block after :root). */
  --text-2xs: calc(8px * var(--ui-text-scale));
  --text-xs: calc(9px * var(--ui-text-scale));
  --text-sm: calc(10px * var(--ui-text-scale));
  --text-md: calc(11px * var(--ui-text-scale));
  --text-base: calc(12px * var(--ui-text-scale));
  --text-lg: calc(13px * var(--ui-text-scale));
  --text-xl: calc(14px * var(--ui-text-scale));
  --text-2xl: calc(15px * var(--ui-text-scale));
  --text-3xl: calc(16px * var(--ui-text-scale));
  --text-4xl: calc(17px * var(--ui-text-scale));
  --text-display: calc(23px * var(--ui-text-scale));

  --leading-tight: 1.25;
  --leading-snug: 1.4;
  --leading-base: 1.5;
  --leading-relaxed: 1.65;
  --leading-prose: 1.85;

  /* ── Colors ────────────────────────────────────────────────── */
  --color-white: #fff;

  --color-ink: #262622;
  --color-ink-soft: #44443d;
  --color-ink-secondary: #55554c;
  --color-muted: #8c8c83;
  --color-muted-mid: #96968d;
  --color-muted-faint: #a3a398;
  --color-placeholder: #b3b3a8;

  --color-surface: #fafaf7;
  --color-surface-raised: #fcfcf8;
  --color-chrome: #f6f6f3;
  --color-fill: #f2f2ee;
  --color-fill-hover: #f0f0ea;
  --color-fill-strong: #e9e9e2;
  --color-fill-selected: #e3e3dc;

  --color-line: #eaeae5;

  --color-accent: #3f7254;
  --color-accent-strong: #35624a;
  --color-accent-soft: #edf2ee;
  --color-accent-line: #d5e3d6;
  --color-accent-ink: #3c6849;

  --color-danger: #a64f44;
  --color-danger-soft: #fbefeb;
  --color-danger-line: #edcdc3;
  --color-error-text: #a46565;
  --color-error-dot: #b16b60;

  --color-warning: #9a7228;
  --color-warning-ink: #8a6420;
  --color-warning-dot: #c08a2f;
  --color-warning-soft: #fbf1e2;
  --color-warning-line: #ecd9b8;

  --color-link: #55719a;
  --color-focus: #6995ca;
  --color-focus-soft: #96b4df;
  --color-focus-accent: #9db8a4;
  --color-info: #6d7c87;
  --color-info-soft: #eef1f3;
  --color-progress: #5f7d69;

  /* iOS system colors: deliberately separate from the warm paper scale. */
  --color-ios-label: #1c1c1e;
  --color-ios-label-2: #3c3c43;
  --color-ios-label-3: #8e8e93;
  --color-ios-fill: #f2f2f7;
  --color-ios-line: #ececef;
  --color-ios-grabber: #d5d5cf;
  --color-ios-red: #ff3b30;
  --color-ios-separator: rgba(60, 60, 67, .16);
  --color-ios-separator-soft: rgba(60, 60, 67, .12);
  --color-ios-separator-strong: rgba(60, 60, 67, .22);
  --color-hairline: rgba(85, 85, 75, .16);
  --color-hairline-soft: rgba(85, 85, 75, .14);
  --color-press: rgba(120, 120, 128, .12);
  --color-scrim: rgba(0, 0, 0, .32);
  --color-scrim-soft: rgba(0, 0, 0, .08);

  /* ── Radii ─────────────────────────────────────────────────── */
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --radius-xl: 12px;
  --radius-2xl: 16px;
  --radius-3xl: 20px;
  --radius-pill: 999px;
  --radius-circle: 50%;

  /* ── Spacing (consumed by primitives in phase 2; not by business CSS in phase 1) */
  --space-0: 0;
  --space-2xs: 2px;
  --space-xs: 4px;
  --space-sm: 6px;
  --space-md: 8px;
  --space-lg: 10px;
  --space-xl: 12px;
  --space-2xl: 14px;
  --space-3xl: 16px;
  --space-4xl: 18px;
  --space-5xl: 20px;
  --space-6xl: 24px;
  --space-7xl: 28px;
  --space-8xl: 32px;
  --space-10xl: 40px;
  --space-touch: 44px;

  --row-compact: 36px;
  --row-control: 44px;
  --row-list: 52px;
  --row-list-lg: 56px;

  /* ── Elevation ─────────────────────────────────────────────── */
  --shadow-raised-soft: 0 1px 2px #24242004;
  --shadow-raised: 0 1px 1px #24242008;
  --shadow-float: 0 2px 8px #00000009;
  --shadow-composer: 0 2px 14px #00000006;
  --shadow-menu: 0 5px 20px #33331a18;
  --shadow-menu-lg: 0 6px 24px #00000012;
  --shadow-popover: 0 18px 50px rgba(30, 30, 20, .18), 0 2px 8px rgba(30, 30, 20, .08);
  --shadow-sheet: 0 -12px 40px #2020181f;
  --shadow-sheet-strong: 0 -12px 40px rgba(30, 30, 20, .18);
  --shadow-modal: 0 24px 70px #20201822;
  --shadow-modal-strong: 0 24px 70px #20201833;
  --shadow-alert: 0 24px 70px rgba(32, 32, 24, .3);
  --shadow-switch: 0 1px 3px rgba(0, 0, 0, .2);
  --shadow-inset-line: inset 0 0 0 1px #ebebe4;
  --shadow-inset-danger: inset 0 0 0 1px #f2e1db;
  --ring-accent: 0 0 0 3px #3f725414;
  --ring-neutral: 0 0 0 1px #d8d8cc, 0 1px 2px #24241c0f;
  --ring-selected: 0 0 0 1.5px #b9ccbe, 0 1px 2px rgba(20, 40, 25, .07);
  --ring-selected-soft: 0 0 0 1.5px #b9ccbe;

  /* ── Global stacking order ─────────────────────────────────── */
  --z-mobile-page: 10;
  --z-mobile-conversation: 20;
  --z-menu-scrim: 50;
  --z-menu: 51;
  --z-pwa-prompt: 69;
  --z-mobile-tools: 80;
  --z-sheet-scrim: 90;
  --z-sheet: 91;
  --z-conversation-sheet-scrim: 95;
  --z-conversation-sheet: 96;
  --z-modal-scrim: 100;
  --z-permission-scrim: 109;
  --z-permission: 110;
  --z-alert-scrim: 129;
  --z-alert: 130;
  --z-notice: 200;

  /* ── Motion ────────────────────────────────────────────────── */
  --ease-standard: ease;
  --ease-pane: cubic-bezier(.32, .72, 0, 1);
  --ease-out: cubic-bezier(.22, 1, .36, 1);
  --ease-pop: cubic-bezier(.2, .8, .2, 1);

  --dur-instant: 100ms;
  --dur-fast: 120ms;
  --dur-quick: 150ms;
  --dur-base: 160ms;
  --dur-slow: 180ms;
  --dur-slower: 200ms;
  --dur-popover: 220ms;
  --dur-dialog: 240ms;
  --dur-sheet: 340ms;
  --dur-pane: 420ms;

  /* ── Safe areas ────────────────────────────────────────────── */
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-right: env(safe-area-inset-right, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
  --safe-left: env(safe-area-inset-left, 0px);
}

/* Conversation surfaces own the conversation text scale. This block must
   re-declare every --text-* token: overriding only a scale variable would
   not re-resolve tokens inherited from :root. Verified in Chromium:
   a var()-of-var() indirection stays at the :root computed value. */
:where(.conversation, .cv-composer-area) {
  --text-2xs: calc(8px * var(--cv-text-scale));
  --text-xs: calc(9px * var(--cv-text-scale));
  --text-sm: calc(10px * var(--cv-text-scale));
  --text-md: calc(11px * var(--cv-text-scale));
  --text-base: calc(12px * var(--cv-text-scale));
  --text-lg: calc(13px * var(--cv-text-scale));
  --text-xl: calc(14px * var(--cv-text-scale));
  --text-2xl: calc(15px * var(--cv-text-scale));
  --text-3xl: calc(16px * var(--cv-text-scale));
  --text-4xl: calc(17px * var(--cv-text-scale));
  --text-display: calc(23px * var(--cv-text-scale));
}
```

> `--ease-pane` 的实际值在 CSS 中写 `cubic-bezier(.32, .72, 0, 1)`（带空格），与 TS 常量的 `cubic-bezier(.32,.72,0,1)` 是同一函数；测试里做空白规范化再比较。
> 为什么不用 `--text-scale` 间接层：CSS 自定义属性里的 `var()` 在**声明它的元素**上解析，后代只继承已经算好的值。实测（Chromium）：`:root{--scale:1;--text:calc(10px*var(--scale))}`、`.child{--scale:2}`、`.child .a{font-size:var(--text)}` 仍是 10px；只有 `.child{--text:calc(10px*var(--scale))}` 的重新声明才会变成 20px。因此对话作用域必须整组重声明。
> 代价是 11 行重复；换来的是 517 个使用点都能写成 `var(--text-*)`，而不用在每处写 `calc(var(--type-*) * var(--text-scale))`。
> 例外：`settings.css:267,278,455` 的「字号预览」显式演示对话字号，保持 `calc(Npx * var(--cv-text-scale))` 字面量，不替换（见 5.3）。

### 2.11 哪些值不进入 token

| 类别 | 例子 | 原因 |
| --- | --- | --- |
| 品牌色 | `#d97757`（Claude）、`ModelIcon.tsx:8-39` 的 33 个厂商色 | 品牌资产，不随 UI 主题变化 |
| 状态点的强调绿 | `#6f997b`、`#72977b`、`#75907a`、`#7d8f76` 等 | 语义是「运行中」，但色值分散；B 批与 `--color-accent` 的关系需要设计决定 |
| 一次性色（415 个值） | `#8f8f83`、`#929286`、`#97978d`… | 只出现一次，随原语重建处理 |
| 渐变整体 | `linear-gradient(180deg,#f6f6f3,#efefeb)` 等 12 条声明（18 个 `gradient()` 调用） | 部分可做整体 token（如侧栏纸面、棋盘格），但 A 批不动 |
| 8 位 alpha hex（80 处） | `#2020181f`、`#3f725414` | 不做 hex→rgba 自动转换（会引入精度/写法漂移）；只整条阴影/渐变匹配 |
| `currentColor` / `transparent` / `none` | 见 1.3 | 语义颜色，永不替换 |
| `index.html` theme-color | `#f5f5f3` | 无法引用 CSS 变量 |

---

## 3. 颜色聚类映射表

### 3.1 方法与判定规则

1. **A 批只认值相等**：旧值与 token 值完全一致（大小写、空白规范化后比较），按属性无关的方式替换，保证像素不变。
2. **B 批按属性分类**：同一个旧值如果在 `color`、`background`、`border` 里语义不同，必须分开替换。例如 `#e7e7dc` 作为边框应为 `--color-line`，作为背景才可能接近 `--color-fill-selected`；盲目按色值就近会出错。**B 批不允许全局值替换，必须属性感知。**
3. **变体归并分三档**（ΔRGB = 欧氏距离，0–441）：
   - Δ ≤ 4：肉眼不可辨，归并后只需截图复核；
   - 5 ≤ Δ ≤ 12：肉眼可辨但在同一色阶内，归并后必须双端截图并签字；
   - Δ > 12：**阶段 1 不归并**，保留字面量，等原语重建时重新定级。
4. 保留主值的原则：同一语义簇里选**出现次数最多**的值作为主值；次数相同选更接近暖纸色系（R≥G≥B）的值；仍相同选更靠中间的值。
5. 所有 B 批项在文档里标 ⚠️，A 批项标 ✅。

### 3.2 A 批：精确颜色映射（45 个 hex + 8 个 rgba）

> 次数为该值在 13 个 CSS 文件中的出现次数；「证据」是代表性位置（`styles.css` 第 1 行是压缩块，用选择器补充定位）。

| # | 旧值 | 次数 | 新 token | 语义 | 证据（file:line） |
| ---: | --- | ---: | --- | --- | --- |
| 1 | `#fff` | 114 | `--color-white` | 白底/反白 | `styles.css:1`（`:root`）、`conversation.css:13`、`tools.css:14` |
| 2 | `#8c8c83` | 46 | `--color-muted` | 说明/时间 | `styles.css:1`（`.panel-time` 等）、`conversation.css:527`、`notices.css:7` |
| 3 | `#3f7254` | 40 | `--color-accent` | 主色 | `styles.css:1`（`.danger-text` 邻近、`.project-add`）、`agent-switcher.css:18-19`、`notices.css:7` |
| 4 | `#262622` | 35 | `--color-ink` | 主文本 | `styles.css:1`（`:root`、`.sidebar .project-toggle`）、`conversation.css:529`、`tools.css:112` |
| 5 | `#f2f2ee` | 20 | `--color-fill` | 基础填充/hover | `styles.css:67`、`conversation.css:264`、`settings.css:108`、`tools.css:42` |
| 6 | `#55554c` | 14 | `--color-ink-secondary` | 次级文字 | `styles.css:1`（`.agent-tab-switch:hover`）、`conversation.css:217`、`empty-state.css:7` |
| 7 | `#fafaf7` | 13 | `--color-surface` | 次级纸面 | `conversation.css:38`、`file-viewer.css:84`、`settings.css:107`、`tools.css:151` |
| 8 | `#f0f0ea` | 9 | `--color-fill-hover` | pressed/hover 底 | `styles.css:1`（`.project-more-mobile`）、`empty-state.css:11`、`file-viewer.css:70` |
| 9 | `#8e8e93` | 9 | `--color-ios-label-3` | iOS 三级标签 | `styles.css:1`（`.project-more-mobile`、`.worktree-section-head`）、`empty-state.css:40`、`file-viewer.css:166` |
| 10 | `#44443d` | 9 | `--color-ink-soft` | hover/激活文字 | `styles.css:1`（`.project-action:hover`）、`conversation.css:194`、`tools.css:246` |
| 11 | `#a64f44` | 8 | `--color-danger` | 破坏性动作 | `styles.css:1`（`.danger-button`）、`notices.css:13`、`subagents.css:36` |
| 12 | `#fcfcf8` | 7 | `--color-surface-raised` | 模态纸面 | `notices.css:3`、`pwa-prompts.css:24` |
| 13 | `#e3e3dc` | 7 | `--color-fill-selected` | 列表选中 | `styles.css:1`（`.panel-row.selected`、`.panel-item.selected`） |
| 14 | `#a46565` | 7 | `--color-error-text` | 错误文字/删除统计 | `background-tasks.css:15`、`conversation.css:145`、`file-viewer.css:44` |
| 15 | `#a3a398` | 7 | `--color-muted-faint` | 弱化元信息 | `styles.css:1`（`.panel-time`）、`file-viewer.css:27` |
| 16 | `#9a7228` | 7 | `--color-warning` | 离线/等待 | `styles.css:1`（`.connection-status.offline`） |
| 17 | `#f6f6f3` | 6 | `--color-chrome` | 工作台 chrome | `styles.css:1`（`.sidebar` 渐变起点、`.mobile-list-page`）、`tools.css:192` |
| 18 | `#96968d` | 6 | `--color-muted-mid` | 中间元信息 | `conversation.css:258`、`tools.css:93` |
| 19 | `#b16b60` | 5 | `--color-error-dot` | 错误状态点 | `styles.css:1`（`.agent-dot.error`）、`background-tasks.css:42`、`subagents.css:11` |
| 20 | `#c08a2f` | 5 | `--color-warning-dot` | 警告点 | `styles.css:1`（`.connection-status.offline i`、`.waiting-summary i`） |
| 21 | `#e9e9e2` | 5 | `--color-fill-strong` | 桌面行 hover | `styles.css:1`（`.panel-row:hover`、`.panel-item:hover`） |
| 22 | `#b3b3a8` | 4 | `--color-placeholder` | 占位/禁用 | `conversation.css:243`、`tools.css:177,189` |
| 23 | `#8a6420` | 4 | `--color-warning-ink` | 警告浅底文字 | `styles.css:1`（`.attention-banner`、`.offline-notice`） |
| 24 | `#ff3b30` | 4 | `--color-ios-red` | iOS 破坏色 | `styles.css:1`（`.panel-swipe-action`、`.modal-alert`） |
| 25 | `#6995ca` | 4 | `--color-focus` | focus ring | `styles.css:1`（全局 `:focus-visible`、`.settings-choice`） |
| 26 | `#96b4df` | 4 | `--color-focus-soft` | 工具 focus ring | `tools.css:22,96`、`background-tasks.css:10,50` |
| 27 | `#9db8a4` | 4 | `--color-focus-accent` | 输入框 focus | `styles.css:1`（登录框、`.settings-add-row`）、`project-picker.css:231` |
| 28 | `#edcdc3` | 4 | `--color-danger-line` | 错误描边 | `styles.css:1`（`.inline-error`）、`project-picker.css:376`、`settings.css:335` |
| 29 | `#fbefeb` | 4 | `--color-danger-soft` | 错误浅底 | `styles.css:1`、`empty-state.css:5`、`file-viewer.css:64` |
| 30 | `#1c1c1e` | 8 | `--color-ios-label` | iOS 主标签 | `empty-state.css:39`、`file-viewer.css:163,169,178,189,194,195,214` |
| 31 | `#3c3c43` | 8 | `--color-ios-label-2` | iOS 次标签 | `styles.css:1`（`.modal-nav-action.is-leading`）、`file-viewer.css:168` |
| 32 | `#f2f2f7` | 5 | `--color-ios-fill` | iOS grouped bg | `file-viewer.css:205,206,212`、`conversation.css:577,593` |
| 33 | `#ececef` | 5 | `--color-ios-line` | iOS 分隔 | `file-viewer.css:164,212,215,216,222` |
| 34 | `#d5d5cf` | 3 | `--color-ios-grabber` | sheet 抓手 | `styles.css:52,426`、`conversation.css:573` |
| 35 | `#edf2ee` | 4 | `--color-accent-soft` | 主色浅底 | `notices.css:12`、`settings.css:84,321`、`pwa-prompts.css:39` |
| 36 | `#35624a` | 3 | `--color-accent-strong` | 主色按下 | `empty-state.css:41`、`file-viewer.css:181` |
| 37 | `#d5e3d6` | 1 | `--color-accent-line` | 主色描边 | `styles.css:1`（`.branch-label.is-work`） |
| 38 | `#3c6849` | 2 | `--color-accent-ink` | 浅底主色文字 | `styles.css:1`（`.branch-label.is-work`、`.panel-branch`） |
| 39 | `#6d7c87` | 1 | `--color-info` | 通知 info | `notices.css:9` |
| 40 | `#eef1f3` | 1 | `--color-info-soft` | 通知 info 底 | `notices.css:10` |
| 41 | `#5f7d69` | 1 | `--color-progress` | 通知 progress | `notices.css:11` |
| 42 | `#fbf1e2` | 1 | `--color-warning-soft` | 警告浅底 | `styles.css:1`（`.attention-banner`） |
| 43 | `#ecd9b8` | 1 | `--color-warning-line` | 警告描边 | `styles.css:1`（`.attention-banner`） |
| 44 | `#55719a` | 4 | `--color-link` | 工具链接 | `tools.css:146,216,217`、`file-viewer.css:100` |
| 45 | `#eaeae5` | 4 | `--color-line` | 桌面 1px 实线 | `tools.css:4`、`file-viewer.css:2`、`background-tasks.css:8,23` |

> 上表 45 行即 A 批颜色映射全集，合计 463 次；其余 997 次 hex 中：415 个单值、B 批变体、渐变/阴影内颜色、品牌色。

**rgba（8 个）**

| 旧值 | 次数 | 新 token | 证据 |
| --- | ---: | --- | --- |
| `rgba(60,60,67,.12)` | 10 | `--color-ios-separator-soft` | `styles.css:392`（`.permission-pop`）、`conversation.css:543,590,597` |
| `rgba(60,60,67,.16)` | 4 | `--color-ios-separator` | `styles.css:427`、`conversation.css:535` |
| `rgba(60,60,67,.22)` | 4 | `--color-ios-separator-strong` | `styles.css:83,87,418,422` |
| `rgba(85,85,75,.16)` | 7 | `--color-hairline` | `styles.css:137,148,174,501,510,519,525` |
| `rgba(85,85,75,.14)` | 9 | `--color-hairline-soft` | `styles.css:116,241,274,284,287,300`、`tools.css:241,284` |
| `rgba(120,120,128,.12)` | 8 | `--color-press` | `styles.css:38,88,420,430,434`、`subagents.css:26`、`tools.css:248`、`conversation.css:538` |
| `rgba(0,0,0,.32)` | 2 | `--color-scrim` | `styles.css:171`（手机 action sheet 遮罩）、`conversation.css:524` |
| `rgba(0,0,0,.08)` | 3 | `--color-scrim-soft` | `styles.css:283` |

> 计数按「去掉空白后相同」统计；例如 `rgba(60, 60, 67, .12)` 与 `rgba(60,60,67,.12)` 合计 10 处。合计 **47 次**，与 `--color-ios-separator*` 等 token 的 A 批消费量一致。

> rgba 匹配前会把 `rgba(60, 60, 67, .12)` 与 `rgba(60,60,67,.12)` 规范化为同一键；替换时整体替换为 `var(--token)`，不重写数值。

**A 批颜色总量：463/1460 次 hex（31.7%）+ 47/125 次 rgba（37.6%）。**
未覆盖的 997 次 hex 中：415 个单值、其余是 B 批变体与品牌/渐变/阴影内颜色。

### 3.3 B 批：语义相同、色值不同的取舍

#### 3.3.1 中性色变体（按出现次数，Δ ≤ 12 才在阶段 1 归并）

规则：`color` 进入文本阶；`background` 进入表面阶；`border`/`border-*` 进入 `--color-line` 或语义描边。下表按色值给出**候选取舍**，执行时必须先按属性分类，再由截图确认。

| 旧值 | 次数 | 建议 token | 建议值 | ΔRGB | 判定 |
| --- | ---: | --- | --- | ---: | --- |
| `#8e8e86` | 7 | `--color-muted` | `#8c8c83` | 4 | ⚠️ 归并 |
| `#e9e9e3` | 6 | `--color-fill-strong` | `#e9e9e2` | 1 | ⚠️ 归并 |
| `#a3a39a` | 6 | `--color-muted-faint` | `#a3a398` | 2 | ⚠️ 归并 |
| `#f4f4ef` | 6 | `--color-fill`（背景）/ `--color-chrome`（导航底） | `#f2f2ee` / `#f6f6f3` | 3 | ⚠️ 按属性二选一 |
| `#93938c` | 6 | `--color-muted-mid` | `#96968d` | 4 | ⚠️ 归并 |
| `#9a9a90` | 6 | `--color-muted-mid` | `#96968d` | 6 | ⚠️ 归并 |
| `#fafaf8` | 5 | `--color-surface` | `#fafaf7` | 1 | ⚠️ 归并 |
| `#f1f1ed` | 5 | `--color-fill` | `#f2f2ee` | 2 | ⚠️ 归并 |
| `#8a8a80` | 5 | `--color-muted` | `#8c8c83` | 4 | ⚠️ 归并 |
| `#99998d` | 5 | `--color-muted-mid` | `#96968d` | 4 | ⚠️ 归并 |
| `#99998e` | 5 | `--color-muted-mid` | `#96968d` | 4 | ⚠️ 归并 |
| `#a0a096` | 5 | `--color-muted-faint` | `#a3a398` | 5 | ⚠️ 归并 |
| `#a0a093` | 5 | `--color-muted-faint` | `#a3a398` | 7 | ⚠️ 归并 |
| `#44443c` | 4 | `--color-ink-soft` | `#44443d` | 1 | ⚠️ 归并 |
| `#eaeae4` | 4 | `--color-line` | `#eaeae5` | 1 | ⚠️ 归并 |
| `#f0f0eb` | 4 | `--color-fill-hover` | `#f0f0ea` | 1 | ⚠️ 归并 |
| `#efefe9` | 4 | `--color-fill-hover`/`--color-line` | `#f0f0ea` / `#eaeae5` | 2 | ⚠️ 按属性 |
| `#f3f3ed` | 4 | `--color-fill` | `#f2f2ee` | 2 | ⚠️ 归并 |
| `#e2e2da` | 4 | `--color-line` | `#eaeae5` | 8 | ⚠️ 按属性（边框） |
| `#45453f` | 4 | `--color-ink-soft` | `#44443d` | 2 | ⚠️ 归并 |
| `#f5f5f1` | 4 | `--color-chrome` | `#f6f6f3` | 2 | ⚠️ 归并 |
| `#f7f7f2` | 4 | `--color-chrome` | `#f6f6f3` | 2 | ⚠️ 归并 |
| `#ecece5` | 4 | `--color-line` | `#eaeae5` | 3 | ⚠️ 归并 |
| `#8b8b7f` | 4 | `--color-muted` | `#8c8c83` | 4 | ⚠️ 归并 |
| `#b0b0a6` | 4 | `--color-placeholder` | `#b3b3a8` | 5 | ⚠️ 归并 |
| `#41413b` | 4 | `--color-ink-soft` | `#44443d` | 5 | ⚠️ 归并 |
| `#e7e7dc` | 4 | `--color-line` | `#eaeae5` | 6 | ⚠️ 边框，不是填充 |
| `#9b9b90` | 4 | `--color-muted-mid` | `#96968d` | 8 | ⚠️ 归并 |
| `#4a4a42` | 4 | `--color-ink-soft` | `#44443d` | 10 | ⚠️ 归并 |
| `#aaa99f` | 4 | `--color-muted-faint` | `#a3a398` | 12 | ⚠️ 边界值 |
| `#f6f6f2` | 3 | `--color-chrome` | `#f6f6f3` | 1 | ⚠️ 归并 |
| `#fdfdf8` | 3 | `--color-surface-raised` | `#fcfcf8` | 1 | ⚠️ 归并 |
| `#fbfbf8` | 3 | `--color-surface-raised` | `#fcfcf8` | 1 | ⚠️ 归并 |
| `#fbfbf7` | 3 | `--color-surface` | `#fafaf7` | 1 | ⚠️ 归并 |
| `#96968c` | 3 | `--color-muted-mid` | `#96968d` | 1 | ⚠️ 归并 |
| `#f3f3ee` | 3 | `--color-fill` | `#f2f2ee` | 1 | ⚠️ 归并 |
| `#efefeb` | 3 | `--color-fill-hover` | `#f0f0ea` | 2 | ⚠️ 归并 |
| `#e2e5db` | 3 | `--color-line` | `#eaeae5` | 8 | ⚠️ 边框 |
| `#fcfcfa` | 3 | `--color-surface-raised` | `#fcfcf8` | 2 | ⚠️ 归并 |
| `#f3f3f0` | 3 | `--color-fill` | `#f2f2ee` | 2 | ⚠️ 归并 |
| `#e9e9e4` | 3 | `--color-fill-strong` | `#e9e9e2` | 2 | ⚠️ 归并 |
| `#96968b` | 3 | `--color-muted-mid` | `#96968d` | 2 | ⚠️ 归并 |
| `#efefe8` | 3 | `--color-fill-hover` | `#f0f0ea` | 2 | ⚠️ 归并 |
| `#a1a197` | 3 | `--color-muted-faint` | `#a3a398` | 3 | ⚠️ 归并 |
| `#a3a39b` | 3 | `--color-muted-faint` | `#a3a398` | 3 | ⚠️ 归并 |
| `#53534e` | 3 | `--color-ink-secondary` | `#55554c` | 3 | ⚠️ 归并 |
| `#fffdf9` | 3 | `--color-surface-raised` | `#fcfcf8` | 3 | ⚠️ 归并（奶油纸） |
| `#f7faf4` | 3 | `--color-surface` | `#fafaf7` | 4 | ⚠️ 归并 |
| `#99998f` | 3 | `--color-muted-mid` | `#96968d` | 5 | ⚠️ 归并 |
| `#93938b` | 3 | `--color-muted-mid` | `#96968d` | 5 | ⚠️ 归并 |
| `#9a9a8e` | 3 | `--color-muted-mid` | `#96968d` | 6 | ⚠️ 归并 |
| `#e0e0d6` | 3 | `--color-line` | `#eaeae5` | 7 | ⚠️ 边框 |
| `#e8f0e9` | 3 | `--color-accent-soft` | `#edf2ee` | 7 | ⚠️ 主色浅底 |
| `#9b9b8f` | 3 | `--color-muted-mid` | `#96968d` | 7 | ⚠️ 归并 |
| `#f7eae5` | 3 | `--color-danger-soft` | `#fbefeb` | 9 | ⚠️ 错误浅底 |
| `#fdf9ef` | 3 | `--color-surface`（若为浅底） | `#fafaf7` | 9 | ⚠️ 语义待确认 |
| `#a8a89e` | 3 | `--color-muted-faint` | `#a3a398` | 9 | ⚠️ 归并 |
| `#aaa99d` | 3 | `--color-muted-faint` | `#a3a398` | 10 | ⚠️ 归并 |
| `#a09a8a` | 3 | `--color-muted-mid` | `#96968d` | 11 | ⚠️ 取消态，需确认 |
| `#4c5b47` | 3 | `--color-ink-secondary` | `#55554c` | 12 | ⚠️ 归并 |
| `#4d5145` | 3 | `--color-ink-secondary` | `#55554c` | 11 | ⚠️ 归并 |

#### 3.3.2 阶段 1 暂不归并（Δ > 12）

这些值代表当前色阶里没有的「第四级」或强调了色温，归并会明显改变观感：

| 旧值 | 次数 | 最近 token | ΔRGB | 说明 |
| --- | ---: | --- | ---: | --- |
| `#68685c` | 5 | `--color-ink-secondary` | 31 | 工具调用正文，比 muted 深 64；保留 |
| `#6d6d63` | 4 | `--color-ink-secondary` | 54 | 图标灰；保留 |
| `#6c6c65` | 4 | `--color-ink-secondary` | 54 | 活动摘要；保留 |
| `#33332d` | 4 | `--color-ink` | 21 | 介于 ink 与 ink-soft 之间；保留 |
| `#33352e` | 4 | `--color-ink` | 23 | 同上；保留 |
| `#33302a` | 3 | `--color-ink` | 18 | 问答卡标题；保留 |
| `#35322a` | 3 | `--color-ink` | 21 | 深色按钮底；保留（也用于背景） |
| `#4b4232` | 3 | `--color-ink-soft` | 13 | 暖棕深色；保留 |
| `#77776d` | 3 | `--color-muted` | 37 | file-viewer 按钮；保留 |
| `#6c6c70` | 3 | `--color-link` | 48 | iOS 文件路径；保留 |
| `#85857b` | 3 | `--color-muted` | 13 | `--fv-muted`；保留（见 3.4） |
| `#b9ccbe` | 3 | `--color-placeholder` | 34 | 选中描边，不是文字；保留 |

**彩色变体（不走中性 Δ 规则，需要设计先定级）：**

| 簇 | 值（次数） | 说明 |
| --- | --- | --- |
| 主色深/浅 | `#617b66`(4)、`#54775b`(4)、`#4f745b`(3)、`#5d8167`(3)、`#7c8d7f`(2)、`#799780`(2)、`#5e705f`(2)、`#6f8a74`(3)、`#4a8060`(1)、`#4a7d5e`(1) | 现有「运行中/已完成/新增」用不同绿；建议 B4 定 3 个：accent、accent-strong、success-dot |
| 错误/危险红 | `#a15950`(6)、`#a15f5f`(4)、`#9d5045`(4)、`#b06553`(2)、`#b04a33`(1)、`#c2543c`(1) | 与 `--color-danger #a64f44`、`--color-error-text #a46565` 重叠；B4 前出对照色板 |
| 警告棕黄 | `#8a6a2f`(5)、`#947431`(4)、`#a9742c`(2)、`#a97c3b`(3)、`#d0921f`(3)、`#8a7a52`(1) | `#8a6a2f` 与 `--color-warning-ink #8a6420` Δ16；B4 决定是否合并 |
| 链接蓝 | `#3c5c80`(2)、`#3c688f`(1) | 与 `--color-link #55719a` Δ42；对话链接与工具链接是否统一需视觉确认 |
| iOS 红 | `#ff3b30` 已进 A 批 token；`#d92d22`(1，按压态) | 按压态是否也要 token 待定 |

> 提醒：这些彩色簇在 B 批**不能按 Δ 距离合并**——颜色语义（成功/警告/错误/链接）比色差更重要。必须由设计先给出「状态色板」，再执行替换。

#### 3.3.3 415 个出现一次的值

阶段 1 **不处理**。规则：当阶段 2/3 重建某个组件时，该组件内的单值随组件一起决定去留；在此之前保持字面量，避免为了「清零」而制造大量主观改动。

### 3.4 四套局部 token 的取舍

| 局部 token | 当前值 | A 批动作 | B 批动作 |
| --- | --- | --- | --- |
| `--cv-ink` | `#262624` | 保留（与 `--color-ink` Δ2，不满足字节相等） | ⚠️ 归并到 `--color-ink`；`#262624` 是 `#262622` 的 2/255 偏移，肉眼无差 |
| `--cv-muted` | `#85857f` | 保留 | ⚠️ 归并到 `--color-muted`（Δ11） |
| `--cv-line` | `#e7e7e2` | 保留 | ⚠️ 归并到 `--color-line`（Δ6） |
| `--cv-soft` | `#f5f5f2` | 保留 | ⚠️ 归并到 `--color-fill`（Δ8） |
| `--cv-mono` | 等宽栈 | 换成 `var(--font-mono)`（缺 Menlo，macOS 上由 ui-monospace 命中，视觉等价） | 删除声明 |
| `--tools-ink` | `#343431` | 保留 | ⚠️ 与 `--color-ink-soft #44443d` Δ22，需确认是否要「工具面板深一档」 |
| `--tools-muted` | `#85857f` | 保留 | ⚠️ 归并到 `--color-muted` |
| `--tools-line` | `#eaeae5` | ✅ 换成 `var(--color-line)` 并删除 | — |
| `--tools-mono` | 等宽栈 | ✅ 换成 `var(--font-mono)` 并删除 | — |
| `--fv-line` | `#eaeae5` | ✅ 换成 `var(--color-line)` 并删除 | — |
| `--fv-muted` | `#85857b` | 保留 | ⚠️ 归并到 `--color-muted`（Δ13） |
| `--fv-mono` | 等宽栈 | ✅ 换成 `var(--font-mono)` 并删除 | — |
| `--notice-surface` | `#fcfcf8` | ✅ → `--color-surface-raised` | — |
| `--notice-line` | `#e5e5da` | 保留 | ⚠️ → `--color-line`（Δ11） |
| `--notice-ink` | `#33332d` | 保留 | ⚠️ → `--color-ink-soft`（Δ21），需确认 |
| `--notice-muted` | `#8c8c83` | ✅ → `--color-muted` | — |
| `--notice-success` | `#3f7254` | ✅ → `--color-accent` | — |
| `--notice-success-soft` | `#edf3ee` | 保留（与 `#edf2ee` Δ1，不满足字节相等） | ⚠️ → `--color-accent-soft` |
| `--notice-info` | `#6d7c87` | ✅ → `--color-info` | — |
| `--notice-info-soft` | `#eef1f3` | ✅ → `--color-info-soft` | — |
| `--notice-progress` | `#5f7d69` | ✅ → `--color-progress` | — |
| `--notice-progress-soft` | `#edf2ee` | ✅ → `--color-accent-soft` | — |
| `--notice-error` | `#a64f44` | ✅ → `--color-danger` | — |
| `--notice-error-soft` | `#fbefeb` | ✅ → `--color-danger-soft` | — |

> A 批做完后，`notices.css` 只剩 `--notice-line`、`--notice-ink`、`--notice-success-soft` 三个局部 token；B 批再删除整块 `:root`。

---

## 4. 逐文件改动表

> 「A 批替换」= 颜色 hex（精确映射）+ rgba + 精确圆角 + 整条阴影 + 全局 z + env 的声明数。
> 「字号」列只统计落在语义字号 token 上的 `calc(Npx*scale)`（见 5.1）。
> 执行顺序 A4–A8 按风险从低到高：先小文件验证 codemod，再动最大的 `styles.css` / `conversation.css`。

| 文件 | A 批替换 | 其中 hex | rgba | 圆角 | 阴影 | 全局 z | env | 字号 | 特殊难点 | 顺序 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `styles.css` | 272 | 134/386 | 23/62 | 68/112 | 11 | 13 | 23 | 126 | 单行压缩块、20 处 `!important`、`:root` 定义要迁出、渐变 4 处、手机态大量 `env()` | A5 |
| `components/settings.css` | 75 | 51/99 | 4/15 | 18/24 | 1 | 0 | 1 | 61 | `.modal label` 特异性 workaround（195-198、311-313）；字号预览 3 处 cv scale 例外 | A6 |
| `components/project-picker.css` | 42 | 20/87 | 2/3 | 17/23 | 1 | 0 | 2 | 31 | 同一个 `calc()` 里两个 env；桌面 Finder / 手机 Files 两套形态 | A6 |
| `components/tools.css` | 122 | 73/226 | 11/18 | 29/42 | 3 | 0 | 6 | 116 | 局部 `--tools-*`；`mask-image` 渐变里的 `#000`；iOS 输入框 `16px` 字面量 | A7 |
| `components/file-viewer.css` | 69 | 47/135 | 0 | 12/17 | 3 | 0 | 7 | 42 | 局部 `--fv-*`；CodeMirror `.cm-*`；4 层棋盘格渐变；容器查询 | A7 |
| `components/conversation.css` | 167 | 81/343 | 6/25 | 67/91 | 4 | 2 | 7 | 114 | 局部 `--cv-*`；122 处 cv 字号表达式；`clamp()` 流体字号；文字渐变；5 处 `currentColor` | A8 |
| `components/notices.css` | 17 | 10/24 | 0 | 5/6 | 0 | 1 | 1 | 2 | 组件里的 `:root` 块；跨文件 `--tools-muted` 兜底 | A4（试点） |
| `components/empty-state.css` | 20 | 10/30 | 0 | 6/8 | 3 | 0 | 1 | 14 | 手机端 iOS 色（`#1c1c1e`/`#8e8e93`） | A8 |
| `components/subagents.css` | 18 | 10/29 | 1/1 | 4/7 | 1 | 1 | 1 | 4 | 单行压缩；sheet `z-index:90` 与项目菜单共用 | A8 |
| `components/pwa-prompts.css` | 15 | 8/26 | 0 | 4/7 | 0 | 1 | 2 | 5 | `env(..., 0px)` 兜底写法；`var(--ink, #262622)` 兜底 | A8 |
| `components/background-tasks.css` | 16 | 11/45 | 0 | 5/6 | 0 | 0 | 0 | 0 | 全部用 `em` 字号（跟随 tools 容器），无 calc 字号可迁 | A8 |
| `components/agent-switcher.css` | 11 | 8/19 | 0 | 2/2 | 1 | 0 | 0 | 0 | 单行压缩；状态点语义色多 | A4（试点） |
| `components/startup.css` | 1 | 0/11 | 0 | 1/2 | 0 | 0 | 0 | 2 | 颜色全在 radial-gradient 与 rgba 光晕里，**A 批无可替换**；B 批整体处理 | A4 验证「无改动」 |
| **合计** | **845** | **463/1460** | **47/125** | **238/347** | **28/99** | **18/46** | **51/51** | **517/572** | 另：动效 83 处时长 + 26 处曲线 | — |

### 4.1 每个文件的具体改法（示例）

**`styles.css`**

- 第 1 行 `:root{…}` 中删除 `--ink/--muted/--line/--accent/--surface`（迁到 `tokens.css`；`--mono` 见 A11），保留 `font-family`、`color`、`background`、`color-scheme`、`--cv-text-scale/--ui-text-scale` 的默认值（`1` 仍由 `text-size.ts` 在运行时覆盖）。
- 注意旧 `--line:#e8e8e3` 是**死 token（0 消费）**，新 `--color-line:#eaeae5` 换的是实际在用的线色；删除旧声明不会改变任何渲染。旧 `--ink` 唯一消费点是 `pwa-prompts.css:25` 的兜底，见下。
- 例：`.modal-scrim{background:#29292144}` 的 `#29292144` 不在 A 映射（8 位暖黑），保留；同一条里的 `z-index:100` → `var(--z-modal-scrim)`。
- 例：`.sidebar{background:linear-gradient(180deg,#f6f6f3,#efefeb)}` → `linear-gradient(180deg, var(--color-chrome), #efefeb)`（只替换精确匹配的 `#f6f6f3`；`#efefeb` 是 B 批变体）。
- 例：`styles.css:19` 的 `var(--notice-error,#a64f44)` → `var(--color-danger)`，同时删除兜底。
- 难点：`!important` 20 处（如 `.danger-text{color:#a75f51!important}`），`#a75f51` 不在 A 映射，保持；`@media(prefers-reduced-motion)` 里的 `!important` 不动。

**`conversation.css`**

- 第 1-11 行的 `--cv-*` 块：A 批只把 `--cv-mono` 换成 `var(--font-mono)`（第 7 行删除），其余 4 个（`--cv-ink/--cv-muted/--cv-line/--cv-soft`）保留到 B。
- 122 处 `calc(Npx * var(--cv-text-scale))` 中 114 处可换成 `var(--text-*)`；8 处非标（19/11.5/13.5/14.5/12.5px）保留。
- 例外：`conversation.css:76` 的 `calc(12px * var(--cv-text-scale, 1))` 带兜底，替换为 `var(--text-base)`（`.conversation` 内重声明的 `--text-base` 已按 cv 字号计算）。
- 渐变：`conversation.css:119` 的文字高光是三段渐变，只替换 `#6c6c65`（不在 A 映射）以外的可匹配色；若整条不匹配就整条跳过。
- `conversation.css:388` 的运行胶囊渐变 `#fff 0% … #f7f9f3 52% …`：`#fff` → `var(--color-white)`；`#f7f9f3` 保留。
- `cv-config-level-thumb` 的 `box-shadow: 0 0 0 .5px #1a1a1410` 是多层阴影，不匹配任何 A token，保留。

**`tools.css` / `file-viewer.css`**

- 两个文件都定义了局部 `*--line`/`*--mono`，A 批先替换**使用处**（`var(--tools-line)` → `var(--color-line)`，`var(--fv-mono)` → `var(--font-mono)`），再删除对应声明；`--tools-ink/--tools-muted/--fv-muted` 保留到 B。
- `tools.css:117` 的 `-webkit-mask-image: linear-gradient(to right, #000 …, transparent)` 里的 `#000` 不映射（`#000` 只有 4 处，且是蒙版，不是 UI 色）。
- `file-viewer.css:106` 的棋盘格：`#e9e9e3`（B 批 → `--color-fill-strong`）与 4 个 `transparent`；A 批不动整条，只替换不可见的 `#fff`（如有）。
- `file-viewer.css:84` 等 `.cm-*` 覆盖：token 会正常继承（CodeMirror 是普通 DOM），不需要额外处理。

**`settings.css`**

- 第 267/278/455 行的字号预览显式使用 `--cv-text-scale`，**必须排除**在字号 codemod 之外，否则预览会跟随 UI 字号，失去演示意义。
- `195-198`、`311-313` 的 `.modal .settings-choice` / `.modal .settings-segment` 是为了压过 `styles.css` 的 `.modal label`；token 替换不改变选择器特异性，但这几行注释要保留，防止下一位工程师误删。

**`notices.css`**

- 删除 `:root` 块（第 2-15 行）中的 9 个可映射 token，替换使用处；保留 3 个（`--notice-line/--notice-ink/--notice-success-soft`）。
- `notices.css:101` 的 `var(--tools-muted, var(--notice-info))` → `var(--color-muted)`；这是跨文件依赖，必须在本文件内完成，不能等 tools 迁移。

**`pwa-prompts.css`**

- `pwa-prompts.css:25` 的 `var(--ink, #262622)` → `var(--color-ink)`；`--ink` 在 A10 删除，兜底必须一起移除。codemod 必须**跳过 `var()` 的兜底值**，否则会生成 `var(--ink, var(--color-ink))`（虽然仍能渲染，但保留了已删除的名字）。
- `pwa-prompts.css:5,118` 的 `env(safe-area-inset-bottom, 0px)` → `var(--safe-bottom)`。

**`startup.css`**

- A 批**没有任何可精确替换的颜色**（11 个 hex 全在 radial-gradient 光晕、透明叠加里，`#3f725413`/`#4a7c5c26`/`#4a7c5c00` 都是 8 位 alpha）。
- 只替换圆角 `border-radius:50%`（1 处）与字号（2 处）。
- 这条「无改动」结果要作为 codemod 的对照：如果脚本报告 startup.css 有颜色替换，说明匹配规则过宽。

**`background-tasks.css`**

- 全部字号是 `.9em/.82em/.92em` 这类相对值（跟随 `.tools` 容器），不进入字号 token；这也是 token 方案必须承认的「另一套缩放机制」。
- 颜色 `#8e8e86`（7 次）是 B 批的 `--color-muted` 候选（Δ4），A 批不替换。

---

## 5. 字号方案

### 5.1 现状

- `font-size` 声明 540 处、60 个不同值；其中 `calc(Npx * var(--ui|cv)-text-scale)` 表达式 572 个、29 个不同基准 px。
- 两个作用域由 `text-size.ts` 维护：`--cv-text-scale` 在 `.conversation/.cv-composer-area`，`--ui-text-scale` 全局（`text-size.ts:13-16`、`applyTextSize` 55-58）。持久化键 `better-herder:text-size:<scope>`（`text-size.ts:12`），默认 1，档位 0.9/1/1.12/1.25（`text-size.ts:11`）。
- 结论：**保留双字号作用域**，不合并成一个变量存值；语义 token 在 `:root` 用 `--ui-text-scale` 定义，在 `.conversation/.cv-composer-area` 用 `--cv-text-scale` 整组重声明。

### 5.2 语义 token 与作用域切换

```css
/* tokens.css — workbench scope */
:root {
  --text-2xs: calc(8px * var(--ui-text-scale));
  --text-xs:  calc(9px * var(--ui-text-scale));
  --text-sm:  calc(10px * var(--ui-text-scale));
  --text-md:  calc(11px * var(--ui-text-scale));
  --text-base: calc(12px * var(--ui-text-scale));
  --text-lg:  calc(13px * var(--ui-text-scale));
  --text-xl:  calc(14px * var(--ui-text-scale));
  --text-2xl: calc(15px * var(--ui-text-scale));
  --text-3xl: calc(16px * var(--ui-text-scale));
  --text-4xl: calc(17px * var(--ui-text-scale));
  --text-display: calc(23px * var(--ui-text-scale));
}

/* tokens.css — conversation scope (must re-declare, see below) */
:where(.conversation, .cv-composer-area) {
  --text-2xs: calc(8px * var(--cv-text-scale));
  /* … same 11 tokens, value-for-value … */
  --text-display: calc(23px * var(--cv-text-scale));
}
```

- **为什么必须重声明**（已实测，❌ 不是理论问题）：CSS 自定义属性里的 `var()` 在**声明它的元素**上解析，后代拿到的是已经算好的值。用 `--text-scale: var(--ui-text-scale)` + `:where(.conversation){--text-scale:var(--cv-text-scale)}` 的间接层，在 Chromium 里 `.conversation` 内的 `var(--text-base)` 仍然是 ui 字号。只有把 `--text-base: calc(12px * var(--cv-text-scale))` 直接在 `.conversation` 上重声明，结果才是 cv 字号。
- 代价：11 行重复（一份 ui、一份 cv）。收益：517 个使用点保持 `var(--text-*)` 的短写法，而不是每处写 `calc(var(--type-*) * var(--scale))`。如果团队更在意「零重复」，可改用后者：token 只定义基准 px（`--type-base: 12px`），使用点写 `calc(var(--type-base) * var(--text-scale))`，同样能正确逐元素解析。
- ✅ 已核验：所有 `.cv-*` 类只出现在 `Conversation.tsx`、`ConfigPicker.tsx`（渲染在 `.cv-composer-area` 内）、`ModelIcon.tsx`（在对话/配置面板内），没有 portalled 到 `.conversation` 之外的 cv 元素（`createPortal` 只出现在 `App.tsx:1242`、`AgentSwitcher.tsx:120`、`PermissionPicker.tsx:77`，都不含 cv 类）。因此「在 `.conversation/.cv-composer-area` 上重声明」覆盖了所有 cv 使用点。
- ✅ `settings.css:267,278,455` 是唯一在 cv 作用域外使用 `--cv-text-scale` 的地方，作为「字号预览」保留字面量。

### 5.3 旧 `calc(Npx * scale)` → 语义 token 映射

| 旧基准 | 出现次数 | 新 token | 说明 |
| ---: | ---: | --- | --- |
| 8px | 3 | `--text-2xs` | 最小状态字（`agent-status-text`） |
| 9px | 31 | `--text-xs` | 极小元信息 |
| 10px | 62 | `--text-sm` | 元信息/caption |
| 11px | 100 | `--text-md` | 标签/按钮文字 |
| 12px | 121 | `--text-base` | UI 默认正文（含 1 处 `var(--cv-text-scale, 1)` 兜底写法） |
| 13px | 81 | `--text-lg` | 强调正文/设置行 |
| 14px | 34 | `--text-xl` | 对话正文基准 |
| 15px | 41 | `--text-2xl` | 手机行标题 |
| 16px | 32 | `--text-3xl` | 手机正文/`max(16px,…)` 防缩放 |
| 17px | 12 | `--text-4xl` | 手机大标题 |
| 23px | 3 | `--text-display` | 对话 h1 / 欢迎标题 |
| **合计** | **520** | — | 占 572 个表达式的 90.9%；扣掉 3 处 settings 字号预览（第 5.2 节的例外）后**实际替换 517 处** |

**不进入 517 处替换的项（合计 52 个非标表达式 + 若干不随字号缩放的固定值）：**

> 下表前 8 行的 52 个表达式就是 A9 后仍保留的 `calc(Npx * scale)`；其余行是更广义的「不替换项」，不计入 572 的分子。

| 值 | 次数 | 原因/建议 |
| ---: | ---: | --- |
| 11.5px | 14 | 在 11 与 12 之间；B 批建议归 12（手机设置行）或保留 |
| 10.5px | 11 | B 批归 10 或 11，需视觉确认 |
| 12.5px | 7 | B 批归 12 |
| 9.5px | 3 | B 批归 9 或 10 |
| 8.5px | 2 | B 批归 8 |
| 13.5px | 1 | B 批归 13 |
| 14.5px | 1 | B 批归 14 |
| 18/19/20/21/22/24/28/30/32/34/35px | 各 1–3 | 大标题/登录页/欢迎页；属于展示字号，B 批再定 `--text-heading` 系列 |
| `clamp(24px,3vw,33px)` | 1 | `conversation.css:183` 的流体标题，保留 |
| `max(16px, calc(16px * scale))` | 11 | 已包含在 16px 的 32 次里，替换为 `max(16px, var(--text-3xl))` |
| 字面量 `12px` | 1 | `conversation.css:72` 的发送失败角标；当前不随字号缩放，**不要**替换（会改变行为） |
| 字面量 `16px` | 1 | `tools.css:281` 的 iOS 输入框；防缩放硬约束，不要替换 |
| `.8em/.82em/.84em/.85em/.9em/.95em/1.2em/1.45em/1.8em` | 20 | `background-tasks.css` 与 file-viewer markdown 标题；相对父级，保留 |

### 5.4 行高

- 136 处、26 个值；A 批**不替换**。
- 目标阶定义在 tokens.css（见 2.5），阶段 2 原语使用；业务 CSS 的行高随原语迁移。
- 理由：行高与字号共同决定文本块高度，任何 0.05 的调整都会移动基线、改变换行，必须走 B 批的视觉验收。

### 5.5 字体族

- 20 处 `-apple-system` 栈、9 种写法；A 批按「空白规范化后完全相等」替换 16 处。
- `background-tasks.css` 的字号是 `em`，但字体族仍可替换（`ui-monospace,…` 9 处）。
- `--mono`（全局）迁移为 `--font-mono`，保留 CSS 变量名兼容：在 `styles.css` 里将 `--mono` 改为 `--mono: var(--font-mono)`？**不建议**——这会让两套命名长期共存。做法：A 批把 `var(--mono)` 16 处全部改成 `var(--font-mono)`，然后删除 `--mono`；局部 `--cv-mono/--tools-mono/--fv-mono` 同样删除。

---

## 6. 安全区与动效

### 6.1 安全区：51 处 / 10 个文件

| 文件 | 处数 | 行号 |
| --- | ---: | --- |
| `styles.css` | 23 | 1（8 处）、36、40、41、50（2 处）、172、285、301（2 处）、425、426、427（2 处）、431 |
| `components/file-viewer.css` | 7 | 174、190、194、206、212、217、222 |
| `components/conversation.css` | 7 | 236、526、534、547、575、590、597 |
| `components/tools.css` | 6 | 241（2 处）、284、298、315、358 |
| `components/project-picker.css` | 2 | 406（top+bottom 同一 calc） |
| `components/pwa-prompts.css` | 2 | 5、118（带 `, 0px`） |
| `components/notices.css` | 1 | 106（带 `, 0px`） |
| `components/settings.css` | 1 | 392 |
| `components/subagents.css` | 1 | 18 |
| `components/empty-state.css` | 1 | 36 |
| **合计** | **51** | — |

替换规则：

| 旧写法 | 新写法 |
| --- | --- |
| `env(safe-area-inset-top)` | `var(--safe-top)` |
| `env(safe-area-inset-bottom)` | `var(--safe-bottom)` |
| `env(safe-area-inset-top, 0px)` | `var(--safe-top)`（兜底移到 token 定义处） |
| `calc(env(safe-area-inset-bottom) + 8px)` | `calc(var(--safe-bottom) + 8px)` |
| `max(9px, env(safe-area-inset-bottom, 0px))` | `max(9px, var(--safe-bottom))` |
| `padding: env(safe-area-inset-top) 10px 0` | `padding: var(--safe-top) 10px 0` |

- ✅ 兼容性：`var(--safe-top)` 在 token 定义里是 `env(..., 0px)`，在不支持 `env()` 的浏览器上整条声明仍有效（回退 0px），比原来无兜底的写法更稳；支持 `env()` 的浏览器行为完全一致。
- 注意 `project-picker.css:406` 是同一个 `calc()` 里两个 env，替换后仍是同一 calc，不要拆成两层。

### 6.2 动效：420ms 曲线的单一事实源

现状（✅ 已核验）：

| 位置 | 内容 |
| --- | --- |
| `App.tsx:84` | `IOS_PAGE_PUSH = { duration: .42, ease: [.32,.72,0,1] }`（motion 库，单位秒） |
| `App.tsx:86` | `PANE_EASE = 'cubic-bezier(.32,.72,0,1)'` |
| `App.tsx:87` | `PANE_SETTLE_MS = 460`（420 + 40） |
| `App.tsx:1189-1190` | `main/list.style.transition = \`transform .42s ${PANE_EASE}\`` |
| `App.tsx:1194` | `dim.style.transition = \`opacity .42s ${PANE_EASE}\`` |
| `styles.css:279` | `.sidebar.mobile-list-page` 的 `transition: transform .42s cubic-bezier(.32,.72,0,1)` |
| `styles.css:283` | `.mobile-list-dim` 的 `transition: opacity .42s …` |
| `styles.css:312` | `.mobile-conversation-page` 的 `transition: transform .42s …` |

**推荐方案：TS 常量是唯一作者入口，CSS token 镜像，测试锁定两者。**

```ts
// src/ui/motion.ts
type Bezier = readonly [number, number, number, number];

export const MOTION_EASE = {
  pane: [0.32, 0.72, 0, 1],
  out: [0.22, 1, 0.36, 1],
  pop: [0.2, 0.8, 0.2, 1],
} as const satisfies Record<string, Bezier>;

export const MOTION_DURATION = {
  pane: 0.42,   // 秒，motion 库直接使用
  sheet: 0.34,
} as const;

export const cssEase = (curve: Bezier) => `cubic-bezier(${curve.join(',')})`;
export const PANE_SETTLE_MS = MOTION_DURATION.pane * 1000 + 40; // 460
```

> motion 库的 `ease` 类型是可变元组，传入时用 `[...MOTION_EASE.pane] as [number, number, number, number]`（或 `IOS_PAGE_PUSH` 处保留一次断言）；`as const satisfies` 只用于保证常量本身不被改错。

```css
/* tokens.css */
--ease-pane: cubic-bezier(.32, .72, 0, 1);
--dur-pane: 420ms;
```

```ts
// tests/tokens.test.ts
const css = readFileSync(new URL('../src/ui/tokens.css', import.meta.url), 'utf8');
assert.equal(extract(css, '--ease-pane'), cssEase(MOTION_EASE.pane));
assert.equal(extract(css, '--dur-pane'), `${MOTION_DURATION.pane * 1000}ms`);
```

- App.tsx 改为 `import { MOTION_EASE, MOTION_DURATION, cssEase, PANE_SETTLE_MS } from './ui/motion'`；`IOS_PAGE_PUSH = { duration: MOTION_DURATION.pane, ease: MOTION_EASE.pane }`；内联 transition 用 `` `transform ${MOTION_DURATION.pane}s ${cssEase(MOTION_EASE.pane)}` ``。
- CSS 侧 3 处直接用 `var(--dur-pane) var(--ease-pane)`；其他 `.34s` sheet 曲线也用 `var(--dur-sheet) var(--ease-pane)`。
- 为什么不在 TS 里 `getComputedStyle` 读 CSS：`tests/tokens.test.ts` 是 node 环境、没有 DOM；运行时读取会把样式依赖带进纯函数模块。用「作者入口在 TS + 测试防漂移」比「运行时读 CSS」更符合现有测试文化（`tests/text-size.test.ts` 就是纯函数风格）。
- 备选方案（不推荐）：把 `tokens.css` 当唯一事实源，TS 用 `getComputedStyle(document.documentElement).getPropertyValue('--dur-pane')` 读取。好处是真正只有一份；坏处是 App.tsx 顶部模块级常量会变成运行时读取、SSR/测试不可用、首帧前拿不到值。
- 无论选哪种，都必须在同一次提交里删掉 `App.tsx:84` 的字面量数组与 `styles.css:279,283,312` 的字面量曲线，否则「一份事实源」只是口号。

---

## 7. codemod 方案

> 建议放在仓库外的 `/private/tmp/bh-token-codemod/`，一次性执行，不提交仓库（任务要求不创建到仓库）。若团队希望可复现，再单独提 PR 放到 `scripts/tokens-codemod.mjs`。

### 7.1 输入

```json
{
  "colors":  { "#fff": "--color-white", "#8c8c83": "--color-muted", "...": "..." },
  "rgba":    { "rgba(60,60,67,.12)": "--color-ios-separator-soft", "...": "..." },
  "radii":   { "4px": "--radius-xs", "6px": "--radius-sm", "...": "..." },
  "shadows": { "0 1px 2px #24242004": "--shadow-raised-soft", "...": "..." },
  "z":       { "10": "--z-mobile-page", "...": "..." },
  "durations": { "120ms": "--dur-fast", "...": "..." },
  "easings": { "cubic-bezier(.32,.72,0,1)": "--ease-pane", "...": "..." },
  "fonts":   { "<normalized stack>": "--font-ios", "...": "..." },
  "fontSizes": { "8": "--text-2xs", "...": "..." }
}
```

### 7.2 处理流程

1. **扫描范围**：`src/**/*.css`，白名单 13 个文件；显式排除 `src/ui/tokens.css`、`dist/**`、`.better-herder/static/**`、`public/**`、`src/components/ModelIcon.tsx`、`src/components/draft-flight.ts`。
2. **保护注释**：先把 `/* … */` 替换成等长占位（记录偏移），替换完再还原；避免把注释里的 `#fff` 改掉。
3. **属性感知解析**：按 `{…}` 块切分声明，逐条处理 `property: value;`；不直接在整段文本上做正则。这样能：
   - 区分 `color` / `background` / `border` / `box-shadow` / `font` / `z-index` / `border-radius`；
   - 支持 B 批的 `property → map` 规则；
   - 对 `url(data:image/svg+xml;…%23fff…)` 这类编码颜色天然免疫（整条值不匹配）。
4. **值替换顺序**（同一进程内，逐条声明）：
   1. `env(safe-area-inset-*)` → `var(--safe-*)`（任意属性）；
   2. 整条 `box-shadow` 精确匹配 → `var(--shadow-*)`；不匹配时**不动几何结构**，但仍允许对其中的**颜色值**做等值替换（等值 var 不改变叠加效果）；绝不把多层阴影拆成多个 token；
   3. 整条 `font-family`/`font` 中的字体栈按空白规范化匹配 → `var(--font-*)`；
   4. `border-radius` 单值精确匹配 → `var(--radius-*)`；多值跳过；
   5. `z-index` 数值在全局层 map → `var(--z-*)`；不在 map 的局部层保留；
   6. `font-size` / `font` 简写中的 `calc(Npx * var(--ui|cv)-text-scale)` → `var(--text-*)`；带 `clamp()`、`em`、字面量 px 的跳过。ui 与 cv 写法映射到同一个 token，因为 `tokens.css` 已在 `.conversation/.cv-composer-area` 重声明整套 `--text-*`；**唯一例外**是 `settings.css:267,278,455`（字号预览），按行号白名单跳过；
   7. `transition`/`animation` 中的精确时长与曲线 → `var(--dur-*)` / `var(--ease-*)`；
   8. 剩余属性里的 `#hex` 精确匹配 → `var(--color-*)`（只匹配 3/6 位，8 位 alpha hex 不自动映射）；
   9. 剩余属性里的 `rgba(...)` 规范化后精确匹配 → token。
5. **8 位 alpha hex**：单独统计进 `report.unmapped-alpha-hex`（80 处），**绝不**自动转成 `rgba()` 或新 token；由 B 批整条阴影/渐变决定。
6. **`currentColor`/`transparent`/`inherit`/`none`/`unset`**：值替换表里不存在这些键，天然跳过；报告里断言 `touched === 0`。
7. **`var(--old, #hex)` 兜底**：不自动替换；报告单独列出。当前 3 个跨文件兜底（`styles.css:19`、`pwa-prompts.css:25`、`notices.css:101`）按 4.1 的清单手工改为全局 token 并删除兜底。
8. **幂等**：替换后再次运行 `--check` 必须报告 0 处变更（因为结果里已没有可匹配的字面量，且不会重复包 `var()`）。
9. **报告**：
   - `report.json`：按文件/类别统计替换数、`unmapped` 值按频次排序、`alphaHex` 清单；
   - `unmapped-<category>.txt`：人工复核清单；
   - 控制台摘要：`styles.css: color 134, rgba 23, radius 68, shadow 11, z 13, env 23, font 126`。
10. **写盘安全**：
   - 默认 dry-run，只有 `--write` 才改文件；
   - `--write` 前检查 `git status --porcelain` 为空、当前分支匹配 `refactor/tokens-*`；
   - 只写白名单文件；
   - 任何一条声明解析失败（括号不配对）立即中止并打印位置，不做「尽力而为」。

### 7.3 如何生成 diff 供人工复核

1. 在干净分支上跑 codemod：

```bash
git switch -c refactor/tokens-a
node /private/tmp/bh-token-codemod/run.mjs --write --map /private/tmp/bh-token-codemod/map.json
git diff --stat
```

2. 压缩 CSS 的单行很长，**行级 diff 不可读**，用 word-diff：

```bash
git diff --word-diff=porcelain -- src/styles.css | less -R
git diff --word-diff=color -- src/components/conversation.css | less -R
```

3. 逐文件核对「只替换、不重排」：

```bash
git diff --numstat -- src
# 期望：新增行数 ≈ 删除行数；如果某文件新增/删除的行数远大于替换数，说明格式被重排，必须回退
```

4. 机器复核：跑 `--check` 二次执行，期望 0 变更；再跑 `npm run check && npm test && npm run build`。
5. 人工抽检规则：每个文件抽 10 条 diff，确认 `var()` 只包住颜色/尺寸整体，没有出现 `border: 1px solid var(--color-line) 0` 这类拼接错误。

### 7.4 codemod 的伪代码

```js
for (const file of whitelist) {
  let css = maskComments(read(file));
  for (const decl of parseDeclarations(css)) {
    const { prop, value } = decl;
    let next = value;

    next = replaceSafeArea(next);
    if (prop === 'box-shadow') next = wholeShadow(next, map.shadows);
    if (prop === 'font' || prop === 'font-family') {
      next = replaceFontStack(next, map.fonts);
      next = replaceFontSizeInShorthand(next, map.fontSizes);
    }
    if (prop === 'border-radius') next = wholeRadius(next, map.radii);
    if (prop === 'z-index') next = wholeZ(next, map.z);
    if (prop === 'font-size') next = replaceFontSize(next, map.fontSizes);
    next = replaceDurationAndEase(next, map.durations, map.easings);
    next = replaceColors(next, map.colors);   // #hex 3/6 only
    next = replaceRgba(next, map.rgba);       // normalized
    if (next !== value) record(file, prop, value, next);
    decl.value = next;
  }
  write(file, unmaskComments(css));
}
```

---

## 8. 执行顺序

### 8.1 A 批（等价替换，像素不变）

> 每个 commit 都能独立通过 `npm run check && npm test && npm run build`；每个 commit 后截一次基线（或只在 A0 / A1–A3 / A4–A8 / A9–A11 四个节点截）。

| 步骤 | 内容 | 涉及文件 | 预期 diff | 验收 |
| --- | --- | --- | --- | --- |
| **A0** | 新建 `src/ui/tokens.css`、`src/ui/motion.ts`、`tests/tokens.test.ts`；`main.tsx` 在 `styles.css` 之前导入 tokens；不改任何现有值 | 4 个新/改文件 | 约 +200 行 | 构建通过；`tests/tokens.test.ts` 通过；截图 AE=0（tokens 未被消费） |
| **A1** | 全局 `z-index` 18 处 → `var(--z-*)` | styles/conversation/notices/pwa/subagents | 18 行 | AE=0；grep 确认无全局 z 字面量 |
| **A2** | 51 处 `env()` → `var(--safe-*)`；`tokens.css` 定义带 0px 兜底 | 10 个 CSS | 51 行 | AE=0；`grep -rc "safe-area"` = 0 |
| **A3** | 动效：26 处曲线 + 83 处时长 → token；`App.tsx:84-87,1189-1194` 改用 `motion.ts` | 8 个 CSS + App.tsx + motion.ts | 约 110 行 | AE=0（截图禁用动画时）；手机滑入滑出录屏对比 |
| **A4** | 试点文件：`notices.css`（17）+ `agent-switcher.css`（11）；验证 codemod、报告、diff 流程；`startup.css` 验证「0 颜色替换」 | 3 个文件 | 28 行 | AE=0；报告数字与本表一致 |
| **A5** | `styles.css`：颜色 134 + rgba 23 + 圆角 68 + 阴影 11（拆 2 个 commit：颜色/圆角，阴影） | 1 个文件 | 约 236 处 | AE=0；重点看手机 sidebar/modal/action sheet |
| **A6** | `settings.css`（75）+ `project-picker.css`（42） | 2 个文件 | 约 117 处 | 双端设置页/新建项目选择器 AE=0 |
| **A7** | `tools.css`（122）+ `file-viewer.css`（69） | 2 个文件 | 约 191 处 | 工具面板四个 tab、文件预览各模式 AE=0 |
| **A8** | `conversation.css`（167）+ `empty-state.css`（20）+ `subagents.css`（18）+ `pwa-prompts.css`（15）+ `background-tasks.css`（16） | 5 个文件 | 约 236 处 | 对话流/空态/后台任务 AE=0 |
| **A9** | 字号：517 处 → `var(--text-*)`；对话作用域重声明生效 | 11 个 CSS | 517 处 | AE=0；四个字号档位（small/normal/large/xlarge）× 双端抽查 |
| **A10** | 删除局部 token 块中已替换的声明（notices 9 个、tools 2 个、file-viewer 2 个、conversation 1 个 `--cv-mono`），以及 `styles.css` 的 `--ink/--muted/--line/--accent/--surface`（`--mono` 留到 A11） | 5 个文件 | 约 −19 行 | `tests/tokens.test.ts` 重复定义检查通过；AE=0 |
| **A11** | 删除 `--mono` 及约 7 处字面量等宽栈 → `var(--font-mono)`；字体族 12 处 → `var(--font-*)` | 8 个 CSS | 约 25 处 | AE=0（字体渲染一致） |

> 顺序调整说明：把字体族放在最后，是因为它影响所有文本的度量；一旦出问题，回滚面最小。

### 8.2 B 批（视觉统一，允许变化）

> 每个 B 步骤单独 commit + 双端截图 + 人工签字；前一步不稳定不进入下一步。

| 步骤 | 内容 | 风险 | 验收 |
| --- | --- | --- | --- |
| **B1** | 中性表面变体归并（7 个值：`#f4f4ef→fill`、`#fafaf8→surface`、`#f1f1ed→fill`、`#f0f0eb→fill-hover`、`#f5f5f1/#f7f7f2→chrome`、`#f3f3ed→fill`，按 3.3.1） | 低（Δ≤3） | 截图差异只出现在背景，AE 占比 <0.5%，无布局位移 |
| **B2** | 文本灰阶归并（`#8e8e86→muted`、`#93938c/#99998d→muted-mid`、`#a0a093→muted-faint` 等） | 低–中 | 文字对比度不下降；用 WebAIM 对比度复核关键组合 |
| **B3** | 边框归并（`#eaeae4/#ecece5→line`、`#e7e7dc→line`、`#e2e2da→line`、`#e0e0d6→line`） | 中：边框变浅会让分组变弱 | 逐屏检查列表分组、卡片边界 |
| **B4** | 强调/状态族归并（accent soft、warning、danger/error） | 中–高：颜色语义 | 先出「旧/新色板」对照图，设计签字后再改 |
| **B5** | 圆角归并（3/5/7/9/11/13/14/15/18/23 → 最近 token） | 中：形状变化肉眼可见 | 每个组件截图对照；重点 chip、按钮、sheet |
| **B6** | 阴影归并（72 → 12–15 个 elevation） | 中：层叠感 | 菜单/弹层/模态三类各截 3 张 |
| **B7** | iOS 系统色与暖色的关系决策（`#8e8e93` 是否并入 `--color-muted-mid`、`#f2f2f7` 是否保持独立） | 高：品牌观感 | 产品/设计明确签字；不签则保持独立 |
| **B8** | 非标字号归并（11.5/10.5/12.5/9.5/13.5/14.5/8.5 → 最近 token） | 中：文本密度 | 四个字号档位 × 双端，检查换行/截断 |
| **B9（可延后）** | `gap` 185 处精确替换为 `--space-*`；文本行高与 row height token 化 | 低收益 | 可并入阶段 2 原语，不在阶段 1 强做 |

### 8.3 依赖关系

```
A0 ──> A1 ──> A2 ──> A3
        └────> A4 ──> A5 ──> A6 ──> A7 ──> A8
                                   └────> A9 ──> A10 ──> A11
A9 依赖 A0 的文本 token 与对话作用域重声明；A10 依赖 A4–A9 全部完成；A11 最后。
B1–B8 依赖 A 批整体完成（否则变体归并会与机械替换混在一个 diff 里）。
```

---

## 9. 验收

### 9.1 构建与测试（每个 commit 必跑）

```bash
npm run check        # tsc --noEmit
npm test             # node:test + tsx；含 live-browser 的 Playwright 用例（会读取 tools.css）
npm run build        # tsc + vite build + scripts/build-server.mjs
```

预期：三条命令退出码 0。特别注意 `tests/live-browser.test.ts:137` 会把 `src/components/tools.css` 原文注入页面，CSS 必须是可解析的；token 替换不改选择器，理论无影响，但 `tools.css` 的改动必须单独跑一次该测试。

### 9.2 静态统计（每个批次跑，数字对不上就停）

> 统计范围必须是 **13 个业务 CSS**，排除 `src/ui/tokens.css`（token 定义文件自身就包含这些字面量）。因此下面统一加 `--exclude-dir=ui`；基线数字是在 tokens.css 还不存在时测的，口径一致。
> 「A 批后预期」指 **A0–A11 全部完成**后的目标值；中间节点（例如 A10 删除局部 token 声明前）允许偏差几处。局部 token 声明里的 11 个已映射 hex 无论被替换还是随声明删除，最终都不计入 997。

```bash
# 1. 颜色字面量
grep -rhoE "#[0-9a-fA-F]{3,8}\b" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 1460；A 批后预期 997

grep -rhoE "#[0-9a-fA-F]{3,8}\b" src --include='*.css' --exclude-dir=ui | tr 'A-F' 'a-f' | sort -u | wc -l
#   基线 667；A 批后预期 622

# 2. rgba
grep -rhoE "rgba?\([^)]*\)" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 125；A 批后预期 78

# 3. 安全区
grep -rho "safe-area-inset" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 51；A2 后预期 0

# 4. 全局 z-index（排除 1–7 等局部层）
grep -rhoE "z-index:[[:space:]]*(10|20|50|51|69|80|90|91|95|96|100|109|110|129|130|200)[;}]" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 18；A1 后预期 0

# 5. 420ms 曲线字面量
grep -rho "cubic-bezier(.32" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 19；A3 后预期 0

# 6. 字号 calc
grep -rhoE "calc\([0-9.]+px\s*\*\s*var\(--(ui|cv)-text-scale" src --include='*.css' --exclude-dir=ui | wc -l
#   基线 572；A9 后预期 55（非标 52 + 3 处 settings 字号预览例外）

# 7. token 使用量
grep -rho "var(--color-" src --include='*.css' --exclude-dir=ui | wc -l
#   A 批后预期 ≈ 510（463 处颜色 + 47 处 rgba 的消费量）

# 8. 重复定义（应为 0）
grep -rnE -- "--(color|radius|space|text|shadow|z|ease|dur|safe)-[a-z0-9-]+\s*:" src --include='*.css' | grep -v "src/ui/tokens.css" | wc -l
```

### 9.3 双端截图对比

**基线脚本（一次性，仓库外或 `scripts/` 临时）：**

1. 启动：`npm run dev:web`（vite，127.0.0.1:5173）与后端 `npm run start:dev`；截图脚本从 `.better-herdr/access-token` 读 token（与 `scripts/session-row-shots.mjs` 的做法一致）。
2. 固定环境：`deviceScaleFactor: 2`、`locale: 'zh-CN'`、`timezoneId: 'Asia/Shanghai'`、`reducedMotion: 'reduce'`（关闭动画，保证确定性）、等 `document.fonts.ready`、`waitForTimeout(500)`。
3. 场景（共 11 张）：

| 端 | 尺寸 | 场景 |
| --- | --- | --- |
| 桌面 | 1180×760 | 项目列表 + 会话 + 工具面板（固定 files tab；browser/subagents 可另加） |
| 桌面 | 980×760 | 窄侧栏 + 会话 |
| 桌面 | 1180×760 | 设置（桌面双栏） |
| 桌面 | 1180×760 | 新建项目选择器 |
| 桌面 | 1180×760 | 文件预览（diff / markdown） |
| 手机 | 390×844 | 项目列表 |
| 手机 | 390×844 | 对话页 |
| 手机 | 390×844 | 输入区展开（附件 action sheet） |
| 手机 | 390×844 | 设置 |
| 手机 | 390×844 | 文件预览 |
| 手机 | 390×844 | 工具页 |

> 桌面 5 张 + 手机 6 张 = 11 张；「工具面板三个 tab」按 1 张拼图或 3 张分别计，按实际截图脚本为准，但总数不得少于 11。

4. 对比：

```bash
compare -metric AE before/desktop-1180.png after/desktop-1180.png diff.png 2>&1
# A 批预期：0
```

- A 批硬标准：**11 张截图 AE 全部为 0**。若浏览器/字体导致非零，先确认基线与待测使用同一 Chromium 版本、同一机器；阈值不得放宽到「看起来差不多」。
- B 批标准：AE 允许非 0；用 `compare -metric AE` 记录每张的变化像素比例，并用 `magick compare -highlight-color red` 生成热区图人工复核；**布局位移必须为 0**（用 Playwright 读取关键元素 `getBoundingClientRect()`，差值 < 0.5px）。
- 字号：四个档位（small/normal/large/xlarge）都要截，因为文本 token 的对话作用域重声明最容易在这里出问题。

### 9.4 量化通过标准

| 检查 | A 批 | B 批 |
| --- | --- | --- |
| `npm run check/test/build` | 全 0 | 全 0 |
| 截图 AE（桌面 5 + 手机 6 = 11） | = 0 | 记录比例，热区人工复核 |
| 关键元素几何（sidebar width、row height、composer height、modal width） | 完全一致 | < 0.5px |
| 静态统计（9.2） | 达到预期数字 | 相应下降 |
| 新增 CSS 变量未定义 | 0（测试守门） | 0 |
| 控件的 hover/active/focus/selected 状态 | 抽检 6 类 | 全量抽检 |
| 四个字号档位 | 抽检 | 抽检 |
| 无障碍：对比度 | 不下降 | 关键文字 ≥ 4.5:1（小字）/ 3:1（大字） |

---

## 10. 回滚

### 10.1 A 批

- **单文件回滚**：每个文件（或每类替换）是独立 commit，`git revert <sha>` 即可；前提是 `tokens.css`（A0）保留，因为其他文件仍引用 token。
- **整批回滚**：从新到旧逐个 `git revert --no-commit`（A11 → A1），最后 revert A0（删 tokens 定义）并提交。先撤消费方、再撤定义；顺序反了会出现「变量未定义」的中间态，但不会影响最终结果。`git revert A1..A11` 的区间语义容易记反，建议逐个列出 sha。
- **紧急回滚（生产）**：A 批不改业务逻辑、不改 DOM、不改构建入口，只有 CSS 与 `App.tsx` 的常量导入。回滚一次构建即可；浏览器会拿到旧 CSS chunk（service worker 只缓存静态资源，`docs/mobile.md` 已说明旧标签页可能仍持有旧 chunk，但 CSS 变量是进程内的，不会跨版本串味）。
- **单条替换回滚**：如果只有某个 token 值写错（例如 `--color-muted` 误写成 `#8c8c82`），只需改 `tokens.css` 一行，不用回滚 13 个文件。

### 10.2 B 批

- 每个聚类一个 commit（B1–B8），独立 revert。
- B 批只改 `tokens.css` 的 token 值（如果变体已全部映射到 token）或改少量字面量；**优先把 B 批做成「只改 token 值」**：先在 A 批把变体映射到「临时 token」（如 `--color-neutral-3`），B 批只调 token 值，这样回滚是一行。
- 但注意：3.3 的变体多数不在 A 批 token 化范围内，B 批会直接改字面量/新增 token；这类改动仍可用 `git revert` 回滚。
- 视觉回滚：保留每批的 before/after 截图（`screenshots/tokens/<batch>/`），出问题时用截图对照定位。

### 10.3 不建议的回滚方式

- ❌ 全局搜索替换把 `var(--color-*)` 改回 hex：会丢失「哪些值已确认」的信息，也容易误改品牌色。
- ❌ 用 feature flag 在运行时切换 token：CSS 变量覆盖层会引入第二套事实源，违背本阶段目标。

---

## 11. 风险与工作量

### 11.1 风险清单

| # | 风险 | 可能性 | 影响 | 处置 |
| ---: | --- | --- | --- | --- |
| 1 | 8 位 alpha hex（80 处）被自动转成 rgba，导致颜色/精度漂移 | 中 | 高（阴影/光晕整体变） | codemod 只做精确整条匹配；alpha hex 全部进 `unmapped` 报告，不自动转换 |
| 2 | 多层 box-shadow 只替换其中一层，叠加效果改变 | 中 | 中 | 整条声明匹配；未匹配的 53 种保持原样，B 批再统一 |
| 3 | 渐变里的 hex 被替换后色带/光晕变化 | 低 | 中 | 渐变只在整条表达式精确匹配时替换；startup.css 明确「零颜色替换」作为对照 |
| 4 | 删除组件 `:root` 块后，变量在其他 chunk 未加载时失效 | 中 | 高（样式闪回/未定义） | 同一次提交删干净并替换所有使用处；`styles.css:19` 的跨文件 `--notice-*` 先改为全局 token；测试检查重复定义 |
| 5 | 22 处 `!important` 与 `.modal label` 特异性 workaround 被误改 | 低 | 中 | 只替换值不改选择器；`settings.css:195-198,311-313` 加注释保留 |
| 6 | 15 处内联 style（`--tool-width` 等）被误当 token 迁走 | 低 | 中 | 明确列为「运行时变量」，codemod 不处理 TSX |
| 7 | 88 处动态 className 导致某些状态态漏验 | 中 | 中 | 截图覆盖 hover/active/selected/error/waiting 代表场景；B 批逐屏签字 |
| 8 | iOS 安全区写法差异（`env(...,0px)`、`calc`、简写 padding）替换后声明失效 | 中 | 高（刘海遮挡） | 逐条语法核对；token 定义带 0px 兜底；iPhone 尺寸截图（390×844 + 375×812） |
| 9 | 对话作用域没有重声明全部 `--text-*`，导致对话字号跟随 UI 字号 | 中 | 中 | tokens.css 的对话块逐项重声明；3 处 settings 预览排除；四个字号档位截图；可在测试里断言两块声明的 token 名集合相同 |
| 10 | CSS chunk 顺序导致 token 被覆盖 | 低 | 高 | tokens.css 唯一定义；测试禁止第二份定义 |
| 11 | `prefers-reduced-transparency` / `prefers-contrast` 分支被 token 化抹平 | 低 | 中 | 保留这 5 个媒体查询块（notices 2、pwa 2、settings 1）的覆盖值；B 批不再改这些分支 |
| 12 | 截图对比受字体/滚动条/动画干扰，误判通过 | 中 | 中 | 固定 Chromium/机器、`reducedMotion: reduce`、等字体加载、同尺寸对比；AE 非 0 必须解释 |
| 13 | 品牌色/模型图标色被误纳入 token | 低 | 低 | 明确排除清单；codemod 白名单只含 13 个 CSS |
| 14 | 测试 `live-browser.test.ts` 读取 tools.css 后渲染异常 | 低 | 中 | A7 后单独跑该测试；CSS 不合法会直接失败 |
| 15 | 阶段 1 范围膨胀（把 B 批做成大重构） | 高 | 中 | 严格按 8.1/8.2 的 commit 边界；B9 明确可延后 |

### 11.2 工作量估算（人天，senior）

| 工作项 | 估算 | 说明 |
| --- | ---: | --- |
| A0 tokens.css + motion.ts + 测试 + 导入 | 1.0 | 含 tokens.css 定稿与评审 |
| codemod 开发、调规则、报告 | 1.5 | 属性感知解析是主要成本 |
| A1–A3（z / safe / motion，含 App.tsx 改动） | 0.5 | 机械 + 双端验证 |
| A4 试点 + 修正 codemod | 0.5 | 用 notices/agent-switcher/startup 验证 |
| A5–A8 颜色/圆角/阴影迁移（13 文件） | 1.5 | 主要是 diff 复核 |
| A9–A11 字号/局部 token/字体族 | 1.0 | 字号是高风险项 |
| B1–B3（中性表面/文本/边框） | 1.5 | 含截图与签字 |
| B4（强调/状态族） | 1.0 | 需要设计对照图 |
| B5–B6（圆角/阴影） | 1.0 | 逐组件核对 |
| B7 iOS 色决策 + B8 非标字号 | 0.5 | 决策成本大于执行 |
| 双端截图基线 + 每批验收（共 4 个节点） | 1.5 | 11 张 × 4 次 |
| 文档（tokens 使用说明、迁移记录） | 0.5 | — |
| 缓冲（回归、意外） | 1.0 | — |
| **合计** | **13.0 人天** | 范围：A 全做（6.0 + 截图 1.5 + 文档 0.5 + 缓冲 1.0 = 9.0）+ B1–B8（4.0）；B9 延后 |

**可选裁剪**（如果只要「机制」不要「视觉收敛」）：

- 只做 A0–A3 + A5（styles.css）：**4.0 人天**（A0 1.0 + codemod 1.5 + A1–A3 0.5 + A5 1.0），得到 token 骨架与最大文件的等价迁移。
- 再做 A4/A6/A7：**7.0 人天**，13 个文件里的主要颜色/圆角/阴影可消费 token，但字号与 B 批未做。
- 全量 A：**9.0 人天**；B 批另加 4.0 人天。

### 11.3 未验证项 / 待确认

1. ❓ **B7 iOS 色是否并入暖色阶**：需要产品/设计决定；`docs/mobile.md` 没有色温规定，现有实现是「iOS 形态 + 暖色品牌混搭」。
2. ❓ **`#33332d`、`#343431` 这类「工具面板专用深墨」是否保留独立层级**：`--tools-ink` 与 `--color-ink-soft` Δ22，归并会让工具面板文字与对话区不一致；建议保留到原语阶段。
3. ❓ **错误色是否分「文字/边框/按钮」三档**：现有 `#a64f44`、`#a46565`、`#a15950`、`#9d5045` 四个红，语义重叠；B4 前需要设计定一张色板。
4. ❓ **是否接受 `--color-white` 作为原始色 token**：本文选择「原始色 + 角色别名」的分层；若团队坚持所有 token 必须语义化，则 A 批的 `#fff` 需要按属性拆成 `--color-canvas`/`--color-on-accent`，codemod 复杂度上升。
5. ❓ **截图基线是否纳入仓库**：建议放 `screenshots/tokens/`（与现有 `screenshots/` 习惯一致），但 PNG 体积会增长；也可只保留每次批次的 diff 热区图。
6. ❓ **`npm test` 的 live-browser 用例依赖本机 Chromium**：在 CI/无浏览器环境会失败，验收时需确认环境（`playwright` 已列入依赖，但浏览器二进制未纳入仓库）。
