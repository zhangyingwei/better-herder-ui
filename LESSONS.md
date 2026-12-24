# 错题本（LESSONS）

仅记录来自真实返工、独立检查反例或线上验收纠偏的工程教训。每条教训须附一手证据与出现次数；跨 3 次不同 Run 出现的条目晋升至长期规范或自动化检查后删除。

- **隐藏 IME 输入框防漂移与防锁死必须同时满足：不清空组合期 `textarea.value`、单行禁止换行并冻结组合期锚点、且外层容器使用 `overflow: clip` 消除滚动容器**。仅用 `overflow: hidden` 时，右缘宽 `textarea`（`24em`）溢出仍会使容器成为可滚动祖先，浏览器在 `compositionupdate` 期间为露出光标会瞬态修改 `scrollLeft` 并引起 DOM 坐标漂移；且 `onInput` 必须检查 `composing || isComposing` 避免锁死中文输入。
  - 证据：commit `bbf58f3` 修复组合期 `onInput` 清空导致中文 IME 锁死；run `r-926bf1df0eeccfc3` 独立检查在右下角 `(119,39)` 复现 `.terminal-worker-root` 为 `overflow: hidden` 时 `root.scrollLeft` 瞬态增至 35–237 px、`maxRectLeftDrift=77 px`（复跑 60 px），改为 `overflow: clip` 后桌面/手机右缘与可滚动外层祖先均归零。
  - Seen 2× (2026-12-14/bbf58f3, 2026-12-15/r-926bf1df0eeccfc3)

- **终端 Worker 渲染与加载热路径改动必须以真 GPU（非 SwiftShader）同口径基准与像素对抗检查验收，不得仅凭聚合指标或单测放行**。同时需核对基准脚本本身的采样口径（最终 `geometry` 而非首个 `attach`、空闲闪烁前先聚焦、Worker 字体检查 `self.fonts`/像素而非 `document.fonts`、IME 滚动同时测 `.terminal-worker-root` 而非仅 `document.scrollingElement`）。
  - 证据：run `r-5e4e8d368d3c1dfa` 合并后（`bbf58f3`）出现单字符打字 7.75/15.1 ms、CJK 错峰 `fillText` 6,427 次、VPN 冷启动 2,384.5 ms 回归；run `r-926bf1df0eeccfc3` 采用 Chromium Metal 三方同口径基准与独立对抗检查后，逐项定位并收敛（单字 0.3 ms、CJK 824 次、VPN 冷启动 871.2 ms），并补测出 4 处基准口径盲区。
  - Seen 1× (2026-12-15, r-926bf1df0eeccfc3)

- **手写 TypedArray 脏区与二进制打包渲染缓冲时，须逐行核对排他结束索引、无损位拷贝与光标遮罩层级**。`TypedArray.prototype.fill(value, start, end)` 第 3 参数是排他结束索引而非长度；同一 `ArrayBuffer` 末尾存放 `0xff` alpha 的 `Uint32` RGBA 时，扩容用 `Float32Array.set` 存在 IEEE-754 NaN 规范化篡改风险，应使用 `Uint32Array.set`；`BLOCK` 光标需在行三层之后单独绘制不透明背景并经 `ensureMinimumContrast` 保护前景反色，避免彩色文字抗锯齿彩边。
  - 证据：run `r-926bf1df0eeccfc3` `worker-perf` turn 1 因 `markRangeRows` 写错 `fill` 第 3 参数（`to - from + 1`）、`RowRects`/`RowGlyphs` 扩容使用 `f32.set`、`drawFrameStaged` 混排光标层及 `wideTail` 未区分 `SPACER_HEAD` 被 `accept fail` 打回返工，turn 2 修复后经选区/光标/宽字符像素检查通过。
  - Seen 1× (2026-12-15, r-926bf1df0eeccfc3)

- **手机端双指缩放等手势必须用真实触摸输入通道验收，不能只用合成的 `TouchEvent` 或 React 合成事件测试**。声称支持捏合缩放前，需在 Chromium 移动上下文用 CDP `Input.dispatchTouchEvent` 发真实双指事件（并覆盖带 App 全局手势锁的场景），同时在 WebKit（Safari 引擎）移动视口验证布局与手势处理；实现上不要依赖浏览器原生滚动/React 合成 touch，改用 `touch-action: none` + 原生非 passive 触摸监听并自行处理双指缩放与单指平移。
  - 证据：`MermaidPreview` 初版手写合成触摸事件测试通过后仍被用户反馈手机真实双指捏合无效；改为原生非 passive 触摸监听 + `touch-action: none` 并补 Chromium CDP 真实双指捏合/单指拖动与 WebKit 移动视口测试后通过。第二轮用户反馈点加号图不放大只移动：预览测试此前只断言 canvas 容器尺寸与滚动，未断言实际 SVG rect、居中与锚点；改为绝对定位坐标系并补 SVG 尺寸/居中/锚点断言后通过。
  - Seen 2× (2026-12-16, 用户反馈 ×2)

