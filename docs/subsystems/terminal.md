# 终端子系统

## 职责与边界

负责桌面与手机端的终端分屏及 Agent CLI 交互视图，基于 `herdr terminal session control` 协议与 `@gkoreli/ghostty-vt-js`（Ghostty WASM）运行。

- 浏览器支持 `OffscreenCanvas` 时走 Worker WebGL2 渲染路径；不支持或初始化失败时降级到主线程 Ghostty 终端。
- 跨 pane Worker 复用池尚未实现，当前每个终端实例独立持有 Worker。
- 保留桌面端 MiSans 250/450 字重校准与 1× 屏 2× 超采样（`installTerminalSupersampling`），移动端使用系统 PingFang。

## 核心文件与唯一真源

- 协议与网格：`shared/terminal-pane.ts`（`TerminalGrid`、`TerminalCapabilities`、`TERMINAL_BINARY_OUTPUT_TAG`、`encodeBinaryTerminalOutput`、`decodeBinaryTerminalOutput`、`parseTerminalClientFrame`）、`shared/terminal-scroll.ts`。
- 服务端会话与滚动：`server/terminal-sessions.ts`（`TerminalSession`、`TerminalPaneSessions`、`decideTerminalGeometry`）、`server/terminal-scroll.ts`（`createTerminalScroll`、`DEFAULT_APPLICATION_CACHE_TTL_MS`、`TerminalScrollError`）、`server/terminal-replay.ts`。
- 静态资源与打包：`server/app.ts`（`createApp` 静态处理器与终端 WebSocket 入口）、`server/index.ts`、`server/static-assets.ts`（`materializeStatic`）、`scripts/build-server.mjs`、`public/sw.js`。
- 前端视图与控制：`src/components/TerminalPaneView.tsx`、`src/components/TerminalHost.tsx`、`src/components/terminal-geometry.ts`（`TerminalGeometry`）、`src/components/terminal-cjk-font.ts`、`src/components/terminal-cjk-sample.ts`（`TERMINAL_CJK_SAMPLE`）、`src/components/terminal-pane.css`、`src/terminal-scroll-queue.ts`（`TerminalScrollQueue`）。
- Worker 运行时：`src/terminal-worker/host.ts`（`TerminalWorkerHost`、`canUseTerminalWorker`、`collectTerminalFonts`）、`src/terminal-worker/worker.ts`、`src/terminal-worker/worker-core.ts`（`TerminalWorkerCore`、`TerminalHandle`、`TerminalRendererHandle`、`WORKER_CAPABILITIES`、`buildAttachFrame`）、`src/terminal-worker/frame.ts`（`RenderFrame`、`FrameDirtyLevel`）、`src/terminal-worker/webgl2-renderer.ts`（`WorkerWebGl2Renderer`、`GlyphCache`、`ensureMinimumContrast`、`isCjkCodepoint`）、`src/terminal-worker/fonts.ts`（`registerFonts`、`CjkFontLoader`、`NERD_FONT_FAMILY`、`hasNerdFontFamily`、`withoutNerdFontFamily`）、`src/terminal-worker/protocol.ts`、`src/terminal-worker/init-gate.ts`（`MessageGate`）。

## 主运行路径与启动时序

### Worker 路径

1. `TerminalPaneView` 判定 `canUseTerminalWorker()` 为真后，仅在后台触发 `Maple Mono Terminal` 预热，立即设置引擎就绪并挂载 `TerminalHost`；loading 遮罩仍由 `TerminalWorkerHost` 的 `onReady` 回调控制。
2. `TerminalHost` 通过 `@gkoreli/ghostty-vt-js/wasm?url` 生成带内容哈希的绝对 `wasmUrl` 传给 `TerminalWorkerHost`。
3. `worker.ts` 在 `handleInit` 中创建 `PreopenedSocket` 与 `registerFonts`、Ghostty `init` 并行拨号：
   - 若 WebSocket 在 `TerminalWorkerCore` 绑定前 `open`，则立即发送一次 `buildAttachFrame`（携带 `WORKER_CAPABILITIES`），标记 `preAttached`，并按到达顺序缓冲 `open`/`message`/`error`/`close` 事件；绑定后由 `flushPendingEvents` 顺序重放，避免重复 `attach`。
   - 初始化失败、渲染器致命错误或 `dispose` 时通过 `discard` 清理监听并关闭预连 socket；后续重连回退到 `socketFactory`。