- **mygo 无窗口菜单栏/托盘应用启用自动更新后，必须在启动就绪时显式调用 `mygo.Updater.ConfirmStart()`**。仅依赖窗口显示或正常退出确认时，新版本首次启动不会释放 `.previous` 旧版备份；若首次启动期间遇强杀/崩溃/断电，下次启动会静默回滚到旧版并写入 `mygo-rolled-back` 永久跳过该版本。验收要实际完成一次 1.0.x→1.0.y 更新并 `kill -KILL` 后重开验证不回滚。
  - 证据：run `r-2179359c452ecaa4` 独立检查在隔离 macOS E2E 复现 1.0.20→1.0.21 后 `.Better Herdr.app.previous` 占 127M、`kill -KILL` 重开回滚到 1.0.20 并写 `mygo-rolled-back=1.0.21`；修复调用 `ConfirmStart()` 后复核未退出即清理备份、强杀重开仍为 1.0.21。
  - Seen 1× (2026-12-24, r-2179359c452ecaa4)

- **mygo 更新配置与签名清单必须按真实构建产物验证：`updates.changelog` 相对项目配置目录（`desktop/`）解析，仓库根 `CHANGELOG.md` 要写 `"../CHANGELOG.md"`；mygo 运行时要求清单同时具备 `signature` 与 `signature2`（v2 statement 绑定 app/target/version/from），发布校验不能只查 v1 非空**。构建后应检查 `update-*.json` 的 `notes` 与实际签名，并用删除/篡改 `signature2` 等反例验证发布脚本会拒绝。
  - 证据：run `r-2179359c452ecaa4` 独立检查发现 5 份 `release/update-*.json` 全无 `notes`（默认查找 `desktop/CHANGELOG.md` 不存在），且旧 `release.mjs` 放行删掉 `signature2` 的清单；改为 `"changelog":"../CHANGELOG.md"` 并在 release 脚本实做 Ed25519 v1/v2 验签后，更新窗口显示完整 1.0.21 说明、8 项篡改反例全部被拒。
  - Seen 1× (2026-12-24, r-2179359c452ecaa4)

- **隔离测试 macOS 菜单栏/LaunchServices 应用时，必须使用独立 `name`/`identifier` 并按 PID（System Events `unix id`）定位进程，不得依赖 `LSEnvironment.HOME` 或按应用名操作**。LaunchServices 会忽略 `LSEnvironment.HOME`，mygo `PathUserData` 按应用名而非 identifier 落盘；按同名进程操作可能误退出生产实例并把测试回滚标记写进真实用户数据目录。
  - 证据：run `r-2179359c452ecaa4` 独立检查 Turn 1 按名称误触发了 `/Applications/Better Herdr.app` 的退出，且回滚复现把 `mygo-rolled-back` 写入 `~/Library/Application Support/Better Herdr`；Turn 2 改用独立应用名 `Better Herdr E2E`/独立 identifier 与 `unix id` 索引后全程零污染。
  - Seen 1× (2026-12-24, r-2179359c452ecaa4)

- **发版步骤、长期验收标准与一次性验收证据不能写进 README**：README 只保留安装、使用、构建与发布命令参考；长期发版规范/验收标准写入 `docs/code-standards.md` 并由 `AGENTS.md` 路由，子系统契约写入 `docs/subsystems/<module>.md`，一次性真机验收证据写入 `docs/verification/<名称>.md`，真实纠偏才写入 `LESSONS.md`（遵循 weeco-docs 文档归属）。
  - 证据：2026-12-24 发版记录写入 README（commit `2e89a15`）后被用户当场指出位置不当；按 weeco-docs 迁移至 `docs/code-standards.md`、`docs/verification/desktop-release-1.0.21.md`，并在 `AGENTS.md` 补路由。
  - Seen 1× (2026-12-24, 用户纠偏)