4. 仅 `Maple Mono Terminal` 等非 Nerd 基础字体与 WASM 初始化阻塞首绘；`Symbols Nerd Font Mono` 与 MiSans 切片在后台加载。

### 主线程降级路径

1. `TerminalPaneView` 等待 `Maple Mono Terminal`、`Symbols Nerd Font Mono`、桌面非移动端 `TERMINAL_CJK_SAMPLE` 对应的 MiSans 切片及 `document.fonts.ready`。
2. `TerminalHost` 在调用 `module.init()` 前调用 `module.setGhosttyWasmUrl(...)` 传入哈希 WASM 绝对 URL，并与 `warmMainThreadMiSans`（桌面端）及 `Symbols Nerd Font Mono` 加载并行等待。

## 渲染与字体架构

- **SoA 帧数据**：`RenderFrame` 由调用方持有，`WasmTerminalAdapter.updateFrame` 调用 Ghostty `RenderState.updateInto` 原地写入并复用，避免逐帧对象分配；`cursor.wideTail` 以 `widths[index] === 0 && widths[index - 1] === 2` 区分宽字符尾部 `SPACER_TAIL` 与行尾折行占位 `SPACER_HEAD`。
- **调度与脏区**：`TerminalWorkerCore` 按 `FrameDirtyLevel`（`none` / `cursor` / `partial` / `full`）调度绘制。`none` 时跳过 `renderer.render`，仍同步光标/模式/标题并调用 `endFrame`。`scheduleBlink` 仅在 `focused` 且光标可见、允许闪烁时运行；`frame_batch` 仅累计含非空输出数据的帧（`hasPendingOutput`）。`host.ts` 与 `worker-core.ts` 均对 `resize` 与空 `hover_link` 去重。
- **WebGL2 行缓存与分阶段绘制**：`WorkerWebGl2Renderer` 维护 `rowDirty` / `allRowsDirty` 行级实例缓存（`RowRects` / `RowGlyphs` 扩容使用 `u32.set` 无损位拷贝，避免打包 `0xff` RGBA 被 `Float32Array` 规范化），并通过 `StagingBuffer` 按精确字节切片上传。绘制先输出行三层（背景、字形、前景装饰），再在顶部输出光标三层（背景、字形、前景装饰），并用 `ensureMinimumContrast` 保护 `BLOCK` 光标前景反色（对比度缓存上限 4096 自动清空）。
- **字形缓存与字体热替换**：`GlyphCache` 使用数值索引 `fastEntries` 与按尺寸复用的 `rasterPool`（上限 16，指标变化时清空），通过 `isCjkCodepoint` 进行纯数字区间判断。受 Chromium Worker `OffscreenFontSelector` 首次 `fillText` 冻结回退列表限制，`NERD_FONT_FAMILY` 与 `CjkFontLoader` 管理的 MiSans 切片在 `face.load()` 解决前不得加入 `fontSet`：初始字体栈用 `withoutNerdFontFamily` 剔除 Nerd 字体，就绪后经 `applyNerdFontIfReady` 恢复并按码点增量 `invalidateGlyphs`；MiSans 切片就绪的 `UnicodeInterval[]` 经 `scheduleCjkInvalidation` 合并至下一 rAF 增量失效。

## 静态资源与 Service Worker 缓存

- 构建产物通过 `@gkoreli/ghostty-vt-js/wasm?url` 输出 `/assets/ghostty-vt-<hash>.wasm`，由 `createApp` 返回 `Cache-Control: public, max-age=31536000, immutable`。同时保留 `public/ghostty-vt.wasm` 及其 `/ghostty-vt.wasm` 兼容路由（`Cache-Control: no-cache` + 弱 `ETag` + `If-None-Match` 命中返回 `304`）。
- `server/app.ts` 静态处理器对 `application/wasm` 等可压缩类型且体积 `>= 1024` 字节的响应启用 `br`/`gzip`，并在 200、304 与未压缩响应上一致返回 `Vary: Accept-Encoding`。
- `scripts/build-server.mjs` 将 `dist/` 全部文件打包进 `build/server.mjs`，`server/index.ts` 通过 `materializeStatic` 解压后交给同一 `createApp` 静态处理器。
- `public/sw.js` 当前 `CACHE_VERSION = 'v6'`，已将 `.wasm` 纳入 `isStaticAsset`。`isImmutableAsset` 将 `/assets/` 与 `/fonts/` 归为不可变资源并走 `cacheFirstAsset`（依次查询 `ASSET_CACHE`、`matchPreviousAsset`、`SHELL_CACHE`，命中后不发后台刷新）；其余静态资源保持 `staleWhileRevalidate`。

## 滚动管线

- `TerminalScrollQueue` 支持 `maxInFlight`（默认 `1`）与 `coalesceMs`（默认 `0`）：空闲或 `coalesceMs === 0` 时立即发送，在途未满且 `coalesceMs > 0` 时用单个定时器合并后续输入；单次夹紧 `[-2000, 2000]`；通过 `epoch` 与单调 `seq` 丢弃过期乱序回复；失败后清空待发队列、递增 `epoch` 并仅触发一次 `onError`（不重放）。
- `TerminalPaneView` 仅在 `channel === 'ws' && state?.mode === 'application'` 时使用 `maxInFlight = 6`、`coalesceMs = 20`；`history` 与 HTTP 通道保持 `1` / `0`。服务端按连接顺序串行执行 `scroll` 与 `scroll_sync`。
- `createTerminalScroll` 在命中缓存的 `application` 快速路径且非零 `logicalScroll` 成功后调用 `remember` 刷新滑动 TTL（`DEFAULT_APPLICATION_CACHE_TTL_MS = 1500`）；失败仍 `invalidate` 并抛出状态码 `502` 的 `TerminalScrollError`。

## IME 定位与防锁死约束

- `TerminalWorkerHost` 为 `.terminal-worker-root` 设置 `overflow: hidden` 后再设置 `overflow: clip`（兼容回退并消除滚动容器），防止 `width: 24em`、`white-space: nowrap`、`clip-path: inset(50%)` 的隐藏 `.terminal-worker-ime` 在右缘溢出时触发浏览器 caret scroll-into-view 横向滚动。
- `positionIme` 在 `composing === true` 时暂停更新坐标，并在 `onCompositionEnd` 与 `onBlur` 时复同步；`resetImeScroll` 与 `scroll` 监听清零 `textarea` 与 `root` 的滚动偏移；`focus` 调用传递 `{ preventScroll: true }`。
- `onInput` 在 `composing` 或 `isComposing` 为真时不清空 `textarea.value`；`onCompositionEnd` 提交后清空并调用 `clearSelection`；`onBlur` 复位组合态并清空。

## 已知边界与兼容约束

- `/fonts/nerd/SymbolsNerdFontMono-Regular.woff2` 所在目录不含版本号，而 `server/app.ts` 与 `public/sw.js` 均将 `/fonts/` 视为不可变资源；后续升级该字体时须迁移到版本化路径或同步提升 `CACHE_VERSION`。
- `GlyphCache.invalidate` 只移除映射条目、不回收已占用的 atlas shelf 空间；图集溢出时由渲染路径清空图集并整帧重光栅化自愈。
- 冷启动时 `PreopenedSocket` 首个 `attach` 可能携带字体加载前的 `initialViewport`，`Maple Mono Terminal` 就绪后由去重后的 `sendResize` 补发一次 `viewport` 纠正。
- `TerminalWorkerCore.queryLink` 在 `frameReady` 时先检查最近一次绘制的 `RenderFrame.hyperlinks`，在输出尚未绘制的极短窗口（常规约一帧，同步输出合帧上限 `SYNCHRONIZED_OUTPUT_MAX_HOLD_MS`）内可能暂返 `null`；超链接悬停高亮当前按 0/1 标记处理。
- `public/sw.js` 须保留 `tests/pwa.test.ts` 校验的关键字面量；`tests/helpers/terminal-scroll-harness.ts` 通过 esbuild 插件将 `@gkoreli/ghostty-vt-js/wasm?url` 映射为 `/ghostty-vt.wasm`。

## 验证命令

```sh
npm run check
npx eslint server/app.ts server/terminal-scroll.ts src/components/TerminalHost.tsx src/components/TerminalPaneView.tsx src/terminal-scroll-queue.ts src/terminal-worker/*.ts
node --check public/sw.js
npm run build
npm test
```
